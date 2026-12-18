import fs from 'node:fs';
import path from 'node:path';
import { remote } from 'webdriverio';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const outDir = 'test-results/live-test-text-styler';
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

  console.log('=== CONNECTING APPIUM DRIVER ===');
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
      'appium:autoDismissAlerts': true,
      'appium:newCommandTimeout': 300,
    },
  });

  try {
    const { width, height } = await driver.getWindowSize();
    console.log(`Device screen dimensions: ${width}x${height}`);

    console.log('1. Activating Instagram...');
    await driver.activateApp('com.burbn.instagram');
    await sleep(2500);

    // Dismiss any modal by tapping top backdrop
    await driver.performActions([{
      type: 'pointer', id: 'dismiss_any', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.15) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(1500);

    // Go to Profile tab (x: 90%, y: 95%)
    console.log('2. Navigating to Profile tab...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_profile', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.90), y: Math.round(height * 0.95) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(2000);

    // Tap (+) Create button in top-left of Profile (x: 65, y: 65)
    console.log('3. Tapping (+) Create button...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_create_btn', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 65, y: 65 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(2500);

    const shot01 = path.join(outDir, '01_create_sheet_opened.png');
    await driver.saveScreenshot(shot01);
    console.log(`Saved screenshot -> ${shot01}`);

    // Tap "Видео Reels" or "Публикация" in the create menu
    console.log('4. Selecting Reels / Публикация from menu...');
    const reelsOption = await driver.$('-ios predicate string:type == "XCUIElementTypeCell" AND (name CONTAINS[c] "Reels" OR label CONTAINS[c] "Reels" OR name CONTAINS[c] "Видео Reels" OR label CONTAINS[c] "Видео Reels" OR name CONTAINS[c] "Публикация" OR label CONTAINS[c] "Публикация") AND visible == 1').catch(() => null);
    if (reelsOption && (await reelsOption.isDisplayed().catch(() => false))) {
      await reelsOption.click();
      console.log('Clicked Reels option via element');
    } else {
      // Fallback coordinate: row 2/3 at 60% height
      await driver.performActions([{
        type: 'pointer', id: 'tap_menu_row', parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.50), y: Math.round(height * 0.62) },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 80 },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();
      console.log('Tapped menu row at 62% height');
    }
    await sleep(3000);

    const shot02 = path.join(outDir, '02_gallery_opened.png');
    await driver.saveScreenshot(shot02);
    console.log(`Saved screenshot -> ${shot02}`);

    // Select first video in gallery (x: 20%, y: 35%)
    console.log('5. Selecting first video in gallery...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_vid_cell', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.20), y: Math.round(height * 0.35) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(2500);

    // Tap top-right "Далее" / "Next" (x: 90%, y: 40 pt)
    console.log('6. Advancing to Reels editor...');
    const daleeBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Далее" OR label == "Далее" OR name == "Next" OR label == "Next") AND visible == 1').catch(() => null);
    if (daleeBtn && (await daleeBtn.isDisplayed().catch(() => false))) {
      await daleeBtn.click();
    } else {
      await driver.performActions([{
        type: 'pointer', id: 'tap_next_top', parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.90), y: 40 },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 80 },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();
    }
    await sleep(3500);

    // Dismiss any audio recommendation sheet if present
    await driver.performActions([{
      type: 'pointer', id: 'dismiss_audio_sheet', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.50), y: Math.round(height * 0.15) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(1500);

    const shot03 = path.join(outDir, '03_reels_editor_preview.png');
    await driver.saveScreenshot(shot03);
    console.log(`Saved screenshot -> ${shot03}`);

    // Tap Text Tool [Aa] in top toolbar (x: 72%, y: 55 pt)
    console.log('7. Opening Text Tool [Aa]...');
    const textTool = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "add-text-toolbar-button" OR name == "text-tool-button" OR name == "Текст" OR label == "Текст" OR name == "Text" OR label == "Text") AND visible == 1').catch(() => null);
    if (textTool && (await textTool.isDisplayed().catch(() => false))) {
      await textTool.click();
    } else {
      await driver.performActions([{
        type: 'pointer', id: 'tap_text_tool', parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.72), y: 55 },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 80 },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();
    }
    await sleep(2500);

    const shot04 = path.join(outDir, '04_text_editor_open.png');
    await driver.saveScreenshot(shot04);
    console.log(`Saved screenshot -> ${shot04}`);

    // Type exact word "Brutal"
    console.log('8. Typing exact word "Brutal"...');
    await driver.keys('Brutal'.split(''));
    await sleep(1500);

    const shot05 = path.join(outDir, '05_text_brutal_typed.png');
    await driver.saveScreenshot(shot05);
    console.log(`Saved screenshot -> ${shot05}`);

    // Select font "Classic" (Slot 1 in toolbar at x: 92, y: 375 pt)
    console.log('9. Selecting font "Classic"...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_font_slot', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 92, y: 375 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(1200);

    // Tap Slot 5 (outline/badge button, x: 315 pt, y: 375 pt) SINGLE TAP for solid white background badge
    console.log('10. Applying SOLID WHITE BACKGROUND BADGE via SINGLE TAP on Slot 5 (x: 315, y: 375)...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_solid_badge_slot', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 315, y: 375 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(1500);

    const shot06 = path.join(outDir, '06_solid_white_badge_applied.png');
    await driver.saveScreenshot(shot06);
    console.log(`Saved screenshot -> ${shot06}`);

    // Tap "Готово" button in top-right (x: 346, y: 29 pt / x: 90%, y: 40)
    console.log('11. Tapping "Готово" to close text editor...');
    const doneBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "text-entry-done-button" OR name == "Готово" OR label == "Готово" OR name == "Done" OR label == "Done") AND visible == 1').catch(() => null);
    if (doneBtn && (await doneBtn.isDisplayed().catch(() => false))) {
      await doneBtn.click();
    } else {
      await driver.performActions([{
        type: 'pointer', id: 'tap_done_coord', parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.90), y: 40 },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 80 },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();
    }
    await sleep(2000);

    const shot07 = path.join(outDir, '07_editor_after_done.png');
    await driver.saveScreenshot(shot07);
    console.log(`Saved screenshot -> ${shot07}`);

    // 12. DRAG STICKER TO LOWER THIRD (Strictly vertical drag from detected sticker center)
    console.log('12. Detecting sticker element and dragging to lower third...');
    let startX = Math.round(width * 0.50);
    let startY = Math.round(height * 0.46);

    const stickerEl = await driver.$('-ios predicate string:(type == "XCUIElementTypeStaticText" OR type == "XCUIElementTypeTextView" OR type == "XCUIElementTypeOther") AND (value CONTAINS[c] "Brutal" OR label CONTAINS[c] "Brutal" OR name CONTAINS[c] "Brutal") AND visible == 1').catch(() => null);
    if (stickerEl && (await stickerEl.isDisplayed().catch(() => false))) {
      const loc = await stickerEl.getLocation().catch(() => null);
      const sz = await stickerEl.getSize().catch(() => null);
      if (loc && sz && sz.width > 0 && sz.height > 0 && loc.y < height * 0.65) {
        startX = Math.round(loc.x + sz.width / 2);
        startY = Math.round(loc.y + sz.height / 2);
        console.log(`Sticker element detected at (${loc.x}, ${loc.y}, ${sz.width}x${sz.height}) -> center (${startX}, ${startY})`);
      }
    } else {
      console.log(`Sticker element query not matched; using canvas vertical center (${startX}, ${startY})`);
    }

    const targetY = Math.round(height * 0.74);
    console.log(`Executing strict vertical drag from (${startX}, ${startY}) to (${startX}, ${targetY})...`);
    await driver.performActions([{
      type: 'pointer', id: 'drag_sticker_down', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: startX, y: startY },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 600 }, // 600ms long-press to pick up sticker
        { type: 'pointerMove', duration: 150, x: startX, y: Math.round(startY + (targetY - startY) * 0.3) },
        { type: 'pointerMove', duration: 150, x: startX, y: Math.round(startY + (targetY - startY) * 0.6) },
        { type: 'pointerMove', duration: 200, x: startX, y: targetY },
        { type: 'pause', duration: 300 }, // settle
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(2500);

    const shot08 = path.join(outDir, '08_sticker_placed_lower_third_final.png');
    await driver.saveScreenshot(shot08);
    console.log(`Saved screenshot -> ${shot08}`);

    console.log('\n=== REELS TEXT STYLER TEST COMPLETED! ===');
  } finally {
    await driver.deleteSession().catch(() => {});
  }
}

main().catch(console.error);
