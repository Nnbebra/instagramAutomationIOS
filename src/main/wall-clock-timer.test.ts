import { describe, expect, it } from 'vitest';
import {
  calculatePlannedPcTime,
  getCurrentPcTime,
  WallClockTracker,
} from './wall-clock-timer.js';

describe('Wall-Clock PC Time Synchronization', () => {
  it('returns valid PC time structure', () => {
    const pcTime = getCurrentPcTime();
    expect(pcTime.timestampMs).toBeGreaterThan(0);
    expect(pcTime.iso).toContain('T');
    expect(pcTime.timeString).toMatch(/^\d{2}:\d{2}:\d{2}$/);
  });

  it('calculates planned action time aligned to PC wall clock', () => {
    const now = Date.now();
    const planned = calculatePlannedPcTime(now, 15);
    expect(planned.remainingMinutes).toBe(15);
    expect(planned.isDue).toBe(false);
    expect(planned.targetTimestampMs).toBe(now + 15 * 60 * 1000);
    expect(planned.targetTimeString).toMatch(/^\d{2}:\d{2}:\d{2}$/);

    // If target minute was in the past
    const past = calculatePlannedPcTime(now - 20 * 60 * 1000, 15);
    expect(past.remainingMinutes).toBe(0);
    expect(past.isDue).toBe(true);
  });

  it('detects laptop suspension / sleep jumps and caps phantom warmup credit', () => {
    const tracker = new WallClockTracker({
      suspensionThresholdMs: 10_000, // 10s threshold
      maxCreditedGapSeconds: 3,
      initialAccumulatedSeconds: 100,
    });

    // Normal tick: small delay
    const normalTick = tracker.tick();
    expect(normalTick.isSuspensionDetected).toBe(false);
    expect(tracker.getAccumulatedActiveSeconds()).toBeGreaterThanOrEqual(100);

    // Simulate 30 minute sleep jump (1,800,000 ms) by manipulating private lastTickMs
    (tracker as any).lastTickMs = Date.now() - 1_800_000;

    const sleepTick = tracker.tick();
    expect(sleepTick.isSuspensionDetected).toBe(true);
    expect(sleepTick.gapSeconds).toBeCloseTo(1800, -1);
    // Credited seconds MUST be capped to 3s, not 1800s!
    expect(sleepTick.creditedActiveSeconds).toBe(3);
    expect(tracker.getAccumulatedActiveSeconds()).toBe(103);
  });
});
