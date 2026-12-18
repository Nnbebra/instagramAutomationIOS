import { execFileSync } from 'node:child_process';
import type { RunConfig } from '../shared/types.js';
import { IPAD_5TH_GEN_PROFILE, IPHONE_7_PLUS_PROFILE } from './device-profile.js';

export interface ConnectedDevices {
  iphone: boolean;
  ipad: boolean;
}

export function selectConnectedDeviceModel(connected: ConnectedDevices): NonNullable<RunConfig['deviceModel']> {
  if (connected.iphone && connected.ipad) return 'both-devices';
  if (connected.iphone) return 'iphone-7-plus';
  if (connected.ipad) return 'ipad-5th-gen';
  throw new Error('Не обнаружены iPhone или iPad. Проверьте USB/WDA перед запуском.');
}

/** Read-only discovery. A device may be reachable through USB or its configured WDA endpoint. */
export async function detectConnectedDevices(settings: Pick<RunConfig, 'iphoneWdaUrl' | 'ipadWdaUrl'>): Promise<ConnectedDevices> {
  let usbList = '';
  try {
    usbList = execFileSync(process.platform === 'win32' ? 'py' : 'tidevice',
      process.platform === 'win32' ? ['-m', 'tidevice', 'list'] : ['list'],
      { timeout: 4_000, encoding: 'utf8' });
  } catch { /* WDA may still be reachable over Wi-Fi. */ }

  const probe = async (url: string, expected: 'iphone' | 'ipad'): Promise<boolean> => {
    try {
      const response = await fetch(`${url.replace(/\/+$/, '')}/status`, { signal: AbortSignal.timeout(2_000) });
      if (!response.ok) return false;
      const body = await response.json() as { value?: { ready?: boolean; device?: string } };
      const name = body.value?.device?.toLowerCase();
      return body.value?.ready === true && (!name || (name.includes('ipad') === (expected === 'ipad')));
    } catch { return false; }
  };

  const [iphoneWda, ipadWda] = await Promise.all([
    probe(settings.iphoneWdaUrl || 'http://127.0.0.1:8100', 'iphone'),
    probe(settings.ipadWdaUrl || 'http://127.0.0.1:8101', 'ipad'),
  ]);
  return {
    iphone: iphoneWda || usbList.includes(IPHONE_7_PLUS_PROFILE.defaultUdid),
    ipad: ipadWda || usbList.includes(IPAD_5TH_GEN_PROFILE.defaultUdid),
  };
}
