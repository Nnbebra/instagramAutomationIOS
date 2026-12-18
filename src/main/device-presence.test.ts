import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { detectConnectedDevices, selectConnectedDeviceModel } from './device-presence.js';
import { IPHONE_7_PLUS_PROFILE, IPAD_5TH_GEN_PROFILE } from './device-profile.js';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }));

const settings = {
  iphoneWdaUrl: 'http://127.0.0.1:8100',
  ipadWdaUrl: 'http://127.0.0.1:8101',
};

afterEach(() => vi.unstubAllGlobals());

describe('detectConnectedDevices', () => {
  it('selects both devices, one device, or blocks an empty stand', () => {
    expect(selectConnectedDeviceModel({ iphone: true, ipad: true })).toBe('both-devices');
    expect(selectConnectedDeviceModel({ iphone: true, ipad: false })).toBe('iphone-7-plus');
    expect(selectConnectedDeviceModel({ iphone: false, ipad: true })).toBe('ipad-5th-gen');
    expect(() => selectConnectedDeviceModel({ iphone: false, ipad: false })).toThrow('Не обнаружены');
  });
  it('recognizes each configured device through USB even when WDA is offline', async () => {
    vi.mocked(execFileSync).mockReturnValueOnce(`${IPHONE_7_PLUS_PROFILE.defaultUdid}\n${IPAD_5TH_GEN_PROFILE.defaultUdid}` as never);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    expect(await detectConnectedDevices(settings)).toEqual({ iphone: true, ipad: true });
  });

  it('does not mistake an iPad WDA response for an iPhone', async () => {
    vi.mocked(execFileSync).mockReturnValueOnce('' as never);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ value: { ready: true, device: 'iPad' } }),
    }));
    expect(await detectConnectedDevices(settings)).toEqual({ iphone: false, ipad: true });
  });
});
