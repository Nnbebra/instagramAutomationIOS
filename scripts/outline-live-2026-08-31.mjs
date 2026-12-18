/**
 * OUTLINE LIVE TEST (2026-08-31): apply the uniquification overlay with the
 * NEW verified accessibility ids and capture screenshots at every step:
 *  1. text tool opened (text-tool-button)
 *  2. word typed
 *  3. Classic font selected
 *  4. black color set
 *  5. DOUBLE TAP on "Выделение текста" [A] -> outline
 *  6. done -> sticker dragged to bottom
 * The final screenshot must show "Brutal." in Classic, black with a WHITE
 * OUTLINE, at the bottom of the frame.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { remote } from 'webdriverio';
import {
  firstDisplayedSelector,
  dragPoint,
} from '../out-test/main/scenarios/context.js';
import { analyzeOverlayStyle } from '../out-test/main/overlay-style.js';

const OUT = path.resolve('test-results', 'outline-live-2026-08-31');
const TARGET_DURATION = '0:26'; // IMG_2699.MOV
const log = message => console.log(`${new Date().toISOString()} ${message}`);

async function main() {
  await mkdir(OUT, { recursive: true });
  const driver = await remote({
    hostname: '127.0.0.1', port: 4723, path: '/', logLevel: 'error',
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

  const shot = async name => {
    const s = await driver.takeScreenshot();
    await writeFile(path.join(OUT, `${name}.png`), Buffer.from(s, 'base64'));
    log(`📸 ${name}`);
  };
  const tapCenter = async (el, id) => {
    const loc = await el.getLocation();
    const size = await el.getSize();
    await driver.performActions([{
      type: 'pointer', id, parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(loc.x + size.width / 2), y: Math.round(loc.y + size.height / 2) },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 100 }, { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
  };

  try {
    await driver.executeScript('mobile: activateApp', [{ bundleId: 'com.burbn.instagram' }]);
    await new Promise(r => setTimeout(r, 2500));

    // State A: text entry already active (probe left "Brutal." typed).
    const doneBtnVisible = await driver.$('~text-entry-done-button').isDisplayed().catch(() => false);
    // State B: editor toolbar visible (video picked, text not started).
    const textToolVisible = await driver.$('~text-tool-button').isDisplayed().catch(() => false);
    log(`state: textEntryActive=${doneBtnVisible} editorToolbar=${textToolVisible}`);

    if (!doneBtnVisible && !textToolVisible) {
      // Fresh start: create -> publish -> pick video.
      const createBtn = await driver.$('~profile-add-button');
      if (await createBtn.isDisplayed().catch(() => false)) {
        await tapCenter(createBtn, 'tap-create');
        await new Promise(r => setTimeout(r, 2500));
      }
      const publishCell = await driver.$('-ios predicate string:type == "XCUIElementTypeCell" AND (name CONTAINS[c] "Публикация" OR label CONTAINS[c] "Публикация") AND visible == 1');
      if (await publishCell.isDisplayed().catch(() => false)) {
        await tapCenter(publishCell, 'tap-publish');
        await new Promise(r => setTimeout(r, 3000));
      }
      // Dismiss audio sheet if present.
      const audioSheet = await driver.$('-ios predicate string:type == "XCUIElementTypeStaticText" AND label CONTAINS[c] "оригинального аудио" AND visible == 1');
      if (await audioSheet.isExisting().catch(() => false)) {
        const doneBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Готово" OR label == "Готово" OR name == "OK" OR label == "OK") AND visible == 1');
        if (await doneBtn.isDisplayed().catch(() => false)) await tapCenter(doneBtn, 'tap-audio-done');
        await new Promise(r => setTimeout(r, 1500));
      }
      // Pick the video by duration.
      const { width: gw, height: gh } = await driver.getWindowSize();
      let picked = false;
      for (let screen = 0; screen < 6 && !picked; screen += 1) {
        const cells = await driver.$$('-ios class chain:**/XCUIElementTypeCollectionView/**/XCUIElementTypeCell');
        for (const cell of cells) {
          const label = (await cell.getAttribute('label').catch(() => '')) ?? '';
          if (label.includes(TARGET_DURATION)) {
            await tapCenter(cell, 'tap-video');
            picked = true;
            log(`picked: ${label.slice(0, 70)}`);
            break;
          }
        }
        if (!picked) {
          await driver.performActions([{
            type: 'pointer', id: `gscroll-${screen}`, parameters: { pointerType: 'touch' },
            actions: [
              { type: 'pointerMove', duration: 0, x: Math.round(gw * 0.5), y: Math.round(gh * 0.72) },
              { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 40 },
              { type: 'pointerMove', duration: 320, x: Math.round(gw * 0.5), y: Math.round(gh * 0.3) },
              { type: 'pointerUp', button: 0 },
            ],
          }]);
          await driver.releaseActions();
          await new Promise(r => setTimeout(r, 1200));
        }
      }
      if (!picked) throw new Error(`no ${TARGET_DURATION} video in gallery`);
      await new Promise(r => setTimeout(r, 2000));
      const nextBtn = await driver.$('~next-button');
      if (await nextBtn.isDisplayed().catch(() => false)) {
        await tapCenter(nextBtn, 'tap-next');
        await new Promise(r => setTimeout(r, 3500));
      }
      const audioSheet2 = await driver.$('-ios predicate string:type == "XCUIElementTypeStaticText" AND label CONTAINS[c] "оригинального аудио" AND visible == 1');
      if (await audioSheet2.isExisting().catch(() => false)) {
        const doneBtn2 = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Готово" OR label == "Готово" OR name == "OK" OR label == "OK") AND visible == 1');
        if (await doneBtn2.isDisplayed().catch(() => false)) {
          await tapCenter(doneBtn2, 'tap-audio-done-2');
          await new Promise(r => setTimeout(r, 1500));
        }
      }
      // Open the text tool.
      const textTool = await driver.$('~add-text-toolbar-button');
      if (await textTool.isDisplayed().catch(() => false)) {
        await tapCenter(textTool, 'tap-text-tool');
        await new Promise(r => setTimeout(r, 2000));
      }
      // Focus the canvas (keyboard does not rise by itself).
      const { width: w2, height: h2 } = await driver.getWindowSize();
      await driver.performActions([{
        type: 'pointer', id: 'canvas-focus', parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(w2 * 0.5), y: Math.round(h2 * 0.35) },
          { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 100 }, { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();
      await new Promise(r => setTimeout(r, 800));
      // Type the word.
      const textInput = await driver.$('-ios predicate string:(type == "XCUIElementTypeTextView" OR type == "XCUIElementTypeTextField") AND visible == 1');
      if (await textInput.isExisting().catch(() => false)) {
        await textInput.setValue('Brutal.').catch(() => {});
      } else {
        await driver.keys('Brutal.'.split(''));
      }
      await new Promise(r => setTimeout(r, 1200));
    }

    const { width, height } = await driver.getWindowSize();
    await shot('step2_typed');

    // 3. Classic font
    const fontButton = await firstDisplayedSelector(driver, [
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Кнопка для выбора шрифта текста" OR label == "Кнопка для выбора шрифта текста") AND visible == 1',
    ]);
    if (fontButton) {
      const el = await driver.$(fontButton);
      await tapCenter(el, 'tap-font');
      await new Promise(r => setTimeout(r, 1200));
    }
    await new Promise(r => setTimeout(r, 1200));
    const classicText = await firstDisplayedSelector(driver, [
      '~Classic',
      '-ios predicate string:type == "XCUIElementTypeStaticText" AND name == "Classic" AND visible == 1',
    ]);
    if (classicText) {
      const el = await driver.$(classicText);
      await tapCenter(el, 'tap-classic');
      log('Classic font selected');
    }
    await new Promise(r => setTimeout(r, 800));
    await shot('step3_classic');

    // 4. Black color: open palette, tap the rightmost swatch.
    const colorButton = await firstDisplayedSelector(driver, [
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Кнопка для выбора цвета текста" OR label == "Кнопка для выбора цвета текста") AND visible == 1',
    ]);
    if (colorButton) {
      const el = await driver.$(colorButton);
      await tapCenter(el, 'tap-color');
      await new Promise(r => setTimeout(r, 1200));
      const swatches = await driver.$$('-ios predicate string:type == "XCUIElementTypeCell" OR type == "XCUIElementTypeButton" OR type == "XCUIElementTypeOther"');
      let bestX = -1, bestY = -1;
      for (const swatch of await swatches) {
        try {
          const displayed = await swatch.isDisplayed().catch(() => false);
          const size = await swatch.getSize().catch(() => null);
          const location = await swatch.getLocation().catch(() => null);
          if (!displayed || !size || !location) continue;
          if (size.width >= 20 && size.width <= 80 && size.height >= 20 && size.height <= 80 && location.y > 480 && location.y < 660) {
            if (location.x > bestX) { bestX = location.x; bestY = location.y; }
          }
        } catch { /* stale */ }
      }
      if (bestX >= 0) {
        log(`black swatch at (${bestX}, ${bestY})`);
        await driver.performActions([{
          type: 'pointer', id: 'tap-black-swatch', parameters: { pointerType: 'touch' },
          actions: [
            { type: 'pointerMove', duration: 0, x: bestX + 20, y: bestY + 20 },
            { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 100 }, { type: 'pointerUp', button: 0 },
          ],
        }]);
        await driver.releaseActions();
      }
    }
    await new Promise(r => setTimeout(r, 800));
    await shot('step4_black');

    // 5. OUTLINE: adaptive taps with pixel verification (max 6).
    const outlineButton = await firstDisplayedSelector(driver, [
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Выделение текста" OR label == "Выделение текста") AND visible == 1',
    ]);
    if (!outlineButton) throw new Error('outline button "Выделение текста" not visible');
    const outlineEl = await driver.$(outlineButton);
    const oLoc = await outlineEl.getLocation();
    const oSize = await outlineEl.getSize();
    log(`outline button rect: x=${oLoc.x} y=${oLoc.y} w=${oSize.width} h=${oSize.height}`);
    for (let tap = 0; tap < 6; tap += 1) {
      await tapCenter(outlineEl, `tap-outline-${tap}`);
      await new Promise(r => setTimeout(r, 900));
      const shotBuf = Buffer.from(await driver.takeScreenshot(), 'base64');
      const analysis = analyzeOverlayStyle(shotBuf, { x: 0.2, y: 0.25, width: 0.6, height: 0.35 });
      log(`tap ${tap + 1}: ${analysis.style} (black ${(analysis.blackRatio * 100).toFixed(1)}%, white ${(analysis.whiteRatio * 100).toFixed(1)}%, pairs ${analysis.contrastPairDensity.toFixed(0)})`);
      await shot(`step5_tap${tap + 1}_${analysis.style}`);
      if (analysis.style === 'outline') {
        log(`OUTLINE CONFIRMED after ${tap + 1} tap(s)`);
        break;
      }
    }
    await shot('step5_outline_final');

    // 6. Done + drag to bottom
    const doneButton = await firstDisplayedSelector(driver, [
      '~text-entry-done-button',
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Готово" OR label == "Готово") AND visible == 1',
    ]);
    if (doneButton) {
      const el = await driver.$(doneButton);
      await tapCenter(el, 'tap-done');
    }
    await new Promise(r => setTimeout(r, 1500));
    await dragPoint(
      driver,
      Math.round(width * 0.515),
      Math.round(height * 0.28),
      Math.round(width * 0.515),
      Math.round(height * 0.78),
    );
    await new Promise(r => setTimeout(r, 1200));
    await shot('step6_final_bottom');

    log('OUTLINE LIVE TEST DONE');
  } finally {
    await driver.deleteSession().catch(() => {});
  }
}

await main();
