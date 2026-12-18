import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { LocalRunStore } from './local-run-store.js';

it('starts without inherited accounts and binds saved settings to the configured iPhone without VPN rotation', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'local-run-store-'));
  const device = { udid: '00008030-001C042222A2802E', iosVersion: '27.2.1', runnerBundleId: 'com.example.wda.xctrunner', mediaSeederBundleId: 'com.example.mediaseeder', pythonPath: 'unused' };
  const store = new LocalRunStore(directory, device);
  try {
    await store.initialize();
    const initial = store.getSettings();
    expect(initial.activeProfileId).toBe('');
    expect(initial.profileSelectors).toEqual([]);
    expect(initial.useExistingPhotoLibraryMedia).toBe(false);
    await store.saveSettings({
      ...initial, deviceUdid: 'other-device', deviceModel: 'both-devices', autoSelectDevices: true,
      iphoneWdaUrl: 'http://another-device:8100', enableAirplaneModeIpRotation: true,
      vpnSwapProfileId: 'old-swap', profileVpnServers: { user: 'old-server' },
    });
    const saved = store.getSettings();
    expect(saved.deviceUdid).toBe(device.udid);
    expect(saved.deviceModel).toBe('iphone-7-plus');
    expect(saved.autoSelectDevices).toBe(false);
    expect(saved.iphoneWdaUrl).toBe('http://127.0.0.1:8100');
    expect(saved.mediaSeederBundleId).toBe(device.mediaSeederBundleId);
    expect(saved.enableAirplaneModeIpRotation).toBe(false);
    expect(saved.vpnSwapProfileId).toBe('');
    expect(saved.profileVpnServers).toEqual({});

    // Switching to iPhone 7 Plus preserves iPhone 11 Pro Max accounts and binds 7 Plus device settings.
    await store.saveSettings({
      ...saved,
      activeProfileId: 'wexblood3',
      localMainProfileId: '_manavoid__',
      profileSelectors: ['wexblood3', 'wexbloodsoftware'],
    });
    await store.saveSettings({
      ...store.getSettings(),
      localDeviceTarget: 'iphone-7-plus',
    });
    const on7Plus = store.getSettings();
    expect(on7Plus.localDeviceTarget).toBe('iphone-7-plus');
    expect(on7Plus.deviceUdid).toBe('28524b0cfd99874281c1f9cc998870c9f4137c2c');
    expect(on7Plus.deviceIosVersion).toBe('15.8.5');
    expect(on7Plus.localMainProfileId).toBe('');
    expect(on7Plus.activeProfileId).toBe('');
    expect(on7Plus.profileSelectors).toEqual([]);
    // Must re-validate through normalizeRunConfig cleanly without ZodError when localMainProfileId is empty.
    await expect(store.saveSettings(on7Plus)).resolves.toBeUndefined();

    await store.saveSettings({
      ...on7Plus,
      activeProfileId: 'wexblood67',
      profileSelectors: ['wexblood67', 'leah742621', 'rosyfairy8'],
    });
    await store.saveSettings({
      ...store.getSettings(),
      localDeviceTarget: 'iphone-11-pro-max',
    });
    const backOn11 = store.getSettings();
    expect(backOn11.localDeviceTarget).toBe('iphone-11-pro-max');
    expect(backOn11.deviceUdid).toBe('00008030-001C042222A2802E');
    expect(backOn11.activeProfileId).toBe('wexblood3');
    expect(backOn11.localMainProfileId).toBe('_manavoid__');
    expect(backOn11.profileSelectors).toEqual(['wexblood3', 'wexbloodsoftware']);
  } finally {
    for (const file of await fs.readdir(directory)) await fs.unlink(path.join(directory, file));
    await fs.rmdir(directory);
  }
});
