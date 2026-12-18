import { describe, expect, it, vi } from 'vitest';
import { WarmupDirector, createInitialDirectorState } from './warmup-director.js';
import { EpisodePlanner } from './episode-planner.js';
import type { ScenarioContext } from '../scenarios/context.js';
import { deriveAccountPersona, deriveDailyMood } from './persona.js';
import { normalizeRunConfig } from '../config.js';

function makeMockDriver() {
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
    getPageSource: vi.fn().mockResolvedValue('<?xml version="1.0"?><XCUIElementTypeCell name="sundial-viewer-video-cell"><XCUIElementTypeStaticText name="CS2 ace clutch highlights s1mple"/></XCUIElementTypeCell>'),
    performActions: vi.fn().mockResolvedValue(undefined),
    releaseActions: vi.fn().mockResolvedValue(undefined),
    getWindowSize: vi.fn().mockResolvedValue({ width: 414, height: 736 }),
    executeScript: vi.fn().mockResolvedValue(undefined),
  };
}

function makeMockContext(driver: any): ScenarioContext {
  return {
    driver,
    config: normalizeRunConfig({ activeProfileId: 'test-user-warmup' }),
    runId: 'director-test',
    signal: new AbortController().signal,
    random: () => 0.5,
    log: vi.fn(),
    setCurrentAction: vi.fn(),
  } as any;
}

describe('WarmupDirector', () => {
  it('initializes state with feed health estimator', () => {
    const state = createInitialDirectorState('test-acc', 1800);
    expect(state.profileId).toBe('test-acc');
    expect(state.targetWarmupSec).toBe(1800);
    expect(state.episodeHistory).toEqual([]);
    expect((state as any).feedHealthEstimator).toBeDefined();
  });

  describe('EpisodePlanner', () => {
    it('selects launch ritual episode as first episode', () => {
      const planner = new EpisodePlanner();
      const state = createInitialDirectorState('test-acc', 1800);
      const persona = deriveAccountPersona('test-acc');
      const mood = deriveDailyMood('test-acc', '2026-10-16');
      const ctx = {
        scenarioContext: makeMockContext(makeMockDriver()),
        persona,
        mood,
        directorState: state,
        rng: () => 0.1, // Should hit home-feed (< 0.45)
        sliceDeadlineMs: Date.now() + 60_000,
      };

      const ep = planner.selectNextEpisode(ctx);
      expect(ep.kind).toBe('home-feed');
    });

    it('enforces anti-repetition rule by changing episode kind', () => {
      const planner = new EpisodePlanner();
      const state = createInitialDirectorState('test-acc', 1800);
      state.episodeHistory.push({ kind: 'home-feed', durationSec: 40, videosCount: 3 });

      const persona = deriveAccountPersona('test-acc');
      const mood = deriveDailyMood('test-acc', '2026-10-16');
      const ctx = {
        scenarioContext: makeMockContext(makeMockDriver()),
        persona,
        mood,
        directorState: state,
        rng: () => 0.5,
        sliceDeadlineMs: Date.now() + 60_000,
      };

      const ep = planner.selectNextEpisode(ctx);
      expect(ep.kind).not.toBe('home-feed');
    });
  });

  it('runs a slice and credits progress', async () => {
    const driver = makeMockDriver();
    const ctx = makeMockContext(driver);
    const state = createInitialDirectorState('test-acc', 1800);
    const director = new WarmupDirector();

    let progressCalls = 0;
    ctx.onWarmupCycleProgress = vi.fn().mockImplementation(async () => {
      progressCalls++;
      return true; // Complete immediately on first progress callback
    });

    // Run short 5-second slice
    const steps = await director.runSlice(ctx, state, 5);
    expect(state.episodeHistory.length).toBeGreaterThan(0);
    expect(progressCalls).toBeGreaterThan(0);
  }, 15_000);

  it('re-throws recoverable/transport error instead of swallowing it', async () => {
    const driver = makeMockDriver();
    driver.performActions.mockRejectedValue(new Error('WebDriverError: Session does not exist when running "actions" with method "POST"'));
    const ctx = makeMockContext(driver);
    const state = createInitialDirectorState('test-acc', 1800);
    const director = new WarmupDirector();

    await expect(director.runSlice(ctx, state, 120)).rejects.toThrow(/Session does not exist/);
  });
});
