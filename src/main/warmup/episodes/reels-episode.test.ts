import { describe, expect, it, vi } from 'vitest';
import { ReelsEpisode } from './reels-episode.js';
import { ProfileSurfEpisode } from './profile-surf-episode.js';
import type { EpisodeContext } from '../episode-types.js';
import { deriveAccountPersona, deriveDailyMood } from '../persona.js';
import { normalizeRunConfig } from '../../config.js';
import { instagramSelectors } from '../../scenarios/instagram-selectors.js';

function makeMockContext(driver: any, deadlineMs = Date.now() + 60_000): EpisodeContext {
  const persona = deriveAccountPersona('test-profile-1');
  const mood = deriveDailyMood('test-profile-1', '2026-10-16');
  return {
    scenarioContext: {
      driver,
      config: normalizeRunConfig({ activeProfileId: 'test-profile-1' }),
      runId: 'reels-test',
      signal: new AbortController().signal,
      random: () => 0.5,
      log: vi.fn(),
      setCurrentAction: vi.fn(),
    } as any,
    persona,
    mood,
    directorState: {
      profileId: 'test-profile-1',
      dateKey: '2026-10-16',
      startedAt: Date.now(),
      accumulatedWarmupSec: 0,
      targetWarmupSec: 1800,
      episodeHistory: [],
      currentSurface: 'reels',
      videosSinceLastPriority1: 0,
      consecutiveP1Streak: 0,
      nicheSearchBlocked: false,
      profilesInspectedCount: 0,
      storiesWatchedCount: 0,
      organicCrossPromoDone: false,
      failureBudgets: {},
      actionFatigueCounter: 0,
    },
    rng: () => 0.5,
    sliceDeadlineMs: deadlineMs,
  };
}

function makeDriver() {
  let reelIndex = 1;
  return {
    $: vi.fn().mockReturnValue({
      isDisplayed: vi.fn().mockResolvedValue(true),
      isExisting: vi.fn().mockResolvedValue(true),
      isEnabled: vi.fn().mockResolvedValue(true),
      getAttribute: vi.fn().mockResolvedValue(null),
      click: vi.fn().mockResolvedValue(undefined),
      getLocation: vi.fn().mockResolvedValue({ x: 100, y: 200 }),
      getSize: vi.fn().mockResolvedValue({ width: 50, height: 50 }),
    }),
    getPageSource: vi.fn().mockImplementation(async () =>
      `<?xml version="1.0"?><XCUIElementTypeCell name="sundial-viewer-video-cell" visible="true" y="0"><XCUIElementTypeStaticText name="CS2 ace clutch highlights s1mple #${reelIndex}"/></XCUIElementTypeCell>`),
    performActions: vi.fn().mockImplementation(async () => {
      reelIndex += 1;
    }),
    releaseActions: vi.fn().mockResolvedValue(undefined),
    getWindowSize: vi.fn().mockResolvedValue({ width: 414, height: 736 }),
    executeScript: vi.fn().mockResolvedValue(undefined),
  };
}

describe('ReelsEpisode', () => {
  it('executes requested number of reels and classifies niche', async () => {
    const driver = makeDriver();
    const episode = new ReelsEpisode({ targetReels: 2 });
    const ctx = makeMockContext(driver);

    const result = await episode.execute(ctx);
    expect(result.kind).toBe('reels');
    expect(result.videosWatchedCount).toBe(2);
    expect(result.newSurface).toBe('reels');
    expect(ctx.directorState.consecutiveP1Streak).toBeGreaterThan(0);
  });

  it('stops if sliceDeadlineMs is reached', async () => {
    const driver = makeDriver();
    const episode = new ReelsEpisode({ targetReels: 10 });
    // Set deadline already expired
    const ctx = makeMockContext(driver, Date.now() - 1000);

    const result = await episode.execute(ctx);
    expect(result.videosWatchedCount).toBe(0);
  });
});

describe('ProfileSurfEpisode', () => {
  it('skips cleanly without tapping unrelated cells when no creator profile is reachable', async () => {
    const driver = {
      $: vi.fn().mockReturnValue({
        isDisplayed: vi.fn().mockResolvedValue(false),
        isExisting: vi.fn().mockResolvedValue(false),
        isEnabled: vi.fn().mockResolvedValue(false),
        getAttribute: vi.fn().mockResolvedValue(null),
        click: vi.fn().mockResolvedValue(undefined),
      }),
      getPageSource: vi.fn().mockResolvedValue('<?xml version="1.0"?><XCUIElementTypeCell name="sundial-viewer-video-cell"/>'),
      performActions: vi.fn().mockResolvedValue(undefined),
      releaseActions: vi.fn().mockResolvedValue(undefined),
      getWindowSize: vi.fn().mockResolvedValue({ width: 414, height: 896 }),
      executeScript: vi.fn().mockResolvedValue(undefined),
    };
    const episode = new ProfileSurfEpisode();
    const ctx = makeMockContext(driver);

    const result = await episode.execute(ctx);
    expect(result.isFailure).toBe(true);
    expect(result.failureReason).toBe('no_creator_profile_available');
    expect(result.newSurface).toBe('reels');
    expect(driver.performActions).not.toHaveBeenCalled();
  });
});
