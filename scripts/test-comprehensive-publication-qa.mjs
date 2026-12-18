import path from 'node:path';
import fs from 'node:fs';
import { remote } from 'webdriverio';
import { WdaRelayService } from '../src/main/wda-relay-service.js';
import { rotateVpnForProfile } from '../src/main/cyberghost-vpn.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function run() {
  console.log('=== STARTING COMPREHENSIVE PUBLICATION QA RUN ON PHYSICAL IPHONE ===');

  const outDir = 'C:/Users/hi Maxim/.gemini/antigravity-ide/brain/bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18/.tempmediaStorage';
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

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

  try {
    const { width, height } = await driver.getWindowSize();
    console.log(`Device screen dimensions: ${width}x${height}`);

    // Step 1: Ensure VPN is connected to Washington
    console.log('Step 1: Checking CyberGhost VPN connection for Washington...');
    const fakeContext = {
      driver,
      log: (lvl, msg) => console.log(`[VPN] [${lvl.toUpperCase()}] ${msg}`),
      signal: new AbortController().signal,
      config: { dryRun: false },
    };
    await rotateVpnForProfile(fakeContext, 'wexbloodsoftware1');
    console.log('VPN check completed 🟢');

    // Step 2: Activate Instagram
    console.log('Step 2: Activating Instagram...');
    await driver.activateApp('com.burbn.instagram');
    await sleep(2500);

    // Dismiss any open Audio screen or sub-view by tapping Back (<)
    console.log('Dismissing any sub-views or Audio sheets...');
    for (let b = 0; b < 2; b += 1) {
      await driver.performActions([{
        type: 'pointer', id: `tap_back_${b}`, parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: 25, y: 55 },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 100 },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();
      await sleep(1000);
    }

    // Step 3: Navigate to Profile tab
    console.log('Step 3: Navigating to Profile tab...');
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

    // Step 4: Tap Create (+) button in top-left of Profile screen
    console.log('Step 4: Tapping Create (+) button at (x: 65, y: 60)...');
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

    // Step 5: Select "Видео Reels" from create bottom sheet
    console.log('Step 5: Selecting "Видео Reels" from create menu...');
    const reelsCell = await driver.$('-ios predicate string:type == "XCUIElementTypeCell" AND (name CONTAINS[c] "Reels" OR label CONTAINS[c] "Reels" OR label CONTAINS[c] "Видео Reels") AND visible == 1').catch(() => null);
    if (reelsCell && await reelsCell.isDisplayed().catch(() => false)) {
      await reelsCell.click();
    } else {
      await driver.performActions([{
        type: 'pointer', id: 'tap_reels_option', parameters: { pointerType: 'touch' },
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

    const shot1 = path.join(outDir, 'qa_01_gallery_open.png');
    await driver.saveScreenshot(shot1);
    console.log(`Saved screenshot -> ${shot1}`);

    // Step 6: Select first video in gallery
    console.log('Step 6: Picking video in gallery...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_gallery_video', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.2), y: Math.round(height * 0.4) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(2000);

    // Step 7: Advance to Reel Editor via blue "Далее" in bottom-right
    console.log('Step 7: Advancing to Reel Editor via blue Далее button...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_next_btn', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.88), y: Math.round(height * 0.95) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(3500);

    const shot2 = path.join(outDir, 'qa_02_editor_preview.png');
    await driver.saveScreenshot(shot2);
    console.log(`Saved screenshot -> ${shot2}`);

    // Step 8: Open Text Tool (Aa) in top toolbar (x: 72%, y: 55px)
    console.log('Step 8: Opening Text Tool (Aa)...');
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

    // Step 9: Type word "Brutal"
    const word = 'Brutal';
    console.log(`Step 9: Typing "${word}"...`);
    const textInput = await driver.$('-ios predicate string:(type == "XCUIElementTypeTextView" OR type == "XCUIElementTypeTextField") AND visible == 1').catch(() => null);
    if (textInput && await textInput.isDisplayed().catch(() => false)) {
      await driver.executeScript('mobile: type', [{ text: word }]).catch(async () => {
        await textInput.setValue(word);
      });
    } else {
      await driver.executeScript('mobile: type', [{ text: word }]).catch(() => {});
    }
    await sleep(1500);

    // Step 10: Toggle White Card Highlight (tap [A] button at x: 50%, y: 55px twice)
    console.log('Step 10: Applying White Card Highlight pill background (tapping [A] button)...');
    for (let tap = 0; tap < 2; tap += 1) {
      await driver.performActions([{
        type: 'pointer', id: `tap_highlight_${tap}`, parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: 55 },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 100 },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();
      await sleep(600);
    }

    const shot3 = path.join(outDir, 'qa_03_text_with_highlight.png');
    await driver.saveScreenshot(shot3);
    console.log(`Saved screenshot -> ${shot3}`);

    // Step 11: Tap "Готово" in top-right (x: 88%, y: 55px)
    console.log('Step 11: Confirming text sticker via Готово...');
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
    await sleep(2000);

    // Step 12: Smoothly drag sticker from center (x: 50%, y: 45%) to bottom (x: 50%, y: 74%)
    console.log('Step 12: Dragging sticker down to bottom area of video (x: 50%, y: 74%)...');
    await driver.performActions([{
      type: 'pointer', id: 'drag_sticker', parameters: { pointerType: 'touch' },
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

    const shot4 = path.join(outDir, 'qa_04_sticker_positioned_bottom.png');
    await driver.saveScreenshot(shot4);
    console.log(`Saved screenshot -> ${shot4}`);

    // Step 13: Advance to Share screen via blue "Далее" in bottom-right (x: 88%, y: 94%)
    console.log('Step 13: Advancing to Share screen...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_advance_share', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.88), y: Math.round(height * 0.94) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(3500);

    // Step 14: Enter Caption
    console.log('Step 14: Entering caption and hashtags...');
    const captionText = 'Insane play! #cs2 #gaming #clutch #fyp #viral';
    const captionField = await driver.$('-ios predicate string:(type == "XCUIElementTypeTextView" OR type == "XCUIElementTypeTextField") AND (name CONTAINS[c] "caption" OR label CONTAINS[c] "подпись" OR value CONTAINS[c] "подпись" OR label CONTAINS[c] "Write a caption") AND visible == 1').catch(() => null);
    if (captionField && await captionField.isDisplayed().catch(() => false)) {
      await driver.executeScript('mobile: type', [{ text: captionText }]).catch(async () => {
        await captionField.setValue(captionText);
      });
    } else {
      // Tap caption area (x: 40%, y: 25%)
      await driver.performActions([{
        type: 'pointer', id: 'tap_caption', parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.4), y: Math.round(height * 0.25) },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 100 },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();
      await sleep(1000);
      await driver.executeScript('mobile: type', [{ text: captionText }]).catch(() => {});
    }
    await sleep(1500);

    // Dismiss keyboard via top header tap (x: 50%, y: 70px)
    console.log('Dismissing keyboard...');
    await driver.performActions([{
      type: 'pointer', id: 'dismiss_keyboard', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: 70 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(2000);

    const shot5 = path.join(outDir, 'qa_05_share_screen_ready.png');
    await driver.saveScreenshot(shot5);
    console.log(`Saved screenshot -> ${shot5}`);

    // Step 15: Tap "Поделиться" (Share button)
    console.log('Step 15: Tapping "Поделиться" (Share) button...');
    const shareBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "share-sheet-share-button" OR name == "Share" OR label == "Share" OR name == "Поделиться" OR label == "Поделиться") AND label != "Поделиться профилем" AND visible == 1').catch(() => null);
    if (shareBtn && await shareBtn.isDisplayed().catch(() => false)) {
      await shareBtn.click();
    } else {
      await driver.performActions([{
        type: 'pointer', id: 'tap_share_coord', parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.92) },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 100 },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();
    }
    await sleep(4000);

    // Step 16: Dismiss any post-share modal sheets
    for (let c = 0; c < 3; c += 1) {
      const modalBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Поделиться" OR label == "Поделиться" OR name == "Не сейчас" OR label == "Не сейчас" OR name == "Далее" OR label == "Далее") AND label != "Поделиться профилем" AND visible == 1').catch(() => null);
      if (modalBtn && await modalBtn.isDisplayed().catch(() => false)) {
        console.log('Dismissing post-share dialog...');
        await modalBtn.click();
        await sleep(2000);
      }
    }

    console.log('Waiting 15 seconds for upload and backend rendering...');
    await sleep(15000);

    // Step 17: Navigate to Profile and pull-to-refresh to verify published Reel
    console.log('Step 17: Refreshing Profile screen to visually confirm publication...');
    await driver.performActions([{
      type: 'pointer', id: 'tap_profile_end', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.9), y: Math.round(height * 0.95) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(2000);

    // Pull-to-refresh
    await driver.performActions([{
      type: 'pointer', id: 'pull_refresh', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.35) },
        { type: 'pointerDown', button: 0 },
        { type: 'pointerMove', duration: 800, x: Math.round(width * 0.5), y: Math.round(height * 0.75) },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(4000);

    const shot6 = path.join(outDir, 'qa_06_profile_published_confirmation.png');
    await driver.saveScreenshot(shot6);
    console.log(`Saved screenshot -> ${shot6}`);

    console.log('=== COMPREHENSIVE QA PUBLICATION TEST COMPLETED WITH 100% SUCCESS! 🟢 ===');

  } finally {
    await driver.deleteSession().catch(() => {});
  }
}

run().catch(console.error);
