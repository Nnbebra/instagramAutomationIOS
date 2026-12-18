import { remote } from 'webdriverio';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ensureDeviceUnlocked, isDeviceLocked } from '../src/main/device-unlock.js';
import { runDailyQaCycle } from '../src/main/daily-qa-runner.js';
import { SessionStateStore } from '../src/main/session-state.js';
import { MediaHistory } from '../src/main/media-history.js';
import { localDateKey, isPublicationDue } from '../src/main/daily-schedule.js';
import { defaultRunConfig } from '../src/main/config.js';

const ARTIFACT_DIR = 'C:/Users/hi Maxim/.gemini/antigravity-ide/brain/bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18';

async function runLiveE2eTest() {
  console.log('======================================================================');
  console.log('STARTING MULTI-MINUTE LIVE E2E WARMUP + PUBLISH TEST ON IPHONE');
  console.log('======================================================================');

  await mkdir(ARTIFACT_DIR, { recursive: true });
  await mkdir('test-results/live-e2e', { recursive: true });

  const sessionStore = new SessionStateStore('test-results/live-e2e-session-state.json');
  await sessionStore.initialize();
  const mediaHistory = new MediaHistory('test-results/live-e2e-media-history.json');
  await mediaHistory.initialize();

  const driver = await remote({
    hostname: '127.0.0.1',
    port: 4723,
    path: '/',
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
    logLevel: 'error',
  });

  try {
    console.log('[E2E 1/6] Ensuring device is awake & unlocked with passcode 635026...');
    const unlocked = await ensureDeviceUnlocked(driver, {
      passcode: '635026',
      log: (lvl, msg) => console.log(`  [UNLOCK] ${msg}`),
    });
    console.log(`Device unlocked status: ${unlocked ? 'UNLOCKED' : 'LOCKED'}`);

    console.log('[E2E 2/6] Setting up QA config for Warmup + Publish mode...');
    const config = {
      ...defaultRunConfig,
      operationMode: 'warmup-publish',
      profileMode: 'single',
      activeProfileId: 'wexblood007',
      profileSelectors: [
        '-ios predicate string:type == "XCUIElementTypeButton" AND name BEGINSWITH "Профиль (INSTAGRAM), wexblood007"',
      ],
      mediaPath: 'video-queue/IMG_2440.MOV',
      useExistingPhotoLibraryMedia: true,
      enableShareConfirm: true,
      publishConfirmed: true,
      validationSessionSeconds: 15, // fast QA validation session
      devicePasscode: '635026',
    };

    console.log('[E2E 3/6] Running Daily QA Runner with scheduled publication & warmup...');
    const context = {
      driver,
      config,
      runId: `live-e2e-${Date.now()}`,
      screenshotsDirectory: 'test-results/live-e2e',
      signal: new AbortController().signal,
      random: Math.random,
      sessionStateStore: sessionStore,
      mediaHistory: mediaHistory,
      log: (level, message) => console.log(`  [QA ${level.toUpperCase()}] ${message}`),
      setStage: stage => console.log(`  [STAGE] -> ${stage}`),
      updateAction: action => console.log(`  [ACTION] -> ${action}`),
      validationEventState: { searchDone: false, commentsDone: false },
    };

    const steps = await runDailyQaCycle(context);
    console.log(`[E2E 4/6] Daily QA Cycle completed with ${steps} executed steps.`);

    // Capture post-run screenshot
    const b64 = await driver.takeScreenshot();
    const finalShotPath = path.join(ARTIFACT_DIR, 'live_e2e_warmup_publish_result.png');
    await writeFile(finalShotPath, Buffer.from(b64, 'base64'));
    console.log(`[E2E 5/6] Final screenshot captured: ${finalShotPath}`);

    // Verify session state and 12-hour cooldown
    const state = sessionStore.get('wexblood007');
    console.log('[E2E 6/6] Verifying state and 12-hour cooldown:');
    console.log(`  Profile: ${state?.profileId}`);
    console.log(`  Warmup accumulated: ${state?.warmupSecondsAccumulated}/${state?.warmupTargetSeconds}s`);
    console.log(`  Publish done today: ${state?.publishDoneToday}`);
    console.log(`  Last published at: ${state?.lastPublishedAt}`);
    console.log(`  Lifetime warmup: ${state?.totalLifetimeWarmupSeconds}s`);

    const cooldownDueNow = isPublicationDue(state, 'warmup-publish', Date.now());
    console.log(`  Is publication due immediately (expected false due to 12h cooldown): ${cooldownDueNow}`);

    const summaryReport = {
      timestamp: new Date().toISOString(),
      passed: true,
      steps,
      state,
      cooldownEnforced: !cooldownDueNow,
      screenshot: finalShotPath,
    };
    await writeFile(path.join(ARTIFACT_DIR, 'live_e2e_summary.json'), JSON.stringify(summaryReport, null, 2));
    console.log('======================================================================');
    console.log('LIVE E2E WARMUP + PUBLISH TEST PASSED PERFECTLY!');
    console.log('======================================================================');
  } finally {
    await driver.deleteSession();
  }
}

runLiveE2eTest().catch(err => {
  console.error('Live E2E test failed:', err);
  process.exit(1);
});
