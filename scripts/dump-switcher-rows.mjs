/**
 * Dump the account switcher sheet XML to inspect real accessibility
 * attributes of account rows (needed to fix ensureActiveProfile matching).
 */
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { remote } from 'webdriverio';

const OUT = path.resolve('test-results', 'crosspromo-verify-2026-08-29');

const driver = await remote({
  hostname: '127.0.0.1', port: 4723, path: '/', logLevel: 'error',
  capabilities: {
    platformName: 'iOS',
    'appium:automationName': 'XCUITest',
    'appium:deviceName': 'iPhone 7 Plus',
    'appium:platformVersion': '15.8.5',
    'appium:udid': '28524b0cfd99874281c1f9cc998870c9f4137c2c',
    'appium:webDriverAgentUrl': 'http://127.0.0.1:8100',
    'appium:wdaRemotePort': 8100,
    'appium:noReset': true,
    'appium:newCommandTimeout': 300,
  },
});

try {
  await driver.executeScript('mobile: activateApp', [{ bundleId: 'com.burbn.instagram' }]);
  await new Promise(r => setTimeout(r, 2500));

  // Open the account switcher sheet via long-press on the profile tab.
  const profileTab = await driver.$('~profile-tab');
  const loc = await profileTab.getLocation().catch(() => ({ x: 375, y: 710 }));
  const size = await profileTab.getSize().catch(() => ({ width: 40, height: 40 }));
  const x = Math.round(loc.x + size.width / 2);
  const y = Math.round(loc.y + size.height / 2);
  await driver.performActions([{
    type: 'pointer', id: 'long_press_profile', parameters: { pointerType: 'touch' },
    actions: [
      { type: 'pointerMove', duration: 0, x, y },
      { type: 'pointerDown', button: 0 },
      { type: 'pause', duration: 1200 },
      { type: 'pointerUp', button: 0 },
    ],
  }]);
  await driver.releaseActions();
  await new Promise(r => setTimeout(r, 2000));

  const source = await driver.getPageSource();
  await writeFile(path.join(OUT, 'switcher-sheet.xml'), source, 'utf8');
  // Extract just the rows mentioning wexblood for quick reading.
  const rows = source.match(/<XCUIElementType(?:Cell|Button)[^>]*wexblood[^>]*>/gu) ?? [];
  console.log(`Found ${rows.length} elements mentioning wexblood:`);
  for (const row of rows.slice(0, 20)) console.log(row.slice(0, 400));
} finally {
  await driver.deleteSession().catch(() => {});
}
