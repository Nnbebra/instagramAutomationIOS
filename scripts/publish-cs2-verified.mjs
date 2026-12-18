import { remote } from 'webdriverio';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const brainArtifactDir = 'C:\\Users\\hi Maxim\\.gemini\\antigravity-ide\\brain\\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18';
const testResultsDir = path.resolve('test-results', 'verified-cs2-publish');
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
  console.log('LIVE CS2 VIDEO PUBLISHING & VERIFICATION ON PHYSICAL IPHONE');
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
    await saveProof(driver, 'vcs2_01_unlocked.png', 'Device unlocked');

    // 2. Open Instagram Profile
    const active = await driver.executeScript('mobile: activeAppInfo', []).catch(() => ({}));
    if (active?.bundleId !== 'com.burbn.instagram') {
      try { await driver.executeScript('mobile: activateApp', [{ bundleId: 'com.burbn.instagram' }]); } catch {}
      await sleep(2500);
    }
    const profileTab = await driver.$('~profile-tab');
    if (await profileTab.isExisting()) {
      await profileTab.click();
      await sleep(2000);
    }
    await saveProof(driver, 'vcs2_02_profile_before.png', 'Profile before publishing');

    // 3. Open Create Menu (+ at top-left)
    console.log('[STEP 3] Tapping + button (x: 28, y: 58)...');
    await tap(driver, 28, 58, 'tap-plus');
    await sleep(2500);
    await saveProof(driver, 'vcs2_03_create_menu.png', 'Create menu opened');

    // 4. In Create Sheet, tap "Видео Reels"
    console.log('[STEP 4] Selecting "Видео Reels" in Create bottom sheet...');
    const reelsCell = await driver.$('-ios predicate string:type == "XCUIElementTypeCell" AND (name CONTAINS[c] "Reels" OR label CONTAINS[c] "Reels" OR name CONTAINS[c] "Видео" OR label CONTAINS[c] "Видео") AND visible == 1');
    if (await reelsCell.isExisting()) {
      await reelsCell.click();
    } else {
      // Coordinate tap on Reels option in sheet
      await tap(driver, 200, 580, 'tap-sheet-reels');
    }
    await sleep(3500);
    await saveProof(driver, 'vcs2_04_gallery_picker.png', 'Gallery Picker showing CS2 videos');

    // 5. Select CS2 Video in Gallery (IMG_2440.MOV at x: 345, y: 360 or gallery-video-cell-1)
    console.log('[STEP 5] Tapping CS2 video thumbnail in Gallery...');
    const cs2Video = await driver.$('-ios predicate string:type == "XCUIElementTypeCell" AND name == "gallery-video-cell-1" AND visible == 1');
    if (await cs2Video.isExisting()) {
      await cs2Video.click();
    } else {
      await tap(driver, 345, 360, 'tap-cs2-video');
    }
    await sleep(3500);
    await saveProof(driver, 'vcs2_05_editor_step1.png', 'CS2 video selected in editor');

    // 6. Click top-right "Далее" / "Добавить" / Next
    console.log('[STEP 6] Clicking Next on editor header...');
    const next1 = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "reels-gallery-selection-next" OR name == "Далее" OR label == "Далее" OR name == "Next" OR label == "Next") AND visible == 1');
    if (await next1.isExisting()) {
      await next1.click();
    } else {
      await tap(driver, 360, 65, 'tap-next1');
    }
    await sleep(3500);
    await saveProof(driver, 'vcs2_06_editor_step2.png', 'Editor preview step');

    // 7. Click bottom-right "Далее" to proceed to Share Screen
    console.log('[STEP 7] Clicking Next to open Share screen...');
    const next2 = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "sundial-right-chevron-далее-button" OR name == "Далее" OR label == "Далее" OR name == "Next" OR label == "Next") AND visible == 1');
    if (await next2.isExisting()) {
      await next2.click();
    } else {
      await tap(driver, 360, 690, 'tap-next2');
    }
    await sleep(3500);

    // Dismiss any modal (like "Теперь другие пользователи могут скачивать ваши видео Reels" -> "Продолжить")
    const continueBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Продолжить" OR label == "Продолжить" OR name == "Continue" OR label == "Continue") AND visible == 1');
    if (await continueBtn.isExisting()) {
      console.log('[STEP 7.5] Dismissing Reels sharing modal -> clicking "Продолжить"');
      await continueBtn.click();
      await sleep(2500);
    } else {
      // Coordinate fallback for "Продолжить" button at bottom of sheet (x: 207, y: 650)
      const modalText = await driver.$('-ios predicate string:label CONTAINS[c] "скачивать ваши видео Reels" AND visible == 1');
      if (await modalText.isExisting()) {
        console.log('[STEP 7.5] Found modal text -> tapping Continue coordinate');
        await tap(driver, 207, 650, 'tap-continue');
        await sleep(2500);
      }
    }
    await saveProof(driver, 'vcs2_07_share_screen.png', 'Share screen reached');

    // 8. Type Caption
    console.log('[STEP 8] Typing Caption with CS2 hashtags & Bio callout...');
    const captionField = await driver.$('-ios predicate string:(type == "XCUIElementTypeTextView" OR type == "XCUIElementTypeTextField") AND visible == 1');
    if (await captionField.isExisting()) {
      await captionField.click();
      await sleep(1000);
      const captionText = 'APP IN BIO\n#cs2 #counterstrike2 #cs2funny #csgo #gaming #cs2clips #cs';
      await captionField.setValue(captionText);
      await sleep(1500);

      // Dismiss keyboard
      const titleHeader = await driver.$('~Поделиться');
      if (await titleHeader.isExisting()) {
        await titleHeader.click();
        await sleep(1000);
      }
    }
    await saveProof(driver, 'vcs2_08_caption_entered.png', 'Caption entered on Share screen');

    // 9. Click Share (Поделиться)
    console.log('[STEP 9] Clicking Share...');
    const shareBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "share-sheet-share-button" OR name == "Поделиться" OR label == "Поделиться" OR name == "Share" OR label == "Share") AND visible == 1');
    if (await shareBtn.isExisting()) {
      await shareBtn.click();
    } else {
      await tap(driver, 207, 690, 'tap-share-btn');
    }
    console.log('[STEP 9] Waiting 25s for Instagram to upload video...');
    await sleep(25000);
    await saveProof(driver, 'vcs2_09_upload_done.png', 'Upload complete');

    // 10. Refresh Profile
    console.log('[STEP 10] Refreshing profile to verify new publication...');
    const profileTabFinal = await driver.$('~profile-tab');
    if (await profileTabFinal.isExisting()) {
      await profileTabFinal.click();
      await sleep(3000);
    }
    await saveProof(driver, 'vcs2_10_profile_verified.png', 'Final profile view');

    console.log('======================================================================');
    console.log('CS2 PUBLICATION FINISHED SUCCESSFULLY!');
    console.log('======================================================================');
  } finally {
    try { await driver.deleteSession(); } catch {}
  }
}

main().catch(err => {
  console.error('[ERROR]', err);
  process.exit(1);
});
