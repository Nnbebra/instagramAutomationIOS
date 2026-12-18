import { describe, expect, it } from 'vitest';
import {
  clampToSafeZone,
  getSafeSwipeCorridor,
  isPointInDeadzone,
  REELS_DEADZONES,
  calculateElementTouchTarget,
} from './safe-touch-zone.js';

describe('Safe Touch Zone Engine', () => {
  const SCREEN_WIDTH = 414;
  const SCREEN_HEIGHT = 736;

  it('correctly flags dangerous deadzones', () => {
    // Top header
    expect(isPointInDeadzone(200, 20, SCREEN_WIDTH, SCREEN_HEIGHT).inDeadzone).toBe(true);
    expect(isPointInDeadzone(200, 20, SCREEN_WIDTH, SCREEN_HEIGHT).reason).toContain('Header');

    // Bottom Tabbar
    expect(isPointInDeadzone(200, 700, SCREEN_WIDTH, SCREEN_HEIGHT).inDeadzone).toBe(true);
    expect(isPointInDeadzone(200, 700, SCREEN_WIDTH, SCREEN_HEIGHT).reason).toContain('TabBar');

    // Right Action Rail (like, comment, share)
    expect(isPointInDeadzone(380, 450, SCREEN_WIDTH, SCREEN_HEIGHT).inDeadzone).toBe(true);
    expect(isPointInDeadzone(380, 450, SCREEN_WIDTH, SCREEN_HEIGHT).reason).toContain('Action Rail');

    // Left Edge navigation trigger
    expect(isPointInDeadzone(10, 300, SCREEN_WIDTH, SCREEN_HEIGHT).inDeadzone).toBe(true);
    expect(isPointInDeadzone(10, 300, SCREEN_WIDTH, SCREEN_HEIGHT).reason).toContain('Left Edge');
  });

  it('clamps points into safe center core', () => {
    const clampedNearTabbar = clampToSafeZone({ x: 200, y: 720 }, SCREEN_WIDTH, SCREEN_HEIGHT);
    expect(clampedNearTabbar.y).toBeLessThanOrEqual(Math.round(SCREEN_HEIGHT * 0.68));

    const clampedNearLeftEdge = clampToSafeZone({ x: 5, y: 400 }, SCREEN_WIDTH, SCREEN_HEIGHT);
    expect(clampedNearLeftEdge.x).toBeGreaterThanOrEqual(Math.round(SCREEN_WIDTH * 0.20));
  });

  it('generates 1000 safe swipe corridors with zero deadzone intrusions', () => {
    for (let i = 0; i < 1000; i++) {
      const corridor = getSafeSwipeCorridor(SCREEN_WIDTH, SCREEN_HEIGHT, true);

      // Start point verification
      expect(corridor.start.x).toBeGreaterThanOrEqual(Math.round(SCREEN_WIDTH * 0.45));
      expect(corridor.start.x).toBeLessThanOrEqual(Math.round(SCREEN_WIDTH * 0.65));
      expect(corridor.start.y).toBeGreaterThanOrEqual(Math.round(SCREEN_HEIGHT * 0.57));
      expect(corridor.start.y).toBeLessThanOrEqual(Math.round(SCREEN_HEIGHT * 0.71));

      // End point verification
      expect(corridor.end.x).toBeGreaterThanOrEqual(Math.round(SCREEN_WIDTH * 0.45));
      expect(corridor.end.x).toBeLessThanOrEqual(Math.round(SCREEN_WIDTH * 0.65));
      expect(corridor.end.y).toBeGreaterThanOrEqual(Math.round(SCREEN_HEIGHT * 0.15));
      expect(corridor.end.y).toBeLessThanOrEqual(Math.round(SCREEN_HEIGHT * 0.29));

      // Neither start nor end should touch the deadzones
      const startCheck = isPointInDeadzone(corridor.start.x, corridor.start.y, SCREEN_WIDTH, SCREEN_HEIGHT);
      const endCheck = isPointInDeadzone(corridor.end.x, corridor.end.y, SCREEN_WIDTH, SCREEN_HEIGHT);

      expect(startCheck.inDeadzone).toBe(false);
      expect(endCheck.inDeadzone).toBe(false);
    }
  });

  it('calculates human-like element touch targets with inset protection', () => {
    const rect = { x: 100, y: 200, width: 80, height: 40 };
    for (let i = 0; i < 50; i++) {
      const point = calculateElementTouchTarget(rect, SCREEN_WIDTH, SCREEN_HEIGHT);
      expect(point.x).toBeGreaterThanOrEqual(rect.x);
      expect(point.x).toBeLessThanOrEqual(rect.x + rect.width);
      expect(point.y).toBeGreaterThanOrEqual(rect.y);
      expect(point.y).toBeLessThanOrEqual(rect.y + rect.height);
    }
  });
});
