import { spawn, execSync } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { remote } from 'webdriverio';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function checkWdaStatus() {
  return new Promise((resolve) => {
    const req = http.get('http://127.0.0.1:8100/status', { timeout: 2000 }, (res) => {
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

async function main() {
  const outDir = 'test-results/live-test-new-mechanics';
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

  console.log('=== STEP 0: ENSURING WDA AND RELAY ARE READY ===');
  let wdaReady = await checkWdaStatus();
  let relayProc = null;
  if (!wdaReady) {
    try {
      execSync('python -m tidevice -u 28524b0cfd99874281c1f9cc998870c9f4137c2c launch com.himaksim.WebDriverAgentRunner.xctrunner', { stdio: 'ignore' });
    } catch {}
    relayProc = spawn('python', ['-m', 'tidevice', '-u', '28524b0cfd99874281c1f9cc998870c9f4137c2c', 'relay', '8100', '8100'], { stdio: 'ignore' });
    for (let i = 0; i < 15; i++) {
      await sleep(1000);
      wdaReady = await checkWdaStatus();
      if (wdaReady) break;
    }
  }
  console.log('WDA status is ready:', wdaReady);
  if (!wdaReady) throw new Error('WDA failed to become ready on port 8100');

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

    console.log('\n--- TEST 1: STORIES WARMUP ROUTINE ---');
    console.log('1. Activating Instagram...');
    await driver.activateApp('com.burbn.instagram');
    await sleep(3000);

    // Navigate to Home tab (x: 10%, y: 95%)
    console.log('2. Tapping Home tab...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_home', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.10), y: Math.round(height * 0.95) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(2500);

    const shot01 = path.join(outDir, '01_home_feed_loaded.png');
    await driver.saveScreenshot(shot01);
    console.log(`Saved screenshot -> ${shot01}`);

    // Tap first friend story in tray (x: 32%, y: 13%)
    console.log('3. Tapping Story in top tray...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_story', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.32), y: Math.round(height * 0.13) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(3000);

    const shot02 = path.join(outDir, '02_story_playing.png');
    await driver.saveScreenshot(shot02);
    console.log(`Saved screenshot -> ${shot02}`);

    // Tap right side to switch to next story
    console.log('4. Tapping right edge to transition to next Story...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_next_story', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.88), y: Math.round(height * 0.50) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(2500);

    const shot03 = path.join(outDir, '03_second_story.png');
    await driver.saveScreenshot(shot03);
    console.log(`Saved screenshot -> ${shot03}`);

    // Swipe down to close Stories viewer
    console.log('5. Swiping down to exit Stories...');
    await driver.performActions([{
      type: 'pointer', id: 'close_story_swipe', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.50), y: Math.round(height * 0.25) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerMove', duration: 300, x: Math.round(width * 0.50), y: Math.round(height * 0.75) },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(2000);

    console.log('\n--- TEST 2: REELS FEED ENGAGEMENT (SAVE & CREATOR PEEK) ---');
    // Navigate to Reels tab (x: 30%, y: 95%)
    console.log('1. Navigating to Reels tab...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_reels', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.30), y: Math.round(height * 0.95) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(3000);

    const shot04 = path.join(outDir, '04_reels_feed_active.png');
    await driver.saveScreenshot(shot04);
    console.log(`Saved screenshot -> ${shot04}`);

    // Double tap video center to like
    console.log('2. Double-tapping video center to Like...');
    await driver.performActions([{
      type: 'pointer', id: 'double_tap_like', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.50), y: Math.round(height * 0.45) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 60 },
        { type: 'pointerUp', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 60 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(1500);

    // Save to bookmark action (x: 93%, y: 72% or element ~save-button)
    console.log('3. Exercising Save / Bookmark action...');
    const saveBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "save-button" OR label CONTAINS[c] "Сохранить" OR label CONTAINS[c] "Save" OR name CONTAINS[c] "bookmark") AND visible == 1').catch(() => null);
    if (saveBtn && (await saveBtn.isDisplayed().catch(() => false))) {
      await saveBtn.click();
      console.log('Clicked save button via element');
    } else {
      // Fallback coordinate for Reels right-side action column
      await driver.performActions([{
        type: 'pointer', id: 'tap_save_coord', parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.92), y: Math.round(height * 0.72) },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 80 },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();
      console.log('Tapped save button via right-column coordinates');
    }
    await sleep(2000);

    const shot05 = path.join(outDir, '05_reels_saved.png');
    await driver.saveScreenshot(shot05);
    console.log(`Saved screenshot -> ${shot05}`);

    // Creator Profile Peek (tap author name / avatar at bottom-left: x: 25%, y: 86%)
    console.log('4. Tapping Creator profile to peek...');
    const authorEl = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "reel-author-name" OR name == "reels_author_name" OR label CONTAINS[c] "Профиль" OR name CONTAINS[c] "author") AND visible == 1').catch(() => null);
    if (authorEl && (await authorEl.isDisplayed().catch(() => false))) {
      await authorEl.click();
    } else {
      await driver.performActions([{
        type: 'pointer', id: 'tap_author_coord', parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.25), y: Math.round(height * 0.86) },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 80 },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();
    }
    await sleep(3000);

    const shot06 = path.join(outDir, '06_creator_profile_peek.png');
    await driver.saveScreenshot(shot06);
    console.log(`Saved screenshot -> ${shot06}`);

    // Tap Back button to return to Reels
    console.log('5. Returning to Reels from Creator Profile...');
    const backBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Назад" OR label == "Назад" OR name == "Back" OR label == "Back" OR name == "navigation-bar-back-button") AND visible == 1').catch(() => null);
    if (backBtn && (await backBtn.isDisplayed().catch(() => false))) {
      await backBtn.click();
    } else {
      await driver.performActions([{
        type: 'pointer', id: 'tap_back_coord', parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.08), y: Math.round(height * 0.06) },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 80 },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();
    }
    await sleep(2500);

    console.log('\n--- TEST 3: REELS PUBLICATION & TEXT STYLING ("Brutal" + SOLID WHITE BADGE + LOWER THIRD) ---');
    // Tap (+) Create button at top-left of Reels (x: 65, y: 65)
    console.log('1. Tapping (+) Create button in Reels header...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_create_plus', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 65, y: 65 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(2500);

    // If Camera opened, tap gallery thumbnail in bottom-left
    console.log('2. Tapping gallery thumbnail...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_gallery_thumb', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 45, y: Math.round(height * 0.93) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(2500);

    // Tap first video in gallery (x: 20%, y: 35%)
    console.log('3. Selecting first video in gallery...');
    await driver.performActions([{
      type: 'pointer', id: 'select_gallery_video', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.20), y: Math.round(height * 0.35) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(2500);

    // Advance to Editor by tapping Add / Далее (x: 88%, y: 55 or x: 88%, y: 95%)
    console.log('4. Advancing to Reels preview editor...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_add_advance', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.88), y: 55 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(2000);

    // Also tap bottom-right Далее if needed
    await driver.performActions([{
      type: 'pointer', id: 'tap_dalee_bottom', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.88), y: Math.round(height * 0.95) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(3500);

    const shot07 = path.join(outDir, '07_editor_preview_screen.png');
    await driver.saveScreenshot(shot07);
    console.log(`Saved screenshot -> ${shot07}`);

    // Tap Text Tool [Aa] in top toolbar (x: 72%, y: 55) or bottom toolbar
    console.log('5. Tapping Text Tool [Aa]...');
    const textTool = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "add-text-toolbar-button" OR name == "text-tool-button" OR name == "Текст" OR label == "Текст" OR name == "Text" OR label == "Text") AND visible == 1').catch(() => null);
    if (textTool && (await textTool.isDisplayed().catch(() => false))) {
      await textTool.click();
    } else {
      await driver.performActions([{
        type: 'pointer', id: 'tap_text_tool_coord', parameters: { pointerType: 'touch' },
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

    // Type exact word "Brutal"
    console.log('6. Typing exact word "Brutal"...');
    const inputField = await driver.$('-ios predicate string:(type == "XCUIElementTypeTextView" OR type == "XCUIElementTypeTextField") AND visible == 1').catch(() => null);
    if (inputField && (await inputField.isDisplayed().catch(() => false))) {
      await inputField.clearValue().catch(() => {});
      await inputField.setValue('Brutal').catch(() => {});
    } else {
      await driver.keys('Brutal'.split(''));
    }
    await sleep(1500);

    const shot08 = path.join(outDir, '08_text_brutal_typed.png');
    await driver.saveScreenshot(shot08);
    console.log(`Saved screenshot -> ${shot08}`);

    // Select font "Classic"
    console.log('7. Selecting font "Classic"...');
    // Tap Font slot (Slot 1, x: 92 pt, y: 375 pt)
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

    // Look for Classic text in carousel / drawer or tap center carousel slot (x: 50%, y: 45%)
    const classicEl = await driver.$('-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeStaticText") AND (name == "Classic" OR label == "Classic" OR name == "Классический" OR label == "Классический") AND visible == 1').catch(() => null);
    if (classicEl && (await classicEl.isDisplayed().catch(() => false))) {
      await classicEl.click();
      console.log('Selected Classic font via element');
    } else {
      await driver.performActions([{
        type: 'pointer', id: 'tap_classic_carousel', parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.50), y: Math.round(height * 0.455) },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 80 },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();
      console.log('Tapped Classic font carousel slot');
    }
    await sleep(1200);

    // Tap Slot 5 (outline/badge button, x: 310-322 pt, y: 370-382 pt) SINGLE TAP for solid white background badge
    console.log('8. Applying SOLID WHITE BACKGROUND BADGE via SINGLE TAP on Slot 5 (x: 315, y: 375)...');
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

    const shot09 = path.join(outDir, '09_solid_white_badge_applied.png');
    await driver.saveScreenshot(shot09);
    console.log(`Saved screenshot -> ${shot09}`);

    // Tap "Готово" button in top-right (x: 346, y: 29 pt)
    console.log('9. Tapping "Готово" to close text editor...');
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

    const shot10 = path.join(outDir, '10_editor_after_done_before_drag.png');
    await driver.saveScreenshot(shot10);
    console.log(`Saved screenshot -> ${shot10}`);

    // 10. DRAG STICKER TO LOWER THIRD (Strictly vertical drag from detected sticker center)
    console.log('10. Detecting sticker element and dragging to lower third...');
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

    const shot11 = path.join(outDir, '11_sticker_placed_lower_third_final.png');
    await driver.saveScreenshot(shot11);
    console.log(`Saved screenshot -> ${shot11}`);

    console.log('\n=== ALL LIVE TESTS COMPLETED SUCCESSFULLY! ===');
  } finally {
    await driver.deleteSession().catch(() => {});
  }
}

main().catch(console.error);
