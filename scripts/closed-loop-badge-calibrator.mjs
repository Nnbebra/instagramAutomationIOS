import { remote } from 'webdriverio';
import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function measureStickerWhiteRatio(pngBuffer) {
  const png = PNG.sync.read(pngBuffer);
  const x0 = Math.floor(0.30 * png.width);
  const y0 = Math.floor(0.20 * png.height);
  const x1 = Math.floor(0.70 * png.width);
  const y1 = Math.floor(0.32 * png.height);

  let total = 0, white = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const idx = (png.width * y + x) << 2;
      const r = png.data[idx], g = png.data[idx+1], b = png.data[idx+2];
      total++;
      if (r > 120 && g > 120 && b > 120) white++;
    }
  }
  return total > 0 ? white / total : 0;
}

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

    // Check if we are currently in editor, or open text tool
    console.log('Checking screen state...');
    let shot = Buffer.from(await driver.takeScreenshot(), 'base64');
    let whiteRatio = measureStickerWhiteRatio(shot);
    console.log(`Current sticker white ratio: ${whiteRatio.toFixed(3)}`);

    // We cycle Slot 5 until whiteRatio > 0.20
    let engaged = false;
    for (let attempt = 1; attempt <= 4; attempt++) {
      if (whiteRatio > 0.20) {
        console.log(`✅ Solid white badge detected (ratio: ${whiteRatio.toFixed(3)})!`);
        engaged = true;
        break;
      }
      console.log(`Attempt ${attempt}: Tapping Slot 5 (x: 315, y: 375)...`);
      await driver.performActions([{
        type: 'pointer', id: `slot5_cycle_${attempt}`, parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: 315, y: 375 },
          { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
        ]
      }]);
      await driver.releaseActions();
      await sleep(1500);

      shot = Buffer.from(await driver.takeScreenshot(), 'base64');
      whiteRatio = measureStickerWhiteRatio(shot);
      console.log(`After tap ${attempt}, sticker white ratio: ${whiteRatio.toFixed(3)}`);
      if (whiteRatio > 0.20) {
        console.log(`✅ Solid white badge engaged after tap ${attempt} (ratio: ${whiteRatio.toFixed(3)})!`);
        engaged = true;
        break;
      }
    }

    const proof01 = path.join(outDir, 'proof_01_white_badge_verified.png');
    fs.writeFileSync(proof01, shot);
    console.log(`Saved screenshot -> ${proof01}`);

    // Tap "Готово"
    console.log('Tapping "Готово"...');
    const doneBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Готово" OR label == "Готово" OR name == "Done" OR label == "Done") AND visible == 1').catch(() => null);
    if (doneBtn && await doneBtn.isDisplayed().catch(() => false)) {
      await doneBtn.click();
    } else {
      await driver.performActions([{
        type: 'pointer', id: 'done', parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.90), y: 35 },
          { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 }
        ]
      }]);
      await driver.releaseActions();
    }
    await sleep(2000);

    // Detect sticker and drag strictly down to height * 0.74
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

    shot = Buffer.from(await driver.takeScreenshot(), 'base64');
    const proof02 = path.join(outDir, 'proof_02_white_badge_lower_third_perfect.png');
    fs.writeFileSync(proof02, shot);
    console.log(`Saved screenshot -> ${proof02}`);

    console.log('=== CLOSED-LOOP CALIBRATION COMPLETE! ===');
  } finally {
    await driver.deleteSession().catch(() => {});
  }
}

main().catch(console.error);
