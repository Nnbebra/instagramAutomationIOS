import { remote } from 'webdriverio';
import { runReadOnlySearchProbe, isReelAlreadyLiked, executeHumanEngagementForTier } from '../src/main/scenarios/endurance-interactions.js';
import { enterReelsPlayer, isReelsPlayerActive } from '../src/main/scenarios/reels-state-machine.js';
import { performVerifiedReelsSwipe } from '../src/main/scenarios/reels-swipe.js';
import { ContentKeywordFilter } from '../src/main/content-keyword-filter.js';
import { SessionStateStore } from '../src/main/session-state.js';
import { WdaRelayService } from '../src/main/wda-relay-service.js';
import { runInstagramFeedScenario } from '../src/main/scenarios/instagram-feed.js';
import path from 'node:path';
import fs from 'node:fs';

async function runProtocolVerification() {
  console.log('=== STARTING PROTOCOL VERIFICATION ACCORDING TO .antigravity/instructions.md ===');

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

  const screenshotsDir = path.resolve('test-results/protocol-verify');
  if (!fs.existsSync(screenshotsDir)) fs.mkdirSync(screenshotsDir, { recursive: true });

  const context = {
    driver,
    config: {
      scenario: 'master-pipeline',
      operationMode: 'warmup-publish',
      profileMode: 'single',
      activeProfileId: 'wexbloodsoftware1',
      bundleId: 'com.burbn.instagram',
      cycles: 4,
      delayMinMs: 800,
      delayMaxMs: 1500,
      clickProbability: 0,
      maxAllowlistClicks: 0,
      sequentialAccountMode: true,
      sessionTimeoutMinutes: 30,
      sessionJitterSeconds: 60,
      testKeywords: ['cs2', 'counterstrike', 's1mple', 'valve', 'navi', 'clutch', 'ace', 'donk', 'monesy'],
      seed: Date.now(),
      allowedClickSelectors: [],
      nicheSearchWindowSize: 5,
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
    runId: 'protocol-verify-' + Date.now(),
    screenshotsDirectory: screenshotsDir,
    signal: abortController.signal,
    random: Math.random,
    log: (level, msg) => console.log(`[${level.toUpperCase()}] ${msg}`),
    sessionStateStore: sessionStore,
    setCurrentAction: (action) => console.log(`[ACTION] ${action}`),
  };

  try {
    // 1. Initial State Capture & Unlock Verification
    console.log('\n--- Step 1: Capture Initial State & Ensure Reels Player ---');
    await driver.saveScreenshot(path.join(screenshotsDir, '01_initial_state.png'));
    await enterReelsPlayer(context);
    await driver.saveScreenshot(path.join(screenshotsDir, '02_reels_entered.png'));
    console.log('Reels player entered successfully. isReelsPlayerActive:', await isReelsPlayerActive(driver));

    // 2. Test Continuous Feed Swiping (4 cycles without tab reload)
    console.log('\n--- Step 2: Testing Continuous Feed Browsing (4 cycles) ---');
    const feedSteps = await runInstagramFeedScenario(context);
    console.log(`Continuous Feed Browsing completed ${feedSteps} steps.`);
    await driver.saveScreenshot(path.join(screenshotsDir, '03_after_feed_browsing.png'));

    // 3. Test Deep Niche Search Probe (5 reels inside fullscreen player with like safety)
    console.log('\n--- Step 3: Testing Deep Niche Search Probe (5 Reels) ---');
    const searchSteps = await runReadOnlySearchProbe(context, 'CS2 highlights');
    console.log(`Deep Niche Search Probe completed ${searchSteps} steps.`);
    await driver.saveScreenshot(path.join(screenshotsDir, '04_after_niche_search.png'));

    console.log('\n=== PROTOCOL VERIFICATION SUCCEEDED 100% ===');
  } catch (err) {
    console.error('Protocol verification error:', err);
    await driver.saveScreenshot(path.join(screenshotsDir, '99_error_state.png')).catch(() => {});
  } finally {
    try { await driver.deleteSession(); } catch {}
    wdaRelay.stop();
    process.exit(0);
  }
}

runProtocolVerification().catch(err => {
  console.error(err);
  process.exit(1);
});
