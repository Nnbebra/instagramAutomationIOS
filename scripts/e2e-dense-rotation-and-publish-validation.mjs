import { remote } from 'webdriverio';
import fs from 'fs/promises';
import path from 'path';
import { runDailyQaCycle } from '../src/main/daily-qa-runner.ts';
import { SessionStateStore } from '../src/main/session-state.ts';
import { MediaHistory } from '../src/main/media-history.ts';
import { createSeededRandom } from '../src/main/random.ts';

import { AppiumService } from '../src/main/appium-service.ts';
import { WdaRelayService } from '../src/main/wda-relay-service.ts';

const brainDir = 'C:\\Users\\hi Maxim\\.gemini\\antigravity-ide\\brain\\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18';
const proofDir = path.resolve('test-results', 'warmup-publish-proof');
const sessionStorePath = path.resolve('test-results', 'e2e-session-state.json');
const mediaHistoryPath = path.resolve('test-results', 'e2e-media-history.json');

async function main() {
  await fs.mkdir(proofDir, { recursive: true });

  const wdaRelay = new WdaRelayService();
  const wdaStatus = await wdaRelay.ensureRunning();
  console.log(`[WDA RELAY] Status: ready=${wdaStatus.ready}, message=${wdaStatus.message}`);

  const appium = new AppiumService(process.cwd());
  await appium.ensureRunning();

  const sessionStateStore = new SessionStateStore(sessionStorePath);
  await sessionStateStore.initialize();

  const mediaHistory = new MediaHistory(mediaHistoryPath);
  await mediaHistory.initialize();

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

  const testProfiles = ['wexblood676767', 'wexblood6767', 'wexblood007'];
  console.log(`[E2E DENSE TEST] Initializing test matrix for ${testProfiles.length} profiles: [${testProfiles.join(', ')}]`);

  // Force reset publication status for test run to verify fresh warmup + publish pipeline
  const dateKey = new Date().toISOString().slice(0, 10);
  for (const pid of testProfiles) {
    await sessionStateStore.ensure(pid, dateKey, {
      warmupTargetSeconds: 15,
      plannedPublishMinute: 0, // Publish immediately during warmup
    });
    await sessionStateStore.update(pid, {
      publishDoneToday: false,
      warmupSecondsAccumulated: 0,
      lastPublishedAt: null,
    });
  }

  const context = {
    driver,
    runId: `e2e-dense-${Date.now()}`,
    screenshotsDirectory: proofDir,
    signal: new AbortController().signal,
    random: createSeededRandom(42),
    log: (level, msg) => console.log(`[LOG ${level.toUpperCase()}] ${msg}`),
    mediaHistory,
    sessionStateStore,
    config: {
      bundleId: 'com.burbn.instagram',
      devicePasscode: '635026',
      scenario: 'master-pipeline',
      operationMode: 'warmup-publish',
      profileMode: 'rotate-all',
      activeProfileId: testProfiles[0],
      profileSelectors: testProfiles.map(p => `-ios predicate string:type == "XCUIElementTypeButton" AND name BEGINSWITH "Профиль (INSTAGRAM), ${p}"`),
      validationSessionSeconds: 15,
      clickProbability: 0,
      maxAllowlistClicks: 0,
      enableLiveInteractions: false,
      mediaPath: 'video-queue/IMG_2440.MOV',
      mediaSeederBundleId: 'com.himaksim.MediaSeeder',
      useExistingPhotoLibraryMedia: true,
    },
    setStage: stage => console.log(`[STAGE] ${stage}`),
    setCurrentAction: action => console.log(`[ACTION] ${action}`),
    onSessionState: state => console.log(`[STATE] Profile ${state.profileId}: warmup=${state.warmupSecondsAccumulated}/${state.warmupTargetSeconds}s, published=${state.publishDoneToday}`),
  };

  try {
    console.log('\n--- Starting Daily QA Cycle (Profile Rotation + Warmup + Publication) ---');
    const steps = await runDailyQaCycle(context);
    console.log(`\n[SUCCESS] Daily QA Cycle completed with ${steps} total steps!`);

    // Verify persisted session states
    console.log('\n--- Persisted Session State Verification ---');
    for (const pid of testProfiles) {
      const state = sessionStateStore.get(pid);
      console.log(`Profile @${pid}:`, {
        date: state?.date,
        warmup: `${state?.warmupSecondsAccumulated}/${state?.warmupTargetSeconds}s`,
        publishedToday: state?.publishDoneToday,
        lastPublishedAt: state?.lastPublishedAt,
        videosPublishedCount: state?.dailyCounters.videosPublishedCount,
      });
    }

    // Take final device proof screenshot
    const finalSS = await driver.takeScreenshot();
    const finalProofName = `e2e_dense_rotation_final_proof.png`;
    await fs.writeFile(path.join(proofDir, finalProofName), Buffer.from(finalSS, 'base64'));
    await fs.writeFile(path.join(brainDir, finalProofName), Buffer.from(finalSS, 'base64'));
    console.log(`[PROOF] Saved ${finalProofName}`);
  } catch (err) {
    console.error('[E2E DENSE TEST ERROR]', err);
    try {
      const errSS = await driver.takeScreenshot();
      await fs.writeFile(path.join(proofDir, 'e2e_error.png'), Buffer.from(errSS, 'base64'));
    } catch {}
    process.exit(1);
  } finally {
    try { await driver.deleteSession(); } catch {}
  }
}

main().catch(err => {
  console.error('[FATAL]', err);
  process.exit(1);
});
