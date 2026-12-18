import { describe, expect, it } from 'vitest';
import type { SessionState } from '../shared/types.js';
import {
  bootstrapAccountMemory,
  compactAppliedEventIds,
  compactSessionStateMemory,
  computeEffectivePreviousLoadScore,
  computeSessionLoadScore,
  MAX_ACTION_HISTORY_ENTRIES,
  MAX_APPLIED_EVENT_IDS,
  MAX_RECENT_MEMORY_SESSIONS,
  recordAccountSessionInMemory,
} from './account-memory.js';
import { emptyDailyCounters } from './session-state.js';

function makeState(patch: Partial<SessionState> = {}): SessionState {
  return {
    profileId: 'wexblood67',
    date: '2026-12-13',
    warmupSecondsAccumulated: 0,
    warmupTargetSeconds: 1200,
    publishDoneToday: false,
    plannedPublishMinute: 12,
    lastActionTimestamp: '2026-12-13T10:00:00.000Z',
    sessionInterrupted: false,
    dailyCounters: emptyDailyCounters(),
    actionHistoryLog: [],
    ...patch,
  };
}

describe('AccountMemory & Smart Compaction', () => {
  it('accumulates lifetime warmup, wall-clock, published count, and bounds recentSessions to 12', () => {
    let state = makeState();
    let memory = bootstrapAccountMemory(state, '2026-12-01T10:00:00.000Z');

    for (let i = 1; i <= 16; i += 1) {
      memory = recordAccountSessionInMemory(memory, state, {
        endedAt: `2026-12-${String(i).padStart(2, '0')}T12:00:00.000Z`,
        deviceModel: i % 2 === 0 ? 'iphone-11-pro-max' : 'iphone-7-plus',
        mode: 'warmup-publish',
        targetWarmupSeconds: 1200,
        actualWarmupSeconds: 1000,
        wallClockSeconds: 1350,
        likes: 6,
        follows: 2,
        reposts: 1,
        commentsOpened: 2,
        searches: 1,
        videosPublished: i % 2 === 0 ? 1 : 0,
        p1Ratio: 0.7,
      });
      state = { ...state, accountMemory: memory };
    }

    expect(memory.totalSessionsCount).toBe(16);
    expect(memory.totalWarmupSeconds).toBe(16_000);
    expect(memory.totalWallClockSeconds).toBe(21_600);
    expect(memory.totalVideosPublished).toBe(8);
    expect(memory.totalLikes).toBe(96);
    expect(memory.totalFollows).toBe(32);
    expect(memory.recentSessions).toHaveLength(MAX_RECENT_MEMORY_SESSIONS);
    expect(memory.lastSession?.endedAt).toBe('2026-12-16T12:00:00.000Z');
  });

  it('scores heavy sessions high and light sessions low, with cooldown decay after >24h rest', () => {
    const heavy = computeSessionLoadScore({
      actualWarmupSeconds: 1750,
      likes: 15,
      follows: 4,
      reposts: 2,
      commentsOpened: 3,
      searches: 2,
      videosPublished: 1,
    });
    const light = computeSessionLoadScore({
      actualWarmupSeconds: 920,
      likes: 2,
      follows: 0,
      reposts: 0,
      commentsOpened: 0,
      searches: 0,
      videosPublished: 0,
    });
    expect(heavy).toBeGreaterThanOrEqual(0.75);
    expect(light).toBeLessThanOrEqual(0.2);

    const memory = recordAccountSessionInMemory(undefined, makeState(), {
      endedAt: '2026-12-10T10:00:00.000Z',
      mode: 'warmup-publish',
      targetWarmupSeconds: 1750,
      actualWarmupSeconds: 1750,
      wallClockSeconds: 2000,
      likes: 15,
      follows: 4,
      reposts: 2,
      commentsOpened: 3,
      searches: 2,
      videosPublished: 1,
    });
    const immediate = computeEffectivePreviousLoadScore(memory, Date.parse('2026-12-10T14:00:00.000Z'))!;
    const afterThreeDays = computeEffectivePreviousLoadScore(memory, Date.parse('2026-12-13T14:00:00.000Z'))!;
    expect(immediate).toBeGreaterThan(0.75);
    expect(afterThreeDays).toBeLessThan(immediate);
    expect(afterThreeDays).toBeGreaterThan(0.45);
  });

  it('prunes stale raw action logs and bounds appliedPublicationEventIds without losing lifetime totals', () => {
    const bloatedActions = Array.from({ length: 200 }, (_, idx) => ({
      timestamp: `2026-12-13T10:${String(idx % 60).padStart(2, '0')}:00.000Z`,
      action: 'LIKE' as const,
      targetId: `reel-${idx}`,
    }));
    const bloatedState = makeState({
      date: '2026-12-13',
      actionHistoryLog: bloatedActions,
      inspectedTiersHistory: Array(80).fill('english-cs2'),
      totalLifetimeWarmupSeconds: 14_400,
    });

    const compactedSameDay = compactSessionStateMemory(bloatedState, '2026-12-13');
    expect(compactedSameDay.actionHistoryLog).toHaveLength(MAX_ACTION_HISTORY_ENTRIES);
    expect(compactedSameDay.inspectedTiersHistory).toHaveLength(30);
    expect(compactedSameDay.accountMemory?.totalWarmupSeconds).toBe(14_400);

    const compactedNextDay = compactSessionStateMemory(bloatedState, '2026-12-15', '2026-12-15T12:00:00.000Z');
    expect(compactedNextDay.actionHistoryLog).toHaveLength(0);
    expect(compactedNextDay.accountMemory?.totalWarmupSeconds).toBe(14_400);

    const ids = Array.from({ length: 300 }, (_, idx) => `evt-${idx}`);
    const boundedIds = compactAppliedEventIds(ids);
    expect(boundedIds).toHaveLength(MAX_APPLIED_EVENT_IDS);
    expect(boundedIds[0]).toBe('evt-150');
    expect(boundedIds.at(-1)).toBe('evt-299');
  });
});
