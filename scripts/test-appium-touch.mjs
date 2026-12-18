import { remote } from 'webdriverio';
import fs from 'node:fs';
import path from 'node:path';

const outDir = 'C:/Users/hi Maxim/.gemini/antigravity-ide/brain/bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18/.tempmediaStorage';

async function run() {
  const driver = await remote({
    hostname: '127.0.0.1',
    port: 4723,
    path: '/',
    logLevel: 'error',
    capabilities: {
      platformName: 'iOS',
      'appium:automationName': 'XCUITest',
      'appium:deviceName': 'iPhone 7 Plus',
      'appium:udid': '28524b0cfd99874281c1f9cc998870c9f4137c2c',
      'appium:webDriverAgentUrl': 'http://127.0.0.1:8100',
      'appium:noReset': true,
      'appium:autoDismissAlerts': true,
    },
  });

  try {
    console.log('Activating Instagram via Appium...');
    await driver.activateApp('com.burbn.instagram');
    await new Promise(r => setTimeout(r, 2000));

    const { width, height } = await driver.getWindowSize();
    console.log(`Window dimensions: ${width}x${height}`);

    // Tap Reels Tab (2nd icon)
    const reelsX = Math.round(width * 0.30);
    const reelsY = Math.round(height * 0.96);
    console.log(`Tapping Reels tab at (${reelsX}, ${reelsY})...`);

    await driver.performActions([{
      type: 'pointer', id: 'tap_reels', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: reelsX, y: reelsY },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 150 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await new Promise(r => setTimeout(r, 3000));

    const b64 = await driver.takeScreenshot();
    fs.writeFileSync(path.join(outDir, 'live_12_appium_reels_tab.png'), Buffer.from(b64, 'base64'));
    console.log('Saved: live_12_appium_reels_tab.png');
  } finally {
    await driver.deleteSession();
  }
}

run().catch(console.error);
