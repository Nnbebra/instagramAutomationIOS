import { remote } from 'webdriverio';
import { mkdir, copyFile } from 'node:fs/promises';
import path from 'node:path';

const outputDirectory = path.resolve('test-results', 'verification-screenshots');
const artifactDirectory = 'C:\\Users\\hi Maxim\\.gemini\\antigravity-ide\\brain\\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18';
await mkdir(outputDirectory, { recursive: true });

function log(msg) {
  console.log(`[CS2 Search Proof] ${new Date().toLocaleTimeString()} - ${msg}`);
}

async function main() {
  log('Connecting to Physical iPhone via Appium...');
  const driver = await remote({
    hostname: '127.0.0.1',
    port: 4723,
    path: '/',
    logLevel: 'warn',
    capabilities: {
      platformName: 'iOS',
      'appium:automationName': 'XCUITest',
      'appium:deviceName': 'iPhone 7 Plus',
      'appium:platformVersion': '15.8.5',
      'appium:udid': '28524b0cfd99874281c1f9cc998870c9f4137c2c',
      'appium:webDriverAgentUrl': 'http://127.0.0.1:8100',
      'appium:noReset': true,
    },
  });

  try {
    // 1. Open Search Tab
    log('Step 1: Tapping Search Tab...');
    const searchTab = await driver.$('~explore-tab');
    if (await searchTab.isDisplayed()) {
      await searchTab.click();
    }
    await new Promise(r => setTimeout(r, 2000));

    // 2. Tap Search Bar coordinates / element to activate text input
    log('Step 2: Tapping Search Bar at top of screen...');
    const { width } = await driver.getWindowSize();
    await driver.performActions([{
      type: 'pointer',
      id: 'search-tap',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.4), y: 60 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await new Promise(r => setTimeout(r, 1500));

    // 3. Type "CS2 highlights" and send Return
    log('Step 3: Typing "CS2 highlights" and submitting...');
    const activeField = await driver.$('-ios predicate string:type == "XCUIElementTypeSearchField" OR type == "XCUIElementTypeTextField"');
    if (await activeField.isDisplayed()) {
      await activeField.setValue('CS2 highlights\n');
    } else {
      await driver.keys(['C', 'S', '2', ' ', 'h', 'i', 'g', 'h', 'l', 'i', 'g', 'h', 't', 's', '\n']);
    }
    await new Promise(r => setTimeout(r, 3000));

    const step2File = path.join(outputDirectory, 'cs2_search_results_loaded.png');
    await driver.saveScreenshot(step2File);
    log(`Saved CS2 Search Results Screenshot -> ${step2File}`);

    // 4. Click first video thumbnail in search results
    log('Step 4: Clicking first CS2 video result...');
    await driver.performActions([{
      type: 'pointer',
      id: 'video-tap',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.25), y: 250 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await new Promise(r => setTimeout(r, 4000));

    const step3File = path.join(outputDirectory, 'cs2_video_playing_on_iphone.png');
    await driver.saveScreenshot(step3File);
    log(`Saved CS2 Video Playing Screenshot -> ${step3File}`);

    // Copy to artifact directory
    await copyFile(step2File, path.join(artifactDirectory, 'proof_cs2_search_results.png'));
    await copyFile(step3File, path.join(artifactDirectory, 'proof_cs2_video_playing.png'));

    log('Live CS2 Search Proof completed successfully!');
  } finally {
    await driver.deleteSession();
  }
}

main().catch(err => {
  console.error('[CS2 Search Proof] Error:', err);
  process.exit(1);
});
