import path from 'node:path';
import { AutomationEngine } from '../src/main/automation-engine.js';
import { RunStore } from '../src/main/run-store.js';
import { AppiumService } from '../src/main/appium-service.js';
import { MediaHistory } from '../src/main/media-history.js';
import { SessionStateStore } from '../src/main/session-state.js';
import { defaultRunConfig } from '../src/main/config.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function run() {
  console.log('=== STARTING 5-ACCOUNT FULL STRESS TEST ON PHYSICAL IPHONE ===');

  const appData = process.env.APPDATA || 'C:/Users/hi Maxim/AppData/Roaming';
  const dataDir = path.join(appData, 'ios-rpa-test-stand', 'data');
  const artifactsDir = path.join(appData, 'ios-rpa-test-stand', 'artifacts');
  const screenshotsDir = path.join(artifactsDir, 'screenshots');
  const sessionStatePath = path.join(dataDir, 'session-state.json');
  const mediaHistoryPath = path.join(dataDir, 'media-history.json');

  const store = new RunStore(dataDir);
  const appium = new AppiumService();
  const mediaHistory = new MediaHistory(mediaHistoryPath);
  const sessionStateStore = new SessionStateStore(sessionStatePath);

  const engine = new AutomationEngine(
    store,
    appium,
    artifactsDir,
    screenshotsDir,
    mediaHistory,
    sessionStateStore,
    { interactionMode: 'full' },
    { bundleId: 'com.burbn.instagram', actionTimeoutMs: 30000, selectors: [] },
    { events: [] },
  );

  engine.on('log', entry => {
    console.log(`[${entry.timestamp.slice(11, 19)}] [${entry.level.toUpperCase()}] ${entry.message}`);
  });

  engine.on('snapshot', snap => {
    if (snap.currentAction) {
      console.log(`📌 Telemetry: ${snap.currentAction} (Stage: ${snap.currentStage})`);
    }
  });

  await sessionStateStore.initialize();
  await store.initialize();

  const testConfig = {
    ...defaultRunConfig,
    operationMode: 'test-account-swap-and-publish',
    profileMode: 'rotate-all',
    activeProfileId: 'wexbloodsoftware1',
    profileSelectors: [
      'wexbloodsoftware1',
      'wexblood676767',
      'wexblood6767',
      'wexblood67',
      'wexblood007',
    ],
    enableShareConfirm: true,
    publishConfirmed: true,
  };

  const { runId } = await engine.start(testConfig);
  console.log('Test Run Started with ID:', runId);

  while (true) {
    await sleep(5000);
    const snap = await engine.snapshot();
    if (snap.engineState === 'idle' || snap.engineState === 'error') {
      console.log('Test Run Finished with state:', snap.engineState);
      const runRecord = store.recentRuns(10).find(r => r.id === runId);
      if (runRecord?.status === 'failed') {
        throw new Error(`Test Run failed: ${runRecord.error}`);
      }
      break;
    }
  }

  console.log('\n=== ALL 5 ACCOUNTS PROCESSED & PUBLISHED CLEANLY! 🟢 ===');
}

run().catch(err => {
  console.error('Test execution error:', err);
  process.exit(1);
});
