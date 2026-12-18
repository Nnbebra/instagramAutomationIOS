import { afterEach, describe, expect, it, vi } from 'vitest';
import { probeWdaReady, reviveWda } from './wda-guard.js';

/**
 * Unit tests for the WDA revival ladder (no device required — fetch is
 * mocked; tidevice spawns are only reached when /status stays down, and
 * spawn failures are swallowed by design inside the guard).
 */

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

function mockFetchAlways(handler: () => Promise<Response>): void {
  globalThis.fetch = vi.fn(handler) as unknown as typeof fetch;
}

function readyResponse(): Response {
  return new Response(JSON.stringify({ value: { ready: true } }), { status: 200 });
}

function notReadyResponse(): Response {
  return new Response(JSON.stringify({ value: { ready: false } }), { status: 200 });
}

describe('probeWdaReady', () => {
  it('reports ready when /status returns value.ready=true', async () => {
    mockFetchAlways(async () => readyResponse());
    const result = await probeWdaReady();
    expect(result.ready).toBe(true);
    expect(result.detail).toBe('ready');
  });

  it('reports not ready when WDA is busy (value.ready=false)', async () => {
    mockFetchAlways(async () => notReadyResponse());
    const result = await probeWdaReady();
    expect(result.ready).toBe(false);
    expect(result.detail).toContain('not ready');
  });

  it('surfaces connection errors as not ready instead of throwing', async () => {
    mockFetchAlways(async () => { throw new Error('ECONNREFUSED'); });
    const result = await probeWdaReady();
    expect(result.ready).toBe(false);
    expect(result.detail).toContain('ECONNREFUSED');
  });
});

describe('reviveWda', () => {
  it('returns true quickly when the relay restart alone fixes /status', async () => {
    let calls = 0;
    mockFetchAlways(async () => {
      calls += 1;
      return calls >= 2 ? readyResponse() : notReadyResponse();
    });
    const logs: Array<[string, string]> = [];
    const ok = await reviveWda((level, message) => logs.push([level, message]), { totalBudgetMs: 30_000 });
    expect(ok).toBe(true);
    expect(logs.some(([, m]) => m.includes('Релей восстановлен'))).toBe(true);
  });

  it('gives up within the budget when WDA never becomes ready', async () => {
    mockFetchAlways(async () => { throw new Error('ECONNREFUSED'); });
    const logs: Array<[string, string]> = [];
    const started = Date.now();
    const ok = await reviveWda((level, message) => logs.push([level, message]), {
      agentBootDelayMs: 50,
      totalBudgetMs: 2_000,
    });
    expect(ok).toBe(false);
    expect(Date.now() - started).toBeLessThan(12_000);
    expect(logs.some(([level]) => level === 'error')).toBe(true);
  }, 20_000);

  it('handles options allowSupremeResurrect=false and allowDeviceReboot=false without executing higher steps', async () => {
    const logs: Array<[string, string]> = [];
    mockFetchAlways(async () => { throw new Error('ECONNREFUSED'); });
    const ok = await reviveWda((level, message) => logs.push([level, message]), {
      agentBootDelayMs: 20,
      totalBudgetMs: 2_000,
      allowSupremeResurrect: false,
      allowDeviceReboot: false,
    });
    expect(ok).toBe(false);
    expect(logs.some(([, m]) => m.includes('Шаг 4/5') || m.includes('Шаг 5/5'))).toBe(false);
  }, 15_000);
});

describe('hardwareRebootDevice & supremeResurrectWda safety', () => {
  it('supremeResurrectWda returns false safely when IPA is missing', async () => {
    const logs: Array<[string, string]> = [];
    const { supremeResurrectWda } = await import('./wda-guard.js');
    const ok = await supremeResurrectWda((level, msg) => logs.push([level, msg]), {
      ipaPath: 'C:/non_existent_path_to_wda.ipa',
      totalBudgetMs: 2_000,
    });
    expect(ok).toBe(false);
    expect(logs.some(([, m]) => m.includes('не найден'))).toBe(true);
  }, 15_000);

  it('hardwareRebootDevice returns false safely when device is unreachable', async () => {
    const logs: Array<[string, string]> = [];
    const { hardwareRebootDevice } = await import('./wda-guard.js');
    const ok = await hardwareRebootDevice((level, msg) => logs.push([level, msg]), {
      timeoutMs: 2_000,
    });
    expect(ok).toBe(false);
  }, 15_000);
});

