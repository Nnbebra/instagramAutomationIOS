import { describe, expect, it } from 'vitest';
import { createTrustedIpadFrameProvider } from './ipad-fast-frame-provider.js';

const udid = 'f4c8e7b9bf415c1347bdfe7c2a8cecd89acda53a';
const now = 1_800_000_000_000;

function pngHeader(width = 2048, height = 1536): Buffer {
  const frame = Buffer.alloc(33);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(frame);
  frame.writeUInt32BE(13, 8);
  frame.write('IHDR', 12, 'ascii');
  frame.writeUInt32BE(width, 16);
  frame.writeUInt32BE(height, 20);
  return frame;
}

function responses(input: { statusUdid?: string; frameUdid?: string; ageMs?: number;
  statusAgesMs?: number[]; frameAgesMs?: number[]; connectedStates?: boolean[]; running?: boolean;
  width?: number; height?: number; frameNumbers?: number[] } = {}) {
  const numbers = input.frameNumbers ?? [1];
  let frameRequests = 0;
  let statusRequests = 0;
  const frame = pngHeader(input.width, input.height);
  const fetchImpl = (async (url: string) => {
    if (url.endsWith('/status')) {
      const age = input.statusAgesMs?.[Math.min(statusRequests, input.statusAgesMs.length - 1)] ?? input.ageMs ?? 0;
      const connected = input.connectedStates?.[Math.min(statusRequests, input.connectedStates.length - 1)] ?? true;
      statusRequests += 1;
      return Response.json({ running: input.running ?? true, connected, udid: input.statusUdid ?? udid,
        lastFrameTime: (now - age) / 1000 });
    }
    frameRequests += 1;
    return new Response(Uint8Array.from(frame).buffer, { headers: {
      'content-type': 'image/png',
      'content-length': String(frame.length),
      'x-device-udid': input.frameUdid ?? udid,
      'x-frame-number': String(numbers[Math.min(frameRequests - 1, numbers.length - 1)]),
      'x-frame-time': String((now - (input.frameAgesMs?.[Math.min(frameRequests - 1, input.frameAgesMs.length - 1)] ?? 0)) / 1000),
    } });
  }) as typeof fetch;
  return { fetchImpl, frameRequests: () => frameRequests, statusRequests: () => statusRequests };
}

describe('trusted iPad USB frame provider', () => {
  const options = { baseUrl: 'http://127.0.0.1:14819', udid, expectedWidth: 2048, expectedHeight: 1536, now: () => now };

  it('accepts only increasing lossless frames from the exact fresh device', async () => {
    const source = responses({ frameNumbers: [1, 1, 2] });
    const provider = createTrustedIpadFrameProvider({ ...options, fetchImpl: source.fetchImpl });
    expect(await provider.nextFrame(new AbortController().signal)).toEqual(pngHeader());
    expect(await provider.nextFrame(new AbortController().signal)).toEqual(pngHeader());
    expect(source.frameRequests()).toBe(3);
  });

  it('rejects the wrong device, stale frames and changed geometry', async () => {
    for (const altered of [
      { statusUdid: 'a'.repeat(40) }, { frameUdid: 'a'.repeat(40) },
      { ageMs: 10_000 }, { width: 1536, height: 2048 },
    ]) {
      const source = responses(altered);
      const provider = createTrustedIpadFrameProvider({ ...options, fetchImpl: source.fetchImpl, retryBudgetMs: 0 });
      await expect(provider.nextFrame(new AbortController().signal)).rejects.toThrow();
    }
  });

  it('waits for a transiently stale exact-device frame source, then returns only a fresh frame', async () => {
    const source = responses({ statusAgesMs: [10_000, 10_000, 0] });
    const provider = createTrustedIpadFrameProvider({ ...options, fetchImpl: source.fetchImpl, retryBudgetMs: 2_000 });
    expect(await provider.nextFrame(new AbortController().signal)).toEqual(pngHeader());
    expect(source.statusRequests()).toBe(3);
    expect(source.frameRequests()).toBe(1);
  });

  it('does not retry a source bound to another UDID', async () => {
    const source = responses({ statusUdid: 'a'.repeat(40) });
    const provider = createTrustedIpadFrameProvider({ ...options, fetchImpl: source.fetchImpl, retryBudgetMs: 2_000 });
    await expect(provider.nextFrame(new AbortController().signal)).rejects.toThrow(/another device/);
    expect(source.statusRequests()).toBe(1);
    expect(source.frameRequests()).toBe(0);
  });

  it('does not return an old PNG even when the status endpoint is fresh', async () => {
    const source = responses({ frameAgesMs: [10_000, 0], frameNumbers: [1, 2] });
    const provider = createTrustedIpadFrameProvider({ ...options, fetchImpl: source.fetchImpl, retryBudgetMs: 2_000 });
    expect(await provider.nextFrame(new AbortController().signal)).toEqual(pngHeader());
    expect(source.frameRequests()).toBe(2);
  });

  it('waits for a transient disconnect only while the same device streamer is running', async () => {
    const source = responses({ connectedStates: [false, false, true] });
    const provider = createTrustedIpadFrameProvider({ ...options, fetchImpl: source.fetchImpl, retryBudgetMs: 2_000 });
    expect(await provider.nextFrame(new AbortController().signal)).toEqual(pngHeader());
    expect(source.statusRequests()).toBe(3);
    expect(source.frameRequests()).toBe(1);
  });

  it('does not retry a stopped device streamer', async () => {
    const source = responses({ connectedStates: [false, true], running: false });
    const provider = createTrustedIpadFrameProvider({ ...options, fetchImpl: source.fetchImpl, retryBudgetMs: 2_000 });
    await expect(provider.nextFrame(new AbortController().signal)).rejects.toThrow(/disconnected/);
    expect(source.statusRequests()).toBe(1);
  });

  it('rejects a non-loopback endpoint', () => {
    expect(() => createTrustedIpadFrameProvider({ ...options, baseUrl: 'http://192.168.1.39:14819' }))
      .toThrow(/loopback/);
  });
});
