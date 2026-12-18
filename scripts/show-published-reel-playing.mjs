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
    // 1. If we are on wexblood676767, go back
    const backBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "back" OR name CONTAINS[c] "Назад" OR label CONTAINS[c] "Назад") AND visible == 1');
    if (await backBtn.isDisplayed().catch(() => false)) {
      await backBtn.click();
      await sleep(1500);
    }

    // 2. Click Profile Tab (375, 705)
    const profileTab = await driver.$('~profile-tab');
    if (await profileTab.isDisplayed().catch(() => false)) {
      await profileTab.click();
    }
    await sleep(2000);

    // 3. Scroll down slightly to show grid posts
    await driver.performActions([{
      type: 'pointer', id: 'scroll-grid-up', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 207, y: 600 },
        { type: 'pointerDown', button: 0 },
        { type: 'pointerMove', duration: 500, x: 207, y: 350 },
        { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(2000);

    await saveProof(driver, 'final_proof_04_wexblood67_grid_focused.png', 'Published CS2 Reel grid on wexblood67');

    // 4. Tap the published reel to open it and show the caption and audio!
    console.log('Tapping published Reel thumbnail in grid...');
    await driver.performActions([{
      type: 'pointer', id: 'tap-grid-item-1', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 100, y: 450 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 }
      ]
    }]);
    await driver.releaseActions();
    await sleep(3000);

    await saveProof(driver, 'final_proof_05_published_reel_playing.png', 'Published CS2 Reel playing with caption and audio');
  } finally {
    try { await driver.deleteSession(); } catch {}
  }
}

main().catch(err => {
  console.error('[ERROR]', err);
  process.exit(1);
});
