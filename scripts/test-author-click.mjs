import { remote } from 'webdriverio';

const driver = await remote({
  hostname: '127.0.0.1',
  port: 4723,
  path: '/',
  logLevel: 'warn',
  capabilities: {
    platformName: 'iOS',
    'appium:automationName': 'XCUITest',
    'appium:deviceName': 'iPhone 7 Plus',
    'appium:platformVersion': '15.8.5',
    'appium:udid': '28524b0cfd99874281c1f9cc998870c9f4137c2c',
    'appium:webDriverAgentUrl': 'http://127.0.0.1:8100',
    'appium:wdaRemotePort': 8100,
    'appium:noReset': true,
  },
});

try {
  const el = await driver.$('-ios predicate string:name CONTAINS[c] "Автор видео"');
  console.log('Location:', await el.getLocation());
  console.log('Size:', await el.getSize());
  await el.click();
  await new Promise(r => setTimeout(r, 2000));
  const src = await driver.getPageSource();
  const hasProfileHeader = src.includes('profile') || src.includes('публикац') || src.includes('подписчик');
  console.log('Has profile markers:', hasProfileHeader);
  // Find buttons on new screen
  const matches = src.match(/name="([^"]+)"/g) || [];
  console.log('Top buttons on new screen:', Array.from(new Set(matches)).slice(0, 15));
} finally {
  await driver.deleteSession();
}
