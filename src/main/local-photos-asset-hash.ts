import { spawn } from 'node:child_process';
import path from 'node:path';
import { loadLocalIphoneConfig, resolveLocalDeviceConfig } from './local-iphone-config.js';

/** Hash one Photos asset through the configured device's AFC connection. */
export async function hashLocalPhotosAsset(assetId: string): Promise<string> {
  const result = await readPhotosUsb({ assetId });
  if (typeof result.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(result.sha256)) throw new Error('Invalid Photos digest.');
  return result.sha256;
}

export async function newestLocalVideo(udid: string) {
  const result = await readPhotosUsb({ operation: 'newest_video' }, udid);
  if (typeof result.index !== 'number' || !Number.isSafeInteger(result.index) || result.index < 0
    || typeof result.assetId !== 'string' || (result.index > 0 && !result.assetId)) throw new Error('Invalid Photos video index.');
  return { index: result.index, assetId: result.assetId };
}

async function readPhotosUsb(request: Record<string, string>, expectedUdid?: string): Promise<Record<string, unknown>> {
  if (process.env.LOCAL_IPHONE_EDITION !== '1') throw new Error('Photos USB hashing is available only for the local iPhone.');
  const root = process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Instagram Flow iPhone 11');
  const python = process.env.PYTHON_PATH;
  const resources = process.env.LOCAL_IPHONE_RESOURCES_ROOT;
  if (!root || !python || !resources) throw new Error('Local iPhone USB runtime is not configured.');
  const config = resolveLocalDeviceConfig(await loadLocalIphoneConfig(root), process.env.LOCAL_IPHONE_DEVICE_KEY);
  if (expectedUdid && config.udid !== expectedUdid) throw new Error('Photos device changed.');
  return new Promise((resolve, reject) => {
    const child = spawn(python, [path.join(resources, 'scripts', 'local_photos_asset_hash.py')], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let settled = false;
    const finish = (error?: Error, hash?: Record<string, unknown>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(hash!);
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(new Error('Photos USB hash timed out.'));
    }, 90_000);
    child.stdout.on('data', (part: Buffer) => { stdout += part.toString('utf8'); });
    child.stderr.resume();
    child.on('error', error => finish(error));
    child.on('close', code => {
      try {
        const result = JSON.parse(stdout) as { sha256?: string; error?: string };
        if (code !== 0 || result.error) {
          finish(new Error(`Photos USB hash failed: ${result.error ?? 'invalid result'}`));
        } else finish(undefined, result);
      } catch { finish(new Error('Photos USB hash returned an invalid response.')); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({ udid: config.udid, ...request }));
  });
}
