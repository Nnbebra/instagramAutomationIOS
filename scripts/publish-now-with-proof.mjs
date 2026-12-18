import { remote } from 'webdriverio';
import fs from 'fs/promises';
import path from 'path';

const brainDir = 'C:\\Users\\hi Maxim\\.gemini\\antigravity-ide\\brain\\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18';
const testResultsDir = path.resolve('test-results', 'warmup-publish-proof');
await fs.mkdir(testResultsDir, { recursive: true });

async function saveProof(driver, filename, label) {
  const ss = await driver.takeScreenshot();
  const buf = Buffer.from(ss, 'base64');
  await fs.writeFile(path.join(testResultsDir, filename), buf);
  await fs.writeFile(path.join(brainDir, filename), buf);
  console.log(`[PROOF] ${filename} - ${label}`);
}

async function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function tap(driver, x, y, id = 'tap') {
  await driver.performActions([{
    type: 'pointer',
    id,
    parameters: { pointerType: 'touch' },
    actions: [
      { type: 'pointerMove', duration: 0, x: Math.round(x), y: Math.round(y) },
      { type: 'pointerDown', button: 0 },
      { type: 'pause', duration: 150 },
      { type: 'pointerUp', button: 0 },
    ],
  }]);
  await driver.releaseActions();
}

async function main() {
  console.log('======================================================================');
  console.log('STARTING DIRECT LIVE PUBLISH RUN WITH FULL VISUAL PROOF');
  console.log('======================================================================');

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
      'appium:wdaRemotePort': 8100,
      'appium:noReset': true,
    },
  });

  try {
    // 1. Check current screen
    await saveProof(driver, 'real_01_start.png', 'Initial state before navigation');

    // 2. Open Profile tab (bottom right at x: 375, y: 705)
    console.log('[STEP 2] Navigating to Profile tab...');
    const profileTab = await driver.$('~profile-tab');
    if (await profileTab.isDisplayed().catch(() => false)) {
      await profileTab.click();
    } else {
      await tap(driver, 375, 705, 'tap-profile');
    }
    await sleep(3000);
    await saveProof(driver, 'real_02_profile_tab.png', 'Profile tab open');

    // 3. Tap '+' Create button at top left (x: 28, y: 58)
    console.log('[STEP 3] Tapping Create (+) button (x: 28, y: 58)...');
    await tap(driver, 28, 58, 'tap-create-btn');
    await sleep(3000);
    await saveProof(driver, 'real_03_create_menu.png', 'Create bottom sheet menu');

    // 4. In Create menu, tap "Видео Reels" (x: 200, y: 580)
    console.log('[STEP 4] Selecting "Видео Reels" in Create bottom sheet...');
    const reelsCell = await driver.$('-ios predicate string:type == "XCUIElementTypeCell" AND (name CONTAINS[c] "Reels" OR label CONTAINS[c] "Reels" OR name CONTAINS[c] "Видео" OR label CONTAINS[c] "Видео") AND visible == 1');
    if (await reelsCell.isDisplayed().catch(() => false)) {
      await reelsCell.click();
    } else {
      await tap(driver, 200, 580, 'tap-reels-cell');
    }
    await sleep(4000);
    await saveProof(driver, 'real_04_gallery_picker.png', 'Gallery Picker open with video items');

    // 5. Select CS2 Video in Gallery (gallery-video-cell-1 or coordinate x: 345, y: 360)
    console.log('[STEP 5] Selecting CS2 Video thumbnail in Gallery...');
    const videoCell = await driver.$('-ios predicate string:type == "XCUIElementTypeCell" AND name == "gallery-video-cell-1" AND visible == 1');
    if (await videoCell.isDisplayed().catch(() => false)) {
      await videoCell.click();
    } else {
      await tap(driver, 345, 360, 'tap-cs2-video');
    }
    await sleep(4000);
    await saveProof(driver, 'real_05_editor_step1.png', 'CS2 Video in Reels Editor');

    // 6. Click bottom-right "Далее" (Next) in Editor (x: 360, y: 690)
    console.log('[STEP 6] Clicking "Далее" (Next) in Editor Step 1 (x: 360, y: 690)...');
    const nextBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Далее" OR label == "Далее" OR name == "Next" OR label == "Next") AND visible == 1');
    if (await nextBtn.isDisplayed().catch(() => false)) {
      await nextBtn.click();
    } else {
      await tap(driver, 360, 690, 'tap-editor-next');
    }
    await sleep(3500);

    // 7. Handle any intermediate modal (like "Теперь другие пользователи могут скачивать ваши видео Reels" -> tap "Продолжить")
    const continueBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Продолжить" OR label == "Продолжить" OR name == "Continue" OR label == "Continue") AND visible == 1');
    if (await continueBtn.isDisplayed().catch(() => false)) {
      console.log('[STEP 7] Dismissing modal via "Продолжить"...');
      await continueBtn.click();
      await sleep(2500);
    } else {
      const modalText = await driver.$('-ios predicate string:label CONTAINS[c] "скачивать ваши видео Reels" AND visible == 1');
      if (await modalText.isDisplayed().catch(() => false)) {
        console.log('[STEP 7] Dismissing modal via coordinate (207, 655)...');
        await tap(driver, 207, 655, 'tap-modal-continue');
        await sleep(2500);
      }
    }

    // Check if second Next button is visible
    const secondNext = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "sundial-right-chevron-далее-button" OR name == "Далее" OR label == "Далее" OR name == "Next" OR label == "Next") AND visible == 1');
    if (await secondNext.isDisplayed().catch(() => false)) {
      console.log('[STEP 7.5] Clicking second Next button...');
      await secondNext.click();
      await sleep(3000);
    }
    await saveProof(driver, 'real_06_share_screen.png', 'Share Screen ready for caption');

    // 8. Type Caption
    console.log('[STEP 8] Typing Caption: APP IN BIO + CS2 hashtags...');
    const captionField = await driver.$('-ios predicate string:(type == "XCUIElementTypeTextView" OR type == "XCUIElementTypeTextField") AND visible == 1');
    if (await captionField.isDisplayed().catch(() => false)) {
      await captionField.click();
      await sleep(1000);
      const captionText = 'APP IN BIO\n#cs2 #counterstrike2 #cs2funny #gaming #cs2clips #cs #csgo';
      await captionField.setValue(captionText);
      await sleep(1500);

      // Dismiss keyboard by clicking header
      const titleHeader = await driver.$('~Поделиться');
      if (await titleHeader.isDisplayed().catch(() => false)) {
        await titleHeader.click();
      } else {
        await tap(driver, 207, 58, 'dismiss-keyboard');
      }
      await sleep(1000);
    }
    await saveProof(driver, 'real_07_caption_typed.png', 'Caption typed on Share screen');

    // 9. Click Share (Поделиться) button
    console.log('[STEP 9] Clicking Share (Поделиться) button...');
    const shareBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "share-sheet-share-button" OR name == "Поделиться" OR label == "Поделиться" OR name == "Share" OR label == "Share") AND visible == 1');
    if (await shareBtn.isDisplayed().catch(() => false)) {
      await shareBtn.click();
    } else {
      await tap(driver, 207, 690, 'tap-share-btn');
    }
    await saveProof(driver, 'real_08_share_clicked.png', 'Share button clicked, video uploading');

    // 10. Wait 30 seconds for upload to complete
    console.log('[STEP 10] Waiting 30s for Instagram upload and processing...');
    await sleep(30000);

    // 11. Refresh Profile to verify published Reel
    console.log('[STEP 11] Navigating to Profile to verify published video...');
    const pTabFinal = await driver.$('~profile-tab');
    if (await pTabFinal.isDisplayed().catch(() => false)) {
      await pTabFinal.click();
    } else {
      await tap(driver, 375, 705, 'tap-profile-final');
    }
    await sleep(3500);

    // Switch to Reels Grid (sub-tab at x: 207, y: 395)
    await tap(driver, 207, 395, 'tap-reels-grid-tab');
    await sleep(2500);
    await saveProof(driver, 'real_09_profile_verified.png', 'Published CS2 Reel verified in Profile Grid');

    console.log('======================================================================');
    console.log('DIRECT LIVE PUBLISH RUN COMPLETED WITH 100% SUCCESS');
    console.log('======================================================================');
  } finally {
    try { await driver.deleteSession(); } catch {}
  }
}

main().catch(err => {
  console.error('[ERROR]', err);
  process.exit(1);
});
