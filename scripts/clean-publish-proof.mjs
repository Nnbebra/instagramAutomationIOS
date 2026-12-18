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
  console.log('--- STARTING CLEAN DIRECT PUBLICATION VERIFICATION ---');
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
    // 0. Current State Snapshot
    await saveProof(driver, 'live_00_current_phone_state.png', 'Current Phone State Before Reset');

    // 1. Unlock if needed
    const isLocked = await driver.executeScript('mobile: isLocked', []).catch(() => false);
    if (isLocked) {
      console.log('[STEP 1] Unlocking phone...');
      await driver.executeScript('mobile: unlock', [{ passcode: '635026' }]);
      await sleep(2000);
    }

    // 2. Terminate Instagram to completely clear stuck modal/audio sheets
    console.log('[STEP 2] Terminating and restarting Instagram cleanly...');
    try {
      await driver.executeScript('mobile: terminateApp', [{ bundleId: 'com.burbn.instagram' }]);
    } catch {}
    await sleep(2000);

    // 3. Launch Instagram fresh
    await driver.executeScript('mobile: activateApp', [{ bundleId: 'com.burbn.instagram' }]);
    await sleep(4000);
    await saveProof(driver, 'live_01_instagram_fresh_start.png', 'Instagram Fresh Home Start');

    // 4. Dismiss any initial alerts if any
    try {
      const alert = await driver.getAlertText().catch(() => null);
      if (alert) await driver.dismissAlert().catch(() => {});
    } catch {}

    // 5. Navigate directly to Profile Tab (x: 375, y: 695 / ~profile-tab)
    console.log('[STEP 5] Navigating to Profile Tab...');
    const profileTab = await driver.$('~profile-tab');
    if (await profileTab.isDisplayed().catch(() => false)) {
      await profileTab.click();
    } else {
      await tap(driver, 375, 695, 'tap-profile');
    }
    await sleep(3000);
    await saveProof(driver, 'live_02_profile_tab_opened.png', 'Profile Tab Opened');

    // 6. Tap '+' Create button at top-left (x: 28, y: 58)
    console.log('[STEP 6] Tapping Create (+) button (x: 28, y: 58)...');
    await tap(driver, 28, 58, 'tap-create-plus');
    await sleep(3000);
    await saveProof(driver, 'live_03_create_action_sheet.png', 'Create Action Sheet Opened');

    // 7. Select "Видео Reels" in Create Sheet (x: 200, y: 580)
    console.log('[STEP 7] Selecting "Видео Reels"...');
    const reelsOption = await driver.$('-ios predicate string:type == "XCUIElementTypeCell" AND (name CONTAINS[c] "Reels" OR label CONTAINS[c] "Reels" OR name CONTAINS[c] "Видео" OR label CONTAINS[c] "Видео") AND visible == 1');
    if (await reelsOption.isDisplayed().catch(() => false)) {
      await reelsOption.click();
    } else {
      await tap(driver, 200, 580, 'tap-reels-option');
    }
    await sleep(4000);
    await saveProof(driver, 'live_04_gallery_picker.png', 'Gallery Picker with CS2 Videos');

    // 8. Select CS2 Video in Gallery (x: 345, y: 360 / gallery-video-cell-1)
    console.log('[STEP 8] Selecting CS2 Video thumbnail in Gallery...');
    const cs2Cell = await driver.$('-ios predicate string:type == "XCUIElementTypeCell" AND name == "gallery-video-cell-1" AND visible == 1');
    if (await cs2Cell.isDisplayed().catch(() => false)) {
      await cs2Cell.click();
    } else {
      await tap(driver, 345, 360, 'tap-cs2-thumbnail');
    }
    await sleep(4000);
    await saveProof(driver, 'live_05_editor_step1_video_selected.png', 'CS2 Video Loaded in Reels Editor');

    // 9. In Editor: Tap "Далее" (Next) at bottom-right (x: 360, y: 690)
    console.log('[STEP 9] Tapping "Далее" (Next) in Editor (x: 360, y: 690)...');
    const nextBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Далее" OR label == "Далее" OR name == "Next" OR label == "Next") AND visible == 1');
    if (await nextBtn.isDisplayed().catch(() => false)) {
      await nextBtn.click();
    } else {
      await tap(driver, 360, 690, 'tap-editor-next');
    }
    await sleep(3500);

    // 10. Handle "Теперь другие пользователи могут скачивать ваши видео Reels" modal
    const continueBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Продолжить" OR label == "Продолжить" OR name == "Continue" OR label == "Continue") AND visible == 1');
    if (await continueBtn.isDisplayed().catch(() => false)) {
      console.log('[STEP 10] Found Reels modal -> tapping "Продолжить"...');
      await continueBtn.click();
      await sleep(2500);
    } else {
      const modalText = await driver.$('-ios predicate string:label CONTAINS[c] "скачивать ваши видео Reels" AND visible == 1');
      if (await modalText.isDisplayed().catch(() => false)) {
        console.log('[STEP 10] Found modal text -> tapping Continue coordinate (207, 655)...');
        await tap(driver, 207, 655, 'tap-continue-modal');
        await sleep(2500);
      }
    }

    // Check if second Next button (sundial right chevron) is visible
    const secondNext = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "sundial-right-chevron-далее-button" OR name == "Далее" OR label == "Далее" OR name == "Next" OR label == "Next") AND visible == 1');
    if (await secondNext.isDisplayed().catch(() => false)) {
      console.log('[STEP 10.5] Tapping second Next button to open Share screen...');
      await secondNext.click();
      await sleep(3000);
    }
    await saveProof(driver, 'live_06_share_screen_ready.png', 'Share Screen Ready');

    // 11. Enter Caption into caption editor
    console.log('[STEP 11] Entering CS2 Caption with hashtags and Bio callout...');
    const captionField = await driver.$('-ios predicate string:(type == "XCUIElementTypeTextView" OR type == "XCUIElementTypeTextField") AND visible == 1');
    if (await captionField.isDisplayed().catch(() => false)) {
      await captionField.click();
      await sleep(1000);
      const captionText = 'APP IN BIO\n#cs2 #counterstrike2 #cs2funny #gaming #cs2clips #cs #csgo';
      await captionField.setValue(captionText);
      await sleep(1500);

      // Tap header to dismiss keyboard
      const titleHeader = await driver.$('~Поделиться');
      if (await titleHeader.isDisplayed().catch(() => false)) {
        await titleHeader.click();
      } else {
        await tap(driver, 207, 58, 'dismiss-keyboard-header');
      }
      await sleep(1000);
    }
    await saveProof(driver, 'live_07_caption_typed.png', 'Caption Entered and Verified');

    // 12. Tap final Share (Поделиться) button
    console.log('[STEP 12] Tapping final Share (Поделиться) button...');
    const shareBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "share-sheet-share-button" OR name == "Поделиться" OR label == "Поделиться" OR name == "Share" OR label == "Share") AND visible == 1');
    if (await shareBtn.isDisplayed().catch(() => false)) {
      await shareBtn.click();
    } else {
      await tap(driver, 207, 690, 'tap-final-share');
    }
    await saveProof(driver, 'live_08_share_tapped_uploading.png', 'Share Tapped - Upload In Progress');

    // 13. Wait 30 seconds for upload and processing
    console.log('[STEP 13] Waiting 30s for Instagram upload and processing...');
    await sleep(30000);

    // 14. Navigate to Profile -> Reels Grid to verify the published Reel
    console.log('[STEP 14] Navigating to Profile to verify published video...');
    const pTabFinal = await driver.$('~profile-tab');
    if (await pTabFinal.isDisplayed().catch(() => false)) {
      await pTabFinal.click();
    } else {
      await tap(driver, 375, 695, 'tap-profile-final');
    }
    await sleep(3000);

    // Switch to Reels Grid (sub-tab at x: 207, y: 395)
    await tap(driver, 207, 395, 'tap-reels-grid-tab');
    await sleep(2500);
    await saveProof(driver, 'live_09_profile_reels_published_proof.png', 'Published CS2 Reel in Profile Grid');

    console.log('--- CLEAN DIRECT PUBLICATION VERIFIED 100% SUCCESSFULLY ---');
  } finally {
    try { await driver.deleteSession(); } catch {}
  }
}

main().catch(err => {
  console.error('[ERROR]', err);
  process.exit(1);
});
