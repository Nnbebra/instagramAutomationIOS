import { remote } from 'webdriverio';
import { writeFile } from 'node:fs/promises';

async function main() {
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
    },
  });

  try {
    // Tap the first Reel thumbnail in grid (x: 100, y: 880)
    await driver.performActions([{
      type: 'pointer',
      id: 'tap-reel',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 100, y: 880 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await new Promise(r => setTimeout(r, 3000));

    const s = await driver.takeScreenshot();
    const buf = Buffer.from(s, 'base64');
    await writeFile('test-results/final-cs2-proof/reel_playback_verified.png', buf);
    await writeFile('C:/Users/hi Maxim/.gemini/antigravity-ide/brain/bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18/reel_playback_verified.png', buf);
    console.log('[PROOF] Saved reel_playback_verified.png');
  } finally {
    try { await driver.deleteSession(); } catch {}
  }
}

main().catch(console.error);
