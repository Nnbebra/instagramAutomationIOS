import { describe, expect, it } from 'vitest';
import { humanDwell, generateHumanSwipeVector, humanTapCoordinates, lognormalSample, humanPauseMs } from './humanize.js';

describe('humanize', () => {
  it('calculates expected dwell tiers with clamp limits', () => {
    const mockRandom = () => 0.5;

    // non-target check
    const p3 = humanDwell('non-target', 1.0, 1.0, 1.0, mockRandom);
    expect(p3.viewDurationSec).toBeGreaterThanOrEqual(1);
    expect(p3.viewDurationSec).toBeLessThanOrEqual(15);
    expect(p3.isRewatch).toBe(false);

    // english-general check
    const p2 = humanDwell('english-general', 1.0, 1.0, 1.0, mockRandom);
    expect(p2.viewDurationSec).toBeGreaterThanOrEqual(3);
    expect(p2.viewDurationSec).toBeLessThanOrEqual(30);

    // english-cs2 check
    const p1 = humanDwell('english-cs2', 1.0, 1.0, 1.0, mockRandom);
    expect(p1.viewDurationSec).toBeGreaterThanOrEqual(6);
    expect(p1.viewDurationSec).toBeLessThanOrEqual(65);
  });

  it('triggers loop retention rewatch on 25% threshold for english-cs2', () => {
    // roll < 0.25 triggers loop
    const rollTrigger = () => 0.10;
    const res = humanDwell('english-cs2', 1.0, 1.0, 1.0, rollTrigger);
    expect(res.isRewatch).toBe(true);
    expect(res.loopMultiplier).toBeGreaterThan(1.0);
  });

  it('generates multi-stage curved swipe vectors within valid bounds', () => {
    const vector = generateHumanSwipeVector(414, 736, () => 0.5, 'mixed', 'up');
    expect(vector.multiPoints.length).toBe(4);
    expect(vector.fromY).toBeGreaterThan(vector.toY); // swipe up
    expect(vector.fromX).toBeGreaterThanOrEqual(100);
    expect(vector.fromX).toBeLessThanOrEqual(350);
  });

  it('generates swipe down vector properly', () => {
    const vector = generateHumanSwipeVector(414, 736, () => 0.5, 'mixed', 'down');
    expect(vector.fromY).toBeLessThan(vector.toY); // swipe down
  });

  it('adds bounded jitter to tap coordinates', () => {
    const tap = humanTapCoordinates(200, 400, 5, () => 0.5);
    expect(Math.abs(tap.x - 200)).toBeLessThanOrEqual(25);
    expect(Math.abs(tap.y - 400)).toBeLessThanOrEqual(25);
  });

  it('returns appropriate human pause ranges', () => {
    const pause = humanPauseMs('caption_read', () => 0.5);
    expect(pause).toBeGreaterThanOrEqual(1500);
    expect(pause).toBeLessThanOrEqual(4500);
  });
});
