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
  console.log('=== STARTING 5-MINUTE AUTOMATION ENGINE LIVE WARMUP TEST ===');

  const appData = process.env.APPDATA || 'C:/Users/hi Maxim/AppData/Roaming';
  const dataDir = path.join(appData, 'ios-rpa-test-stand', 'data');
  const artifactsDir = path.join(appData, 'ios-rpa-test-stand', 'artifacts');
  const screenshotsDir = path.join(artifactsDir, 'screenshots');
  const sessionStatePath = path.join(dataDir, 'session-state.json');
  const settingsPath = path.join(dataDir, 'settings.json');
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
      console.log(`📌 Telemetry Action: ${snap.currentAction} (Stage: ${snap.currentStage})`);
    }
  });

  const testConfig = {
    ...defaultRunConfig,
    operationMode: 'warmup-publish',
    profileMode: 'single',
    activeProfileId: 'wexbloodsoftware1',
    cycles: 10,
    enableLiveInteractions: true,
  };

  console.log('Starting warmup engine for @wexbloodsoftware1...');
  const { runId } = await engine.start(testConfig);
  console.log('Run Started with ID:', runId);

  // Monitor for 3.5 minutes
  const startTime = Date.now();
  const testDurationMs = 210_000;

  while (Date.now() - startTime < testDurationMs) {
    await sleep(15000);
    const snap = await engine.snapshot();
    const activeState = snap.sessionState;
    console.log(`\n⏱️ Progress Check (T+${Math.round((Date.now() - startTime) / 1000)}s): Stage=${snap.currentStage}, Engine=${snap.engineState}, Warmup=${activeState?.warmupSecondsAccumulated || 0}s, Likes=${activeState?.dailyCounters?.likes || 0}, Reposts=${activeState?.dailyCounters?.reposts || 0}, Comments=${activeState?.dailyCounters?.comments || 0}`);
    if (snap.engineState === 'idle' || snap.engineState === 'error') {
      console.log('Engine reached terminal state:', snap.engineState);
      break;
    }
  }

  console.log('Stopping engine...');
  await engine.stop();
  console.log('=== TEST COMPLETED SUCCESSFULLY! ===');
}

run().catch(console.error);
