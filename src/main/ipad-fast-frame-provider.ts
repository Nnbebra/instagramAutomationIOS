/** Lossless iPad frames from the project's isolated screen streamer.
 * Every frame carries a device binding, fresh timestamp and monotonic sequence.
 * The caller must still verify the Instagram author and player geometry with
 * WDA before, during and after sampling. */

export interface TrustedIpadFrameProvider {
  nextFrame(signal: AbortSignal): Promise<Buffer>;
}

export interface TrustedIpadFrameProviderOptions {
  baseUrl: string;
  udid: string;
  expectedWidth: number;
  expectedHeight: number;
  framePath?: '/frame.png' | '/frame-small.png';
  fetchImpl?: typeof fetch;
  now?: () => number;
  retryBudgetMs?: number;
}

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_FRAME_AGE_MS = 5_000;
const MAX_FRAME_BYTES = 24 * 1024 * 1024;
const DEFAULT_RETRY_BUDGET_MS = 12_000;
const RETRY_DELAY_MS = 250;

function positiveInteger(value: unknown): number | null {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

function freshFrameTime(value: unknown, now: number): boolean {
  const seconds = Number(value);
  return Number.isFinite(seconds) && Math.abs(now - seconds * 1_000) <= MAX_FRAME_AGE_MS;
}

function pngDimensions(frame: Buffer): { width: number; height: number } | null {
  if (frame.length < 33 || !frame.subarray(0, 8).equals(PNG_SIGNATURE)
      || frame.readUInt32BE(8) !== 13 || frame.toString('ascii', 12, 16) !== 'IHDR') return null;
  return { width: frame.readUInt32BE(16), height: frame.readUInt32BE(20) };
}

export function createTrustedIpadFrameProvider(options: TrustedIpadFrameProviderOptions): TrustedIpadFrameProvider {
  const url = new URL(options.baseUrl);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new Error('Fast iPad frame provider must use a loopback SSH tunnel.');
  }
  const udid = options.udid.trim();
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{8}-[a-f0-9]{16})$/iu.test(udid)) throw new Error('Fast frame provider requires an exact iOS UDID.');
  if (!positiveInteger(options.expectedWidth) || !positiveInteger(options.expectedHeight)) {
    throw new Error('Fast iPad frame provider requires exact screenshot dimensions.');
  }
  const fetchFrame = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const retryBudgetMs = options.retryBudgetMs ?? DEFAULT_RETRY_BUDGET_MS;
  if (!Number.isSafeInteger(retryBudgetMs) || retryBudgetMs < 0 || retryBudgetMs > 60_000) {
    throw new Error('Fast iPad frame retry budget is invalid.');
  }
  let lastFrameNumber = 0;
  const endpoint = (path: string) => new URL(path, url).toString();

  return {
    async nextFrame(signal: AbortSignal): Promise<Buffer> {
      const deadline = performance.now() + retryBudgetMs;
      const retry = async (): Promise<void> => {
        const remaining = deadline - performance.now();
        if (remaining <= 0) throw new Error('Fast iPad frame streamer did not provide a fresh frame within the retry budget.');
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, Math.min(RETRY_DELAY_MS, remaining));
          const onAbort = () => { clearTimeout(timer); reject(signal.reason); };
          signal.addEventListener('abort', onAbort, { once: true });
        });
      };
      for (;;) {
        signal.throwIfAborted();
        const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(5_000)]);
        const statusResponse = await fetchFrame(endpoint('/status'), { signal: requestSignal });
        if (!statusResponse.ok) throw new Error('Fast iPad frame streamer status is unavailable.');
        const status = await statusResponse.json() as Record<string, unknown>;
        if (status.udid !== udid) throw new Error('Fast iPad frame streamer is bound to another device.');
        if (status.connected !== true) {
          if (status.running !== true) throw new Error('Fast iPad frame streamer is disconnected.');
          await retry();
          continue;
        }
        if (!freshFrameTime(status.lastFrameTime, now())) { await retry(); continue; }
        const frameResponse = await fetchFrame(endpoint(options.framePath ?? '/frame.png'), { signal: requestSignal });
        if (!frameResponse.ok || !String(frameResponse.headers.get('content-type')).startsWith('image/png')) {
          throw new Error('Fast iPad frame PNG is unavailable.');
        }
        const frameNumber = positiveInteger(frameResponse.headers.get('x-frame-number'));
        const frameUdid = frameResponse.headers.get('x-device-udid');
        if (!frameNumber || frameUdid !== udid) throw new Error('Fast iPad frame metadata is invalid or bound to another device.');
        const frameTime = frameResponse.headers.get('x-frame-time');
        if (!freshFrameTime(frameTime, now())) { await frameResponse.body?.cancel(); await retry(); continue; }
        if (frameNumber <= lastFrameNumber) {
          await frameResponse.body?.cancel();
          await retry();
          continue;
        }
        const declaredLength = positiveInteger(frameResponse.headers.get('content-length'));
        if (declaredLength && declaredLength > MAX_FRAME_BYTES) throw new Error('Fast iPad frame exceeds the size limit.');
        const bytes = Buffer.from(await frameResponse.arrayBuffer());
        const dimensions = pngDimensions(bytes);
        if (!dimensions || bytes.length > MAX_FRAME_BYTES || (declaredLength && bytes.length !== declaredLength)
            || dimensions.width !== options.expectedWidth || dimensions.height !== options.expectedHeight) {
          throw new Error('Fast iPad frame PNG size or geometry does not match the verified device.');
        }
        if (!freshFrameTime(frameTime, now())) { await retry(); continue; }
        lastFrameNumber = frameNumber;
        return bytes;
      }
    },
  };
}
