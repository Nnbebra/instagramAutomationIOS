import { describe, expect, it, vi } from 'vitest';
import {
  checkFeedFreeze,
  createInitialFreezeState,
  executeUnstickSequence,
} from './reels-freeze-guard.js';
import type { ScenarioContext } from './context.js';
import { normalizeRunConfig } from '../config.js';

describe('reels-freeze-guard', () => {
  it('detects feed freeze on 2 consecutive identical fingerprints', () => {
    const state = createInitialFreezeState();

    expect(checkFeedFreeze(state, 'author_1::caption_1')).toEqual({ isStuck: false, streak: 0 });
    // First repetition: streak 1, not yet declared stuck
    expect(checkFeedFreeze(state, 'author_1::caption_1')).toEqual({ isStuck: false, streak: 1 });
    // Second repetition: streak 2 -> declared stuck!
    expect(checkFeedFreeze(state, 'author_1::caption_1')).toEqual({ isStuck: true, streak: 2 });

    // When a new fingerprint arrives, resets streak to 0
    expect(checkFeedFreeze(state, 'author_2::caption_2')).toEqual({ isStuck: false, streak: 0 });
  });

  it('escalates unstick tiers from center tap to pull down to tab cycle', async () => {
    const state = createInitialFreezeState();
    state.identicalFingerprintCount = 2;

    const mockDriver = {
      getWindowSize: vi.fn().mockResolvedValue({ width: 414, height: 736 }),
      performActions: vi.fn().mockResolvedValue(undefined),
      releaseActions: vi.fn().mockResolvedValue(undefined),
      $: vi.fn(() => ({
        isDisplayed: vi.fn().mockResolvedValue(true),
        click: vi.fn().mockResolvedValue(undefined),
      })),
    };

    const mockContext = {
      driver: mockDriver,
      config: normalizeRunConfig({ activeProfileId: 'test' }),
      signal: new AbortController().signal,
      log: vi.fn(),
    } as unknown as ScenarioContext;

    // Call 1 -> Tier 1 (Center tap)
    await executeUnstickSequence(mockContext, state);
    expect(state.unstickAttempts).toBe(1);
    expect(mockDriver.performActions).toHaveBeenCalledTimes(1); // tapPoint uses performActions

    // Call 2 -> Tier 2 (Pull down)
    await executeUnstickSequence(mockContext, state);
    expect(state.unstickAttempts).toBe(2);
    expect(mockDriver.performActions).toHaveBeenCalledTimes(2);

    // Call 3 -> Tier 3 (Tab Cycle)
    await executeUnstickSequence(mockContext, state);
    expect(state.unstickAttempts).toBe(3);
    expect(state.identicalFingerprintCount).toBe(0); // Reset after full tab reload
  });
});
