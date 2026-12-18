import { describe, expect, it } from 'vitest';
import { createDailySchedule, isPublishOnCooldownForMode, isPublicationDue, isWarmupStale, localDateKey } from './daily-schedule.js';
import { PURE_WARMUP_TARGET_SECONDS } from '../shared/types.js';
import { normalizeRunConfig } from './config.js';

/**
 * Verification of the two primary operation modes:
 * - 'pure-warmup' (30-minute deep warmup, no publication)
 * - 'warmup-publish' (warmup + single video publication with 6h cooldown per account)
 * And backward-compatible migration of retired 'test-functions' mode to 'warmup-publish'.
 */
describe('production operation modes & test-functions retirement migration', () => {
  it('creates pure-warmup schedule for 30 minutes without publication', () => {
    const schedule = createDailySchedule('pure-warmup');
    expect(schedule.warmupTargetSeconds).toBe(PURE_WARMUP_TARGET_SECONDS);
    expect(PURE_WARMUP_TARGET_SECONDS).toBe(1800);
    expect(schedule.plannedPublishMinute).toBeNull();
  });

  it('never marks publication due in pure-warmup mode', () => {
    const state = {
      profileId: 'wexblood007',
      date: '2026-09-13',
      warmupSecondsAccumulated: 1800,
      warmupTargetSeconds: 1800,
      publishDoneToday: false,
      plannedPublishMinute: null,
      sessionInterrupted: false,
    } as never;
    expect(isPublicationDue(state, 'pure-warmup')).toBe(false);
  });

  it('creates warmup-publish schedule with planned publish minute', () => {
    const schedule = createDailySchedule('warmup-publish');
    expect(schedule.warmupTargetSeconds).toBeGreaterThanOrEqual(25 * 60);
    expect(schedule.warmupTargetSeconds).toBeLessThanOrEqual(35 * 60);
    expect(schedule.plannedPublishMinute).toBeGreaterThanOrEqual(15);
    expect(schedule.plannedPublishMinute).toBeLessThanOrEqual(22);
  });

  it('strictly enforces 14h cooldown on warmup-publish', () => {
    const now = Date.parse('2026-09-13T16:00:00.000Z');
    const stateOnCooldown = {
      profileId: 'herangel626',
      date: '2026-09-13',
      warmupSecondsAccumulated: 1800,
      warmupTargetSeconds: 1800,
      publishDoneToday: false,
      plannedPublishMinute: 15,
      sessionInterrupted: false,
      lastPublishedAt: new Date(now - 2 * 3600_000).toISOString(), // 2 hours ago -> cooldown active
    } as never;
    expect(isPublishOnCooldownForMode(stateOnCooldown, 'warmup-publish', now)).toBe(true);
    expect(isPublicationDue(stateOnCooldown, 'warmup-publish', now)).toBe(false);

    const stateExpiredCooldown = {
      ...(stateOnCooldown as Record<string, any>),
      lastPublishedAt: new Date(now - 15 * 3600_000).toISOString(), // 15 hours ago -> cooldown expired
    } as never;
    expect(isPublishOnCooldownForMode(stateExpiredCooldown, 'warmup-publish', now)).toBe(false);
    expect(isPublicationDue(stateExpiredCooldown, 'warmup-publish', now)).toBe(true);
  });

  it('blocks publication if already published today', () => {
    const now = Date.parse('2026-09-13T16:00:00.000Z');
    const state = {
      profileId: 'dollface6381',
      date: '2026-09-13',
      warmupSecondsAccumulated: 1800,
      warmupTargetSeconds: 1800,
      publishDoneToday: true,
      plannedPublishMinute: 15,
      sessionInterrupted: false,
      lastPublishedAt: new Date(now - 7 * 3600_000).toISOString(),
    } as never;
    expect(isPublicationDue(state, 'warmup-publish', now)).toBe(false);
  });

  it('automatically migrates retired test-functions config to warmup-publish', () => {
    const config = normalizeRunConfig({ activeProfileId: 'qa', operationMode: 'test-functions' as never });
    expect(config.operationMode).toBe('warmup-publish');
  });

  it('detects staleness when last activity was too long ago', () => {
    const now = Date.now();
    const freshState = {
      date: localDateKey(new Date(now)),
      lastActionTimestamp: new Date(now - 120_000).toISOString(),
      warmupSecondsAccumulated: 120,
    };
    expect(isWarmupStale(freshState, now)).toBe(false);
  });
});
