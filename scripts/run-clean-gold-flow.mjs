import { remote } from 'webdriverio';
import fs from 'node:fs';
import path from 'node:path';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const outDir = 'test-results/clean-publish-styler';
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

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
      'appium:newCommandTimeout': 240,
    },
  });

  try {
    const { width, height } = await driver.getWindowSize();
    console.log(`Window size: ${width}x${height}`);

    // Discard current draft by clicking back 'X' at (35, 55)
    console.log('0. Discarding any open editor/draft...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_x', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 35, y: 55 },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(1500);

    // If "Сбросить" / "Discard" dialog appears
    const discardBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "Сброс" OR label CONTAINS[c] "Сброс" OR name CONTAINS[c] "Discard" OR label CONTAINS[c] "Discard") AND visible == 1').catch(() => null);
    if (discardBtn && await discardBtn.isDisplayed().catch(() => false)) {
      await discardBtn.click();
      await sleep(1500);
    }

    // Go to Profile -> + -> Публикация
    console.log('1. Navigating to Profile tab...');
    await driver.performActions([{
      type: 'pointer', id: 'tab_profile', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.90), y: Math.round(height * 0.96) },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(2000);

    console.log('2. Tapping + button at (28, 58)...');
    await driver.performActions([{
      type: 'pointer', id: 'top_plus', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 28, y: 58 },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(2000);

    console.log('3. Tapping Публикация row at (207, 523)...');
    await driver.performActions([{
      type: 'pointer', id: 'row_pub', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: 523 },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(2500);

    console.log('4. Selecting video thumbnail at (70, 250)...');
    await driver.performActions([{
      type: 'pointer', id: 'thumb', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 70, y: 250 },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(2000);

    console.log('5. Tapping Далее at (370, 35)...');
    await driver.performActions([{
      type: 'pointer', id: 'dalee', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 370, y: 35 },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(3500);

    // Dismiss any audio sheet or Edits modal
    await driver.performActions([{
      type: 'pointer', id: 'dismiss', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 200, y: 100 },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(1500);

    console.log('6. Opening Text Tool [Aa]...');
    const tt = await driver.$('~add-text-toolbar-button').catch(() => null);
    if (tt && await tt.isDisplayed().catch(() => false)) {
      await tt.click();
    } else {
      await driver.performActions([{
        type: 'pointer', id: 'tt_coord', parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.72), y: 55 },
          { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
        ]
      }]);
      await driver.releaseActions();
    }
    await sleep(2500);

    console.log('7. Typing "Brutal"...');
    await driver.keys('Brutal'.split(''));
    await sleep(1500);

    console.log('8. Selecting font Classic...');
    const cf = await driver.$('~Classic').catch(() => null);
    if (cf && await cf.isDisplayed().catch(() => false)) {
      await cf.click();
    } else {
      await driver.performActions([{
        type: 'pointer', id: 'font_slot', parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: 92, y: 375 },
          { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
        ]
      }]);
      await driver.releaseActions();
    }
    await sleep(1500);

    console.log('9. Tapping Slot 5 (x: 315, y: 375) ONCE for solid white badge with bold black text...');
    await driver.performActions([{
      type: 'pointer', id: 'b1', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 315, y: 375 },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(1500);

    let shot = await driver.takeScreenshot();
    const gold01 = path.join(outDir, 'gold_01_white_badge_in_editor.png');
    fs.writeFileSync(gold01, Buffer.from(shot, 'base64'));
    console.log(`Saved -> ${gold01}`);

    console.log('10. Tapping "Готово" at (370, 35)...');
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
    const gold02 = path.join(outDir, 'gold_02_editor_ready_for_drag.png');
    fs.writeFileSync(gold02, Buffer.from(shot, 'base64'));
    console.log(`Saved -> ${gold02}`);

    console.log('11. Detecting sticker center...');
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
    console.log(`12. Dragging sticker strictly vertically from (${startX}, ${startY}) straight down to (${startX}, ${targetY})...`);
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
    const gold03 = path.join(outDir, 'gold_03_white_badge_lower_third_final.png');
    fs.writeFileSync(gold03, Buffer.from(shot, 'base64'));
    console.log(`Saved -> ${gold03}`);

    console.log('\n=== FULL FLOW SUCCESSFUL! ===');
  } finally {
    await driver.deleteSession().catch(() => {});
  }
}

main().catch(console.error);
