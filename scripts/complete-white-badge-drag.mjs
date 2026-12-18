import { remote } from 'webdriverio';
import fs from 'node:fs';
import path from 'node:path';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run() {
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
      'appium:newCommandTimeout': 180,
    },
  });

  try {
    const { width, height } = await driver.getWindowSize();

    // 1. Tap Slot 5 (x: 315, y: 375) to engage the solid white badge
    console.log('1. Engaging solid white background badge (Slot 5)...');
    await driver.performActions([{
      type: 'pointer', id: 'engage_badge', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 315, y: 375 },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(1500);

    let shot = await driver.takeScreenshot();
    fs.writeFileSync('test-results/clean-publish-styler/final_01_white_badge_confirmed.png', Buffer.from(shot, 'base64'));
    console.log('Saved final_01_white_badge_confirmed.png');

    // 2. Tap "Готово" button in top-right (x: 370, y: 35 pt)
    console.log('2. Tapping "Готово"...');
    const doneBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Готово" OR label == "Готово" OR name == "Done" OR label == "Done") AND visible == 1').catch(() => null);
    if (doneBtn && await doneBtn.isDisplayed().catch(() => false)) {
      await doneBtn.click();
    } else {
      await driver.performActions([{
        type: 'pointer', id: 'tap_done', parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.90), y: 35 },
          { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
        ]
      }]);
      await driver.releaseActions();
    }
    await sleep(2000);

    shot = await driver.takeScreenshot();
    fs.writeFileSync('test-results/clean-publish-styler/final_02_after_done.png', Buffer.from(shot, 'base64'));
    console.log('Saved final_02_after_done.png');

    // 3. Detect sticker element and drag strictly vertically to lower third
    console.log('3. Detecting sticker center...');
    let startX = Math.round(width * 0.50);
    let startY = Math.round(height * 0.46);

    const stickerEl = await driver.$('-ios predicate string:(type == "XCUIElementTypeStaticText" OR type == "XCUIElementTypeTextView" OR type == "XCUIElementTypeOther") AND (value CONTAINS[c] "Brutal" OR label CONTAINS[c] "Brutal" OR name CONTAINS[c] "Brutal") AND visible == 1').catch(() => null);
    if (stickerEl && await stickerEl.isDisplayed().catch(() => false)) {
      const loc = await stickerEl.getLocation().catch(() => null);
      const sz = await stickerEl.getSize().catch(() => null);
      if (loc && sz && sz.width > 0 && sz.height > 0 && loc.y < height * 0.65) {
        startX = Math.round(loc.x + sz.width / 2);
        startY = Math.round(loc.y + sz.height / 2);
        console.log(`Sticker element detected at (${loc.x}, ${loc.y}, ${sz.width}x${sz.height}) -> center (${startX}, ${startY})`);
      }
    }

    const targetY = Math.round(height * 0.74);
    console.log(`Dragging sticker strictly vertically from (${startX}, ${startY}) to (${startX}, ${targetY})...`);
    await driver.performActions([{
      type: 'pointer', id: 'drag_sticker', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: startX, y: startY },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 600 },
        { type: 'pointerMove', duration: 150, x: startX, y: Math.round(startY + (targetY - startY) * 0.3) },
        { type: 'pointerMove', duration: 150, x: startX, y: Math.round(startY + (targetY - startY) * 0.6) },
        { type: 'pointerMove', duration: 200, x: startX, y: targetY },
        { type: 'pause', duration: 300 },
        { type: 'pointerUp', button: 0 },
      ]
    }]);
    await driver.releaseActions();
    await sleep(2500);

    shot = await driver.takeScreenshot();
    fs.writeFileSync('test-results/clean-publish-styler/final_03_sticker_lower_third_white_badge.png', Buffer.from(shot, 'base64'));
    console.log('Saved final_03_sticker_lower_third_white_badge.png');

    console.log('Execution finished successfully!');
  } finally {
    await driver.deleteSession().catch(() => {});
  }
}

run().catch((e) => console.error(e.message));
