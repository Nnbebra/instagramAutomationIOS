import fs from 'node:fs';
import path from 'node:path';
import { remote } from 'webdriverio';
import { WdaRelayService } from '../src/main/wda-relay-service.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function run() {
  console.log('=== STEP 1: ENSURING WDA RELAY IS READY ===');
  const wdaRelay = new WdaRelayService();
  await wdaRelay.ensureRunning();

  console.log('=== STEP 2: CONNECTING APPIUM DRIVER ===');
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

  const outDir = 'C:/Users/hi Maxim/.gemini/antigravity-ide/brain/bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18/.tempmediaStorage';

  try {
    console.log('Activating Instagram...');
    await driver.activateApp('com.burbn.instagram');
    await sleep(2000);

    const { width, height } = await driver.getWindowSize();

    // Dismiss any open drawer by tapping top
    await driver.performActions([{
      type: 'pointer', id: 'dismiss_drawer', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: 150 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(1500);

    // Tap Profile tab
    await driver.performActions([{
      type: 'pointer', id: 'tap_profile', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.9), y: Math.round(height * 0.95) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(1500);

    // Tap (+) Create button in top-left of Profile (x: 65, y: 60)
    console.log('Tapping (+) Create button at top-left (x: 65, y: 60)...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_create_plus', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 65, y: 60 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(2000);

    const shotCreate = path.join(outDir, 'pub_test_create_sheet.png');
    await driver.saveScreenshot(shotCreate);
    console.log(`Saved screenshot -> ${shotCreate}`);

    // Tap "Видео Reels" / "Reel" from create menu
    console.log('Tapping "Видео Reels" from bottom sheet...');
    // In create menu, "Видео Reels" is typically the 2nd row or around y: 70%-78%
    const reelsRow = await driver.$('-ios predicate string:type == "XCUIElementTypeCell" AND (name CONTAINS[c] "Reels" OR label CONTAINS[c] "Reels" OR label CONTAINS[c] "Видео Reels") AND visible == 1').catch(() => null);
    if (reelsRow && await reelsRow.isDisplayed().catch(() => false)) {
      await reelsRow.click();
    } else {
      await driver.performActions([{
        type: 'pointer', id: 'tap_reels_cell', parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.78) },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 100 },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();
    }
    await sleep(2500);

    const shotGallery = path.join(outDir, 'pub_test_gallery_open.png');
    await driver.saveScreenshot(shotGallery);
    console.log(`Saved screenshot -> ${shotGallery}`);

    // Tap first gallery video (x: 20%, y: 45%)
    console.log('Selecting first video thumbnail from gallery...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_video_thumb', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.2), y: Math.round(height * 0.45) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(2000);

    // Tap blue "Далее" in bottom-right (x: 88%, y: 95%)
    console.log('Tapping blue "Далее" button in gallery bottom-right...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_next_in_gallery', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.88), y: Math.round(height * 0.95) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(3500);

    const shotEditor = path.join(outDir, 'pub_test_editor_screen.png');
    await driver.saveScreenshot(shotEditor);
    console.log(`Saved screenshot -> ${shotEditor}`);

    // Tap Text Tool (Aa) in top toolbar (x: 298, y: 45)
    console.log('Tapping Text Tool (Aa) in editor top toolbar...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_aa_text', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.72), y: 45 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(2000);

    const shotTextEditor = path.join(outDir, 'pub_test_text_editor_open.png');
    await driver.saveScreenshot(shotTextEditor);
    console.log(`Saved screenshot -> ${shotTextEditor}`);

    const textEditorSource = await driver.getPageSource();
    fs.writeFileSync(path.join(outDir, 'text_editor_source.xml'), textEditorSource, 'utf8');

    console.log('=== TEXT EDITOR SCREENSHOT SAVED ===');
  } finally {
    await driver.deleteSession().catch(() => {});
  }
}

run().catch(console.error);
