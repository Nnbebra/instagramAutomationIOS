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
  console.log('Checking for system alerts...');
  const laterBtn = await driver.$('-ios predicate string:label CONTAINS[c] "Позже" OR name CONTAINS[c] "Позже" OR label CONTAINS[c] "Later"');
  if (await laterBtn.isExisting()) {
    console.log('Found "Позже" button, clicking...');
    await laterBtn.click();
  } else {
    // Coordinate tap at (207, 422)
    console.log('Tapping "Позже" via coordinates (207, 422)...');
    await driver.performActions([{
      type: 'pointer',
      id: 'tap-later',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 207, y: 422 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
  }
  await new Promise(r => setTimeout(r, 2000));
  const b64 = await driver.takeScreenshot();
  await writeFile('C:/Users/hi Maxim/.gemini/antigravity-ide/brain/30aee26a-8bac-4040-ae54-a31576ba7a82/dismiss_alert_result.png', Buffer.from(b64, 'base64'));
  console.log('Saved dismiss_alert_result.png');
} finally {
  await driver.deleteSession();
}
