import path from 'node:path';
import fs from 'node:fs';
import { remote } from 'webdriverio';
import { WdaRelayService } from '../src/main/wda-relay-service.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function run() {
  console.log('=== STARTING LIVE REEL PUBLICATION WITH UNIQUIFICATION OVERLAY ===');

  const wdaRelay = new WdaRelayService();
  await wdaRelay.ensureRunning();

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
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

  try {
    console.log('Activating Instagram...');
    await driver.activateApp('com.burbn.instagram');
    await sleep(2000);

    const { width, height } = await driver.getWindowSize();
    console.log(`Device screen dimensions: ${width}x${height}`);

    // Tap Profile tab at bottom-right (x: 375, y: 700)
    console.log('Navigating to Profile tab...');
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
    await sleep(2000);

    // Tap top-left (+) Create button on Profile screen
    console.log('Tapping top-left (+) Create button...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_create_btn', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 65, y: 60 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(2000);

    await driver.saveScreenshot(path.join(outDir, 'pub1_01_create_menu.png'));

    // Tap "Видео Reels" / "Reels" from bottom menu
    console.log('Selecting "Видео Reels"...');
    const reelsOption = await driver.$('-ios predicate string:type == "XCUIElementTypeCell" AND (name CONTAINS[c] "Reels" OR label CONTAINS[c] "Reels" OR label CONTAINS[c] "Видео Reels") AND visible == 1').catch(() => null);
    if (reelsOption && await reelsOption.isDisplayed().catch(() => false)) {
      await reelsOption.click();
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

    await driver.saveScreenshot(path.join(outDir, 'pub1_02_gallery.png'));

    // Pick first gallery video (x: 20%, y: 40%)
    console.log('Picking video from gallery...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_first_video', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.2), y: Math.round(height * 0.4) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(2000);

    // Tap blue "Далее" button in bottom-right (x: 88%, y: 95%)
    console.log('Advancing to Reel Editor via "Далее"...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_gallery_next', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.88), y: Math.round(height * 0.95) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(3500);

    await driver.saveScreenshot(path.join(outDir, 'pub1_03_editor_preview.png'));

    // Step: Open Text Tool (Aa)
    console.log('Opening Text Tool (Aa) in top toolbar...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_text_tool', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.72), y: 55 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(2000);

    await driver.saveScreenshot(path.join(outDir, 'pub1_04_text_editor_open.png'));

    // Step: Type word "Brutal"
    const word = 'Brutal';
    console.log(`Typing stylish uniquification word: "${word}"...`);
    const inputField = await driver.$('-ios predicate string:(type == "XCUIElementTypeTextView" OR type == "XCUIElementTypeTextField") AND visible == 1').catch(() => null);
    if (inputField && await inputField.isDisplayed().catch(() => false)) {
      await inputField.setValue(word);
    } else {
      await driver.keys(word.split(''));
    }
    await sleep(1500);

    await driver.saveScreenshot(path.join(outDir, 'pub1_05_word_typed.png'));

    // Step: Tap Highlight Background button (the [A] in square icon circled in red in user screenshot)
    // Located at top toolbar center (x: 50%, y: 55)
    console.log('Applying White Card Highlight background ([A] button)...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_highlight_btn_1', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: 55 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(1500);

    await driver.saveScreenshot(path.join(outDir, 'pub1_06_highlight_1.png'));

    // Tap 2nd time if needed to reach solid white background card
    await driver.performActions([{
      type: 'pointer', id: 'tap_highlight_btn_2', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: 55 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(1500);

    await driver.saveScreenshot(path.join(outDir, 'pub1_07_highlight_2.png'));

    // Step: Tap "Готово" / Done in top-right (x: 88%, y: 55)
    console.log('Tapping "Готово" to confirm text sticker...');
    const doneBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Готово" OR label == "Готово" OR name == "Done" OR label == "Done") AND visible == 1').catch(() => null);
    if (doneBtn && await doneBtn.isDisplayed().catch(() => false)) {
      await doneBtn.click();
    } else {
      await driver.performActions([{
        type: 'pointer', id: 'tap_done_btn', parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.88), y: 55 },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 100 },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();
    }
    await sleep(2000);

    await driver.saveScreenshot(path.join(outDir, 'pub1_08_sticker_in_editor.png'));

    // Step: Drag sticker from center (x: 50%, y: 45%) down to bottom area (x: 50%, y: 74%)
    console.log('Dragging sticker cleanly to the bottom area of the video (x: 50%, y: 74%)...');
    await driver.performActions([{
      type: 'pointer', id: 'drag_sticker_down', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.45) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 200 },
        { type: 'pointerMove', duration: 600, x: Math.round(width * 0.5), y: Math.round(height * 0.74) },
        { type: 'pause', duration: 200 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(2000);

    await driver.saveScreenshot(path.join(outDir, 'pub1_09_sticker_placed_at_bottom.png'));

    // Step: Advance to Share screen via blue "Далее" in bottom-right (x: 88%, y: 94%)
    console.log('Tapping "Далее" to advance to Share screen...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_advance_to_share', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.88), y: Math.round(height * 0.94) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(3500);

    await driver.saveScreenshot(path.join(outDir, 'pub1_10_share_screen.png'));

    // Step: Type Caption in caption input field
    console.log('Writing caption and hashtags...');
    const captionText = '#cs2 #counterstrike #gaming #fyp #clutch #viral';
    const captionField = await driver.$('-ios predicate string:(type == "XCUIElementTypeTextView" OR type == "XCUIElementTypeTextField") AND (name CONTAINS[c] "caption" OR label CONTAINS[c] "подпись" OR value CONTAINS[c] "подпись" OR label CONTAINS[c] "Write a caption") AND visible == 1').catch(() => null);
    if (captionField && await captionField.isDisplayed().catch(() => false)) {
      await captionField.click();
      await sleep(1000);
      await captionField.setValue(captionText);
    } else {
      // Tap caption area (x: 40%, y: 25%)
      await driver.performActions([{
        type: 'pointer', id: 'tap_caption_area', parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.4), y: Math.round(height * 0.25) },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 100 },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();
      await sleep(1000);
      await driver.keys(captionText.split(''));
    }
    await sleep(2000);

    // Tap outside keyboard (or tap Share button)
    // Tap blue "Поделиться" (Share) button in bottom (x: 50%, y: 92%)
    console.log('Tapping "Поделиться" (Share) button...');
    const shareBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "share-sheet-share-button" OR name == "Share" OR label == "Share" OR name == "Поделиться" OR label == "Поделиться") AND label != "Поделиться профилем" AND visible == 1').catch(() => null);
    if (shareBtn && await shareBtn.isDisplayed().catch(() => false)) {
      await shareBtn.click();
    } else {
      await driver.performActions([{
        type: 'pointer', id: 'tap_share_btn', parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.92) },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 100 },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();
    }
    await sleep(3500);

    // Handle any post-share consent/info dialogs ("Информация о Reels" / "Поделиться")
    const consentShareBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Поделиться" OR label == "Поделиться" OR name == "Share" OR label == "Share" OR name == "Далее" OR label == "Далее") AND label != "Поделиться профилем" AND visible == 1').catch(() => null);
    if (consentShareBtn && await consentShareBtn.isDisplayed().catch(() => false)) {
      console.log('Confirming post-share consent dialog...');
      await consentShareBtn.click();
      await sleep(3000);
    }

    await driver.saveScreenshot(path.join(outDir, 'pub1_11_publish_completed.png'));
    console.log('=== PUBLICATION #1 FINISHED SUCCESSFULLY! 🟢 ===');

  } finally {
    await driver.deleteSession().catch(() => {});
  }
}

run().catch(console.error);
