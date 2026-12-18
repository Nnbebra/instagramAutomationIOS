import { remote } from 'webdriverio';
import fs from 'fs/promises';

const driver = await remote({
  hostname: '127.0.0.1', port: 4723, path: '/', logLevel: 'error',
  capabilities: {
    platformName: 'iOS', 'appium:automationName': 'XCUITest',
    'appium:udid': '28524b0cfd99874281c1f9cc998870c9f4137c2c',
    'appium:webDriverAgentUrl': 'http://127.0.0.1:8100',
    'appium:wdaRemotePort': 8100, 'appium:noReset': true
  }
});

try {
  // Tap top-left back button '<' to exit Reels viewer
  console.log('Tapping back button < (25, 58)...');
  await driver.performActions([{
    type: 'pointer', id: 'tap-back', parameters: { pointerType: 'touch' },
    actions: [
      { type: 'pointerMove', duration: 0, x: 25, y: 58 },
      { type: 'pointerDown', button: 0 },
      { type: 'pause', duration: 100 },
      { type: 'pointerUp', button: 0 }
    ]
  }]);
  await driver.releaseActions();
  await new Promise(r => setTimeout(r, 2000));

  // Now tap Profile tab (375, 695)
  console.log('Tapping Profile tab (375, 695)...');
  const profileTab = await driver.$('~profile-tab');
  if (await profileTab.isDisplayed().catch(() => false)) {
    await profileTab.click();
  } else {
    await driver.performActions([{
      type: 'pointer', id: 'tap-profile', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 375, y: 695 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
  }
  await new Promise(r => setTimeout(r, 2500));

  const ss = await driver.takeScreenshot();
  await fs.writeFile('test-results/warmup-publish-proof/sheet_dismissed_check7.png', Buffer.from(ss, 'base64'));
  console.log('Saved sheet_dismissed_check7.png');
} finally {
  await driver.deleteSession();
}
