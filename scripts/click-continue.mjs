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
  console.log('Clicking Продолжить on Reels modal...');
  const continueBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "Продолжить" OR label CONTAINS[c] "Продолжить") AND visible == 1');
  if (await continueBtn.isDisplayed().catch(() => false)) {
    console.log('Found via selector, clicking...');
    await continueBtn.click();
  } else {
    console.log('Tapping coordinate (207, 855)...');
    await driver.performActions([{
      type: 'pointer', id: 'tap-continue', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 207, y: 650 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
  }
  await new Promise(r => setTimeout(r, 2500));

  const ss = await driver.takeScreenshot();
  await fs.writeFile('test-results/warmup-publish-proof/after_modal_continue.png', Buffer.from(ss, 'base64'));
  console.log('Saved after_modal_continue.png');
} finally {
  await driver.deleteSession();
}
