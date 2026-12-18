import { remote } from 'webdriverio';
import { discoverAvailableProfiles } from '../src/main/scenarios/account-switcher.js';

async function run() {
  console.log('Discovering all Instagram profiles currently logged in on device...');
  const driver = await remote({
    protocol: 'http',
    hostname: '127.0.0.1',
    port: 4723,
    path: '/',
    capabilities: {
      platformName: 'iOS',
      'appium:automationName': 'XCUITest',
      'appium:udid': '28524b0cfd99874281c1f9cc998870c9f4137c2c',
      'appium:bundleId': 'com.burbn.instagram',
      'appium:noReset': true,
    },
  });

  try {
    const context = {
      driver,
      config: {
        bundleId: 'com.burbn.instagram',
        activeProfileId: 'wexbloodsoftware1',
      },
      log: (level, msg) => console.log(`[${level}] ${msg}`),
    };

    const discovered = await discoverAvailableProfiles(context);
    console.log('\n======================================================');
    console.log('DISCOVERED PROFILES ON DEVICE:', discovered);
    console.log('======================================================\n');
  } finally {
    await driver.deleteSession().catch(() => {});
  }
}

run().catch(console.error);
