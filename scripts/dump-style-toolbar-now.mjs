// Dump the CURRENT style toolbar buttons (phone should still be in text mode).
import { remote } from 'webdriverio';
import { writeFile } from 'node:fs/promises';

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
  const xml = await driver.getPageSource();
  await writeFile('test-results/style-toolbar-current.xml', xml, 'utf8');
  const buttons = [...xml.matchAll(/<XCUIElementTypeButton[^>]*visible="true"[^>]*>/gu)];
  for (const b of buttons) {
    const tag = b[0];
    const name = tag.match(/name="([^"]*)"/u)?.[1] ?? '';
    const label = tag.match(/label="([^"]*)"/u)?.[1] ?? '';
    const x = tag.match(/ x="(\d+)"/u)?.[1] ?? '?';
    const y = tag.match(/ y="(\d+)"/u)?.[1] ?? '?';
    const w = tag.match(/ width="(\d+)"/u)?.[1] ?? '?';
    console.log(JSON.stringify({ name, label, x, y, w }));
  }
} finally {
  await driver.deleteSession().catch(() => {});
}
