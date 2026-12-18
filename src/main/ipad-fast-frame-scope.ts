import path from 'node:path';
import { isIP } from 'node:net';
import type { Driver } from './scenarios/context.js';
import { IpadFrameStreamLifecycle, type IpadFrameStreamOptions } from './ipad-frame-stream-lifecycle.js';
import { createTrustedIpadFrameProvider, type TrustedIpadFrameProvider, type TrustedIpadFrameProviderOptions } from './ipad-fast-frame-provider.js';

type OwnedStream = Pick<IpadFrameStreamLifecycle, 'start' | 'stop'>;

export interface IpadFastFrameScopeOptions {
  platform?: string;
  projectRoot?: string;
  port?: number;
  lifecycleFactory?: (options: IpadFrameStreamOptions) => OwnedStream;
  providerFactory?: (options: TrustedIpadFrameProviderOptions) => TrustedIpadFrameProvider;
  fetchImpl?: typeof fetch;
}

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function nativePngDimensions(encoded: string): { width: number; height: number } {
  const frame = Buffer.from(encoded, 'base64');
  if (frame.length < 33 || !frame.subarray(0, 8).equals(PNG_SIGNATURE)
      || frame.readUInt32BE(8) !== 13 || frame.toString('ascii', 12, 16) !== 'IHDR') {
    throw new Error('The iPad WDA screenshot is not a native PNG.');
  }
  const width = frame.readUInt32BE(16);
  const height = frame.readUInt32BE(20);
  const aspect = Math.min(width, height) / Math.max(width, height);
  if (Math.min(width, height) < 700 || aspect < 0.65 || aspect > 0.85) {
    throw new Error('The exact iPad screenshot geometry could not be verified.');
  }
  return { width, height };
}

async function sameSessionMjpegSource(
  capabilities: Record<string, unknown> | undefined,
  signal: AbortSignal,
  fetchImpl: typeof fetch,
  landscape: boolean,
): Promise<IpadFrameStreamOptions['mjpeg'] | undefined> {
  const wdaValue = capabilities?.['appium:webDriverAgentUrl'] ?? capabilities?.webDriverAgentUrl;
  if (typeof wdaValue !== 'string' || !wdaValue.trim()) return undefined;
  const wdaUrl = new URL(wdaValue);
  if (wdaUrl.protocol !== 'http:') throw new Error('The Appium iPad WDA URL is not HTTP.');
  const response = await fetchImpl(new URL('/status', wdaUrl), {
    signal: AbortSignal.any([signal, AbortSignal.timeout(3_000)]),
  });
  if (!response.ok) throw new Error('The Appium-bound iPad WDA status is unavailable.');
  const payload = await response.json() as { value?: { ready?: boolean; device?: string; ios?: { ip?: string } } };
  const status = payload.value;
  const ip = status?.ios?.ip;
  if (status?.ready !== true || !/ipad/iu.test(status.device ?? '') || typeof ip !== 'string' || isIP(ip) !== 4) {
    throw new Error('The Appium-bound iPad WDA did not identify a ready iPad IP.');
  }
  return {
    url: `http://${ip}:9100/`,
    wdaStatusUrl: `http://${ip}:8100/status`,
    landscape,
  };
}

/** Start the WDA MJPEG frame source only for a capability-bound iPad on the
 * project's Linux host. The callback owns the UI session; this scope owns and
 * stops only its own isolated screenshot process. */
export async function withProjectIpadFrameProvider<T>(
  driver: Driver,
  signal: AbortSignal,
  callback: (provider: TrustedIpadFrameProvider | undefined) => Promise<T>,
  options: IpadFastFrameScopeOptions = {},
): Promise<T> {
  signal.throwIfAborted();
  if ((options.platform ?? process.platform) !== 'linux') return callback(undefined);
  const capabilities = driver.capabilities as Record<string, unknown> | undefined;
  const deviceName = String(capabilities?.['appium:deviceName'] ?? capabilities?.deviceName ?? '').trim();
  if (!/\bipad\b/iu.test(deviceName)) return callback(undefined);
  const udid = String(capabilities?.['appium:udid'] ?? capabilities?.udid ?? '').trim();
  if (!/^[a-f0-9]{40}$/iu.test(udid)) {
    throw new Error('The iPad frame stream requires the exact Appium-reported device UDID.');
  }
  const dimensions = nativePngDimensions(await driver.takeScreenshot());
  const mjpeg = await sameSessionMjpegSource(capabilities, signal, options.fetchImpl ?? fetch,
    dimensions.width > dimensions.height);
  const stream = (options.lifecycleFactory ?? (input => new IpadFrameStreamLifecycle(input)))({
    projectRoot: path.resolve(options.projectRoot ?? process.cwd()),
    udid,
    port: options.port ?? 14819,
    mjpeg,
  });
  try {
    const started = await stream.start(signal);
    if (started.udid !== udid) throw new Error('The native iPad frame stream started for another device.');
    const provider = (options.providerFactory ?? createTrustedIpadFrameProvider)({
      baseUrl: started.baseUrl,
      udid,
      expectedWidth: Math.floor(dimensions.width / 2),
      expectedHeight: Math.floor(dimensions.height / 2),
      framePath: '/frame-small.png',
    });
    return await callback(provider);
  } finally {
    await stream.stop();
  }
}
