import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  getLocalDevicePreset,
  normalizeLocalDeviceKey,
  type LocalDeviceKey,
} from '../shared/local-iphone-profiles.js';

const execFileAsync = promisify(execFile);

export interface LocalIphoneDeviceEntry {
  deviceKey: LocalDeviceKey;
  label: string;
  productType: 'iPhone12,5' | 'iPhone9,4';
  udid: string;
  runnerBundleId: string;
  mediaSeederBundleId: string;
  iosVersion: string;
}

export interface LocalIphoneConfig {
  deviceKey: LocalDeviceKey;
  label: string;
  productType: 'iPhone12,5' | 'iPhone9,4';
  udid: string;
  runnerBundleId: string;
  mediaSeederBundleId: string;
  iosVersion: string;
  pythonPath: string;
  devices: Record<LocalDeviceKey, LocalIphoneDeviceEntry>;
}

const VALID_UDID = /^(?:[0-9a-f]{8}-[0-9a-f]{16}|[0-9a-f]{40})$/iu;

function parseDeviceEntry(
  key: LocalDeviceKey,
  raw: Record<string, unknown>,
  fallbackToPreset: boolean,
): LocalIphoneDeviceEntry {
  const preset = getLocalDevicePreset(key);
  const udid = typeof raw.udid === 'string' && VALID_UDID.test(raw.udid.trim())
    ? raw.udid.trim()
    : (fallbackToPreset ? preset.defaultUdid : '');
  const runnerBundleId = typeof raw.runnerBundleId === 'string' && /^[a-z0-9.-]+\.xctrunner(?:\.[a-z0-9]+)?$/iu.test(raw.runnerBundleId.trim())
    ? raw.runnerBundleId.trim()
    : (fallbackToPreset ? preset.defaultRunnerBundleId : '');
  const mediaSeederBundleId = typeof raw.mediaSeederBundleId === 'string' && /^[a-z0-9.-]+$/iu.test(raw.mediaSeederBundleId.trim())
    ? raw.mediaSeederBundleId.trim()
    : (fallbackToPreset ? preset.defaultMediaSeederBundleId : '');
  const iosVersion = typeof raw.iosVersion === 'string' && /^\d+(?:\.\d+){1,2}$/u.test(raw.iosVersion.trim())
    ? raw.iosVersion.trim()
    : (fallbackToPreset ? preset.defaultIosVersion : '');
  const productType = raw.productType === 'iPhone12,5' || raw.productType === 'iPhone9,4'
    ? raw.productType
    : preset.productType;
  const label = typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim() : preset.label;
  if (!udid || !runnerBundleId || !mediaSeederBundleId || !iosVersion) {
    throw new Error('В конфигурации iPhone отсутствуют корректные параметры устройства или WDA.');
  }
  return { deviceKey: key, label, productType, udid, runnerBundleId, mediaSeederBundleId, iosVersion };
}

export type ResolvableLocalIphoneConfig = Pick<LocalIphoneConfig, 'udid' | 'runnerBundleId' | 'mediaSeederBundleId' | 'iosVersion' | 'pythonPath'> & Partial<Pick<LocalIphoneConfig, 'deviceKey' | 'label' | 'productType' | 'devices'>>;

export function resolveLocalDeviceConfig(
  baseConfig: ResolvableLocalIphoneConfig,
  deviceKey?: string | null,
): LocalIphoneConfig {
  const key = normalizeLocalDeviceKey(deviceKey ?? baseConfig.deviceKey);
  const preset11 = getLocalDevicePreset('iphone-11-pro-max');
  const preset7 = getLocalDevicePreset('iphone-7-plus');
  const devices: Record<LocalDeviceKey, LocalIphoneDeviceEntry> = {
    'iphone-11-pro-max': baseConfig.devices?.['iphone-11-pro-max'] ?? {
      deviceKey: 'iphone-11-pro-max',
      label: preset11.label,
      productType: preset11.productType,
      udid: baseConfig.udid,
      runnerBundleId: baseConfig.runnerBundleId,
      mediaSeederBundleId: baseConfig.mediaSeederBundleId,
      iosVersion: baseConfig.iosVersion,
    },
    'iphone-7-plus': baseConfig.devices?.['iphone-7-plus'] ?? {
      deviceKey: 'iphone-7-plus',
      label: preset7.label,
      productType: preset7.productType,
      udid: preset7.defaultUdid,
      runnerBundleId: preset7.defaultRunnerBundleId,
      mediaSeederBundleId: preset7.defaultMediaSeederBundleId,
      iosVersion: preset7.defaultIosVersion,
    },
  };
  const entry = devices[key];
  return {
    deviceKey: entry.deviceKey,
    label: entry.label,
    productType: entry.productType,
    udid: entry.udid,
    runnerBundleId: entry.runnerBundleId,
    mediaSeederBundleId: entry.mediaSeederBundleId,
    iosVersion: entry.iosVersion,
    pythonPath: baseConfig.pythonPath,
    devices,
  };
}

/** The laptop edition supports configured local USB iPhones (iPhone 11 Pro Max and iPhone 7 Plus). */
export async function loadLocalIphoneConfig(dataRoot: string): Promise<LocalIphoneConfig> {
  const raw = await fs.readFile(path.join(dataRoot, 'device-configuration.json'), 'utf8');
  const parsed: unknown = JSON.parse(raw.replace(/^\uFEFF/u, ''));
  if (!parsed || typeof parsed !== 'object') throw new Error('Некорректная конфигурация iPhone.');
  const values = parsed as Record<string, unknown>;
  const primary = parseDeviceEntry('iphone-11-pro-max', values, false);
  const rawDevices = values.devices && typeof values.devices === 'object' && !Array.isArray(values.devices)
    ? (values.devices as Record<string, Record<string, unknown>>)
    : {};
  const iphone11 = rawDevices['iphone-11-pro-max'] && typeof rawDevices['iphone-11-pro-max'] === 'object'
    ? parseDeviceEntry('iphone-11-pro-max', rawDevices['iphone-11-pro-max'], true)
    : primary;
  const iphone7Plus = rawDevices['iphone-7-plus'] && typeof rawDevices['iphone-7-plus'] === 'object'
    ? parseDeviceEntry('iphone-7-plus', rawDevices['iphone-7-plus'], true)
    : parseDeviceEntry('iphone-7-plus', {}, true);

  return {
    deviceKey: iphone11.deviceKey,
    label: iphone11.label,
    productType: iphone11.productType,
    udid: iphone11.udid,
    runnerBundleId: iphone11.runnerBundleId,
    mediaSeederBundleId: iphone11.mediaSeederBundleId,
    iosVersion: iphone11.iosVersion,
    pythonPath: path.join(dataRoot, 'runtime', 'Scripts', 'python.exe'),
    devices: {
      'iphone-11-pro-max': iphone11,
      'iphone-7-plus': iphone7Plus,
    },
  };
}

/** Auto-detect any installed MediaSeeder bundle ID on the connected USB iPhone. */
export async function discoverInstalledMediaSeederBundleId(
  pythonPath: string,
  udid: string,
): Promise<string | null> {
  if (!pythonPath || !udid) return null;
  try {
    const { stdout } = await execFileAsync(
      pythonPath,
      ['-m', 'pymobiledevice3', 'apps', 'list', '--udid', udid],
      { timeout: 15_000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
    );
    const parsed = JSON.parse(stdout) as Record<string, unknown>;
    const matches = Object.keys(parsed)
      .filter(bundleId => /mediaseeder/iu.test(bundleId) && /^[a-z0-9.-]+$/iu.test(bundleId));
    return matches[0] ?? null;
  } catch {
    return null;
  }
}

/** Persist a discovered MediaSeeder bundle ID into device-configuration.json for the target device. */
export async function persistDeviceMediaSeederBundleId(
  dataRoot: string,
  deviceKey: LocalDeviceKey,
  bundleId: string,
): Promise<void> {
  if (!dataRoot || !/^[a-z0-9.-]+$/iu.test(bundleId)) return;
  const configPath = path.join(dataRoot, 'device-configuration.json');
  const raw = await fs.readFile(configPath, 'utf8');
  const parsed = JSON.parse(raw.replace(/^\uFEFF/u, '')) as Record<string, unknown>;
  const devices = (parsed.devices && typeof parsed.devices === 'object' && !Array.isArray(parsed.devices)
    ? { ...(parsed.devices as Record<string, Record<string, unknown>>) }
    : {});
  const preset = getLocalDevicePreset(deviceKey);
  const primary = deviceKey === 'iphone-11-pro-max' ? {
    udid: parsed.udid, runnerBundleId: parsed.runnerBundleId, iosVersion: parsed.iosVersion,
  } : {};
  devices[deviceKey] = {
    label: preset.label,
    productType: preset.productType,
    udid: preset.defaultUdid,
    runnerBundleId: preset.defaultRunnerBundleId,
    iosVersion: preset.defaultIosVersion,
    ...primary,
    ...(devices[deviceKey] ?? {}),
    mediaSeederBundleId: bundleId,
  };
  parsed.devices = devices;
  if (deviceKey === 'iphone-11-pro-max') {
    parsed.mediaSeederBundleId = bundleId;
  }
  const temp = `${configPath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(temp, `${JSON.stringify(parsed, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
  try { await fs.rename(temp, configPath); }
  finally { await fs.rm(temp, { force: true }); }
}
