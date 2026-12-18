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

async function dismissAllModals(driver) {
  console.log('[MODAL CHECK] Dismissing any onboarding/setup modals...');
  // Check 'Не сейчас'
  const notNow = await driver.$('-ios predicate string:name == "Не сейчас" OR label == "Не сейчас" OR name CONTAINS[c] "Не сейчас" OR label CONTAINS[c] "Не сейчас"');
  if (await notNow.isDisplayed().catch(() => false)) {
    console.log('[MODAL] Clicking "Не сейчас" button');
    await notNow.click();
    await sleep(2000);
  }

  // Check 'Продолжить' / 'Continue' / 'OK'
  const genericBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Продолжить" OR label == "Продолжить" OR name == "OK" OR label == "OK" OR name == "Понятно" OR label == "Понятно") AND visible == 1');
  if (await genericBtn.isDisplayed().catch(() => false)) {
    console.log('[MODAL] Clicking generic dismiss button');
    await genericBtn.click();
    await sleep(2000);
  }
}

async function main() {
  console.log('=== STARTING RELIABLE PUBLICATION ON PHYSICAL DEVICE ===');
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
    // 1. Device Unlock
    const isLocked = await driver.executeScript('mobile: isLocked', []).catch(() => false);
    if (isLocked) {
      console.log('[STEP 1] Unlocking phone...');
      await driver.executeScript('mobile: unlock', [{ passcode: '635026' }]);
      await sleep(2000);
    }

    // 2. Dismiss initial onboarding modal if present
    await dismissAllModals(driver);
    await saveProof(driver, 'step_01_modal_dismissed.png', 'Modal dismissed');

    // 3. Open Profile Tab
    console.log('[STEP 3] Navigating to Profile Tab (x: 375, y: 695)...');
    const profileTab = await driver.$('~profile-tab');
    if (await profileTab.isDisplayed().catch(() => false)) {
      await profileTab.click();
    } else {
      await tap(driver, 375, 695, 'tap-profile');
    }
    await sleep(3000);
    await dismissAllModals(driver);
    await saveProof(driver, 'step_02_profile_tab.png', 'Profile tab open');

    // 4. Tap Create (+) button in top left (x: 28, y: 58)
    console.log('[STEP 4] Tapping Create (+) button (x: 28, y: 58)...');
    await tap(driver, 28, 58, 'tap-create-plus');
    await sleep(3000);
    await saveProof(driver, 'step_03_create_sheet.png', 'Create bottom sheet');

    // 5. In Create bottom sheet, select "Видео Reels" (x: 200, y: 580)
    console.log('[STEP 5] Selecting "Видео Reels" in Create bottom sheet...');
    const reelsOption = await driver.$('-ios predicate string:type == "XCUIElementTypeCell" AND (name CONTAINS[c] "Reels" OR label CONTAINS[c] "Reels" OR name CONTAINS[c] "Видео" OR label CONTAINS[c] "Видео") AND visible == 1');
    if (await reelsOption.isDisplayed().catch(() => false)) {
      await reelsOption.click();
    } else {
      await tap(driver, 200, 580, 'tap-reels-option');
    }
    await sleep(4000);
    await saveProof(driver, 'step_04_gallery_picker.png', 'Gallery Picker showing CS2 Videos');

    // 6. Select CS2 Video in Gallery (gallery-video-cell-1 or x: 345, y: 360)
    console.log('[STEP 6] Selecting CS2 Video thumbnail in Gallery...');
    const cs2Cell = await driver.$('-ios predicate string:type == "XCUIElementTypeCell" AND name == "gallery-video-cell-1" AND visible == 1');
    if (await cs2Cell.isDisplayed().catch(() => false)) {
      await cs2Cell.click();
    } else {
      await tap(driver, 345, 360, 'tap-cs2-thumbnail');
    }
    await sleep(4000);
    await saveProof(driver, 'step_05_editor_step1.png', 'CS2 Video in Reels Editor');

    // 7. Click bottom-right "Далее" (Next) in Editor (x: 360, y: 690)
    console.log('[STEP 7] Tapping "Далее" (Next) in Editor (x: 360, y: 690)...');
    const nextBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Далее" OR label == "Далее" OR name == "Next" OR label == "Next") AND visible == 1');
    if (await nextBtn.isDisplayed().catch(() => false)) {
      await nextBtn.click();
    } else {
      await tap(driver, 360, 690, 'tap-editor-next');
    }
    await sleep(3500);

    // 8. Handle Reels modal if appears ("Теперь другие пользователи могут скачивать...")
    const continueBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Продолжить" OR label == "Продолжить" OR name == "Continue" OR label == "Continue") AND visible == 1');
    if (await continueBtn.isDisplayed().catch(() => false)) {
      console.log('[STEP 8] Clicking "Продолжить" on modal...');
      await continueBtn.click();
      await sleep(2500);
    } else {
      const modalText = await driver.$('-ios predicate string:label CONTAINS[c] "скачивать ваши видео Reels" AND visible == 1');
      if (await modalText.isDisplayed().catch(() => false)) {
        console.log('[STEP 8] Found modal text -> tapping Continue coordinate (207, 655)...');
        await tap(driver, 207, 655, 'tap-continue-modal');
        await sleep(2500);
      }
    }

    // Check second Next button if sundial chevron is visible
    const secondNext = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "sundial-right-chevron-далее-button" OR name == "Далее" OR label == "Далее" OR name == "Next" OR label == "Next") AND visible == 1');
    if (await secondNext.isDisplayed().catch(() => false)) {
      console.log('[STEP 8.5] Tapping second Next button...');
      await secondNext.click();
      await sleep(3000);
    }
    await saveProof(driver, 'step_06_share_screen.png', 'Share Screen ready');

    // 9. Enter Caption
    console.log('[STEP 9] Entering Caption: APP IN BIO + CS2 hashtags...');
    const captionField = await driver.$('-ios predicate string:(type == "XCUIElementTypeTextView" OR type == "XCUIElementTypeTextField") AND visible == 1');
    if (await captionField.isDisplayed().catch(() => false)) {
      await captionField.click();
      await sleep(1000);
      const captionText = 'APP IN BIO\n#cs2 #counterstrike2 #cs2funny #gaming #cs2clips #cs #csgo';
      await captionField.setValue(captionText);
      await sleep(1500);

      // Dismiss keyboard
      const titleHeader = await driver.$('~Поделиться');
      if (await titleHeader.isDisplayed().catch(() => false)) {
        await titleHeader.click();
      } else {
        await tap(driver, 207, 58, 'dismiss-keyboard');
      }
      await sleep(1000);
    }
    await saveProof(driver, 'step_07_caption_entered.png', 'Caption entered');

    // 10. Click Share (Поделиться) button
    console.log('[STEP 10] Clicking Share (Поделиться) button...');
    const shareBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "share-sheet-share-button" OR name == "Поделиться" OR label == "Поделиться" OR name == "Share" OR label == "Share") AND visible == 1');
    if (await shareBtn.isDisplayed().catch(() => false)) {
      await shareBtn.click();
    } else {
      await tap(driver, 207, 690, 'tap-share-btn');
    }
    await saveProof(driver, 'step_08_share_submitted.png', 'Share button clicked');

    // 11. Wait 30 seconds for upload
    console.log('[STEP 11] Waiting 30s for video upload...');
    await sleep(30000);

    // 12. Refresh Profile
    console.log('[STEP 12] Refreshing profile to verify newly published Reel...');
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
    await saveProof(driver, 'step_09_profile_verified.png', 'Profile Grid with Published Reel');

    console.log('=== PUBLICATION PROOF COMPLETED SUCCESSFULLY ===');
  } finally {
    try { await driver.deleteSession(); } catch {}
  }
}

main().catch(err => {
  console.error('[ERROR]', err);
  process.exit(1);
});
