import { execFileSync, spawn } from 'node:child_process';
import path from 'node:path';
import type { Driver, ScenarioContext } from './scenarios/context.js';
import type { MediaSeederImportRequest } from './mediaseeder-inventory-upload.js';
import { loadLocalIphoneConfig, resolveLocalDeviceConfig, persistDeviceMediaSeederBundleId } from './local-iphone-config.js';

function documentName(remotePath: string, bundleId: string): string {
  const prefix = `@${bundleId}:documents/`;
  if (!remotePath.startsWith(prefix)) throw new Error('Invalid MediaSeeder document path');
  const name = remotePath.slice(prefix.length);
  if (!/^[A-Za-z0-9._-]{1,160}$/u.test(name) || name === '.' || name === '..') throw new Error('Invalid MediaSeeder document name');
  return name;
}

async function usbOperation(bundleId: string, operation: string, fields: Record<string, unknown>, expectedUdid?: string): Promise<Record<string, unknown>> {
  if (process.env.LOCAL_IPHONE_EDITION !== '1') throw new Error('USB bridge is restricted to the local iPhone edition');
  const root = process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Instagram Flow iPhone 11');
  const python = process.env.PYTHON_PATH;
  const resources = process.env.LOCAL_IPHONE_RESOURCES_ROOT;
  if (!root || !python || !resources) throw new Error('Local iPhone USB runtime is not configured');
  const config = resolveLocalDeviceConfig(await loadLocalIphoneConfig(root), process.env.LOCAL_IPHONE_DEVICE_KEY);
  if (expectedUdid && config.udid !== expectedUdid) throw new Error('MediaSeeder USB: выбран другой iPhone');
  if (bundleId !== config.mediaSeederBundleId) throw new Error('MediaSeeder does not match the configured iPhone');
  const payload = JSON.stringify({ ...fields, operation, bundleId, udid: config.udid });
  return new Promise((resolve, reject) => {
    const child = spawn(python, [path.join(resources, 'scripts', 'local_mediaseeder_usb.py')], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const output: Buffer[] = []; let size = 0; let error = ''; let settled = false;
    const finish = (err?: Error, result?: Record<string, unknown>) => { if (settled) return; settled = true; clearTimeout(timer); err ? reject(err) : resolve(result ?? {}); };
    const stopChild = () => {
      if (process.platform === 'win32' && child.pid) {
        try { execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { timeout: 5000, windowsHide: true, stdio: 'ignore' }); return; } catch { /* already exited */ }
      }
      child.kill();
    };
    const timer = setTimeout(() => { stopChild(); finish(new Error('MediaSeeder USB operation timed out')); }, operation === 'probe' ? 25_000 : 180_000);
    child.stdout.on('data', (part: Buffer) => { size += part.length; if (size > 360 * 1024 * 1024) { stopChild(); finish(new Error('MediaSeeder USB response too large')); } else output.push(part); });
    child.stderr.on('data', (part: Buffer) => { if (error.length < 1000) error += part.toString('utf8').slice(0, 1000); });
    child.on('error', err => finish(err));
    child.on('close', code => {
      if (settled) return;
      try {
        const result = JSON.parse(Buffer.concat(output).toString('utf8')) as Record<string, unknown>;
        if (code !== 0 || typeof result.error === 'string') finish(new Error(`MediaSeeder USB: ${String(result.error ?? 'operation failed')}`));
        else finish(undefined, result);
      } catch { finish(new Error(`MediaSeeder USB process failed${error ? `: ${error.slice(0, 200)}` : ''}`)); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(payload);
  });
}

export async function verifyLocalMediaSeeder(context: ScenarioContext, beforeImport = false): Promise<'lan' | 'usb' | 'files'> {
  const root = process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Instagram Flow iPhone 11');
  if (!root || !context.config.deviceUdid) throw new Error('MediaSeeder USB: не задан iPhone');
  const target = resolveLocalDeviceConfig(await loadLocalIphoneConfig(root), process.env.LOCAL_IPHONE_DEVICE_KEY);
  if (target.udid !== context.config.deviceUdid || (context.config.localDeviceTarget && target.deviceKey !== context.config.localDeviceTarget)) {
    throw new Error('MediaSeeder USB: выбранный iPhone не совпадает с устройством прогона');
  }
  if (context.signal.aborted) throw new Error('Run stopped by user');
  const checkLaunch = beforeImport && target.deviceKey === 'iphone-7-plus';
  const result = await usbOperation(target.mediaSeederBundleId, 'probe', { checkLaunch, allowFiles: target.deviceKey === 'iphone-7-plus' }, target.udid);
  if (context.signal.aborted) throw new Error('Run stopped by user');
  const id = result.bundleId;
  if (result.udid !== target.udid || typeof id !== 'string' || !/^[a-z0-9.-]+$/iu.test(id) || !/mediaseeder/iu.test(id)) {
    throw new Error('MediaSeeder USB: неверное подтверждение доступа к Documents');
  }
  if (id !== target.mediaSeederBundleId) {
    await persistDeviceMediaSeederBundleId(root, target.deviceKey, id);
    context.log('info', `[MediaSeeder] ${target.label}: обновлён bundle ID после проверки приложения: ${id}`);
  }
  context.config.mediaSeederBundleId = id;
  const transport = result.transport === 'files' ? 'files' : result.transport === 'lan' ? 'lan' : 'usb';
  context.log('info', `[MediaSeeder] ${target.label}: ${transport === 'files' ? 'USB через Файлы' : transport === 'lan' ? 'локальная сеть' : 'USB Documents'} (${id})`);
  return transport;
}

export async function stageMediaSeederImport(bundleId: string, sourcePath: string, request: MediaSeederImportRequest, expectedUdid?: string): Promise<void> {
  await usbOperation(bundleId, 'stage', { sourcePath, request }, expectedUdid);
}
export async function cleanupMediaSeederImport(bundleId: string, request: MediaSeederImportRequest, expectedUdid?: string): Promise<void> {
  await usbOperation(bundleId, 'cleanup_import', { request }, expectedUdid);
}
export async function mediaSeederRead(driver: Driver, bundleId: string, remotePath: string, expectedUdid?: string): Promise<string> {
  if (process.env.LOCAL_IPHONE_EDITION !== '1') return driver.pullFile(remotePath);
  const result = await usbOperation(bundleId, 'read', { name: documentName(remotePath, bundleId) }, expectedUdid);
  if (typeof result.data !== 'string') throw new Error('MediaSeeder USB returned an invalid document');
  return result.data;
}
export async function mediaSeederWrite(driver: Driver, bundleId: string, remotePath: string, data: string): Promise<void> {
  if (process.env.LOCAL_IPHONE_EDITION !== '1') { await driver.pushFile(remotePath, data); return; }
  await usbOperation(bundleId, 'write', { name: documentName(remotePath, bundleId), data });
}
export async function mediaSeederRemove(driver: Driver, bundleId: string, remotePath: string, expected?: string): Promise<void> {
  if (process.env.LOCAL_IPHONE_EDITION !== '1') { await driver.executeScript('mobile: deleteFile', [{ remotePath }]); return; }
  await usbOperation(bundleId, 'remove', { name: documentName(remotePath, bundleId), expected });
}

export async function transferFilesVideo(bundleId: string, udid: string, request: MediaSeederImportRequest, sourcePath?: string) {
  const operation = sourcePath ? 'files_stage' : 'files_cleanup';
  const result = await usbOperation(bundleId, operation, { request, sourcePath }, udid);
  if (typeof result.name !== 'string' || result.name !== 'Flow' + request.sha256.slice(0, 16) + path.extname(request.fileName)) {
    throw new Error('Unexpected temporary video name.');
  }
  return result.name;
}
