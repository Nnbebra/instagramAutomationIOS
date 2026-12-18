import { describe, expect, it } from 'vitest';
import { summarizeHealth, checkDeviceBattery } from './health-check.js';

describe('summarizeHealth', () => {
  it('returns a USB/WDA hint instead of a fetch error', () => {
    const summary = summarizeHealth(
      { reachable: false, ready: false, message: 'fetch failed' },
      { reachable: false, ready: false, message: 'fetch failed' },
    );
    expect(summary.message).toContain('USB');
    expect(summary.message).not.toContain('fetch failed');
  });

  it('reports ready only when both services are ready', () => {
    expect(summarizeHealth(
      { reachable: true, ready: true, message: 'ok' },
      { reachable: true, ready: true, message: 'ok' },
    ).ready).toBe(true);
  });

  it('checks device battery and detects low charge warning', async () => {
    const driverNormal = {
      executeScript: async () => ({ state: 2, level: 0.85 }),
    };
    const resNormal = await checkDeviceBattery(driverNormal);
    expect(resNormal.level).toBe(85);
    expect(resNormal.charging).toBe(true);
    expect(resNormal.warning).toBeUndefined();

    const driverLow = {
      executeScript: async () => ({ state: 1, level: 0.15 }),
    };
    const resLow = await checkDeviceBattery(driverLow);
    expect(resLow.level).toBe(15);
    expect(resLow.charging).toBe(false);
    expect(resLow.warning).toContain('Низкий заряд батареи');
  });
});
