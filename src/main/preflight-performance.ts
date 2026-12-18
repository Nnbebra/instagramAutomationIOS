import { performance } from 'node:perf_hooks';

export type PreflightMetricStage = 'photos-inventory' | 'instagram-picker' | 'instagram-history';
export type PreflightCacheClassification = 'cold' | 'warm' | 'mixed' | 'unknown' | 'not-applicable';
export type PreflightOperationOutcome = 'success' | 'failure' | 'timeout';

export interface PreflightOperationMetric {
  count: number;
  totalMs: number;
  maxMs: number;
  failures: number;
  timeouts: number;
}

export type PreflightOperationMetrics = Record<string, PreflightOperationMetric>;

export interface PreflightWdaCommandRecorder {
  measure<T>(name: string, operation: () => Promise<T>): Promise<T>;
  snapshot(): PreflightOperationMetrics;
}

const WDA_DRIVER_METHODS = new Set(['executeScript', 'getPageSource', 'pullFile', '$', '$$']);
const WDA_ELEMENT_METHODS = new Set([
  'click', 'getText', 'isDisplayed', 'waitForDisplayed', 'scrollIntoView', 'getAttribute',
  'getValue', 'getLocation', 'getSize', 'isEnabled', 'waitForEnabled',
]);

/** Wrap only the WDA/Appium calls used by preflight; arguments and response bodies are never retained. */
export function instrumentPreflightWdaDriver<T extends object>(driver: T, recorder: PreflightWdaCommandRecorder): T {
  const wrapElement = (element: object): object => new Proxy(element, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver) as unknown;
      if (typeof property !== 'string' || !WDA_ELEMENT_METHODS.has(property) || typeof value !== 'function') return value;
      return (...args: unknown[]) => recorder.measure(`element.${property}`, () => (value as (...callArgs: unknown[]) => Promise<unknown>).apply(target, args));
    },
  });
  return new Proxy(driver, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver) as unknown;
      if (typeof property !== 'string' || !WDA_DRIVER_METHODS.has(property) || typeof value !== 'function') return value;
      if (property === '$' || property === '$$') {
        return (...args: unknown[]) => recorder.measure(`driver.${property}`, async () => {
          const result = await (value as (...callArgs: unknown[]) => Promise<unknown>).apply(target, args);
          if (Array.isArray(result)) return result.map(item => item && typeof item === 'object' ? wrapElement(item) : item);
          return result && typeof result === 'object' ? wrapElement(result) : result;
        });
      }
      return (...args: unknown[]) => recorder.measure(`driver.${property}`, () => (value as (...callArgs: unknown[]) => Promise<unknown>).apply(target, args));
    },
  });
}

/** Resource metrics for the Electron main process; child-process usage is excluded. */
export interface PreflightPerformanceMetrics {
  stage: PreflightMetricStage;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  processCpuUserMs: number;
  processCpuSystemMs: number;
  processRssBeforeBytes: number;
  processRssPeakBytes: number;
  processRssAfterBytes: number;
  processHeapBeforeBytes: number;
  processHeapPeakBytes: number;
  processHeapAfterBytes: number;
  videoCount: number;
  frameCount: number;
  evidenceBytes: number;
  cacheClassification: PreflightCacheClassification;
  wdaCommands?: PreflightOperationMetrics;
  measurementScope: 'electron-main-process; child processes excluded';
}

export interface PreflightMeasurementSummary {
  videoCount?: number;
  frameCount?: number;
  evidenceBytes?: number;
  cacheClassification?: PreflightCacheClassification;
  wdaCommands?: PreflightOperationMetrics;
}

export function createPreflightWdaCommandRecorder(now: () => number = () => performance.now()): PreflightWdaCommandRecorder {
  const operations: PreflightOperationMetrics = {};
  return {
    async measure<T>(name: string, operation: () => Promise<T>): Promise<T> {
      const key = /^[a-z][a-z0-9._$-]{0,63}$/iu.test(name) ? name : 'other';
      const start = now();
      let outcome: PreflightOperationOutcome = 'success';
      try {
        return await operation();
      } catch (error) {
        outcome = isTimeoutError(error) ? 'timeout' : 'failure';
        throw error;
      } finally {
        const durationMs = Math.max(0, now() - start);
        const metric = operations[key] ??= { count: 0, totalMs: 0, maxMs: 0, failures: 0, timeouts: 0 };
        metric.count += 1;
        metric.totalMs += durationMs;
        metric.maxMs = Math.max(metric.maxMs, durationMs);
        if (outcome !== 'success') metric.failures += 1;
        if (outcome === 'timeout') metric.timeouts += 1;
      }
    },
    snapshot: () => Object.fromEntries(Object.entries(operations).map(([name, metric]) => [name, { ...metric }])),
  };
}

function isTimeoutError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /timeout|timed out|time budget exceeded/iu.test(message);
}

/** Classify only from MediaSeeder's explicit unchanged-revision reuse count. */
export function classifyPreflightCacheReuse(videoCount: number, cacheReusedCount?: number): PreflightCacheClassification {
  if (!Number.isSafeInteger(videoCount) || videoCount < 0 || videoCount === 0
    || !Number.isSafeInteger(cacheReusedCount) || cacheReusedCount! < 0 || cacheReusedCount! > videoCount) return 'unknown';
  if (cacheReusedCount === 0) return 'cold';
  if (cacheReusedCount === videoCount) return 'warm';
  return 'mixed';
}

export function startPreflightPerformanceMeasurement(
  stage: PreflightMetricStage,
  sampleIntervalMs = 100,
): (summary?: PreflightMeasurementSummary) => PreflightPerformanceMetrics {
  const startedAt = new Date().toISOString();
  const startedAtClock = performance.now();
  const cpuStart = process.cpuUsage();
  const memoryStart = process.memoryUsage();
  let rssPeak = memoryStart.rss;
  let heapPeak = memoryStart.heapUsed;
  let finished: PreflightPerformanceMetrics | null = null;
  const sample = (): void => {
    const memory = process.memoryUsage();
    rssPeak = Math.max(rssPeak, memory.rss);
    heapPeak = Math.max(heapPeak, memory.heapUsed);
  };
  const timer = setInterval(sample, Math.max(20, sampleIntervalMs));
  timer.unref?.();

  return (summary = {}): PreflightPerformanceMetrics => {
    if (finished) return finished;
    clearInterval(timer);
    sample();
    const memoryEnd = process.memoryUsage();
    rssPeak = Math.max(rssPeak, memoryEnd.rss);
    heapPeak = Math.max(heapPeak, memoryEnd.heapUsed);
    const cpu = process.cpuUsage(cpuStart);
    const completedAt = new Date().toISOString();
    finished = {
      stage,
      startedAt,
      completedAt,
      durationMs: Math.max(0, performance.now() - startedAtClock),
      processCpuUserMs: Math.max(0, cpu.user / 1_000),
      processCpuSystemMs: Math.max(0, cpu.system / 1_000),
      processRssBeforeBytes: memoryStart.rss,
      processRssPeakBytes: rssPeak,
      processRssAfterBytes: memoryEnd.rss,
      processHeapBeforeBytes: memoryStart.heapUsed,
      processHeapPeakBytes: heapPeak,
      processHeapAfterBytes: memoryEnd.heapUsed,
      videoCount: nonNegativeInteger(summary.videoCount),
      frameCount: nonNegativeInteger(summary.frameCount),
      evidenceBytes: nonNegativeInteger(summary.evidenceBytes),
      cacheClassification: summary.cacheClassification ?? 'unknown',
      ...(summary.wdaCommands ? { wdaCommands: summary.wdaCommands } : {}),
      measurementScope: 'electron-main-process; child processes excluded',
    };
    return finished;
  };
}

export function summarizeFingerprintEvidence(items: Array<{ frameFingerprints: unknown; fingerprintEvidence?: unknown }>): {
  frameCount: number;
  evidenceBytes: number;
} {
  let frameCount = 0;
  let evidenceBytes = 0;
  for (const item of items) {
    const frames = Array.isArray(item.frameFingerprints) ? item.frameFingerprints : [];
    frameCount += frames.length;
    evidenceBytes += Buffer.byteLength(JSON.stringify(frames));
    if (item.fingerprintEvidence !== undefined) evidenceBytes += Buffer.byteLength(JSON.stringify(item.fingerprintEvidence));
  }
  return { frameCount, evidenceBytes };
}

function nonNegativeInteger(value: number | undefined): number {
  return Number.isSafeInteger(value) && value! >= 0 ? value! : 0;
}
