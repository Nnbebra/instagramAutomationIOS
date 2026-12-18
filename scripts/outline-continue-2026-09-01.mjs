/**
 * Continue from the clip editor: tap Text (Aa), focus canvas, type, then
 * style (Classic + black + adaptive outline) with screenshots at every step.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { remote } from 'webdriverio';
import { firstDisplayedSelector, dragPoint } from '../out-test/main/scenarios/context.js';
import { analyzeOverlayStyle } from '../out-test/main/overlay-style.js';

const OUT = path.resolve('test-results', 'outline-live-2026-08-31');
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
    const { width, height } = await driver.getWindowSize();

    // 1. Text tool (Aa) in the clip editor.
    const textTool = await firstDisplayedSelector(driver, [
      '~add-text-toolbar-button',
      '~text-tool-button',
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "add-text-toolbar-button" OR name == "text-tool-button") AND visible == 1',
    ]);
    if (!textTool) throw new Error('text tool not found');
    await tapCenter(await driver.$(textTool), 'tap-text');
    await new Promise(r => setTimeout(r, 2000));

    // 2. Focus canvas + type.
    await driver.performActions([{
      type: 'pointer', id: 'canvas-focus', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.35) },
        { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 100 }, { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await new Promise(r => setTimeout(r, 800));
    const textInput = await driver.$('-ios predicate string:(type == "XCUIElementTypeTextView" OR type == "XCUIElementTypeTextField") AND visible == 1');
    if (await textInput.isExisting().catch(() => false)) {
      await textInput.setValue('Brutal.').catch(() => {});
    } else {
      await driver.keys('Brutal.'.split(''));
    }
    await new Promise(r => setTimeout(r, 1200));
    await shot('step2_typed');

    // 3. Classic font.
    const fontButton = await firstDisplayedSelector(driver, [
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Кнопка для выбора шрифта текста" OR label == "Кнопка для выбора шрифта текста") AND visible == 1',
    ]);
    if (fontButton) {
      await tapCenter(await driver.$(fontButton), 'tap-font');
      await new Promise(r => setTimeout(r, 1200));
    }
    const classicText = await firstDisplayedSelector(driver, [
      '~Classic',
      '-ios predicate string:type == "XCUIElementTypeStaticText" AND name == "Classic" AND visible == 1',
    ]);
    if (classicText) {
      await tapCenter(await driver.$(classicText), 'tap-classic');
      log('Classic selected');
    }
    await new Promise(r => setTimeout(r, 800));
    await shot('step3_classic');

    // 4. Black color: rightmost swatch in the palette band.
    const colorButton = await firstDisplayedSelector(driver, [
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Кнопка для выбора цвета текста" OR label == "Кнопка для выбора цвета текста") AND visible == 1',
    ]);
    if (colorButton) {
      await tapCenter(await driver.$(colorButton), 'tap-color');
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
          type: 'pointer', id: 'tap-black', parameters: { pointerType: 'touch' },
          actions: [
            { type: 'pointerMove', duration: 0, x: bestX + 20, y: bestY + 20 },
            { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 100 }, { type: 'pointerUp', button: 0 },
          ],
        }]);
        await driver.releaseActions();
      } else {
        log('WARN: no swatch found');
      }
    }
    await new Promise(r => setTimeout(r, 800));
    await shot('step4_black');

    // 5. Adaptive outline with pixel verification.
    for (let tap = 0; tap < 6; tap += 1) {
      const outlineButton = await firstDisplayedSelector(driver, [
        '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Выделение текста" OR label == "Выделение текста") AND visible == 1',
      ]);
      if (!outlineButton) { log('outline button gone — stopping'); break; }
      await tapCenter(await driver.$(outlineButton), `tap-outline-${tap}`);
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
    await shot('step5_final');

    // 6. Done + drag lower.
    const doneButton = await firstDisplayedSelector(driver, [
      '~text-entry-done-button',
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Готово" OR label == "Готово") AND visible == 1',
    ]);
    if (doneButton) {
      await tapCenter(await driver.$(doneButton), 'tap-done');
    }
    await new Promise(r => setTimeout(r, 1500));
    await dragPoint(driver, Math.round(width * 0.515), Math.round(height * 0.28), Math.round(width * 0.515), Math.round(height * 0.78));
    await new Promise(r => setTimeout(r, 1200));
    await shot('step6_final_bottom');

    log('DONE');
  } finally {
    await driver.deleteSession().catch(() => {});
  }
}

await main();
