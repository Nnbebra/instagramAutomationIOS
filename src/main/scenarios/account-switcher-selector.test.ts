import { describe, expect, it, vi } from 'vitest';
import {
  findConfiguredProfileSelector,
  extractConfiguredHandles,
  extractHandleFromText,
  ensureActiveProfile,
  isExactAccountSwitchHeader,
  shouldRecordDetectedProfile,
} from './account-switcher.js';
import type { ScenarioContext } from './context.js';

describe('findConfiguredProfileSelector', () => {
  const selectors = [
    '-ios predicate string:type == "XCUIElementTypeButton" AND name BEGINSWITH "Профиль (INSTAGRAM), qa_one"',
    '-ios predicate string:type == "XCUIElementTypeButton" AND name BEGINSWITH "Профиль (INSTAGRAM), qa_two"',
  ];

  it('maps a dashboard profile choice to its exact iOS selector', () => {
    expect(findConfiguredProfileSelector(selectors, 'QA_TWO')).toBe(selectors[1]);
  });

  it('does not fall back to a different profile', () => {
    expect(findConfiguredProfileSelector(selectors, 'missing')).toBeNull();
  });
});

describe('extractConfiguredHandles', () => {
  it('extracts unique handles without wexblood restriction', () => {
    const context = {
      config: {
        activeProfileId: 'herangel626',
        vpnSwapProfileId: 'wexblood007',
        profileSelectors: [
          '-ios predicate string:type == "XCUIElementTypeButton" AND name BEGINSWITH "Профиль (INSTAGRAM), softdreamer68"',
          '-ios predicate string:type == "XCUIElementTypeButton" AND name BEGINSWITH "Профиль (INSTAGRAM), celestelle40"',
          '-ios predicate string:type == "XCUIElementTypeButton" AND name BEGINSWITH "Профиль (INSTAGRAM), herangel626"',
        ],
      },
    } as unknown as ScenarioContext;

    const handles = extractConfiguredHandles(context);
    expect(handles).toContain('herangel626');
    expect(handles).toContain('wexblood007');
    expect(handles).toContain('softdreamer68');
    expect(handles).toContain('celestelle40');
    expect(handles.length).toBe(4);
  });
});

describe('extractHandleFromText', () => {
  it('requires the full account handle, including when one handle prefixes another', () => {
    expect(isExactAccountSwitchHeader('profile123', 'profile')).toBe(false);
    expect(isExactAccountSwitchHeader('INSTAGRAM profile, example3, 2 notifications', 'example')).toBe(false);
    expect(isExactAccountSwitchHeader('INSTAGRAM profile, example3, 2 notifications', 'example3')).toBe(true);
    expect(isExactAccountSwitchHeader('Профиль (INSTAGRAM), profile123', 'profile123')).toBe(true);
    expect(shouldRecordDetectedProfile('profile123', 'profile')).toBe(false);
    expect(shouldRecordDetectedProfile('PROFILE', '@profile')).toBe(true);
  });
  it('extracts non-wexblood handles correctly from diverse label formats', () => {
    expect(extractHandleFromText('Профиль (INSTAGRAM), celestelle40, 12 публикаций')).toBe('celestelle40');
    expect(extractHandleFromText('INSTAGRAM profile, wexblood227, 24 notifications')).toBe('wexblood227');
    expect(extractHandleFromText('INSTAGRAM profile, dollface6381')).toBe('dollface6381');
    expect(extractHandleFromText('softdreamer68. Фото профиля')).toBe('softdreamer68');
    expect(extractHandleFromText('@herangel626')).toBe('herangel626');
    expect(extractHandleFromText('dollface6381')).toBe('dollface6381');
  });
});

describe('ensureActiveProfile with Anti-Shadowban Shield', () => {
  it('skips account and returns 0 when account is quarantined', async () => {
    const mockContext: ScenarioContext = {
      driver: {} as any,
      config: {} as any,
      runId: 'quarantine_test',
      screenshotsDirectory: 'test',
      signal: new AbortController().signal,
      random: () => 0.5,
      log: vi.fn(),
      sessionStateStore: {
        get: vi.fn().mockReturnValue({
          profileId: 'blocked_user',
          quarantined: true,
          quarantineReason: 'Action Block detected',
          quarantineExpiresAt: new Date(Date.now() + 10 * 3600 * 1000).toISOString(),
        }),
      } as any,
    };

    const steps = await ensureActiveProfile(mockContext, 'blocked_user');
    expect(steps).toBe(0);
    expect(mockContext.log).toHaveBeenCalledWith(
      'warn',
      expect.stringContaining('находится в карантине'),
    );
  });

  it('uses fast path and executes Safe Landing when target account is already active', async () => {
    let safeLandingTriggered = false;
    const mockDriver = {
      $: vi.fn().mockImplementation((sel: string) => {
        if (
          sel.includes('XCUIElementTypeAlert') ||
          sel.includes('Повторить') ||
          sel.includes('Retry') ||
          sel.includes('Не сейчас') ||
          sel.includes('Dismiss') ||
          sel.includes('call-to-action-label') ||
          sel.includes('Заблокировано') ||
          sel.includes('Центр уведомлений') ||
          sel.includes('Locked') ||
          sel.includes('Passcode') ||
          sel.includes('SpringBoard') ||
          sel.includes('cover-sheet')
        ) {
          return { isExisting: vi.fn().mockResolvedValue(false), isDisplayed: vi.fn().mockResolvedValue(false) };
        }
        if (sel.includes('user-switch-title-button') || sel.includes('target_user')) {
          return {
            isExisting: vi.fn().mockResolvedValue(true),
            isDisplayed: vi.fn().mockResolvedValue(true),
            getAttribute: vi.fn().mockResolvedValue('Профиль (INSTAGRAM), target_user'),
          };
        }
        return {
          isExisting: vi.fn().mockResolvedValue(true),
          isDisplayed: vi.fn().mockResolvedValue(true),
          click: vi.fn().mockResolvedValue(undefined),
          getAttribute: vi.fn().mockResolvedValue('tab'),
        };
      }),
      $$: vi.fn().mockResolvedValue([]),
      getWindowSize: vi.fn().mockResolvedValue({ width: 414, height: 736 }),
      isLocked: vi.fn().mockResolvedValue(false),
      performActions: vi.fn().mockResolvedValue(undefined),
      releaseActions: vi.fn().mockResolvedValue(undefined),
      executeScript: vi.fn().mockResolvedValue(undefined),
    };

    const mockContext: ScenarioContext = {
      driver: mockDriver as any,
      config: {} as any,
      runId: 'fast_path_test',
      screenshotsDirectory: 'test',
      signal: new AbortController().signal,
      random: () => 0.5,
      log: vi.fn(),
      sessionStateStore: {
        get: vi.fn().mockReturnValue({ profileId: 'target_user', quarantined: false }),
        recordSafeLanding: vi.fn().mockImplementation(async () => {
          safeLandingTriggered = true;
        }),
      } as any,
    };

    const steps = await ensureActiveProfile(mockContext, 'target_user');
    expect(steps).toBe(1);
    expect(mockContext.log).toHaveBeenCalledWith(
      'info',
      expect.stringContaining('Target profile is already active on device: @target_user'),
    );
    expect(safeLandingTriggered).toBe(true);
  });
});

