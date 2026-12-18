import path from 'node:path';
import { AutomationEngine } from '../src/main/automation-engine.js';
import { RunStore } from '../src/main/run-store.js';
import { AppiumService } from '../src/main/appium-service.js';
import { MediaHistory } from '../src/main/media-history.js';
import { SessionStateStore } from '../src/main/session-state.js';

async function run() {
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

  engine.on('log', entry => console.log(`[${entry.level}] ${entry.message}`));

  await store.initialize();
  await sessionStateStore.initialize();

  console.log('--- Probing device for Instagram accounts ---');
  const accounts = await engine.discoverAccountsOnDevice();
  console.log('\n======================================================');
  console.log('FOUND ACCOUNTS ON DEVICE:', accounts);
  console.log('======================================================\n');
}

run().catch(console.error);
