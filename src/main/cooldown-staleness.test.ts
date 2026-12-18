import { describe, expect, it } from 'vitest';
import { isPublishOnCooldown, isWarmupStale, localDateKey, PUBLISH_COOLDOWN_MS } from './daily-schedule.js';

/**
 * Regression pins for the operator report 2026-09-09:
 * «полоски на середине со вчера» + «софт периодически отрубается».
 * The cooldown/staleness arithmetic must always run on the PC wall clock.
 */
describe('cooldown & staleness arithmetic (PC wall clock)', () => {
  const now = Date.parse('2026-09-09T15:00:00.000Z');
  const todayKey = localDateKey(new Date(now));

  it('yesterday date key is ALWAYS stale regardless of timestamps', () => {
    const state = {
      date: '2026-09-08',
      lastActionTimestamp: new Date(now - 30 * 60_000).toISOString(), // 30 min ago
      warmupSecondsAccumulated: 1500,
    };
    expect(isWarmupStale(state, now)).toBe(true);
  });

  it('today progress within 10h stays valid', () => {
    const state = {
      date: todayKey,
      lastActionTimestamp: new Date(now - 2 * 3600_000).toISOString(),
      warmupSecondsAccumulated: 900,
    };
    expect(isWarmupStale(state, now)).toBe(false);
  });

  it('today progress older than 10h is stale', () => {
    const state = {
      date: todayKey,
      lastActionTimestamp: new Date(now - 11 * 3600_000).toISOString(),
      warmupSecondsAccumulated: 900,
    };
    expect(isWarmupStale(state, now)).toBe(true);
  });

  it('publish cooldown of 14h: 13h elapsed -> still blocked; 15h -> free', () => {
    const thirteenHoursAgo = new Date(now - 13 * 3600_000).toISOString();
    const fifteenHoursAgo = new Date(now - 15 * 3600_000).toISOString();
    expect(isPublishOnCooldown({ lastPublishedAt: thirteenHoursAgo } as never, now)).toBe(true);
    expect(isPublishOnCooldown({ lastPublishedAt: fifteenHoursAgo } as never, now)).toBe(false);
    // The constant itself must be 14 hours (operator directive 2026-09-28).
    expect(PUBLISH_COOLDOWN_MS).toBe(14 * 3600_000);
  });
});
