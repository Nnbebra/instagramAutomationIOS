import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { loadLocalIphoneConfig, resolveLocalDeviceConfig, persistDeviceMediaSeederBundleId } from './local-iphone-config.js';

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map(async directory => {
    await fs.unlink(path.join(directory, 'device-configuration.json'));
    await fs.rmdir(directory);
  }));
});

it('rejects missing device identity instead of falling back to another device', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'local-iphone-config-test-'));
  directories.push(directory);
  await fs.writeFile(path.join(directory, 'device-configuration.json'), JSON.stringify({
    runnerBundleId: 'com.example.WebDriverAgentRunner.xctrunner',
    iosVersion: '27.2.1',
  }));
  await expect(loadLocalIphoneConfig(directory)).rejects.toThrow('параметры устройства');
});

it('resolves iPhone 11 Pro Max and iPhone 7 Plus targets from single or fleet device configuration', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'local-iphone-config-test-'));
  directories.push(directory);
  await fs.writeFile(path.join(directory, 'device-configuration.json'), JSON.stringify({
    udid: '00008030-001C042222A2802E',
    runnerBundleId: 'com.iphone11local.wda.xctrunner',
    mediaSeederBundleId: 'com.iphone11local.mediaseeder',
    iosVersion: '27.2.1',
    devices: {
      'iphone-7-plus': {
        udid: '28524b0cfd99874281c1f9cc998870c9f4137c2c',
        runnerBundleId: 'com.himaksim.WebDriverAgentRunner.xctrunner',
        mediaSeederBundleId: 'com.himaksim.MediaSeeder',
        iosVersion: '15.8.5',
      },
    },
  }));
  const loaded = await loadLocalIphoneConfig(directory);
  expect(loaded.productType).toBe('iPhone12,5');
  const iphone7 = resolveLocalDeviceConfig(loaded, 'iphone-7-plus');
  expect(iphone7.deviceKey).toBe('iphone-7-plus');
  expect(iphone7.productType).toBe('iPhone9,4');
  expect(iphone7.udid).toBe('28524b0cfd99874281c1f9cc998870c9f4137c2c');
  expect(iphone7.iosVersion).toBe('15.8.5');
  expect(iphone7.runnerBundleId).toBe('com.himaksim.WebDriverAgentRunner.xctrunner');
});

it('accepts sideloaded xctrunner bundle IDs with trailing Apple Team ID suffix', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'local-iphone-config-test-'));
  directories.push(directory);
  await fs.writeFile(path.join(directory, 'device-configuration.json'), JSON.stringify({
    udid: '00008030-001C042222A2802E',
    runnerBundleId: 'com.iphone11local.wda2590527eff6748a9a60e359e26a0b2b5.xctrunner.N78P6TQSJA',
    mediaSeederBundleId: 'com.iphone11local.mediaseederd1cf633bb34b4f44a70397826b224165',
    iosVersion: '27.2.1',
  }));
  const loaded = await loadLocalIphoneConfig(directory);
  expect(loaded.runnerBundleId).toBe('com.iphone11local.wda2590527eff6748a9a60e359e26a0b2b5.xctrunner.N78P6TQSJA');
});

it('repairs only the selected app while keeping the primary WDA identity', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'flow-seeder-'));
  directories.push(root);
  const primary = {
    udid: '00008030-001C042222A2802E', runnerBundleId: 'com.test.wda.xctrunner.NEWTEAM',
    iosVersion: '27.2.1', mediaSeederBundleId: 'com.iphone11local.mediaseeder',
  };
  await fs.writeFile(path.join(root, 'device-configuration.json'), JSON.stringify(primary));
  await persistDeviceMediaSeederBundleId(root, 'iphone-11-pro-max', 'com.himaksim.MediaSeeder.NEW');
  await persistDeviceMediaSeederBundleId(root, 'iphone-7-plus', 'com.himaksim.MediaSeeder.OTHER');
  const current = await loadLocalIphoneConfig(root);
  expect(current).toMatchObject({ ...primary, mediaSeederBundleId: 'com.himaksim.MediaSeeder.NEW' });
  expect(current.devices['iphone-7-plus'].mediaSeederBundleId).toBe('com.himaksim.MediaSeeder.OTHER');
});
