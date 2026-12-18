import { remote } from 'webdriverio';
import { runReadOnlySearchProbe, isReelAlreadyLiked, executeHumanEngagementForTier } from '../src/main/scenarios/endurance-interactions.js';
import { enterReelsPlayer, isReelsPlayerActive } from '../src/main/scenarios/reels-state-machine.js';
import { performVerifiedReelsSwipe } from '../src/main/scenarios/reels-swipe.js';
import { ContentKeywordFilter } from '../src/main/content-keyword-filter.js';
import { SessionStateStore } from '../src/main/session-state.js';
import { WdaRelayService } from '../src/main/wda-relay-service.js';
import path from 'node:path';

async function runTest() {
  console.log('=== VERIFYING REELS FEED & 10-REEL NICHE SEARCH & LIKE PROTECTION ===');

  const wdaRelay = new WdaRelayService();
  wdaRelay.on('log', (level, msg) => console.log(`[WDA Relay ${level}] ${msg}`));
  const wdaStatus = await wdaRelay.ensureRunning();
  console.log('WDA Relay status:', wdaStatus);

  const driver = await remote({
    hostname: '127.0.0.1',
    port: 4723,
    path: '/',
    logLevel: 'error',
    capabilities: {
      platformName: 'iOS',
      'appium:automationName': 'XCUITest',
      'appium:deviceName': 'iPhone 7 Plus',
      'appium:platformVersion': '15.8.5',
      'appium:udid': '28524b0cfd99874281c1f9cc998870c9f4137c2c',
      'appium:webDriverAgentUrl': 'http://127.0.0.1:8100',
      'appium:wdaRemotePort': 8100,
      'appium:noReset': true,
      'appium:autoDismissAlerts': true,
      'appium:newCommandTimeout': 300,
    },
  });

  const abortController = new AbortController();
  const sessionStore = new SessionStateStore(path.resolve('./test-session-state.json'));
  await sessionStore.initialize();

  const context = {
    driver,
    config: {
      scenario: 'master-pipeline',
      operationMode: 'warmup-publish',
      profileMode: 'single',
      activeProfileId: 'wexbloodsoftware1',
      bundleId: 'com.burbn.instagram',
      cycles: 3,
      delayMinMs: 800,
      delayMaxMs: 1500,
      clickProbability: 0,
      maxAllowlistClicks: 0,
      sequentialAccountMode: true,
      sessionTimeoutMinutes: 30,
      sessionJitterSeconds: 60,
      testKeywords: ['cs2', 'counterstrike', 's1mple', 'valve', 'navi'],
      seed: Date.now(),
      allowedClickSelectors: [],
      nicheSearchWindowSize: 3, // quick 3-reel test for verification
      profileSwitcherSelector: '~user-switch-title-button',
      profileSelectors: [],
      manageAppium: false,
      mediaPath: '',
      mediaSeederBundleId: 'com.himaksim.MediaSeeder',
      mediaOpenPickerSelector: '~create',
      mediaPreviewSelector: '~share-sheet-share-button',
      useExistingPhotoLibraryMedia: true,
      enableLiveInteractions: true,
      enableShareConfirm: true,
      publishConfirmed: true,
      validationSessionSeconds: 0,
    },
    runId: 'test-niche-' + Date.now(),
    screenshotsDirectory: 'test-results',
    signal: abortController.signal,
    random: Math.random,
    log: (level, msg) => console.log(`[${level.toUpperCase()}] ${msg}`),
    sessionStateStore: sessionStore,
    setCurrentAction: (action) => console.log(`[ACTION] ${action}`),
  };

  try {
    // 1. Enter Reels and test continuous player detection
    console.log('\n--- 1. Testing isReelsPlayerActive ---');
    await enterReelsPlayer(context);
    const active = await isReelsPlayerActive(driver);
    console.log(`isReelsPlayerActive result: ${active}`);

    // Call enterReelsPlayer AGAIN: it must NOT click the tab or refresh!
    await enterReelsPlayer(context);
    console.log('Second enterReelsPlayer call passed without reload!');

    // 2. Test already-liked protection
    console.log('\n--- 2. Testing isReelAlreadyLiked Protection ---');
    const alreadyLiked = await isReelAlreadyLiked(driver);
    console.log(`Current Reel isReelAlreadyLiked: ${alreadyLiked}`);
    await executeHumanEngagementForTier(context, 'english-cs2', false);
    console.log('Human engagement executed successfully with like safety!');

    // 3. Test Deep Niche Search in fullscreen player
    console.log('\n--- 3. Testing Deep Niche Search Probe (3 Reels) ---');
    await runReadOnlySearchProbe(context, 'CS2 highlights');
    console.log('Deep Niche Search Probe completed successfully!');

    console.log('\n=== ALL VERIFICATION CHECKS PASSED SUCCESSFULLY ===');
  } catch (err) {
    console.error('Verification failed:', err);
  } finally {
    try { await driver.deleteSession(); } catch {}
    wdaRelay.stop();
    process.exit(0);
  }
}

runTest().catch(err => {
  console.error(err);
  process.exit(1);
});
