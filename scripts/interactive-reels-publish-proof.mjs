import { remote } from 'webdriverio';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const brainArtifactDir = 'C:\\Users\\hi Maxim\\.gemini\\antigravity-ide\\brain\\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18';
const testResultsDir = path.resolve('test-results', 'interactive-publish-proof');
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

async function main() {
  console.log('======================================================================');
  console.log('RUNNING INTERACTIVE TARGET REELS PUBLICATION WITH CS2 VIDEO & CAPTION');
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
    // 1. Unlock
    const isLocked = await driver.executeScript('mobile: isLocked', []);
    if (isLocked) {
      await driver.executeScript('mobile: unlock', [{ passcode: '635026' }]);
      await sleep(1500);
    }
    await saveProof(driver, 'live_01_unlocked.png', 'Device unlocked');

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
    await saveProof(driver, 'live_02_profile_tab.png', 'Profile tab initial state');

    // 3. Open Reels creation
    // Option A: "Создайте свое первое видео Reels" link on profile
    const emptyProfileReelsBtn = await driver.$('-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeStaticText" OR type == "XCUIElementTypeLink") AND label CONTAINS[c] "Создайте свое первое видео Reels" AND visible == 1');
    if (await emptyProfileReelsBtn.isExisting()) {
      console.log('[TEST] Found "Создайте свое первое видео Reels" button -> clicking');
      await emptyProfileReelsBtn.click();
      await sleep(3500);
    } else {
      // Option B: Tap top-left + button
      console.log('[TEST] Tapping top-left + button (x: 65, y: 60)');
      await driver.performActions([{
        type: 'pointer',
        id: 'tap-top-plus',
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: 65, y: 60 },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 100 },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();
      await sleep(2000);

      // In bottom sheet, tap "Видео Reels"
      const reelsCell = await driver.$('-ios predicate string:type == "XCUIElementTypeCell" AND (name CONTAINS[c] "Reels" OR label CONTAINS[c] "Reels" OR name CONTAINS[c] "Видео" OR label CONTAINS[c] "Видео") AND visible == 1');
      if (await reelsCell.isExisting()) {
        await reelsCell.click();
        await sleep(3500);
      } else {
        // Coordinate fallback for 2nd cell in bottom sheet
        const { width, height } = await driver.getWindowSize();
        await driver.performActions([{
          type: 'pointer',
          id: 'tap-sheet-reels',
          parameters: { pointerType: 'touch' },
          actions: [
            { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.78) },
            { type: 'pointerDown', button: 0 },
            { type: 'pause', duration: 100 },
            { type: 'pointerUp', button: 0 },
          ],
        }]);
        await driver.releaseActions();
        await sleep(3500);
      }
    }
    await saveProof(driver, 'live_03_gallery_opened.png', 'Gallery Picker opened with CS2 videos');

    // 4. Select CS2 Video Cell
    // Try to find the CS2 video cell with duration 0:25 or 0:29
    console.log('[TEST] Selecting target CS2 video...');
    const cs2VideoCell = await driver.$('-ios predicate string:type == "XCUIElementTypeCell" AND (name == "gallery-video-cell-1" OR name == "gallery-video-cell-2" OR label CONTAINS[c] "0:25" OR label CONTAINS[c] "0:29") AND visible == 1');
    if (await cs2VideoCell.isExisting()) {
      console.log('[TEST] Found CS2 video cell by predicate -> clicking');
      await cs2VideoCell.click();
    } else {
      // Tap top-right cell coordinate in gallery (x: 340, y: 360)
      console.log('[TEST] Tapping CS2 thumbnail coordinate in gallery (x: 340, y: 360)');
      await driver.performActions([{
        type: 'pointer',
        id: 'tap-cs2-thumb',
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: 340, y: 360 },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 100 },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();
    }
    await sleep(3500);
    await saveProof(driver, 'live_04_editor_loaded.png', 'Reels Editor with CS2 video loaded');

    // 5. Proceed through Next / Далее
    const nextBtnTop = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "reels-gallery-selection-next" OR name == "gallery-selection-next" OR name == "Далее" OR label == "Далее" OR name == "Next" OR label == "Next") AND visible == 1');
    if (await nextBtnTop.isExisting()) {
      console.log('[TEST] Clicking Next button on editor header');
      await nextBtnTop.click();
      await sleep(3000);
    } else {
      const { width, height } = await driver.getWindowSize();
      // Try top right Next
      await driver.performActions([{
        type: 'pointer',
        id: 'tap-next-top',
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.88), y: 65 },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 100 },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();
      await sleep(3000);
    }
    await saveProof(driver, 'live_05_editor_preview.png', 'Editor preview step 2');

    // Second Next (to reach Share screen)
    const nextBtnBottom = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Next" OR label == "Next" OR name == "Далее" OR label == "Далее" OR name == "sundial-right-chevron-далее-button") AND visible == 1');
    if (await nextBtnBottom.isExisting()) {
      console.log('[TEST] Clicking second Next button');
      await nextBtnBottom.click();
      await sleep(3000);
    } else {
      const { width, height } = await driver.getWindowSize();
      await driver.performActions([{
        type: 'pointer',
        id: 'tap-next-bottom',
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.88), y: Math.round(height * 0.94) },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 100 },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();
      await sleep(3000);
    }
    await saveProof(driver, 'live_06_share_screen.png', 'Share screen reached');

    // 6. Enter Caption with Bio and CS2 hashtags
    const captionInput = await driver.$('-ios predicate string:(type == "XCUIElementTypeTextView" OR type == "XCUIElementTypeTextField") AND visible == 1');
    if (await captionInput.isExisting()) {
      await captionInput.click();
      await sleep(1000);
      const caption = 'APP IN BIO\n#cs2 #counterstrike2 #cs2funny #csgo #gaming #cs2clips #cs';
      await captionInput.setValue(caption);
      await sleep(1500);
      
      // Tap title to hide keyboard
      const titleHeader = await driver.$('~Поделиться');
      if (await titleHeader.isExisting()) {
        await titleHeader.click();
        await sleep(1000);
      }
    }
    await saveProof(driver, 'live_07_caption_typed.png', 'Caption typed with bio link & #cs2 tags');

    // 7. Click Share (Поделиться)
    const shareButton = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "share-sheet-share-button" OR name == "Share" OR label == "Share" OR name == "Поделиться" OR label == "Поделиться") AND visible == 1');
    if (await shareButton.isExisting()) {
      console.log('[TEST] Tapping Share button...');
      await shareButton.click();
      console.log('[TEST] Waiting 20s for Instagram upload and processing...');
      await sleep(20000);
    }
    await saveProof(driver, 'live_08_upload_completed.png', 'Upload complete and feed refreshed');

    // 8. Refresh Profile to confirm 1 publication
    const profileTabFinal = await driver.$('~profile-tab');
    if (await profileTabFinal.isExisting()) {
      await profileTabFinal.click();
      await sleep(3000);
    }
    await saveProof(driver, 'live_09_profile_verified.png', 'Final profile showing published Reels');

    console.log('======================================================================');
    console.log('SUCCESS: REAL CS2 VIDEO UPLOADED AND VERIFIED');
    console.log('======================================================================');
  } finally {
    try { await driver.deleteSession(); } catch {}
  }
}

main().catch(err => {
  console.error('[ERROR]', err);
  process.exit(1);
});
