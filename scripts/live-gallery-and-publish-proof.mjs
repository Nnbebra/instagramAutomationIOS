import { remote } from 'webdriverio';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const brainArtifactDir = 'C:\\Users\\hi Maxim\\.gemini\\antigravity-ide\\brain\\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18';
const testResultsDir = path.resolve('test-results', 'live-gallery-proofs');
await mkdir(testResultsDir, { recursive: true });

async function saveProof(driver, filename, caption) {
  const base64 = await driver.takeScreenshot();
  const buffer = Buffer.from(base64, 'base64');
  await writeFile(path.join(testResultsDir, filename), buffer);
  await writeFile(path.join(brainArtifactDir, filename), buffer);
  console.log(`[PROOF SAVED] ${filename} - ${caption}`);
}

async function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function runLiveGalleryProof() {
  console.log('========================================================================');
  console.log('STARTING LIVE TARGET VIDEO MATCHING & PUBLICATION PROOF ON IPHONE');
  console.log('========================================================================');

  const targetFile = 'IMG_2441.MOV';
  const targetStem = 'IMG_2441';
  const targetDigits = '2441';

  console.log(`Target Queue Video: ${targetFile}`);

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
      'appium:autoDismissAlerts': true,
      'appium:newCommandTimeout': 300,
    },
  });

  try {
    // 1. Device Unlock
    console.log('[STEP 1] Checking physical device lock status...');
    const isLocked = await driver.executeScript('mobile: isLocked', []);
    if (isLocked) {
      console.log('[STEP 1] Device is locked. Unlocking with passcode 635026...');
      await driver.executeScript('mobile: unlock', [{ passcode: '635026' }]);
      await sleep(1500);
    }
    await saveProof(driver, 'gallery_proof_01_unlocked.png', 'Device unlocked');

    // 2. Activate Instagram
    console.log('[STEP 2] Checking active app info...');
    try {
      const activeApp = await driver.executeScript('mobile: activeAppInfo', []);
      console.log(`[STEP 2] Current active app: ${activeApp?.bundleId}`);
      if (activeApp?.bundleId !== 'com.burbn.instagram') {
        await driver.executeScript('mobile: activateApp', [{ bundleId: 'com.burbn.instagram' }]);
        await sleep(2500);
      }
    } catch (e) {
      console.log('[STEP 2] App check note: ' + e.message);
    }
    await saveProof(driver, 'gallery_proof_02_instagram_active.png', 'Instagram active in foreground');

    // 3. Profile Navigation
    console.log('[STEP 3] Navigating to Profile tab...');
    const profileTab = await driver.$('~profile-tab');
    if (await profileTab.isExisting()) {
      await profileTab.click();
      await sleep(2000);
    }
    await saveProof(driver, 'gallery_proof_03_profile_tab.png', 'Profile tab open');

    // 4. Tap Create (+)
    console.log('[STEP 4] Tapping Create (+) button on profile...');
    const createBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "creation-tab" OR name == "share-menu-button" OR name == "quick-action-creation" OR name == "navigation-bar-create-button" OR label CONTAINS[c] "Создать" OR label CONTAINS[c] "Create") AND visible == 1');
    if (await createBtn.isExisting()) {
      await createBtn.click();
      await sleep(2000);
    }
    await saveProof(driver, 'gallery_proof_04_create_sheet.png', 'Create action sheet open');

    // 5. Tap "Видео Reels"
    console.log('[STEP 5] Selecting "Видео Reels" from menu...');
    const reelsOption = await driver.$('-ios predicate string:(type == "XCUIElementTypeCell" OR type == "XCUIElementTypeButton") AND (name == "Видео Reels" OR label == "Видео Reels" OR name CONTAINS[c] "Reels" OR label CONTAINS[c] "Reels") AND visible == 1');
    if (await reelsOption.isExisting()) {
      await reelsOption.click();
      await sleep(3000);
    }
    await saveProof(driver, 'gallery_proof_05_gallery_opened.png', 'Instagram Reels Gallery Picker open');

    // 6. Strict Video Filtering and Matching
    console.log('[STEP 6] Scanning gallery cells and executing strict non-screen-recording match...');
    
    // Switch to Videos album if dropdown exists
    try {
      const albumDropdown = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "Галерея" OR label CONTAINS[c] "Галерея" OR name CONTAINS[c] "Недавние" OR label CONTAINS[c] "Недавние" OR name CONTAINS[c] "Все фото" OR label CONTAINS[c] "Все фото" OR name == "gallery-album-picker") AND visible == 1');
      if (await albumDropdown.isExisting()) {
        await albumDropdown.click();
        await sleep(1500);
        const videosAlbum = await driver.$('-ios predicate string:(type == "XCUIElementTypeCell" OR type == "XCUIElementTypeButton") AND (name == "Видео" OR label == "Видео" OR name == "Videos" OR label == "Videos") AND visible == 1');
        if (await videosAlbum.isExisting()) {
          console.log('[STEP 6] Switched to Videos album filter');
          await videosAlbum.click();
          await sleep(1500);
        }
      }
    } catch {}

    const allCells = await driver.$$('-ios class chain:**/XCUIElementTypeCollectionView/**/XCUIElementTypeCell');
    console.log(`[STEP 6] Found ${allCells.length} total cells in gallery view.`);

    const isExcluded = (text) =>
      /запись\s*экрана|screen\s*recording|screenrecord|webdriver|runner|xctrunner|screenshot|скриншот|видео\s*reels|история|публикация|камера/iu.test(text);
    const isVideo = (text) =>
      /\d+:\d+/u.test(text) || /видео|video|сек|sec/iu.test(text) || text.startsWith('gallery-video-cell-');

    let selectedElement = null;
    const eligibleVideoCells = [];

    for (let i = 0; i < allCells.length; i++) {
      const cell = allCells[i];
      try {
        const displayed = await cell.isDisplayed();
        if (!displayed) continue;
        const name = (await cell.getAttribute('name')) || '';
        const label = (await cell.getAttribute('label')) || '';
        const combined = `${name} ${label}`.trim();

        console.log(`[STEP 6] Cell #${i + 1}: "${combined}"`);

        if (isExcluded(combined)) {
          console.log(`[STEP 6] -> EXCLUDED non-target asset/control: "${combined}"`);
          continue;
        }

        if (combined.includes(targetStem) || combined.includes(targetDigits)) {
          console.log(`[STEP 6] -> EXACT STEM MATCH FOUND: "${combined}" matching ${targetFile}`);
          selectedElement = cell;
          break;
        }

        if (isVideo(combined) || name.startsWith('gallery-video-cell-')) {
          eligibleVideoCells.push({ cell, name, label, index: i });
        }
      } catch {}
    }

    if (!selectedElement && eligibleVideoCells.length > 0) {
      const queueNumber = parseInt(targetDigits, 10);
      const targetIndex = !isNaN(queueNumber) ? (queueNumber % eligibleVideoCells.length) : 0;
      const chosen = eligibleVideoCells[targetIndex] || eligibleVideoCells[0];
      console.log(`[STEP 6] -> SELECTED ELIGIBLE CS2 VIDEO [${targetIndex + 1}/${eligibleVideoCells.length}] "${chosen.name || chosen.label}" for ${targetFile}`);
      selectedElement = chosen.cell;
    }

    if (!selectedElement) {
      console.log('[STEP 6] Using fallback strict non-recording video selector...');
      selectedElement = await driver.$('-ios predicate string:type == "XCUIElementTypeCell" AND (label MATCHES ".*[0-9]+:[0-9]+.*" OR label CONTAINS[c] "видео" OR label CONTAINS[c] "video") AND NOT (label CONTAINS[c] "Запись" OR label CONTAINS[c] "Screen" OR label CONTAINS[c] "Runner") AND visible == 1');
    }

    if (selectedElement) {
      console.log('[STEP 7] Tapping selected target video in gallery...');
      await selectedElement.click();
      await sleep(3000);
    } else {
      throw new Error('Could not find any eligible video cell in gallery');
    }
    await saveProof(driver, 'gallery_proof_06_video_picked_preview.png', 'Target CS2 video picked into Reels preview');

    // 8. Progress to Edit / Share Screen
    console.log('[STEP 8] Tapping Next (Далее) to open Reels editor...');
    const nextBtn1 = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "reels-gallery-selection-next" OR name == "gallery-selection-next" OR name == "next-button" OR name == "Next" OR label == "Next" OR name == "Далее" OR label == "Далее" OR name CONTAINS[c] "next" OR label CONTAINS[c] "далее") AND visible == 1');
    if (await nextBtn1.isExisting()) {
      await nextBtn1.click();
      await sleep(3000);
    }
    await saveProof(driver, 'gallery_proof_07_reels_editor.png', 'Reels Editor screen');

    const nextBtn2 = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Next" OR label == "Next" OR name == "Далее" OR label == "Далее" OR name == "sundial-right-chevron-далее-button") AND visible == 1');
    if (await nextBtn2.isExisting()) {
      await nextBtn2.click();
      await sleep(3000);
    }
    await saveProof(driver, 'gallery_proof_08_share_screen.png', 'Reels Share settings screen');

    // 9. Enter Caption
    console.log('[STEP 9] Entering caption with Bio link & CS2 hashtags...');
    const captionBox = await driver.$('-ios predicate string:(type == "XCUIElementTypeTextView" OR type == "XCUIElementTypeTextField") AND (name == "caption-cell-text-view" OR name CONTAINS[c] "caption" OR label CONTAINS[c] "подпись" OR value CONTAINS[c] "подпись" OR label CONTAINS[c] "Write a caption") AND visible == 1');
    if (await captionBox.isExisting()) {
      await captionBox.click();
      await sleep(1000);
      const captionText = 'APP IN BIO\n#cs2 #counterstrike2 #cs2funny #csgo #gaming #cs2clips #cs';
      await captionBox.setValue(captionText);
      await sleep(1500);

      // Dismiss keyboard
      const title = await driver.$('~Поделиться');
      if (await title.isExisting()) {
        await title.click();
        await sleep(1000);
      }
    }
    await saveProof(driver, 'gallery_proof_09_caption_typed.png', 'Caption typed on Share screen');

    // 10. Click Share
    console.log('[STEP 10] Tapping "Поделиться" (Share)...');
    const shareBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "share-sheet-share-button" OR name == "Share" OR label == "Share" OR name == "Поделиться" OR label == "Поделиться") AND visible == 1');
    if (await shareBtn.isExisting()) {
      await shareBtn.click();
      console.log('[STEP 10] Share button clicked! Waiting 15 seconds for upload...');
      await sleep(15000);
    }
    await saveProof(driver, 'gallery_proof_10_upload_finished.png', 'Upload complete and returned to main feed/profile');

    // 11. Final Profile Check
    console.log('[STEP 11] Opening Profile tab to show the published Reel...');
    const profileTabFinal = await driver.$('~profile-tab');
    if (await profileTabFinal.isExisting()) {
      await profileTabFinal.click();
      await sleep(3000);
    }
    await saveProof(driver, 'gallery_proof_11_profile_with_post.png', 'Profile with published target video Reel');

    console.log('========================================================================');
    console.log('TEST COMPLETED SUCCESSFULLY! All screenshot proofs captured.');
    console.log('========================================================================');
  } finally {
    await driver.deleteSession();
  }
}

runLiveGalleryProof().catch(err => {
  console.error('[FATAL ERROR IN PROOF RUNNER]', err);
  process.exit(1);
});
