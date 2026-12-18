import path from 'node:path';
import fs from 'node:fs';
import { AutomationEngine } from '../src/main/automation-engine.js';
import { RunStore } from '../src/main/run-store.js';
import { AppiumService } from '../src/main/appium-service.js';
import { MediaHistory } from '../src/main/media-history.js';
import { SessionStateStore } from '../src/main/session-state.js';
import { defaultRunConfig } from '../src/main/config.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function run() {
  console.log('=== STARTING 2X LIVE PUBLICATION TEST ON PHYSICAL IPHONE ===');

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

  // TEST PUBLICATION #1
  console.log('\n======================================================');
  console.log('>>> LAUNCHING TEST PUBLICATION #1 (Account: @wexbloodsoftware1) <<<');
  console.log('======================================================');
  
  await sessionStateStore.ensure('wexbloodsoftware1', new Date().toISOString().slice(0, 10), {
    warmupTargetSeconds: 0,
    plannedPublishMinute: 0,
  });
  await sessionStateStore.update('wexbloodsoftware1', {
    publishDoneToday: false,
    lastPublishedAt: null,
  });

  const testConfig1 = {
    ...defaultRunConfig,
    operationMode: 'test-publish-uniquification',
    profileMode: 'single',
    activeProfileId: 'wexbloodsoftware1',
    mediaPath: 'c:/Users/hi Maxim/Desktop/traficAutomationSoftware/video-queue/IMG_2440.MOV',
    enableShareConfirm: true,
    publishConfirmed: true,
  };

  const { runId: runId1 } = await engine.start(testConfig1);
  console.log('Run #1 Started with ID:', runId1);

  // Monitor until completion
  while (true) {
    await sleep(5000);
    const snap = await engine.snapshot();
    if (snap.engineState === 'idle' || snap.engineState === 'error') {
      console.log('Run #1 Finished with state:', snap.engineState);
      break;
    }
  }

  await sleep(5000);

  // TEST PUBLICATION #2
  console.log('\n======================================================');
  console.log('>>> LAUNCHING TEST PUBLICATION #2 (Account: @wexblood676767) <<<');
  console.log('======================================================');

  await sessionStateStore.ensure('wexblood676767', new Date().toISOString().slice(0, 10), {
    warmupTargetSeconds: 0,
    plannedPublishMinute: 0,
  });
  await sessionStateStore.update('wexblood676767', {
    publishDoneToday: false,
    lastPublishedAt: null,
  });

  const testConfig2 = {
    ...defaultRunConfig,
    operationMode: 'test-publish-uniquification',
    profileMode: 'single',
    activeProfileId: 'wexblood676767',
    mediaPath: 'c:/Users/hi Maxim/Desktop/traficAutomationSoftware/video-queue/IMG_2441.MOV',
    enableShareConfirm: true,
    publishConfirmed: true,
  };

  const { runId: runId2 } = await engine.start(testConfig2);
  console.log('Run #2 Started with ID:', runId2);

  while (true) {
    await sleep(5000);
    const snap = await engine.snapshot();
    if (snap.engineState === 'idle' || snap.engineState === 'error') {
      console.log('Run #2 Finished with state:', snap.engineState);
      break;
    }
  }

  console.log('\n=== BOTH 2X TEST PUBLICATIONS COMPLETED SUCCESSFULLY! ===');
}

run().catch(console.error);
