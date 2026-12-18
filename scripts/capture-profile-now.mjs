import { remote } from 'webdriverio';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';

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
    const profileTab = await driver.$('~profile-tab');
    if (await profileTab.isExisting()) {
      await profileTab.click();
      await new Promise(r => setTimeout(r, 4000));
    }
    const screenshot = await driver.takeScreenshot();
    const buf = Buffer.from(screenshot, 'base64');
    await writeFile('test-results/final-cs2-proof/published_post_verified.png', buf);
    await writeFile('C:/Users/hi Maxim/.gemini/antigravity-ide/brain/bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18/published_post_verified.png', buf);
    console.log('[PROOF] Saved published_post_verified.png');
  } finally {
    try { await driver.deleteSession(); } catch {}
  }
}

main().catch(console.error);
