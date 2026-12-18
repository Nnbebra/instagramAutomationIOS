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
    // 1. If top-left back button < is visible, tap it to return to main feed
    for (let i = 0; i < 3; i++) {
      const backBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "back" OR name CONTAINS[c] "Назад" OR label CONTAINS[c] "Назад") AND visible == 1');
      if (await backBtn.isDisplayed().catch(() => false)) {
        await backBtn.click();
        await sleep(1000);
      } else {
        await tap(driver, 45, 58, `tap-back-${i}`);
        await sleep(1000);
      }
    }

    // 2. Click Home Tab at (41, 705)
    await tap(driver, 41, 705, 'tap-home');
    await sleep(2000);

    // 3. Click Profile Tab at (375, 705)
    const profileTab = await driver.$('~profile-tab');
    if (await profileTab.isDisplayed().catch(() => false)) {
      await profileTab.click();
    } else {
      await tap(driver, 375, 705, 'tap-profile');
    }
    await sleep(3000);

    await saveProof(driver, 'my_own_profile_01.png', 'My Own Profile page');

    // 4. Tap Reels Grid sub-tab (x: 207, y: 440)
    await tap(driver, 207, 440, 'tap-reels-subtab');
    await sleep(2500);

    // Pull down to refresh
    await driver.performActions([{
      type: 'pointer', id: 'pull-to-refresh', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 207, y: 350 },
        { type: 'pointerDown', button: 0 },
        { type: 'pointerMove', duration: 700, x: 207, y: 650 },
        { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(3500);

    await saveProof(driver, 'my_own_profile_02_reels.png', 'My Own Profile Reels Grid with new video');
  } finally {
    try { await driver.deleteSession(); } catch {}
  }
}

main().catch(err => {
  console.error('[ERROR]', err);
  process.exit(1);
});
