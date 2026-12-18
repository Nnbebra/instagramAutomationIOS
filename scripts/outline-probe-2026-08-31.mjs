/**
 * OUTLINE PROBE v2: dismiss the audio sheet, pick the queued video by
 * duration (with scrolling), open the text tool, type the word, and dump the
 * style toolbar XML (dotted-A / [A] / lines buttons) + font carousel.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { remote } from 'webdriverio';

const OUT = path.resolve('test-results', 'outline-probe-2026-08-31');
const TARGET_DURATION = '0:23'; // IMG_2688.MOV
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

  const dump = async name => {
    const xml = await driver.getPageSource();
    await writeFile(path.join(OUT, `${name}.xml`), xml, 'utf8');
    const shot = await driver.takeScreenshot();
    await writeFile(path.join(OUT, `${name}.png`), Buffer.from(shot, 'base64'));
    log(`dumped ${name}`);
    return xml;
  };

  try {
    await driver.executeScript('mobile: activateApp', [{ bundleId: 'com.burbn.instagram' }]);
    await new Promise(r => setTimeout(r, 2500));

    // If a previous probe left the editor open, reuse it; otherwise start fresh.
    let textTool = await driver.$('~text-tool-button');
    const editorOpen = await textTool.isDisplayed().catch(() => false);
    log(`editor already open: ${editorOpen}`);

    if (!editorOpen) {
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
    }

    // Dismiss the "Обновление оригинального аудио" sheet if present.
    const audioSheet = await driver.$('-ios predicate string:type == "XCUIElementTypeStaticText" AND label CONTAINS[c] "оригинального аудио" AND visible == 1');
    if (await audioSheet.isExisting().catch(() => false)) {
      log('audio sheet detected -> tapping Готово/OK');
      const doneBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Готово" OR label == "Готово" OR name == "OK" OR label == "OK") AND visible == 1');
      if (await doneBtn.isDisplayed().catch(() => false)) {
        await tapCenter(doneBtn, 'tap-audio-done');
      } else {
        const { width, height } = await driver.getWindowSize();
        await driver.performActions([{
          type: 'pointer', id: 'sheet-swipe', parameters: { pointerType: 'touch' },
          actions: [
            { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.35) },
            { type: 'pointerDown', button: 0 },
            { type: 'pause', duration: 60 },
            { type: 'pointerMove', duration: 300, x: Math.round(width * 0.5), y: Math.round(height * 0.9) },
            { type: 'pointerUp', button: 0 },
          ],
        }]);
        await driver.releaseActions();
      }
      await new Promise(r => setTimeout(r, 1500));
    }

    // Gallery: find the video with the target duration (scroll up to 6 screens).
    if (!editorOpen) {
      let picked = false;
      const { width, height } = await driver.getWindowSize();
      for (let screen = 0; screen < 6 && !picked; screen += 1) {
        const cells = await driver.$$('-ios class chain:**/XCUIElementTypeCollectionView/**/XCUIElementTypeCell');
        for (const cell of cells) {
          const label = (await cell.getAttribute('label').catch(() => '')) ?? '';
          if (label.includes(TARGET_DURATION)) {
            await tapCenter(cell, 'tap-video');
            picked = true;
            log(`picked gallery video: ${label.slice(0, 80)}`);
            break;
          }
        }
        if (!picked) {
          await driver.performActions([{
            type: 'pointer', id: `gallery-scroll-${screen}`, parameters: { pointerType: 'touch' },
            actions: [
              { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.72) },
              { type: 'pointerDown', button: 0 },
              { type: 'pause', duration: 40 },
              { type: 'pointerMove', duration: 320, x: Math.round(width * 0.5), y: Math.round(height * 0.3) },
              { type: 'pointerUp', button: 0 },
            ],
          }]);
          await driver.releaseActions();
          await new Promise(r => setTimeout(r, 1200));
        }
      }
      if (!picked) {
        log(`WARN: no ${TARGET_DURATION} video found after scrolling`);
        await dump('0_gallery_not_found');
        return;
      }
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
    }

    // Open the text tool.
    textTool = await driver.$('~text-tool-button');
    if (await textTool.isDisplayed().catch(() => false)) {
      await tapCenter(textTool, 'tap-text-tool');
      await new Promise(r => setTimeout(r, 2000));
    } else {
      log('WARN: text-tool-button not visible');
    }

    // Type the word.
    const textInput = await driver.$('-ios predicate string:(type == "XCUIElementTypeTextView" OR type == "XCUIElementTypeTextField") AND visible == 1');
    if (await textInput.isExisting().catch(() => false)) {
      await textInput.setValue('Brutal.').catch(() => {});
    } else {
      await driver.keys('Brutal.'.split(''));
    }
    await new Promise(r => setTimeout(r, 1500));
    await dump('1_typed_style_toolbar');

    // Dump the font carousel too (tap the "Aa" font slot).
    const fontButton = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name BEGINSWITH "Шрифт" OR label BEGINSWITH "Шрифт" OR name BEGINSWITH "Font" OR label BEGINSWITH "Font") AND visible == 1');
    if (await fontButton.isDisplayed().catch(() => false)) {
      const loc = await fontButton.getLocation();
      const size = await fontButton.getSize();
      log(`font button rect: x=${loc.x} y=${loc.y} w=${size.width} h=${size.height}`);
      await tapCenter(fontButton, 'tap-font');
      await new Promise(r => setTimeout(r, 1500));
      await dump('2_font_carousel');
    } else {
      log('font button not found by name — dumping state anyway');
      await dump('2_no_font_button');
    }

    log('PROBE DONE');
  } finally {
    await driver.deleteSession().catch(() => {});
  }
}

await main();
