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
  // Wake screen
  await driver.executeScript('mobile: pressButton', [{ name: 'home' }]);
  await new Promise(r => setTimeout(r, 1000));

  // Tap notification at (200, 360)
  console.log('Tapping notification at (200, 360)...');
  await driver.performActions([{
    type: 'pointer',
    id: 'tap-notif',
    parameters: { pointerType: 'touch' },
    actions: [
      { type: 'pointerMove', duration: 0, x: 200, y: 360 },
      { type: 'pointerDown', button: 0 },
      { type: 'pause', duration: 100 },
      { type: 'pointerUp', button: 0 },
    ],
  }]);
  await driver.releaseActions();
  await new Promise(r => setTimeout(r, 1500));
  await snap('unlock_touchid_screen');

  // Tap "Код-пароль" at (207, 440)
  console.log('Tapping "Код-пароль" at (207, 440)...');
  await driver.performActions([{
    type: 'pointer',
    id: 'tap-passcode-btn',
    parameters: { pointerType: 'touch' },
    actions: [
      { type: 'pointerMove', duration: 0, x: 207, y: 440 },
      { type: 'pointerDown', button: 0 },
      { type: 'pause', duration: 100 },
      { type: 'pointerUp', button: 0 },
    ],
  }]);
  await driver.releaseActions();
  await new Promise(r => setTimeout(r, 1500));
  await snap('unlock_keypad_screen');

  // Tap digits 6 3 5 0 2 6
  console.log('Entering passcode digits: 6 3 5 0 2 6...');
  // Let's find keys or coordinate taps
  // On iOS keypad:
  // Row 1: 1 (x: 104), 2 (x: 207), 3 (x: 310) -> y: 320
  // Row 2: 4 (x: 104), 5 (x: 207), 6 (x: 310) -> y: 395
  // Row 3: 7 (x: 104), 8 (x: 207), 9 (x: 310) -> y: 470
  // Row 4:            0 (x: 207)               -> y: 545
  const keypadCoords = {
    '1': { x: 104, y: 320 },
    '2': { x: 207, y: 320 },
    '3': { x: 310, y: 320 },
    '4': { x: 104, y: 395 },
    '5': { x: 207, y: 395 },
    '6': { x: 310, y: 395 },
    '7': { x: 104, y: 470 },
    '8': { x: 207, y: 470 },
    '9': { x: 310, y: 470 },
    '0': { x: 207, y: 545 },
  };

  // Try element search first, fallback to keypadCoords
  for (const digit of '635026'.split('')) {
    const key = await driver.$(`-ios predicate string:(type == "XCUIElementTypeKey" OR type == "XCUIElementTypeButton") AND (name == "${digit}" OR label == "${digit}") AND visible == 1`);
    if (await key.isExisting() && await key.isDisplayed().catch(() => false)) {
      console.log(`Tapping key "${digit}" via element`);
      await key.click();
    } else {
      const pt = keypadCoords[digit];
      console.log(`Tapping key "${digit}" via coords (${pt.x}, ${pt.y})`);
      await driver.performActions([{
        type: 'pointer',
        id: `tap-${digit}`,
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: pt.x, y: pt.y },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 80 },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();
    }
    await new Promise(r => setTimeout(r, 350));
  }

  await new Promise(r => setTimeout(r, 2000));
  await snap('unlock_after_digits');

  // Check if unlocked
  const isLocked = await driver.isLocked().catch(() => false);
  console.log('Is device locked now?:', isLocked);

  // Press Home to return to SpringBoard
  await driver.executeScript('mobile: pressButton', [{ name: 'home' }]);
  await new Promise(r => setTimeout(r, 1500));
  await snap('unlock_springboard');

} finally {
  await driver.deleteSession();
}
