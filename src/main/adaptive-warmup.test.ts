import { describe, expect, it } from 'vitest';
import {
  calculateAccountKpd,
  getAdaptiveWarmupPlan,
  checkPublicationReadiness,
} from './adaptive-warmup.js';
import type { SessionState } from '../shared/types.js';

function createMockState(patch: Partial<SessionState> = {}): SessionState {
  return {
    profileId: 'test_account',
    date: '2026-09-21',
    warmupSecondsAccumulated: 1200,
    warmupTargetSeconds: 1800,
    publishDoneToday: false,
    plannedPublishMinute: 15,
    lastActionTimestamp: new Date().toISOString(),
    sessionInterrupted: false,
    dailyCounters: {
      likesCount: 10,
      repostsCount: 2,
      commentsOpenedCount: 4,
      searchesDoneCount: 1,
      videosPublishedCount: 0,
    },
    actionHistoryLog: [],
    ...patch,
  };
}

describe('Adaptive Warmup & КПД Analyzer', () => {
  it('calculates healthy КПД for accounts with high CS2 niche affinity', () => {
    const state = createMockState({
      inspectedTiersHistory: [
        'english-cs2', 'english-cs2', 'english-general', 'english-cs2',
        'english-cs2', 'non-target', 'english-cs2', 'english-cs2',
      ],
      publishDoneToday: true,
      warmupSecondsAccumulated: 1800,
    });

    const kpd = calculateAccountKpd(state);
    expect(kpd.tier).toBe('healthy');
    expect(kpd.score).toBeGreaterThanOrEqual(80);
    expect(kpd.recoveryModeActive).toBe(false);
    expect(kpd.p1Ratio).toBeGreaterThanOrEqual(0.5);

    const plan = getAdaptiveWarmupPlan(kpd);
    expect(plan.dwellMultiplierP1).toBe(1.0);
    expect(plan.searchTriggerAfterNonPriority1).toBe(10);
    expect(plan.recoveryMode).toBe(false);
  });

  it('calculates degraded КПД and activates recovery mode when feed has low CS2 affinity or interruptions', () => {
    const state = createMockState({
      inspectedTiersHistory: [
        'non-target', 'non-target', 'non-target', 'non-target',
        'non-target', 'non-target', 'english-general', 'non-target',
        'non-target', 'non-target',
      ],
      sessionInterrupted: true,
      warmupSecondsAccumulated: 100,
    });

    const kpd = calculateAccountKpd(state);
    expect(kpd.score).toBeLessThan(55);
    expect(kpd.tier).toBe('degraded');
    expect(kpd.recoveryModeActive).toBe(true);

    const plan = getAdaptiveWarmupPlan(kpd);
    expect(plan.recoveryMode).toBe(true);
    expect(plan.dwellMultiplierP1).toBe(1.5);
    expect(plan.searchTriggerAfterNonPriority1).toBe(3); // aggressive search trigger
    expect(plan.requireStoriesWarmup).toBe(true);
    expect(plan.requireCreatorProfileInspect).toBe(true);
    expect(plan.boostSaveBookmarks).toBe(true);
  });

  it('enforces publication readiness safeguards when in recovery mode', () => {
    const degradedKpd = calculateAccountKpd(
      createMockState({
        inspectedTiersHistory: new Array(15).fill('non-target'),
        sessionInterrupted: true,
      }),
    );
    const plan = getAdaptiveWarmupPlan(degradedKpd);

    // Case 1: low warmup and no P1 streak -> publish blocked
    const check1 = checkPublicationReadiness(plan, 200, 0);
    expect(check1.allowed).toBe(false);

    // Case 2: recovered niche signal (2 consecutive P1 hits) -> publish unlocked!
    const check2 = checkPublicationReadiness(plan, 300, 2);
    expect(check2.allowed).toBe(true);

    // Case 3: completed minimum recovery warmup (600s) -> publish unlocked!
    const check3 = checkPublicationReadiness(plan, 650, 0);
    expect(check3.allowed).toBe(true);
  });

  it('handles null state safely with reasonable baseline', () => {
    const kpd = calculateAccountKpd(null);
    expect(kpd.score).toBe(50);
    expect(kpd.tier).toBe('moderate');
  });

  it('rewards full warmup in pure-warmup mode without penalizing missing publish', () => {
    const state = createMockState({
      warmupSecondsAccumulated: 1800,
      warmupTargetSeconds: 1800,
      publishDoneToday: false,
      sessionInterrupted: false,
      inspectedTiersHistory: ['english-cs2', 'english-cs2', 'english-cs2', 'english-cs2'],
    });

    const kpd = calculateAccountKpd(state, { operationMode: 'pure-warmup' });
    expect(kpd.publishDisciplineScore).toBe(100);
    expect(kpd.score).toBeGreaterThanOrEqual(80);
  });

  it('does not penalize in-progress multi-visit warmup when isMidSession is true', () => {
    const state = createMockState({
      warmupSecondsAccumulated: 900,
      warmupTargetSeconds: 1800,
      publishDoneToday: false,
      sessionInterrupted: true,
      inspectedTiersHistory: ['english-cs2', 'english-cs2'],
    });

    const kpd = calculateAccountKpd(state, {
      operationMode: 'pure-warmup',
      isMidSession: true,
    });
    // In mid-session pure-warmup, 900/1800s gives 80 + 0.5*20 = 90
    expect(kpd.publishDisciplineScore).toBe(90);
  });
});
