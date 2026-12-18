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
  const source = await driver.getPageSource();
  console.log('Source length:', source.length);
  // Find visible buttons/tabs
  const matches = source.match(/name="([^"]+)"|label="([^"]+)"/g) || [];
  console.log('Sample labels/names:', Array.from(new Set(matches.slice(0, 30))));
} finally {
  await driver.deleteSession();
}
