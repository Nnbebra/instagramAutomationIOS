import { remote } from 'webdriverio';
import { writeFile } from 'node:fs/promises';

const driver = await remote({
  hostname: '127.0.0.1',
  port: 4723,
  path: '/',
  logLevel: 'error',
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
  const isLocked = await driver.isLocked();
  console.log('isLocked():', isLocked);

  // Let's check mobile: unlock
  console.log('Trying mobile: unlock with passcode 635026...');
  try {
    const res = await driver.executeScript('mobile: unlock', [{ passcode: '635026' }]);
    console.log('mobile: unlock result:', res);
  } catch (err) {
    console.log('mobile: unlock error:', err.message);
  }

  const isLockedAfter = await driver.isLocked();
  console.log('isLockedAfter:', isLockedAfter);

  const b64 = await driver.takeScreenshot();
  await writeFile('C:/Users/hi Maxim/.gemini/antigravity-ide/brain/30aee26a-8bac-4040-ae54-a31576ba7a82/lock_diag.png', Buffer.from(b64, 'base64'));
  console.log('Saved lock_diag.png');

  // Check what elements are on screen
  const source = await driver.getPageSource();
  await writeFile('C:/Users/hi Maxim/.gemini/antigravity-ide/brain/30aee26a-8bac-4040-ae54-a31576ba7a82/lock_source.xml', source);
  console.log('Saved lock_source.xml (length:', source.length, ')');

} finally {
  await driver.deleteSession();
}
