import { describe, expect, it, vi } from 'vitest';
import { executeHumanEngagementForTier } from './endurance-interactions.js';
import type { ScenarioContext } from './context.js';
import { normalizeRunConfig } from '../config.js';

function createMockDriver() {
  const elementMock = {
    isExisting: vi.fn().mockResolvedValue(true),
    isDisplayed: vi.fn().mockResolvedValue(true),
    isEnabled: vi.fn().mockResolvedValue(true),
    waitForDisplayed: vi.fn().mockResolvedValue(true),
    click: vi.fn().mockResolvedValue(undefined),
  };

  return {
    $: vi.fn().mockResolvedValue(elementMock),
    getWindowSize: vi.fn().mockResolvedValue({ width: 375, height: 667 }),
    performActions: vi.fn().mockResolvedValue(undefined),
    releaseActions: vi.fn().mockResolvedValue(undefined),
    elementMock,
  };
}

function createTestContext(randomValue: number): ScenarioContext & { driverMock: ReturnType<typeof createMockDriver> } {
  const driverMock = createMockDriver();
  const context: ScenarioContext & { driverMock: ReturnType<typeof createMockDriver> } = {
    driver: driverMock as unknown as ScenarioContext['driver'],
    config: normalizeRunConfig({ activeProfileId: 'test-user', enableLiveInteractions: true }),
    runId: 'human-engagement-test',
    screenshotsDirectory: 'test-results',
    profileId: 'test-user',
    signal: new AbortController().signal,
    log: vi.fn(),
    random: () => randomValue,
    driverMock,
    validationEventState: {
      likesCount: 0,
      commentsCount: 0,
      repostsCount: 0,
      likesDone: false,
      commentsDone: false,
      repostsDone: false,
      searchDone: false,
      adSkipped: false,
    },
  };
  return context;
}

describe('Human Engagement Probability System', () => {
  it('does not dispatch physical actions when runtime policy is validate-only', async () => {
    const context = createTestContext(0.1);
    context.enduranceConfig = {
      searchQueries: ['CS2'], searchProbability: 0.1, likeProbability: 0.1,
      repostProbability: 0.02, commentModalProbability: 0.05,
      viewDurationRangeSec: [4, 40], interactionMode: 'validate-only',
    };
    expect(await executeHumanEngagementForTier(context, 'english-cs2', false)).toBe(0);
    expect(context.driverMock.elementMock.click).not.toHaveBeenCalled();
  });

  it('does not dispatch likes, comments, reposts, or follows when enableLiveInteractions is false', async () => {
    const context = createTestContext(0.01);
    context.config = normalizeRunConfig({ activeProfileId: 'test-user', enableLiveInteractions: false });

    expect(await executeHumanEngagementForTier(context, 'english-general', false)).toBe(0);
    expect(await executeHumanEngagementForTier(context, 'english-cs2', false)).toBe(0);
    expect(context.driverMock.elementMock.click).not.toHaveBeenCalled();
    expect(context.driverMock.performActions).not.toHaveBeenCalled();
    expect(context.validationEventState?.likesCount).toBe(0);
    expect(context.validationEventState?.commentsCount).toBe(0);
    expect(context.validationEventState?.repostsCount).toBe(0);
    expect(context.validationEventState?.followsCount ?? 0).toBe(0);
  });

  it('executes Priority #1 English CS2 engagement (Like, Comments, Repost, Follow) when random threshold is met', async () => {
    // Threshold 0.1 < 0.80 (Like), 0.1 < 0.45 (Comments), 0.1 < 0.35 (Repost), 0.1 < 0.35 (Follow)
    const context = createTestContext(0.1);
    const steps = await executeHumanEngagementForTier(context, 'english-cs2', false);

    expect(steps).toBeGreaterThan(0);
    expect(context.validationEventState?.likesCount).toBe(1);
    expect(context.validationEventState?.repostsCount).toBe(1);
    expect(context.validationEventState?.sharesCount).toBe(1);
    expect(context.driverMock.performActions).toHaveBeenCalled();
  }, 15_000);

  it('skips engagement actions for non-target content when random threshold exceeds 0.05', async () => {
    const context = createTestContext(0.5);
    const steps = await executeHumanEngagementForTier(context, 'non-target', false);

    expect(steps).toBe(0);
    expect(context.validationEventState?.likesCount).toBe(0);
    expect(context.validationEventState?.commentsCount).toBe(0);
    expect(context.validationEventState?.repostsCount).toBe(0);
  });

  it('executes Priority #2 General English engagement according to moderate probabilities', async () => {
    // 0.40 < 0.60 (Like), 0.40 > 0.20 (No comments), 0.40 > 0.15 (No repost)
    const context = createTestContext(0.4);
    const steps = await executeHumanEngagementForTier(context, 'english-general', false);

    expect(steps).toBeGreaterThanOrEqual(1);
    expect(context.validationEventState?.likesCount).toBe(1);
    expect(context.validationEventState?.commentsCount).toBe(0);
  });

  it('executes ultra-high engagement in Search Probe mode (95% Like, 40% Repost, 45% Follow)', async () => {
    const context = createTestContext(0.2);
    const steps = await executeHumanEngagementForTier(context, 'english-cs2', true);

    expect(steps).toBeGreaterThan(0);
    expect(context.validationEventState?.likesCount).toBe(1);
    expect(context.validationEventState?.repostsCount).toBe(1);
  }, 15_000);

  it('falls back to double-tap center like gesture when like button element is not found', async () => {
    const context = createTestContext(0.1);
    // Simulate like button missing
    context.driverMock.$.mockResolvedValue({
      isExisting: vi.fn().mockResolvedValue(false),
      isDisplayed: vi.fn().mockResolvedValue(false),
      isEnabled: vi.fn().mockResolvedValue(false),
      waitForDisplayed: vi.fn().mockResolvedValue(false),
      click: vi.fn().mockResolvedValue(undefined),
    });

    const steps = await executeHumanEngagementForTier(context, 'english-cs2', false);
    expect(steps).toBeGreaterThan(0);
    expect(context.validationEventState?.likesCount).toBe(1);
    expect(context.driverMock.performActions).toHaveBeenCalled();
  }, 15_000);

  it('triggers Save bookmark and Creator Profile Inspection on Priority #1 content', async () => {
    const context = createTestContext(0.1);
    const steps = await executeHumanEngagementForTier(context, 'english-cs2', false);

    expect(steps).toBeGreaterThanOrEqual(2);
    expect(context.profilesInspectedCount).toBe(1);
  }, 15_000);
});
