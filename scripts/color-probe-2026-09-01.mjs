/**
 * COLOR PALETTE PROBE: open the text editor, type the word, open the color
 * picker, and dump the palette XML + screenshots so the BLACK swatch's real
 * coordinates can be read from facts. Also dumps the style toolbar state.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { remote } from 'webdriverio';

const OUT = path.resolve('test-results', 'color-probe-2026-09-01');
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
  };

  try {
    await driver.executeScript('mobile: activateApp', [{ bundleId: 'com.burbn.instagram' }]);
    await new Promise(r => setTimeout(r, 2500));

    // State detection: text entry active?
    let doneBtn = await driver.$('~text-entry-done-button');
    const textEntryActive = await doneBtn.isDisplayed().catch(() => false);
    log(`text entry active: ${textEntryActive}`);

    if (!textEntryActive) {
      // Fresh flow: create -> publish -> pick video (0:26 = IMG_2699).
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
      // Dismiss audio sheet.
      const audioSheet = await driver.$('-ios predicate string:type == "XCUIElementTypeStaticText" AND label CONTAINS[c] "оригинального аудио" AND visible == 1');
      if (await audioSheet.isExisting().catch(() => false)) {
        const okBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Готово" OR label == "Готово" OR name == "OK" OR label == "OK") AND visible == 1');
        if (await okBtn.isDisplayed().catch(() => false)) await tapCenter(okBtn, 'tap-audio-done');
        await new Promise(r => setTimeout(r, 1500));
      }
      // Pick video by duration 0:26.
      const { width: gw, height: gh } = await driver.getWindowSize();
      let picked = false;
      for (let screen = 0; screen < 6 && !picked; screen += 1) {
        const cells = await driver.$$('-ios class chain:**/XCUIElementTypeCollectionView/**/XCUIElementTypeCell');
        for (const cell of cells) {
          const label = (await cell.getAttribute('label').catch(() => '')) ?? '';
          if (label.includes('0:26')) {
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
      if (!picked) throw new Error('no 0:26 video');
      await new Promise(r => setTimeout(r, 2000));
      const nextBtn = await driver.$('~next-button');
      if (await nextBtn.isDisplayed().catch(() => false)) {
        await tapCenter(nextBtn, 'tap-next');
        await new Promise(r => setTimeout(r, 3500));
      }
      const audioSheet2 = await driver.$('-ios predicate string:type == "XCUIElementTypeStaticText" AND label CONTAINS[c] "оригинального аудио" AND visible == 1');
      if (await audioSheet2.isExisting().catch(() => false)) {
        const okBtn2 = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Готово" OR label == "Готово" OR name == "OK" OR label == "OK") AND visible == 1');
        if (await okBtn2.isDisplayed().catch(() => false)) {
          await tapCenter(okBtn2, 'tap-audio-done-2');
          await new Promise(r => setTimeout(r, 1500));
        }
      }
      // Text tool.
      const textTool = await driver.$('~text-tool-button');
      if (await textTool.isDisplayed().catch(() => false)) {
        await tapCenter(textTool, 'tap-text-tool');
        await new Promise(r => setTimeout(r, 2000));
      }
      // Type.
      const textInput = await driver.$('-ios predicate string:(type == "XCUIElementTypeTextView" OR type == "XCUIElementTypeTextField") AND visible == 1');
      if (await textInput.isExisting().catch(() => false)) {
        await textInput.setValue('Brutal.').catch(() => {});
      } else {
        await driver.keys('Brutal.'.split(''));
      }
      await new Promise(r => setTimeout(r, 1200));
    }

    await dump('1_text_entry_state');

    // Open the color picker.
    const colorButton = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Кнопка для выбора цвета текста" OR label == "Кнопка для выбора цвета текста") AND visible == 1');
    if (await colorButton.isDisplayed().catch(() => false)) {
      await tapCenter(colorButton, 'tap-color');
      await new Promise(r => setTimeout(r, 1500));
      await dump('2_color_palette_open');
    } else {
      log('color button not found');
      await dump('2_no_color_button');
    }

    log('PROBE DONE');
  } finally {
    await driver.deleteSession().catch(() => {});
  }
}

await main();
