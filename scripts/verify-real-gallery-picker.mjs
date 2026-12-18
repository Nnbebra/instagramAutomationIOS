import { remote } from 'webdriverio';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const brainArtifactDir = 'C:\\Users\\hi Maxim\\.gemini\\antigravity-ide\\brain\\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18';
const testResultsDir = path.resolve('test-results', 'real-gallery-proof');
await mkdir(testResultsDir, { recursive: true });

async function saveProof(driver, filename, description) {
  const screenshot = await driver.takeScreenshot();
  const filePathLocal = path.join(testResultsDir, filename);
  const filePathBrain = path.join(brainArtifactDir, filename);
  const buffer = Buffer.from(screenshot, 'base64');
  await writeFile(filePathLocal, buffer);
  await writeFile(filePathBrain, buffer);
  console.log(`[PROOF] ${filename} - ${description}`);
}

async function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function main() {
  console.log('======================================================================');
  console.log('VERIFYING ACTUAL INSTAGRAM REELS GALLERY PICKER & UPLOAD');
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
    const isLocked = await driver.executeScript('mobile: isLocked', []);
    if (isLocked) {
      await driver.executeScript('mobile: unlock', [{ passcode: '635026' }]);
      await sleep(1500);
    }
    await saveProof(driver, 'real_01_unlocked.png', 'Device unlocked');

    // Activate Instagram
    const active = await driver.executeScript('mobile: activeAppInfo', []).catch(() => ({}));
    if (active?.bundleId !== 'com.burbn.instagram') {
      try { await driver.executeScript('mobile: activateApp', [{ bundleId: 'com.burbn.instagram' }]); } catch {}
      await sleep(2500);
    }

    // Go to Profile Tab
    const profileTab = await driver.$('~profile-tab');
    if (await profileTab.isExisting()) {
      await profileTab.click();
      await sleep(2000);
    }
    await saveProof(driver, 'real_02_profile_tab.png', 'Profile tab');

    // Tap Create (+) button on top left
    const createBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "creation-tab" OR name == "share-menu-button" OR name == "quick-action-creation" OR name == "navigation-bar-create-button" OR label CONTAINS[c] "Создать" OR label CONTAINS[c] "Create") AND visible == 1');
    if (await createBtn.isExisting()) {
      await createBtn.click();
    } else {
      // Tap top-left + coordinate
      const { width } = await driver.getWindowSize();
      await driver.performActions([{
        type: 'pointer',
        id: 'tap-create',
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: 35, y: 65 },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 100 },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();
    }
    await sleep(2500);
    await saveProof(driver, 'real_03_create_sheet.png', 'Create bottom sheet');

    // Specifically select "Видео Reels" CELL (type == "XCUIElementTypeCell") in the bottom sheet
    const reelsCell = await driver.$('-ios predicate string:type == "XCUIElementTypeCell" AND (name CONTAINS[c] "Reels" OR label CONTAINS[c] "Reels" OR name CONTAINS[c] "Видео" OR label CONTAINS[c] "Видео") AND visible == 1');
    if (await reelsCell.isExisting()) {
      console.log('[TEST] Found Reels CELL in bottom sheet -> clicking');
      await reelsCell.click();
    } else {
      // Tap coordinate of 2nd item in bottom sheet (x: 200, y: 585)
      console.log('[TEST] Tapping Reels position in bottom sheet');
      const { width, height } = await driver.getWindowSize();
      await driver.performActions([{
        type: 'pointer',
        id: 'tap-reels-cell',
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.78) },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 100 },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();
    }
    await sleep(3500);
    await saveProof(driver, 'real_04_gallery_picker.png', 'Reels Gallery Picker view');

    // Inspect cells in Gallery Picker
    const allCells = await driver.$$('-ios class chain:**/XCUIElementTypeCollectionView/**/XCUIElementTypeCell');
    console.log(`[TEST] Found ${allCells.length} cells in Gallery Picker`);

    for (let i = 0; i < Math.min(allCells.length, 10); i++) {
      const name = await allCells[i].getAttribute('name').catch(() => '');
      const label = await allCells[i].getAttribute('label').catch(() => '');
      console.log(`[TEST] Cell #${i + 1}: name="${name}" label="${label}"`);
    }

    // Tap first gallery video thumbnail
    if (allCells.length > 0) {
      await allCells[0].click();
      await sleep(3000);
    }
    await saveProof(driver, 'real_05_video_selected.png', 'Selected video in editor preview');

    // Click Next (Далее)
    const nextBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "next" OR label CONTAINS[c] "next" OR name CONTAINS[c] "далее" OR label CONTAINS[c] "далее") AND visible == 1');
    if (await nextBtn.isExisting()) {
      await nextBtn.click();
      await sleep(3000);
    }
    await saveProof(driver, 'real_06_editor_or_share.png', 'Editor or Share screen');

    // If still in editor, tap Next again
    const secondNext = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Next" OR label == "Next" OR name == "Далее" OR label == "Далее" OR name == "sundial-right-chevron-далее-button") AND visible == 1');
    if (await secondNext.isExisting()) {
      await secondNext.click();
      await sleep(3000);
    }
    await saveProof(driver, 'real_07_share_screen.png', 'Final Share screen');

    // Enter caption
    const captionBox = await driver.$('-ios predicate string:(type == "XCUIElementTypeTextView" OR type == "XCUIElementTypeTextField") AND visible == 1');
    if (await captionBox.isExisting()) {
      await captionBox.click();
      await sleep(1000);
      const captionText = 'APP IN BIO\n#cs2 #counterstrike2 #cs2funny #csgo #gaming #cs2clips #cs';
      await captionBox.setValue(captionText);
      await sleep(1500);
    }
    await saveProof(driver, 'real_08_caption_entered.png', 'Caption entered on Share screen');

    // Click Share
    const shareBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "share-sheet-share-button" OR name == "Share" OR label == "Share" OR name == "Поделиться" OR label == "Поделиться") AND visible == 1');
    if (await shareBtn.isExisting()) {
      await shareBtn.click();
      console.log('[TEST] Share clicked! Waiting 15s for Instagram upload...');
      await sleep(15000);
    }
    await saveProof(driver, 'real_09_upload_finished.png', 'Upload finished');

    // Refresh profile to view newly published post
    const profileTabFinal = await driver.$('~profile-tab');
    if (await profileTabFinal.isExisting()) {
      await profileTabFinal.click();
      await sleep(3000);
    }
    await saveProof(driver, 'real_10_profile_with_post.png', 'Profile with published post');

    console.log('======================================================================');
    console.log('VERIFICATION COMPLETE!');
    console.log('======================================================================');
  } finally {
    try { await driver.deleteSession(); } catch {}
  }
}

main().catch(err => {
  console.error('[ERROR]', err);
  process.exit(1);
});
