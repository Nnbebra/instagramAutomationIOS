import { remote } from 'webdriverio';
import fs from 'fs/promises';
import path from 'path';

const brainDir = 'C:\\Users\\hi Maxim\\.gemini\\antigravity-ide\\brain\\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18';
const testResultsDir = path.resolve('test-results', 'warmup-publish-proof');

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
    type: 'pointer', id, parameters: { pointerType: 'touch' },
    actions: [
      { type: 'pointerMove', duration: 0, x: Math.round(x), y: Math.round(y) },
      { type: 'pointerDown', button: 0 },
      { type: 'pause', duration: 120 },
      { type: 'pointerUp', button: 0 },
    ],
  }]);
  await driver.releaseActions();
}

async function main() {
  const driver = await remote({
    hostname: '127.0.0.1', port: 4723, path: '/', logLevel: 'error',
    capabilities: {
      platformName: 'iOS', 'appium:automationName': 'XCUITest',
      'appium:udid': '28524b0cfd99874281c1f9cc998870c9f4137c2c',
      'appium:webDriverAgentUrl': 'http://127.0.0.1:8100',
      'appium:wdaRemotePort': 8100, 'appium:noReset': true,
    },
  });

  try {
    // 1. Tap OK at top right to close caption keyboard
    console.log('[STEP 1] Tapping OK at top right (375, 58)...');
    const okBtn = await driver.$('~OK');
    if (await okBtn.isDisplayed().catch(() => false)) {
      await okBtn.click();
    } else {
      await tap(driver, 375, 58, 'tap-ok');
    }
    await sleep(2500);
    await saveProof(driver, 'exact_01_keyboard_closed.png', 'Caption keyboard closed');

    // 2. Tap blue "Далее" / "Поделиться" button at bottom right
    console.log('[STEP 2] Tapping blue Далее / Поделиться button at (310, 690)...');
    const shareBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "Далее" OR label CONTAINS[c] "Далее" OR name CONTAINS[c] "Поделиться" OR label CONTAINS[c] "Поделиться" OR name == "share-sheet-share-button") AND visible == 1');
    if (await shareBtn.isDisplayed().catch(() => false)) {
      await shareBtn.click();
    } else {
      await tap(driver, 310, 690, 'tap-share');
    }
    await sleep(2500);
    await saveProof(driver, 'exact_02_share_submitted.png', 'Reel share submitted');

    // 3. Handle final "Поделиться" confirmation if present
    const confirmShare = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Поделиться" OR label == "Поделиться") AND visible == 1');
    if (await confirmShare.isDisplayed().catch(() => false)) {
      console.log('[STEP 3] Clicking final confirmation Поделиться...');
      await confirmShare.click();
      await sleep(2000);
    }

    // 4. Wait 35s for full upload
    console.log('[STEP 4] Waiting 35s for Instagram upload and processing...');
    await sleep(35000);

    // 5. Navigate to Profile -> Reels grid to confirm published video
    console.log('[STEP 5] Navigating to Profile to verify published video...');
    const pTabFinal = await driver.$('~profile-tab');
    if (await pTabFinal.isDisplayed().catch(() => false)) {
      await pTabFinal.click();
    } else {
      await tap(driver, 375, 705, 'tap-profile-final');
    }
    await sleep(3500);

    // Tap Reels sub-tab at x: 207, y: 395
    console.log('[STEP 6] Switching to Reels grid tab...');
    await tap(driver, 207, 395, 'tap-reels-grid');
    await sleep(3000);

    // Pull to refresh profile
    await driver.performActions([{
      type: 'pointer', id: 'pull-refresh', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 207, y: 300 },
        { type: 'pointerDown', button: 0 },
        { type: 'pointerMove', duration: 800, x: 207, y: 600 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await sleep(3500);

    await saveProof(driver, 'exact_03_profile_verified.png', 'Published CS2 Reel live on Profile Grid');
    console.log('--- REEL PUBLICATION COMPLETED ---');
  } finally {
    try { await driver.deleteSession(); } catch {}
  }
}

main().catch(err => {
  console.error('[ERROR]', err);
  process.exit(1);
});
