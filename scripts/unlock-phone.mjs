import { remote } from 'webdriverio';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';

const ARTIFACT_DIR = 'C:/Users/hi Maxim/.gemini/antigravity-ide/brain/30aee26a-8bac-4040-ae54-a31576ba7a82';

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

async function snap(name) {
  const b64 = await driver.takeScreenshot();
  await writeFile(path.join(ARTIFACT_DIR, `${name}.png`), Buffer.from(b64, 'base64'));
  console.log(`[Snap] ${name}.png saved`);
}

try {
  const { width, height } = await driver.getWindowSize();
  console.log(`Window size: ${width}x${height}`);

  // 1. Press home to trigger passcode screen
  console.log('Pressing home button...');
  await driver.executeScript('mobile: pressButton', [{ name: 'home' }]);
  await new Promise(r => setTimeout(r, 1200));
  await snap('unlock_step1_after_home');

  // Check if keypad is visible (keys 0-9)
  let keypadVisible = await driver.$('-ios predicate string:type == "XCUIElementTypeKey" AND name == "1" AND visible == 1').isDisplayed().catch(() => false);
  console.log('Keypad visible after Home 1:', keypadVisible);

  if (!keypadVisible) {
    // On iPhone 7 Plus with notification: press home again or swipe up
    console.log('Pressing home button 2nd time...');
    await driver.executeScript('mobile: pressButton', [{ name: 'home' }]);
    await new Promise(r => setTimeout(r, 1200));
    await snap('unlock_step2_after_home2');
    keypadVisible = await driver.$('-ios predicate string:type == "XCUIElementTypeKey" AND name == "1" AND visible == 1').isDisplayed().catch(() => false);
    console.log('Keypad visible after Home 2:', keypadVisible);
  }

  if (!keypadVisible) {
    // Swipe up
    console.log('Swiping up from bottom to reveal passcode...');
    await driver.performActions([{
      type: 'pointer',
      id: 'swipe-keypad',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.85) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerMove', duration: 250, x: Math.round(width * 0.5), y: Math.round(height * 0.25) },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await new Promise(r => setTimeout(r, 1200));
    await snap('unlock_step3_after_swipe');
  }

  // Type passcode 635026
  console.log('Typing passcode digits 6 3 5 0 2 6...');
  for (const digit of '635026'.split('')) {
    const key = await driver.$(`-ios predicate string:(type == "XCUIElementTypeKey" OR type == "XCUIElementTypeButton") AND (name == "${digit}" OR label == "${digit}") AND visible == 1`);
    if (await key.isExisting() && await key.isDisplayed().catch(() => false)) {
      await key.click();
      await new Promise(r => setTimeout(r, 350));
    }
  }

  await new Promise(r => setTimeout(r, 2000));
  await snap('unlock_step4_after_passcode');

  const locked = await driver.isLocked().catch(() => false);
  console.log('Is device locked now?:', locked);
} finally {
  await driver.deleteSession();
}
