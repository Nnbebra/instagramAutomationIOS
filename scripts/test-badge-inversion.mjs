import { remote } from 'webdriverio';
import fs from 'node:fs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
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
      'appium:noReset': true,
      'appium:autoDismissAlerts': true,
      'appium:newCommandTimeout': 300,
    },
  });

  try {
    const { width, height } = await driver.getWindowSize();
    console.log(`Window size: ${width}x${height}`);

    // Tap on the "Brutal" sticker to enter text editor mode
    console.log('Tapping Brutal sticker or Aa to enter text editor...');
    const sticker = await driver.$('-ios predicate string:(type == "XCUIElementTypeStaticText" OR type == "XCUIElementTypeTextView" OR type == "XCUIElementTypeOther") AND (value CONTAINS[c] "Brutal" OR label CONTAINS[c] "Brutal" OR name CONTAINS[c] "Brutal") AND visible == 1').catch(() => null);
    if (sticker && await sticker.isDisplayed().catch(() => false)) {
      await sticker.click();
    } else {
      // Tap at center of screen
      await driver.performActions([{
        type: 'pointer', id: 'tap_sticker', parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.74) },
          { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
        ]
      }]);
      await driver.releaseActions();
    }
    await sleep(2000);

    const shot1 = await driver.takeScreenshot();
    fs.writeFileSync('test-results/clean-publish-styler/probe_01_editor_opened.png', Buffer.from(shot1, 'base64'));
    console.log('Saved probe_01_editor_opened.png');

    // Let's tap Slot 5 [[A]] (x: 322 or ~320, y: 375 pt)
    console.log('Tapping Slot 5 [[A]] again to see if badge toggles to inverted/white background...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_slot5', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 320, y: 375 },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(1500);

    const shot2 = await driver.takeScreenshot();
    fs.writeFileSync('test-results/clean-publish-styler/probe_02_after_slot5_second_tap.png', Buffer.from(shot2, 'base64'));
    console.log('Saved probe_02_after_slot5_second_tap.png');

    // Let's tap Slot 5 [[A]] a THIRD time to see its cycle
    console.log('Tapping Slot 5 [[A]] a 3rd time to see full cycle...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_slot5_3', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 320, y: 375 },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(1500);

    const shot3 = await driver.takeScreenshot();
    fs.writeFileSync('test-results/clean-publish-styler/probe_03_after_slot5_third_tap.png', Buffer.from(shot3, 'base64'));
    console.log('Saved probe_03_after_slot5_third_tap.png');

    // Also let's check Slot 2 (Color wheel) at (x: 155, y: 375 pt)
    console.log('Tapping Slot 2 [Color Wheel] at (155, 375)...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_color_wheel', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 155, y: 375 },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(1500);

    const shot4 = await driver.takeScreenshot();
    fs.writeFileSync('test-results/clean-publish-styler/probe_04_after_color_wheel.png', Buffer.from(shot4, 'base64'));
    console.log('Saved probe_04_after_color_wheel.png');

  } finally {
    await driver.deleteSession().catch(() => {});
  }
}

main().catch(console.error);
