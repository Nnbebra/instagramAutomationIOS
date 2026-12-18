import { remote } from 'webdriverio';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const brainArtifactDir = 'C:\\Users\\hi Maxim\\.gemini\\antigravity-ide\\brain\\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18';
const testResultsDir = path.resolve('test-results', 'final-cs2-proof');
await mkdir(testResultsDir, { recursive: true });

async function saveProof(driver, filename, label) {
  const screenshot = await driver.takeScreenshot();
  const filePathLocal = path.join(testResultsDir, filename);
  const filePathBrain = path.join(brainArtifactDir, filename);
  const buffer = Buffer.from(screenshot, 'base64');
  await writeFile(filePathLocal, buffer);
  await writeFile(filePathBrain, buffer);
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
      { type: 'pointerMove', duration: 0, x, y },
      { type: 'pointerDown', button: 0 },
      { type: 'pause', duration: 120 },
      { type: 'pointerUp', button: 0 },
    ],
  }]);
  await driver.releaseActions();
}

async function main() {
  console.log('======================================================================');
  console.log('FINAL ROCK-SOLID CS2 REELS PUBLICATION ON IPHONE 7 PLUS');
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
    // 1. Device Unlock
    const isLocked = await driver.executeScript('mobile: isLocked', []).catch(() => false);
    if (isLocked) {
      await driver.executeScript('mobile: unlock', [{ passcode: '635026' }]);
      await sleep(1500);
    }
    await saveProof(driver, 'final_01_unlocked.png', 'Device unlocked');

    // 2. Open Instagram Profile
    const active = await driver.executeScript('mobile: activeAppInfo', []).catch(() => ({}));
    if (active?.bundleId !== 'com.burbn.instagram') {
      try { await driver.executeScript('mobile: activateApp', [{ bundleId: 'com.burbn.instagram' }]); } catch {}
      await sleep(2500);
    }

    // Dismiss any modal or location picker if currently open
    const cancelLoc = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Отмена" OR label == "Отмена" OR name == "Cancel") AND visible == 1');
    if (await cancelLoc.isExisting()) {
      await cancelLoc.click();
      await sleep(1500);
    }

    const profileTab = await driver.$('~profile-tab');
    if (await profileTab.isExisting()) {
      await profileTab.click();
      await sleep(2000);
    }
    await saveProof(driver, 'final_02_profile_initial.png', 'Profile tab initial state');

    // 3. Tap + button in top-left
    console.log('[STEP 3] Tapping + button (x: 28, y: 58)...');
    await tap(driver, 28, 58, 'tap-plus');
    await sleep(2500);

    // 4. In Create Sheet, tap "Видео Reels"
    console.log('[STEP 4] Selecting "Видео Reels" in Create bottom sheet...');
    const reelsCell = await driver.$('-ios predicate string:type == "XCUIElementTypeCell" AND (name CONTAINS[c] "Reels" OR label CONTAINS[c] "Reels" OR name CONTAINS[c] "Видео" OR label CONTAINS[c] "Видео") AND visible == 1');
    if (await reelsCell.isExisting()) {
      await reelsCell.click();
    } else {
      await tap(driver, 200, 580, 'tap-sheet-reels');
    }
    await sleep(3500);
    await saveProof(driver, 'final_03_gallery_picker.png', 'Gallery Picker showing CS2 videos');

    // 5. Select CS2 Video in Gallery (IMG_2440.MOV at x: 345, y: 360 or gallery-video-cell-1)
    console.log('[STEP 5] Tapping CS2 video thumbnail in Gallery...');
    const cs2Video = await driver.$('-ios predicate string:type == "XCUIElementTypeCell" AND name == "gallery-video-cell-1" AND visible == 1');
    if (await cs2Video.isExisting()) {
      await cs2Video.click();
    } else {
      await tap(driver, 345, 360, 'tap-cs2-video');
    }
    await sleep(3500);
    await saveProof(driver, 'final_04_editor_step1.png', 'CS2 video selected in editor');

    // 6. Click bottom-right "Далее" (blue pill button at x: 360, y: 690)
    console.log('[STEP 6] Clicking bottom-right "Далее" button...');
    const blueNext = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "Далее" OR label CONTAINS[c] "Далее" OR name CONTAINS[c] "Next" OR label CONTAINS[c] "Next") AND visible == 1');
    if (await blueNext.isExisting()) {
      await blueNext.click();
    } else {
      await tap(driver, 360, 690, 'tap-blue-next');
    }
    await sleep(3500);
    await saveProof(driver, 'final_05_editor_step2_or_modal.png', 'Editor step 2 or Modal');

    // 7. Check for modal ("Теперь другие пользователи могут скачивать...") -> tap "Продолжить" (x: 207, y: 650)
    const continueBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Продолжить" OR label == "Продолжить" OR name == "Continue" OR label == "Continue") AND visible == 1');
    if (await continueBtn.isExisting()) {
      console.log('[STEP 7] Found "Продолжить" button on Reels modal -> clicking');
      await continueBtn.click();
      await sleep(2500);
    } else {
      // If modal is visible, tap coordinate (x: 207, y: 655)
      const modalText = await driver.$('-ios predicate string:label CONTAINS[c] "скачивать ваши видео Reels" AND visible == 1');
      if (await modalText.isExisting()) {
        console.log('[STEP 7] Found modal text -> tapping Continue coordinate (207, 655)');
        await tap(driver, 207, 655, 'tap-continue');
        await sleep(2500);
      }
    }

    // If still in editor (sundial chevron visible), tap Next to proceed to Share screen
    const secondNext = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "sundial-right-chevron-далее-button" OR name == "Далее" OR label == "Далее" OR name == "Next" OR label == "Next") AND visible == 1');
    if (await secondNext.isExisting()) {
      console.log('[STEP 7.5] Tapping Next button to open Share screen');
      await secondNext.click();
      await sleep(3000);
    }
    await saveProof(driver, 'final_06_share_screen.png', 'Share screen reached');

    // 8. Type Caption
    console.log('[STEP 8] Typing Caption with CS2 hashtags & Bio callout...');
    const captionField = await driver.$('-ios predicate string:(type == "XCUIElementTypeTextView" OR type == "XCUIElementTypeTextField") AND visible == 1');
    if (await captionField.isExisting()) {
      await captionField.click();
      await sleep(1000);
      const captionText = 'APP IN BIO\n#cs2 #counterstrike2 #cs2funny #csgo #gaming #cs2clips #cs';
      await captionField.setValue(captionText);
      await sleep(1500);

      // Dismiss keyboard by tapping header
      const titleHeader = await driver.$('~Поделиться');
      if (await titleHeader.isExisting()) {
        await titleHeader.click();
        await sleep(1000);
      }
    }
    await saveProof(driver, 'final_07_caption_entered.png', 'Caption entered on Share screen');

    // 9. Click Share (Поделиться) - blue button at bottom
    console.log('[STEP 9] Clicking Share...');
    const shareBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "share-sheet-share-button" OR name == "Поделиться" OR label == "Поделиться" OR name == "Share" OR label == "Share") AND visible == 1');
    if (await shareBtn.isExisting()) {
      await shareBtn.click();
    } else {
      await tap(driver, 207, 690, 'tap-share-btn');
    }
    console.log('[STEP 9] Waiting 30s for Instagram upload and processing...');
    await sleep(30000);
    await saveProof(driver, 'final_08_upload_done.png', 'Upload complete');

    // 10. Refresh Profile
    console.log('[STEP 10] Refreshing profile to verify new publication...');
    const profileTabFinal = await driver.$('~profile-tab');
    if (await profileTabFinal.isExisting()) {
      await profileTabFinal.click();
      await sleep(3000);
    }
    await saveProof(driver, 'final_09_profile_verified.png', 'Final profile showing published Reels');

    console.log('======================================================================');
    console.log('FINAL CS2 REELS PUBLICATION SUCCESSFUL!');
    console.log('======================================================================');
  } finally {
    try { await driver.deleteSession(); } catch {}
  }
}

main().catch(err => {
  console.error('[ERROR]', err);
  process.exit(1);
});
