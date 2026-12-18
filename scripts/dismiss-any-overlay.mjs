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
  // 1. Check all possible dismiss buttons in suggestions / setup modals
  const selectors = [
    '-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "Пропустить" OR label CONTAINS[c] "Пропустить")',
    '-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "Не сейчас" OR label CONTAINS[c] "Не сейчас")',
    '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "close-button" OR name == "Закрыть" OR label == "Закрыть" OR name == "dismiss")',
    '~Пропустить',
    '~Не сейчас',
    '~Закрыть',
  ];

  for (const s of selectors) {
    try {
      const el = await driver.$(s);
      if (await el.isDisplayed().catch(() => false)) {
        console.log(`Clicking dismiss button: ${s}`);
        await el.click();
        await new Promise(r => setTimeout(r, 1500));
      }
    } catch {}
  }

  // 2. Coordinate fallback: tap top left X (75, 58) or top right 'Пропустить' (345, 58)
  console.log('Tapping top right (345, 58)...');
  await driver.performActions([{
    type: 'pointer', id: 'tap-top-right', parameters: { pointerType: 'touch' },
    actions: [
      { type: 'pointerMove', duration: 0, x: 345, y: 58 },
      { type: 'pointerDown', button: 0 },
      { type: 'pause', duration: 100 },
      { type: 'pointerUp', button: 0 }
    ]
  }]);
  await driver.releaseActions();
  await new Promise(r => setTimeout(r, 2000));

  const ss = await driver.takeScreenshot();
  await fs.writeFile('test-results/warmup-publish-proof/after_dismiss_all.png', Buffer.from(ss, 'base64'));
  console.log('Saved after_dismiss_all.png');
} finally {
  await driver.deleteSession();
}
