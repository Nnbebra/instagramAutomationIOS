import { describe, expect, it } from 'vitest';
import {
  classifyPreflightCacheReuse,
  createPreflightWdaCommandRecorder,
  instrumentPreflightWdaDriver,
  startPreflightPerformanceMeasurement,
  summarizeFingerprintEvidence,
} from './preflight-performance.js';

describe('preflight performance evidence', () => {
  it('classifies only explicitly reported MediaSeeder cache reuse', () => {
    expect(classifyPreflightCacheReuse(4, 0)).toBe('cold');
    expect(classifyPreflightCacheReuse(4, 4)).toBe('warm');
    expect(classifyPreflightCacheReuse(4, 2)).toBe('mixed');
    expect(classifyPreflightCacheReuse(0, 0)).toBe('unknown');
    expect(classifyPreflightCacheReuse(4)).toBe('unknown');
    expect(classifyPreflightCacheReuse(4, 5)).toBe('unknown');
  });
  it('captures bounded main-process timings, CPU and RSS/heap peaks without exposing media identifiers', async () => {
    const finish = startPreflightPerformanceMeasurement('photos-inventory', 20);
    await new Promise(resolve => setTimeout(resolve, 30));
    const metrics = finish({ videoCount: 2, frameCount: 8, evidenceBytes: 512, cacheClassification: 'mixed' });
    expect(metrics).toMatchObject({ stage: 'photos-inventory', videoCount: 2, frameCount: 8,
      evidenceBytes: 512, cacheClassification: 'mixed',
      measurementScope: 'electron-main-process; child processes excluded' });
    expect(metrics.durationMs).toBeGreaterThan(0);
    expect(metrics.processCpuUserMs).toBeGreaterThanOrEqual(0);
    expect(metrics.processCpuSystemMs).toBeGreaterThanOrEqual(0);
    expect(metrics.processRssPeakBytes).toBeGreaterThanOrEqual(metrics.processRssBeforeBytes);
    expect(metrics.processRssPeakBytes).toBeGreaterThanOrEqual(metrics.processRssAfterBytes);
    expect(finish({ videoCount: 999 })).toEqual(metrics);
  });

  it('counts serialized frame/evidence bytes and handles unavailable frame payloads', () => {
    const result = summarizeFingerprintEvidence([
      { frameFingerprints: [{ atSeconds: 1, hash: 'a'.repeat(16) }], fingerprintEvidence: { extractor: 'fixture' } },
      { frameFingerprints: null },
    ]);
    expect(result.frameCount).toBe(1);
    expect(result.evidenceBytes).toBeGreaterThan(0);
  });

  it('records WDA operations, measurements, and aggregates without leaking arguments', async () => {
    let mockClock = 1000;
    const recorder = createPreflightWdaCommandRecorder(() => mockClock);
    const mockDriver = {
      executeScript: async (_script: string, args: unknown[]) => {
        mockClock += 25;
        return `result_${args.length}`;
      },
      $: async (_selector: string) => {
        mockClock += 10;
        return {
          click: async () => {
            mockClock += 5;
          },
          isDisplayed: async () => {
            mockClock += 3;
            return true;
          },
        };
      },
      $$: async (_selector: string) => {
        mockClock += 15;
        return [
          {
            getText: async () => {
              mockClock += 4;
              return 'item1';
            },
          },
        ];
      },
    };

    const wrappedDriver = instrumentPreflightWdaDriver(mockDriver, recorder);
    const scriptRes = await wrappedDriver.executeScript('mobile: scroll', [{ direction: 'down' }]);
    expect(scriptRes).toBe('result_1');

    const el = await wrappedDriver.$('~button');
    await el.click();
    expect(await el.isDisplayed()).toBe(true);

    const list = await wrappedDriver.$$('~item');
    expect(await list[0]!.getText()).toBe('item1');

    const snapshot = recorder.snapshot();
    expect(snapshot['driver.executeScript']).toMatchObject({ count: 1, totalMs: 25, maxMs: 25, failures: 0, timeouts: 0 });
    expect(snapshot['driver.$']).toMatchObject({ count: 1, totalMs: 10, maxMs: 10, failures: 0, timeouts: 0 });
    expect(snapshot['element.click']).toMatchObject({ count: 1, totalMs: 5, maxMs: 5, failures: 0, timeouts: 0 });
    expect(snapshot['element.isDisplayed']).toMatchObject({ count: 1, totalMs: 3, maxMs: 3, failures: 0, timeouts: 0 });
    expect(snapshot['driver.$$']).toMatchObject({ count: 1, totalMs: 15, maxMs: 15, failures: 0, timeouts: 0 });
    expect(snapshot['element.getText']).toMatchObject({ count: 1, totalMs: 4, maxMs: 4, failures: 0, timeouts: 0 });
  });

  it('records failures and timeouts in WDA operations', async () => {
    let mockClock = 0;
    const recorder = createPreflightWdaCommandRecorder(() => mockClock);
    const mockDriver = {
      getPageSource: async () => {
        mockClock += 50;
        throw new Error('Command timed out after 50ms');
      },
      pullFile: async () => {
        mockClock += 20;
        throw new Error('File not found');
      },
    };
    const wrapped = instrumentPreflightWdaDriver(mockDriver, recorder);
    await expect(wrapped.getPageSource()).rejects.toThrow('Command timed out');
    await expect(wrapped.pullFile()).rejects.toThrow('File not found');

    const snap = recorder.snapshot();
    expect(snap['driver.getPageSource']).toMatchObject({ count: 1, totalMs: 50, failures: 1, timeouts: 1 });
    expect(snap['driver.pullFile']).toMatchObject({ count: 1, totalMs: 20, failures: 1, timeouts: 0 });
  });
});
