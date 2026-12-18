import { remote } from 'webdriverio';
import { writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

const driver = await remote({
  hostname: '127.0.0.1',
  port: 4723,
  path: '/',
  logLevel: 'warn',
  connectionRetryTimeout: 120_000,
  capabilities: {
    platformName: 'iOS',
    'appium:automationName': 'XCUITest',
    'appium:deviceName': 'iPhone 7 Plus',
    'appium:platformVersion': '15.8.5',
    'appium:udid': '28524b0cfd99874281c1f9cc998870c9f4137c2c',
    'appium:webDriverAgentUrl': 'http://127.0.0.1:8100',
    'appium:wdaRemotePort': 8100,
    'appium:noReset': true,
    'appium:newCommandTimeout': 120,
  },
});

try {
  console.log('Activating CyberGhost VPN...');
  await driver.executeScript('mobile: activateApp', [{ bundleId: 'com.cyberghostsrl.cyberghostvpn' }]);
  await new Promise(r => setTimeout(r, 2000));

  await mkdir('test-results/cyberghost-debug', { recursive: true });

  const screen1 = await driver.takeScreenshot();
  await writeFile('test-results/cyberghost-debug/screen1_main.png', Buffer.from(screen1, 'base64'));
  console.log('Captured screen1_main.png');

  const source1 = await driver.getPageSource();
  await writeFile('test-results/cyberghost-debug/source1_main.xml', source1, 'utf8');
  console.log('Dumped source1_main.xml');

  // Let's find all visible buttons and static texts on main screen
  const texts = await driver.$$('-ios predicate string:visible == 1');
  console.log(`Found ${texts.length} visible elements on CyberGhost main screen`);
  for (let i = 0; i < Math.min(texts.length, 30); i++) {
    const el = texts[i];
    const tag = await el.getTagName().catch(() => '');
    const label = await el.getAttribute('label').catch(() => '');
    const name = await el.getAttribute('name').catch(() => '');
    const value = await el.getAttribute('value').catch(() => '');
    const rect = await el.getRect().catch(() => ({}));
    console.log(`Element [${i}]: tag=${tag}, name=${name}, label=${label}, value=${value}, rect=${JSON.stringify(rect)}`);
  }

} finally {
  await driver.deleteSession();
}
