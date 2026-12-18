import { describe, expect, it, vi } from 'vitest';
import {
  detectInAppRestrictions,
  dismissAccountSwitchInterstitials,
  isAccountQuarantined,
  analyzeShadowbanReachRisk,
  performOrganicSafeLanding,
  enforceCleanSessionHandoff,
  ACTION_BLOCK_KEYWORDS,
  CHECKPOINT_KEYWORDS,
} from './anti-shadowban-shield.js';
import type { ScenarioContext } from './scenarios/context.js';
import type { AccountReachMetrics, SessionState } from '../shared/types.js';

describe('detectInAppRestrictions', () => {
  it('detects Action Block when alert contains restriction text', async () => {
    const mockDriver = {
      $: vi.fn().mockImplementation((selector: string) => {
        if (selector.includes('XCUIElementTypeAlert')) {
          return {
            isExisting: vi.fn().mockResolvedValue(true),
            getAttribute: vi.fn().mockResolvedValue('Действие заблокировано. Попробуйте еще раз позже.'),
          };
        }
        return { isExisting: vi.fn().mockResolvedValue(false) };
      }),
      $$: vi.fn().mockResolvedValue([]),
    };

    const res = await detectInAppRestrictions(mockDriver);
    expect(res.isRestricted).toBe(true);
    expect(res.actionBlocked).toBe(true);
    expect(res.checkpoint).toBe(false);
    expect(res.matchedIndicator).toBe('действие заблокировано');
  });

  it('detects Checkpoint challenge when suspicious login attempt alert is present', async () => {
    const mockDriver = {
      $: vi.fn().mockImplementation((selector: string) => {
        if (selector.includes('XCUIElementTypeAlert')) {
          return {
            isExisting: vi.fn().mockResolvedValue(true),
            getAttribute: vi.fn().mockResolvedValue('Мы заметили необычную попытку входа. Подтвердите, что это вы.'),
          };
        }
        return { isExisting: vi.fn().mockResolvedValue(false) };
      }),
      $$: vi.fn().mockResolvedValue([]),
    };

    const res = await detectInAppRestrictions(mockDriver);
    expect(res.isRestricted).toBe(true);
    expect(res.checkpoint).toBe(true);
    expect(res.actionBlocked).toBe(false);
    expect(CHECKPOINT_KEYWORDS).toContain(res.matchedIndicator);
  });

  it('detects session expired on screen', async () => {
    const mockDriver = {
      $: vi.fn().mockReturnValue({ isExisting: vi.fn().mockResolvedValue(false) }),
      $$: vi.fn().mockResolvedValue([
        {
          getAttribute: vi.fn().mockResolvedValue('Вы вышли из системы. Войдите снова.'),
        },
      ]),
    };

    const res = await detectInAppRestrictions(mockDriver);
    expect(res.isRestricted).toBe(true);
    expect(res.sessionExpired).toBe(true);
  });

  it('returns clean result when no restriction indicators exist', async () => {
    const mockDriver = {
      $: vi.fn().mockReturnValue({ isExisting: vi.fn().mockResolvedValue(false) }),
      $$: vi.fn().mockResolvedValue([
        { getAttribute: vi.fn().mockResolvedValue('Reels Feed') },
        { getAttribute: vi.fn().mockResolvedValue('Profile Settings') },
      ]),
    };

    const res = await detectInAppRestrictions(mockDriver);
    expect(res.isRestricted).toBe(false);
    expect(res.actionBlocked).toBe(false);
    expect(res.checkpoint).toBe(false);
  });
});

describe('dismissAccountSwitchInterstitials', () => {
  it('taps "Не сейчас" on Save Login Info sheet', async () => {
    let notNowTapped = false;
    const mockDriver = {
      $: vi.fn().mockImplementation((selector: string) => {
        if (selector.includes('XCUIElementTypeAlert')) {
          return { isExisting: vi.fn().mockResolvedValue(false) };
        }
        if (selector.includes('Не сейчас')) {
          return {
            isExisting: vi.fn().mockResolvedValue(true),
            isDisplayed: vi.fn().mockResolvedValue(true),
            getAttribute: vi.fn().mockResolvedValue('Не сейчас'),
            click: vi.fn().mockImplementation(async () => {
              notNowTapped = true;
            }),
          };
        }
        return {
          isExisting: vi.fn().mockResolvedValue(false),
          isDisplayed: vi.fn().mockResolvedValue(false),
        };
      }),
      $$: vi.fn().mockResolvedValue([]),
    };

    const res = await dismissAccountSwitchInterstitials(mockDriver);
    expect(res.dismissed).toBe(true);
    expect(res.dismissedModals).toContain('Не сейчас');
    expect(notNowTapped).toBe(true);
  });

  it('flags actionBlocked and aborts dismissal when Action Block is visible', async () => {
    const mockDriver = {
      $: vi.fn().mockImplementation((selector: string) => {
        if (selector.includes('XCUIElementTypeAlert')) {
          return {
            isExisting: vi.fn().mockResolvedValue(true),
            getAttribute: vi.fn().mockResolvedValue('Action Blocked. Try again later.'),
          };
        }
        return { isExisting: vi.fn().mockResolvedValue(false) };
      }),
      $$: vi.fn().mockResolvedValue([]),
    };

    const res = await dismissAccountSwitchInterstitials(mockDriver);
    expect(res.actionBlocked).toBe(true);
    expect(res.dismissed).toBe(false);
  });
});

describe('isAccountQuarantined', () => {
  it('returns false when account is not quarantined', () => {
    const state: Partial<SessionState> = {
      quarantined: false,
    };
    expect(isAccountQuarantined(state as SessionState).inQuarantine).toBe(false);
  });

  it('returns true when quarantine is currently active with future expiration', () => {
    const expiresAt = new Date(Date.now() + 18 * 3600 * 1000).toISOString();
    const state: Partial<SessionState> = {
      quarantined: true,
      quarantineReason: 'Action Block detected',
      quarantineExpiresAt: expiresAt,
    };

    const res = isAccountQuarantined(state as SessionState);
    expect(res.inQuarantine).toBe(true);
    expect(res.reason).toBe('Action Block detected');
    expect(res.remainingHours).toBeGreaterThan(17);
    expect(res.remainingHours).toBeLessThanOrEqual(18);
  });

  it('returns false when quarantine expiration has passed', () => {
    const pastExpires = new Date(Date.now() - 3600 * 1000).toISOString();
    const state: Partial<SessionState> = {
      quarantined: true,
      quarantineReason: 'Action Block',
      quarantineExpiresAt: pastExpires,
    };

    const res = isAccountQuarantined(state as SessionState);
    expect(res.inQuarantine).toBe(false);
  });
});

describe('analyzeShadowbanReachRisk', () => {
  it('flags high risk when 3+ posts have average views under 25', () => {
    const metrics: AccountReachMetrics = {
      profileId: 'shadow_test',
      totalPostsCount: 4,
      publishedViaStandCount: 4,
      totalViews: 60,
      avgViews: 15,
      totalLikes: 2,
      avgLikes: 0,
      totalComments: 0,
      engagementRatePercent: 3.3,
      reachGrowthPercent: 3.0,
      performanceScorePercent: 20,
      needsBoost: true,
      queuePriorityRank: 1,
      recommendedWarmupMultiplier: 1.5,
      lastAnalyzedAt: new Date().toISOString(),
    };

    const risk = analyzeShadowbanReachRisk(metrics);
    expect(risk.hasShadowbanRisk).toBe(true);
    expect(risk.riskLevel).toBe('high');
    expect(risk.recommendedAction).toContain('Приостановить публикации на 24-48ч');
  });

  it('reports low risk for healthy performing accounts', () => {
    const metrics: AccountReachMetrics = {
      profileId: 'healthy_test',
      totalPostsCount: 5,
      publishedViaStandCount: 5,
      totalViews: 3500,
      avgViews: 700,
      totalLikes: 240,
      avgLikes: 48,
      totalComments: 15,
      engagementRatePercent: 7.2,
      reachGrowthPercent: 140.0,
      performanceScorePercent: 92,
      needsBoost: false,
      queuePriorityRank: 5,
      recommendedWarmupMultiplier: 1.0,
      lastAnalyzedAt: new Date().toISOString(),
    };

    const risk = analyzeShadowbanReachRisk(metrics);
    expect(risk.hasShadowbanRisk).toBe(false);
    expect(risk.riskLevel).toBe('low');
  });
});

describe('performOrganicSafeLanding', () => {
  it('executes dwell pause, performs gentle micro-scroll, and records safe landing', async () => {
    let recordedHandle = '';
    const mockContext: ScenarioContext = {
      driver: {
        $: vi.fn().mockImplementation((sel: string) => {
          if (
            sel.includes('XCUIElementTypeAlert') ||
            sel.includes('Повторить') ||
            sel.includes('Retry') ||
            sel.includes('Не сейчас') ||
            sel.includes('Dismiss') ||
            sel.includes('Закрыть') ||
            sel.includes('Сохранить')
          ) {
            return {
              isExisting: vi.fn().mockResolvedValue(false),
              isDisplayed: vi.fn().mockResolvedValue(false),
            };
          }
          return {
            isExisting: vi.fn().mockResolvedValue(true),
            isDisplayed: vi.fn().mockResolvedValue(true),
            click: vi.fn().mockResolvedValue(undefined),
            getAttribute: vi.fn().mockResolvedValue('home-tab'),
          };
        }),
        $$: vi.fn().mockResolvedValue([]),
        getWindowSize: vi.fn().mockResolvedValue({ width: 414, height: 736 }),
        performActions: vi.fn().mockResolvedValue(undefined),
        releaseActions: vi.fn().mockResolvedValue(undefined),
      } as any,
      config: {} as any,
      runId: 'safe_landing_test',
      screenshotsDirectory: 'test',
      signal: new AbortController().signal,
      random: () => 0.2, // Fast reproducible jitter
      log: vi.fn(),
      sessionStateStore: {
        recordSafeLanding: vi.fn().mockImplementation(async (id: string) => {
          recordedHandle = id;
        }),
        setQuarantine: vi.fn(),
      } as any,
    };

    const res = await performOrganicSafeLanding(mockContext, 'wexbloodsoftware1');
    expect(res.success).toBe(true);
    expect(res.feedVerified).toBe(true);
    expect(res.scrollsPerformed).toBeGreaterThanOrEqual(1);
    expect(recordedHandle).toBe('wexbloodsoftware1');
  });
});
