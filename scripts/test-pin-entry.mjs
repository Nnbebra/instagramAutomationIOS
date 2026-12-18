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

async function snap(name) {
  const b64 = await driver.takeScreenshot();
  await writeFile(`C:/Users/hi Maxim/.gemini/antigravity-ide/brain/30aee26a-8bac-4040-ae54-a31576ba7a82/${name}.png`, Buffer.from(b64, 'base64'));
  console.log(`[Snap] ${name}.png saved`);
}

try {
  // 1. Wake screen by pressing home once
  console.log('1. Wake screen (home press)...');
  await driver.executeScript('mobile: pressButton', [{ name: 'home' }]);
  await new Promise(r => setTimeout(r, 1000));
  await snap('test_wake');

  // 2. Press home button again to trigger PIN pad
  console.log('2. Press home button 2nd time to trigger PIN...');
  await driver.executeScript('mobile: pressButton', [{ name: 'home' }]);
  await new Promise(r => setTimeout(r, 1000));
  await snap('test_after_home2');

  // Check if call-to-action label exists
  const cta = await driver.$('~call-to-action-label');
  if (await cta.isExisting()) {
    console.log('Tapping call-to-action-label...');
    await cta.click().catch(() => {});
    await new Promise(r => setTimeout(r, 1000));
    await snap('test_after_cta_click');
  }

  // Also try coordinate tap at bottom center (207, 683)
  console.log('Tapping (207, 683)...');
  await driver.performActions([{
    type: 'pointer',
    id: 'tap-cta',
    parameters: { pointerType: 'touch' },
    actions: [
      { type: 'pointerMove', duration: 0, x: 207, y: 683 },
      { type: 'pointerDown', button: 0 },
      { type: 'pause', duration: 80 },
      { type: 'pointerUp', button: 0 },
    ],
  }]);
  await driver.releaseActions();
  await new Promise(r => setTimeout(r, 1000));
  await snap('test_after_cta_coord');

  // Dump page source to see if keypad is now present
  const source = await driver.getPageSource();
  const hasKey1 = source.includes('name="1"') || source.includes('label="1"');
  console.log('Does source have key "1"?:', hasKey1);
  if (hasKey1) {
    console.log('Entering passcode 635026...');
    for (const d of '635026'.split('')) {
      const el = await driver.$(`-ios predicate string:(type == "XCUIElementTypeKey" OR type == "XCUIElementTypeButton") AND (name == "${d}" OR label == "${d}")`);
      if (await el.isExisting()) {
        await el.click();
        await new Promise(r => setTimeout(r, 300));
      }
    }
    await new Promise(r => setTimeout(r, 1500));
    await snap('test_after_passcode');
  }
} finally {
  await driver.deleteSession();
}
