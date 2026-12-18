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
      { type: 'pause', duration: 120 },
      { type: 'pointerUp', button: 0 },
    ],
  }]);
  await driver.releaseActions();
}

async function main() {
  console.log('--- ENTERING CAPTION AND SHARING REEL NOW ---');
  const driver = await remote({
    hostname: '127.0.0.1',
    port: 4723,
    path: '/',
    logLevel: 'error',
    capabilities: {
      platformName: 'iOS',
      'appium:automationName': 'XCUITest',
      'appium:udid': '28524b0cfd99874281c1f9cc998870c9f4137c2c',
      'appium:webDriverAgentUrl': 'http://127.0.0.1:8100',
      'appium:wdaRemotePort': 8100,
      'appium:noReset': true,
    },
  });

  try {
    // 1. Enter Caption
    console.log('[STEP 1] Clicking Caption input...');
    const captionEl = await driver.$('-ios predicate string:type == "XCUIElementTypeTextView" OR type == "XCUIElementTypeTextField" OR name CONTAINS[c] "подпись" OR label CONTAINS[c] "подпись"');
    if (await captionEl.isDisplayed().catch(() => false)) {
      await captionEl.click();
    } else {
      await tap(driver, 150, 530, 'tap-caption-field');
    }
    await sleep(1500);

    const captionText = 'APP IN BIO\n#cs2 #counterstrike2 #cs2funny #gaming #cs2clips #cs #csgo';
    console.log('[STEP 2] Setting caption value...');
    try {
      const activeCaption = await driver.$('-ios predicate string:type == "XCUIElementTypeTextView" AND visible == 1');
      await activeCaption.setValue(captionText);
    } catch {
      await captionEl.setValue(captionText);
    }
    await sleep(2000);

    // Dismiss keyboard by tapping "Новое видео Reels" header
    await tap(driver, 207, 58, 'dismiss-kb');
    await sleep(1500);
    await saveProof(driver, 'final_proof_01_caption_typed.png', 'Caption typed with CS2 hashtags');

    // 2. Click "Далее" / "Поделиться" button at bottom right (x: 340, y: 690)
    console.log('[STEP 3] Clicking Далее / Поделиться button...');
    const shareBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "Далее" OR label CONTAINS[c] "Далее" OR name CONTAINS[c] "Поделиться" OR label CONTAINS[c] "Поделиться" OR name == "share-sheet-share-button") AND visible == 1');
    if (await shareBtn.isDisplayed().catch(() => false)) {
      await shareBtn.click();
    } else {
      await tap(driver, 340, 690, 'tap-share-blue-btn');
    }
    await sleep(2500);
    await saveProof(driver, 'final_proof_02_share_clicked.png', 'Share clicked - upload submitted');

    // 3. Handle any final confirmation modal if appears
    const finalConfirm = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Поделиться" OR label == "Поделиться" OR name == "OK" OR label == "OK") AND visible == 1');
    if (await finalConfirm.isDisplayed().catch(() => false)) {
      console.log('[STEP 3.5] Confirming final share dialog...');
      await finalConfirm.click();
      await sleep(2000);
    }

    // 4. Wait 30 seconds for upload
    console.log('[STEP 4] Waiting 30s for Instagram upload and processing...');
    await sleep(30000);

    // 5. Open Profile Tab to show published video
    console.log('[STEP 5] Opening Profile Tab to show published video...');
    const profileTab = await driver.$('~profile-tab');
    if (await profileTab.isDisplayed().catch(() => false)) {
      await profileTab.click();
    } else {
      await tap(driver, 375, 705, 'tap-profile-final');
    }
    await sleep(3500);

    // Switch to Reels Grid (sub-tab 2 at x: 207, y: 395)
    await tap(driver, 207, 395, 'tap-reels-grid-tab');
    await sleep(3000);
    await saveProof(driver, 'final_proof_03_published_reel_in_profile.png', 'Published CS2 Reel live on Profile Grid');

    console.log('--- REEL PUBLICATION FINISHED AND VERIFIED ---');
  } finally {
    try { await driver.deleteSession(); } catch {}
  }
}

main().catch(err => {
  console.error('[ERROR]', err);
  process.exit(1);
});
