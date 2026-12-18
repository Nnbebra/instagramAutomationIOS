import fs from 'node:fs';
import path from 'node:path';
import { remote } from 'webdriverio';
import { ensureProfileReelsGridInView, countProfileGridVideos } from '../src/main/scenarios/publish-dialog-handler.js';
import { performSelfBoostOnPublishedReel } from '../src/main/cross-promotion.js';
import { detectActiveInstagramProfile } from '../src/main/scenarios/account-switcher.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const artifactDir = path.resolve('test-results', 'live-features-proof');
  if (!fs.existsSync(artifactDir)) fs.mkdirSync(artifactDir, { recursive: true });

  console.log('=== STEP 1: CONNECTING APPIUM TO IPHONE ===');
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
      'appium:autoDismissAlerts': true,
      'appium:newCommandTimeout': 300,
    },
  });

  const abortController = new AbortController();

  const context: any = {
    driver,
    signal: abortController.signal,
    config: {
      bundleId: 'com.burbn.instagram',
      devicePasscode: '676767',
    },
    log: (level: string, msg: string) => console.log(`[${level.toUpperCase()}] ${msg}`),
    setCurrentAction: (act: string) => console.log(`[ACTION] ${act}`),
  };

  try {
    console.log('\n=== STEP 2: ACTIVATING INSTAGRAM & DETECTING ACTIVE PROFILE ===');
    await driver.executeScript('mobile: activateApp', [{ bundleId: 'com.burbn.instagram' }]);
    await sleep(3000);

    const activeProfile = await detectActiveInstagramProfile(context);
    console.log(`Current active Instagram profile detected: @${activeProfile || 'unknown'}`);

    console.log('\n=== STEP 3: LIVE TEST OF BUG #1 FIX (Profile Grid & "Интересные люди" Handling) ===');
    console.log('Running ensureProfileReelsGridInView()...');
    await ensureProfileReelsGridInView(context);
    await sleep(2000);

    const shot1 = await driver.takeScreenshot();
    fs.writeFileSync(path.join(artifactDir, '01_reels_grid_after_suggestions_scroll.png'), Buffer.from(shot1, 'base64'));
    console.log('Saved screenshot: 01_reels_grid_after_suggestions_scroll.png');

    const videoCount = await countProfileGridVideos(context);
    console.log(`countProfileGridVideos result: ${videoCount} videos counted in grid`);

    console.log('\n=== STEP 4: LIVE TEST OF SELF-BOOST WITH DUAL-AI VERIFICATION ===');
    const targetHandle = activeProfile || 'dollface6381';
    console.log(`Executing performSelfBoostOnPublishedReel for @${targetHandle}...`);
    const boostResult = await performSelfBoostOnPublishedReel(context, targetHandle, 'live_test_video.mov');
    console.log('Self-boost result:', boostResult);

    const shot2 = await driver.takeScreenshot();
    fs.writeFileSync(path.join(artifactDir, '02_after_self_boost.png'), Buffer.from(shot2, 'base64'));
    console.log('Saved screenshot: 02_after_self_boost.png');

    console.log('\n=== STEP 5: VERIFYING CROSS-PROMO REGISTRY STATE ===');
    const registryPath = path.resolve('data', 'cross-promo-registry.json');
    if (fs.existsSync(registryPath)) {
      const reg = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
      console.log('Registry contents:', JSON.stringify(reg, null, 2));
    } else {
      console.log('Registry file does not exist yet');
    }

    console.log('\n=== ALL LIVE TESTS COMPLETED SUCCESSFULLY! ===');
  } finally {
    console.log('Cleaning up driver session...');
    await driver.deleteSession().catch(() => {});
  }
}

main().catch(err => {
  console.error('Live test failed with error:', err);
  process.exit(1);
});
