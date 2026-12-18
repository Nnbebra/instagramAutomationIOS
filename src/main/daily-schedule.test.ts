import { describe, expect, it } from 'vitest';
import type { SessionState } from '../shared/types.js';
import {
  createDailySchedule,
  getPublishCooldownRemainingMs,
  isPublicationDue,
  isPublishOnCooldown,
  isPublishOnCooldownForMode,
  isWarmupStale,
  localDateKey,
  PUBLISH_COOLDOWN_MS,
} from './daily-schedule.js';

describe('daily schedule', () => {
  it('keeps pure warmup target fixed at 30 minutes per profile', () => {
    expect(createDailySchedule('pure-warmup', () => 0)).toEqual({
      warmupTargetSeconds: 30 * 60,
      plannedPublishMinute: null,
    });
    expect(createDailySchedule('pure-warmup', () => 0.999).warmupTargetSeconds).toBe(30 * 60);
  });

  it('keeps publish mode inside its target and trigger windows', () => {
    expect(createDailySchedule('warmup-publish', () => 0)).toEqual({
      warmupTargetSeconds: 25 * 60,
      plannedPublishMinute: 15,
    });
    expect(createDailySchedule('warmup-publish', () => 0.999)).toEqual({
      warmupTargetSeconds: 35 * 60,
      plannedPublishMinute: 22,
    });
  });

  it('triggers publication after the planned minute is reached', () => {
    const state: SessionState = {
      profileId: 'qa-one', date: '2026-08-12', warmupSecondsAccumulated: 20 * 60,
      warmupTargetSeconds: 30 * 60, publishDoneToday: false, plannedPublishMinute: 18,
      lastActionTimestamp: '2026-08-12T10:00:00.000Z', sessionInterrupted: false,
      dailyCounters: {
        likesCount: 0, repostsCount: 0, commentsOpenedCount: 0,
        searchesDoneCount: 0, videosPublishedCount: 0,
      },
      actionHistoryLog: [],
    };
    expect(isPublicationDue(state, 'warmup-publish')).toBe(true);
    expect(isPublicationDue({ ...state, publishDoneToday: true }, 'warmup-publish')).toBe(false);
    expect(isPublicationDue(state, 'pure-warmup')).toBe(false);
  });

  it('triggers publication when 100% warmup target is achieved even if planned minute was higher', () => {
    const state: SessionState = {
      profileId: 'qa-one', date: '2026-08-12', warmupSecondsAccumulated: 30 * 60,
      warmupTargetSeconds: 30 * 60, publishDoneToday: false, plannedPublishMinute: 35,
      lastActionTimestamp: '2026-08-12T10:00:00.000Z', sessionInterrupted: false,
      dailyCounters: {
        likesCount: 0, repostsCount: 0, commentsOpenedCount: 0,
        searchesDoneCount: 0, videosPublishedCount: 0,
      },
      actionHistoryLog: [],
    };
    expect(isPublicationDue(state, 'warmup-publish')).toBe(true);
  });

  it('enforces the 14-hour cooldown before permitting another publication on the same account', () => {
    // 2026-09-28: cooldown updated to 14h (operator directive: persistent per-account cooldown).
    const baseTime = Date.parse('2026-08-15T12:00:00.000Z');
    const state: SessionState = {
      profileId: 'qa-one', date: '2026-08-15', warmupSecondsAccumulated: 30 * 60,
      warmupTargetSeconds: 30 * 60, publishDoneToday: false, plannedPublishMinute: 20,
      lastActionTimestamp: '2026-08-15T12:00:00.000Z', sessionInterrupted: false,
      lastPublishedAt: '2026-08-15T09:00:00.000Z', // only 3 hours ago
      dailyCounters: {
        likesCount: 0, repostsCount: 0, commentsOpenedCount: 0,
        searchesDoneCount: 0, videosPublishedCount: 1,
      },
      actionHistoryLog: [],
    };
    // 3 hours elapsed -> cooldown is active (14h window, 11h remaining)
    expect(isPublishOnCooldown(state, baseTime)).toBe(true);
    expect(getPublishCooldownRemainingMs(state, baseTime)).toBe(11 * 3600 * 1000);
    expect(isPublicationDue(state, 'warmup-publish', baseTime)).toBe(false);

    // 14 hours 1 minute elapsed -> publication due
    const fourteenHoursLater = baseTime + PUBLISH_COOLDOWN_MS + 60000;
    expect(isPublishOnCooldown(state, fourteenHoursLater)).toBe(false);
    expect(getPublishCooldownRemainingMs(state, fourteenHoursLater)).toBe(0);
    expect(isPublicationDue(state, 'warmup-publish', fourteenHoursLater)).toBe(true);
  });

  it('invalidates warmup progress older than 10 hours (PC clock staleness)', () => {
    const now = Date.parse('2026-08-15T18:00:00.000Z');
    const todayKey = localDateKey(new Date(now));
    // Progress from TODAY, 1h ago -> fresh.
    const fresh: Parameters<typeof isWarmupStale>[0] = {
      date: todayKey,
      lastActionTimestamp: new Date(now - 3600_000).toISOString(),
      warmupSecondsAccumulated: 1200,
    };
    expect(isWarmupStale(fresh, now)).toBe(false);
    // Progress from TODAY but 11h ago -> stale.
    const aged: Parameters<typeof isWarmupStale>[0] = {
      date: todayKey,
      lastActionTimestamp: new Date(now - 11 * 3600_000).toISOString(),
      warmupSecondsAccumulated: 1200,
    };
    expect(isWarmupStale(aged, now)).toBe(true);
    // Progress from YESTERDAY's date key -> always stale.
    const yesterday: Parameters<typeof isWarmupStale>[0] = {
      date: '2026-08-14',
      lastActionTimestamp: new Date(now - 3600_000).toISOString(),
      warmupSecondsAccumulated: 1200,
    };
    expect(isWarmupStale(yesterday, now)).toBe(true);
    // Zero progress has nothing to invalidate.
    expect(isWarmupStale({ date: '2026-08-14', warmupSecondsAccumulated: 0 }, now)).toBe(false);
  });

  it('does not reset warmup when an old lastWarmupFinishedAt is paired with a fresh visit (Sisyphus regression)', () => {
    const now = Date.parse('2026-08-15T18:00:00.000Z');
    const todayKey = localDateKey(new Date(now));
    const state: Parameters<typeof isWarmupStale>[0] = {
      date: todayKey,
      lastWarmupFinishedAt: new Date(now - 11 * 3600_000).toISOString(),
      lastVisitFinishedAt: new Date(now - 30 * 60_000).toISOString(),
      lastActionTimestamp: new Date(now - 11 * 3600_000).toISOString(),
      warmupSecondsAccumulated: 900,
    };
    expect(isWarmupStale(state, now)).toBe(false);
    // All timestamps old -> stale.
    expect(isWarmupStale({ ...state, lastVisitFinishedAt: new Date(now - 12 * 3600_000).toISOString() }, now)).toBe(true);
  });

  it('uses a stable local YYYY-MM-DD key', () => {
    expect(localDateKey(new Date(2026, 7, 12, 23, 59))).toBe('2026-08-12');
  });
});
