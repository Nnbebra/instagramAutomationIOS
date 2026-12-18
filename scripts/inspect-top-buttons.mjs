import { remote } from 'webdriverio';
import path from 'node:path';
import { writeFile } from 'node:fs/promises';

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
    'appium:noReset': true,
  }
});

try {
  await driver.activateApp('com.burbn.instagram');
  await new Promise(r => setTimeout(r, 2000));
  
  // Go to profile tab
  const { width, height } = await driver.getWindowSize();
  await driver.performActions([{
    type: 'pointer',
    id: 'tab-prof',
    parameters: { pointerType: 'touch' },
    actions: [
      { type: 'pointerMove', duration: 0, x: Math.round(width * 0.90), y: Math.round(height * 0.96) },
      { type: 'pointerDown', button: 0 },
      { type: 'pause', duration: 80 },
      { type: 'pointerUp', button: 0 },
    ]
  }]);
  await driver.releaseActions();
  await new Promise(r => setTimeout(r, 2000));

  const buttons = await driver.$$('-ios predicate string:type == "XCUIElementTypeButton" AND visible == 1');
  console.log('--- ALL VISIBLE BUTTONS IN TOP REGION ---');
  for (const b of buttons) {
    const loc = await b.getLocation();
    if (loc.y < 120) {
      const [name, label] = await Promise.all([
        b.getAttribute('name').catch(() => null),
        b.getAttribute('label').catch(() => null),
      ]);
      console.log('Button:', { name, label, x: loc.x, y: loc.y });
    }
  }

  // Now tap the top-left "+" at x: 28, y: 58
  console.log('Tapping top-left "+" at x: 28, y: 58...');
  await driver.performActions([{
    type: 'pointer',
    id: 'top-plus',
    parameters: { pointerType: 'touch' },
    actions: [
      { type: 'pointerMove', duration: 0, x: 28, y: 58 },
      { type: 'pointerDown', button: 0 },
      { type: 'pause', duration: 100 },
      { type: 'pointerUp', button: 0 },
    ]
  }]);
  await driver.releaseActions();
  await new Promise(r => setTimeout(r, 2500));

  // Capture screenshot after tapping "+"
  const ARTIFACTS_DIR = 'C:/Users/Costa Del Sol/.gemini/antigravity-ide/brain/f3673b7e-5a03-4904-9c86-66f495b6d102';
  const afterPlusBase64 = await driver.takeScreenshot();
  await writeFile(path.join(ARTIFACTS_DIR, 'live_after_plus_tap.png'), Buffer.from(afterPlusBase64, 'base64'));
  console.log('Captured live_after_plus_tap.png!');

  // Check what appeared (sheet with "Публикация", "Видео Reels", "История" etc.)
  const sheetCells = await driver.$$('-ios predicate string:(type == "XCUIElementTypeCell" OR type == "XCUIElementTypeButton") AND visible == 1');
  console.log('--- ITEMS VISIBLE AFTER TAP ---');
  for (const c of sheetCells) {
    const [name, label] = await Promise.all([
      c.getAttribute('name').catch(() => null),
      c.getAttribute('label').catch(() => null),
    ]);
    const loc = await c.getLocation();
    if (name || label) {
      console.log('Item:', { name, label, x: loc.x, y: loc.y });
    }
  }
} finally {
  await driver.deleteSession();
}
