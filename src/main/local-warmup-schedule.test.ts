import { describe, expect, it } from 'vitest';
import type { SessionState } from '../shared/types.js';
import { emptyDailyCounters } from './session-state.js';
import { activeLocalWarmupBreak, assertLocalWarmupUsbConfigured, createLocalWarmupBreak, isLocalPublicationDue, localWarmupSchedule, localWarmupSliceSeconds, localWarmupStreak } from './local-warmup-schedule.js';
import { isRecoverableAutomationError } from './network-recovery.js';

const now = new Date();
const day = '2026-12-02';
const state = (patch: Partial<SessionState> = {}): SessionState => ({
  profileId: 'wexblood3', date: day, warmupSecondsAccumulated: 1_800, warmupTargetSeconds: 1_800,
  publishDoneToday: true, plannedPublishMinute: 18, lastActionTimestamp: now.toISOString(),
  sessionInterrupted: false, dailyCounters: emptyDailyCounters(), actionHistoryLog: [],
  ...patch,
});

describe('local account warmup', () => {
  it('samples adaptive 15-30m durations from account memory and holds a saved plan through the day', () => {
    const healthy = state({ inspectedTiersHistory: Array(12).fill('english-cs2') });
    const heavyMemory = state({
      accountMemory: {
        totalWarmupSeconds: 1740,
        totalWallClockSeconds: 2100,
        totalVideosPublished: 2,
        totalSessionsCount: 1,
        totalLikes: 14,
        totalFollows: 3,
        totalReposts: 2,
        totalCommentsOpened: 3,
        totalSearches: 2,
        firstSeenAt: '2026-12-01T10:00:00.000Z',
        lastActiveAt: '2026-12-02T08:00:00.000Z',
        lastSession: {
          endedAt: '2026-12-02T08:00:00.000Z',
          mode: 'warmup-publish',
          targetWarmupSeconds: 1740,
          actualWarmupSeconds: 1740,
          wallClockSeconds: 2100,
          likes: 14,
          follows: 3,
          reposts: 2,
          commentsOpened: 3,
          searches: 2,
          videosPublished: 1,
          p1Ratio: 0.8,
          loadScore: 0.92,
        },
        recentSessions: [],
      },
    });
    const lightMemory = state({
      accountMemory: {
        totalWarmupSeconds: 930,
        totalWallClockSeconds: 1020,
        totalVideosPublished: 0,
        totalSessionsCount: 1,
        totalLikes: 2,
        totalFollows: 0,
        totalReposts: 0,
        totalCommentsOpened: 0,
        totalSearches: 0,
        firstSeenAt: '2026-12-01T10:00:00.000Z',
        lastActiveAt: '2026-12-02T08:00:00.000Z',
        lastSession: {
          endedAt: '2026-12-02T08:00:00.000Z',
          mode: 'pure-warmup',
          targetWarmupSeconds: 930,
          actualWarmupSeconds: 930,
          wallClockSeconds: 1020,
          likes: 2,
          follows: 0,
          reposts: 0,
          commentsOpened: 0,
          searches: 0,
          videosPublished: 0,
          p1Ratio: 0.5,
          loadScore: 0.12,
        },
        recentSessions: [],
      },
    });

    const initial = localWarmupSchedule('warmup-publish', day, null, { random: () => 0.5, nowMs: Date.parse('2026-12-02T12:00:00.000Z') });
    expect(initial.warmupTargetSeconds).toBeGreaterThanOrEqual(900);
    expect(initial.warmupTargetSeconds).toBeLessThanOrEqual(1800);
    expect(initial.localWarmupPlan.tier).toBe('insufficient-data');

    const afterHeavy = localWarmupSchedule('warmup-publish', day, heavyMemory, { random: () => 0.5, nowMs: Date.parse('2026-12-02T12:00:00.000Z') });
    const afterLight = localWarmupSchedule('warmup-publish', day, lightMemory, { random: () => 0.5, nowMs: Date.parse('2026-12-02T12:00:00.000Z') });
    expect(afterHeavy.warmupTargetSeconds).toBeGreaterThanOrEqual(900);
    expect(afterHeavy.warmupTargetSeconds).toBeLessThanOrEqual(1230);
    expect(afterLight.warmupTargetSeconds).toBeGreaterThanOrEqual(1380);
    expect(afterLight.warmupTargetSeconds).toBeLessThanOrEqual(1800);
    expect(afterHeavy.warmupTargetSeconds).toBeLessThan(afterLight.warmupTargetSeconds);

    // Holds saved plan on the same day unless forceFreshPlan is set
    expect(localWarmupSchedule('warmup-publish', day, { ...healthy, ...afterHeavy })).toEqual(afterHeavy);
    expect(localWarmupSchedule('pure-warmup', day, healthy, { random: () => 0.5 }).plannedPublishMinute).toBeNull();
  });

  it('triggers at 60 percent of active time while honoring cooldown and a completed publication', () => {
    const near = state({ warmupTargetSeconds: 1_500, warmupSecondsAccumulated: 899, publishDoneToday: false });
    const due = { ...near, warmupSecondsAccumulated: 900 };
    expect(isLocalPublicationDue(near, 'warmup-publish', now.getTime())).toBe(false);
    expect(isLocalPublicationDue(due, 'warmup-publish', now.getTime())).toBe(true);
    expect(isLocalPublicationDue(due, 'pure-warmup', now.getTime())).toBe(false);
    expect(isLocalPublicationDue({ ...due, publishDoneToday: true }, 'warmup-publish', now.getTime())).toBe(false);
    expect(isLocalPublicationDue({ ...due, lastPublishedAt: now.toISOString() }, 'warmup-publish', now.getTime())).toBe(false);
    expect(isLocalPublicationDue({ ...due, localPublishFailuresToday: 1 }, 'warmup-publish', now.getTime())).toBe(true);
    expect(isLocalPublicationDue({ ...due, localPublishFailuresToday: 2 }, 'warmup-publish', now.getTime())).toBe(false);
  });

  it('limits slices to the next phase and restores the current profile’s own feed streak', () => {
    const profile = state({ warmupSecondsAccumulated: 1040, publishDoneToday: false });
    expect(localWarmupSliceSeconds(profile, 1800, true)).toBe(40);
    expect(localWarmupSliceSeconds(profile, 1050, true)).toBe(10);
    expect(localWarmupSliceSeconds(profile, 1043, true)).toBe(8);
    expect(localWarmupSliceSeconds(profile, 1800, false)).toBe(120);
    expect(localWarmupSliceSeconds({ ...profile, warmupSecondsAccumulated: 1780 }, 1800, true)).toBe(20);
    expect(localWarmupStreak(['english-cs2', 'english-general', 'non-target'])).toEqual({ videosSinceLastPriority1: 2, consecutiveP1Streak: 0 });
    expect(localWarmupStreak(['non-target', 'english-cs2', 'english-cs2'])).toEqual({ videosSinceLastPriority1: 0, consecutiveP1Streak: 2 });
  });

  it('gives a recovery profile a longer break while staying within 5–20 minutes', () => {
    const started = now.toISOString();
    const plan = { mode: 'pure-warmup' as const, targetSeconds: 2100 };
    const seconds = (endsAt: string) => (Date.parse(endsAt) - now.getTime()) / 1000;
    expect(seconds(createLocalWarmupBreak(started, () => 0, { ...plan, tier: 'degraded' }).endsAt)).toBe(720);
    expect(seconds(createLocalWarmupBreak(started, () => 0.9999, { ...plan, tier: 'healthy' }).endsAt)).toBe(600);
  });

  it('validates USB configuration upfront and marks post-break dead Appium sessions as recoverable', () => {
    const prevPython = process.env.PYTHON_PATH;
    try {
      delete process.env.PYTHON_PATH;
      expect(() => assertLocalWarmupUsbConfigured('00008030-001C042222A2802E')).toThrow(/настроенный USB iPhone/u);
      process.env.PYTHON_PATH = 'python';
      expect(() => assertLocalWarmupUsbConfigured('')).toThrow(/настроенный USB iPhone/u);
      expect(assertLocalWarmupUsbConfigured('00008030-001C042222A2802E')).toBe('python');
    } finally {
      if (prevPython === undefined) delete process.env.PYTHON_PATH;
      else process.env.PYTHON_PATH = prevPython;
    }
    expect(
      isRecoverableAutomationError(
        new Error('Сессия Appium не отвечает после паузы/переподключения USB — требуется пересоздание драйвера'),
      ),
    ).toBe(true);
  });

  it('uses a saved real-time break deadline when the phone returns early or late', () => {
    const start = now.getTime();
    const short = createLocalWarmupBreak(now.toISOString(), () => 0);
    const long = createLocalWarmupBreak(now.toISOString(), () => 0.99999);
    expect(Date.parse(short.endsAt) - start).toBe(5 * 60_000);
    expect(Date.parse(long.endsAt) - start).toBe(20 * 60_000);
    const states = [state({ localWarmupBreak: short }), state({ profileId: 'wexbloodsoftware', localWarmupBreak: long })];
    expect(activeLocalWarmupBreak(states, start + 4 * 60_000)?.profileId).toBe('wexbloodsoftware');
    expect(activeLocalWarmupBreak(states, start + 20 * 60_000)).toBeUndefined();
  });
});
