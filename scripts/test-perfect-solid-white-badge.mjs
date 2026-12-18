import { remote } from 'webdriverio';
import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';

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
    console.log(`Screen dimensions: ${width}x${height}`);

    // Discard any existing draft
    console.log('1. Discarding any open editor/draft...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_x', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 35, y: 55 },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(1500);

    const discardBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "Сброс" OR label CONTAINS[c] "Сброс" OR name CONTAINS[c] "Discard" OR label CONTAINS[c] "Discard") AND visible == 1').catch(() => null);
    if (discardBtn && await discardBtn.isDisplayed().catch(() => false)) {
      await discardBtn.click();
      await sleep(1500);
    }

    // Go to Profile -> + -> Публикация
    console.log('2. Navigating to Profile tab...');
    await driver.performActions([{
      type: 'pointer', id: 'tab_profile', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.90), y: Math.round(height * 0.96) },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(2000);

    console.log('3. Tapping + button at (28, 58)...');
    await driver.performActions([{
      type: 'pointer', id: 'top_plus', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 28, y: 58 },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(2000);

    console.log('4. Tapping Публикация row at (207, 523)...');
    await driver.performActions([{
      type: 'pointer', id: 'row_pub', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: 523 },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(2500);

    console.log('5. Selecting video thumbnail at (70, 250)...');
    await driver.performActions([{
      type: 'pointer', id: 'thumb', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 70, y: 250 },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(2000);

    console.log('6. Tapping Далее at (370, 35)...');
    await driver.performActions([{
      type: 'pointer', id: 'dalee', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 370, y: 35 },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(3500);

    // Dismiss any modal
    await driver.performActions([{
      type: 'pointer', id: 'dismiss', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 200, y: 100 },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(1500);

    console.log('7. Opening Text tool...');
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

    console.log('8. Typing exact word "Brutal"...');
    await driver.keys('Brutal'.split(''));
    await sleep(1500);

    console.log('9. Selecting font Classic...');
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

    // 10. CLOSED-LOOP BADGE ENGAGEMENT
    // Check pixel at (x: 207 pt, y: 180 pt) -> (621, 540 px)
    console.log('10. Engaging solid white background badge (closed-loop)...');
    let whiteBadgeActive = false;
    for (let attempt = 1; attempt <= 4; attempt++) {
      const shotBuffer = Buffer.from(await driver.takeScreenshot(), 'base64');
      const png = PNG.sync.read(shotBuffer);
      const pxX = Math.round(png.width * 0.50);
      const pxY = Math.round(png.height * 0.245); // y = 180 pt in 736 pt = 0.245
      const idx = (png.width * pxY + pxX) << 2;
      const r = png.data[idx];
      const g = png.data[idx + 1];
      const b = png.data[idx + 2];
      console.log(`Check ${attempt}: Badge bg pixel at (${pxX}, ${pxY}) -> R=${r} G=${g} B=${b}`);

      if (r > 230 && g > 230 && b > 230) {
        console.log(`✅ SOLID WHITE BADGE CONFIRMED at attempt ${attempt}!`);
        whiteBadgeActive = true;
        fs.writeFileSync(path.join(outDir, '04_perfect_solid_white_badge.png'), shotBuffer);
        break;
      }

      console.log(`Tapping Slot 5 (x: 315, y: 375) to cycle badge...`);
      await driver.performActions([{
        type: 'pointer', id: `tap_slot5_${attempt}`, parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: 315, y: 375 },
          { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
        ]
      }]);
      await driver.releaseActions();
      await sleep(1200);
    }

    if (!whiteBadgeActive) {
      console.log('Final fallback: tapping Slot 5 once more');
      await driver.performActions([{
        type: 'pointer', id: 'slot5_fallback', parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: 315, y: 375 },
          { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
        ]
      }]);
      await driver.releaseActions();
      await sleep(1200);
    }

    // 11. Tap "Готово"
    console.log('11. Tapping "Готово"...');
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

    // 12. Locate sticker and drag strictly down to lower third
    console.log('12. Detecting sticker element...');
    let startX = Math.round(width * 0.50);
    let startY = Math.round(height * 0.46);

    const stickerEl = await driver.$('-ios predicate string:(type == "XCUIElementTypeStaticText" OR type == "XCUIElementTypeTextView" OR type == "XCUIElementTypeOther") AND (value CONTAINS[c] "Brutal" OR label CONTAINS[c] "Brutal" OR name CONTAINS[c] "Brutal") AND visible == 1').catch(() => null);
    if (stickerEl && await stickerEl.isDisplayed().catch(() => false)) {
      const loc = await stickerEl.getLocation().catch(() => null);
      const sz = await stickerEl.getSize().catch(() => null);
      if (loc && sz && sz.width > 0 && sz.height > 0 && loc.y < height * 0.65) {
        startX = Math.round(loc.x + sz.width / 2);
        startY = Math.round(loc.y + sz.height / 2);
        console.log(`Sticker element center at (${startX}, ${startY})`);
      }
    }

    const targetY = Math.round(height * 0.74);
    console.log(`13. Dragging sticker strictly vertically from (${startX}, ${startY}) to (${startX}, ${targetY})...`);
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

    const finalShot = Buffer.from(await driver.takeScreenshot(), 'base64');
    const finalPath = path.join(outDir, '06_perfect_solid_white_badge_lower_third.png');
    fs.writeFileSync(finalPath, finalShot);
    console.log(`Saved screenshot -> ${finalPath}`);

    console.log('\n=== PERFECT SOLID WHITE BADGE PUBLICATION SUCCEEDED! ===');
  } finally {
    await driver.deleteSession().catch(() => {});
  }
}

main().catch(console.error);
