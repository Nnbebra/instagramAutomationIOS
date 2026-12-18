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
    // 1. Force activate Instagram
    console.log('[STEP 1] Activating com.burbn.instagram...');
    await driver.executeScript('mobile: activateApp', [{ bundleId: 'com.burbn.instagram' }]);
    await sleep(2500);
    await saveProof(driver, 'live_01_instagram_active.png', 'Instagram activated');

    // 2. Go to Profile Tab
    console.log('[STEP 2] Navigating to Profile tab...');
    const profileTab = await driver.$('~profile-tab');
    if (await profileTab.isDisplayed().catch(() => false)) {
      await profileTab.click();
    } else {
      await tap(driver, 375, 705, 'tap-profile');
    }
    await sleep(2500);
    await saveProof(driver, 'live_02_profile_tab.png', 'Profile tab open');

    // 3. Open Account Switcher sheet
    console.log('[STEP 3] Opening Account Switcher sheet...');
    const titleBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "user-switch-title-button" OR name CONTAINS[c] "wexblood" OR label CONTAINS[c] "wexblood") AND visible == 1');
    if (await titleBtn.isDisplayed().catch(() => false)) {
      await titleBtn.click();
    } else {
      await tap(driver, 120, 58, 'tap-account-title');
    }
    await sleep(2500);
    await saveProof(driver, 'live_03_account_sheet.png', 'Account Switcher sheet open');

    // Dump page source
    const source = await driver.getPageSource();
    await fs.writeFile(path.join(testResultsDir, 'account_switcher_page_source.xml'), source);
    console.log('[DUMP] Saved account_switcher_page_source.xml');

    // Find all account items in bottom sheet
    const accountButtons = await driver.$$('-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeCell" OR type == "XCUIElementTypeOther") AND (name CONTAINS[c] "wexblood" OR label CONTAINS[c] "wexblood" OR name CONTAINS[c] "Профиль" OR label CONTAINS[c] "Профиль") AND visible == 1');
    console.log(`Found ${accountButtons.length} visible account rows in sheet:`);
    for (let i = 0; i < accountButtons.length; i++) {
      const btn = accountButtons[i];
      const name = await btn.getAttribute('name').catch(() => '');
      const label = await btn.getAttribute('label').catch(() => '');
      const loc = await btn.getLocation().catch(() => ({ x: 0, y: 0 }));
      const size = await btn.getSize().catch(() => ({ width: 0, height: 0 }));
      console.log(`  [${i + 1}] name="${name}" label="${label}" location=(${loc.x}, ${loc.y}) size=(${size.width}x${size.height})`);
    }

  } finally {
    try { await driver.deleteSession(); } catch {}
  }
}

main().catch(err => {
  console.error('[ERROR]', err);
  process.exit(1);
});
