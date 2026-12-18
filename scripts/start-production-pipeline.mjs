import { remote } from 'webdriverio';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ensureDeviceUnlocked } from '../src/main/device-unlock.js';
import { runDailyQaCycle } from '../src/main/daily-qa-runner.js';
import { SessionStateStore } from '../src/main/session-state.js';
import { MediaHistory } from '../src/main/media-history.js';
import { normalizeRunConfig } from '../src/main/config.js';

async function startProductionPipeline() {
  console.log('======================================================================');
  console.log('STARTING PRODUCTION AUTOMATION: WARMUP + PUBLISH WITH ALL ACCOUNTS');
  console.log('======================================================================');

  const configPath = path.join(
    process.env.APPDATA,
    'ios-rpa-test-stand',
    'data',
    'app-config.json',
  );
  const sessionStatePath = path.join(
    process.env.APPDATA,
    'ios-rpa-test-stand',
    'data',
    'session-state.json',
  );
  const mediaHistoryPath = path.join(
    process.env.APPDATA,
    'ios-rpa-test-stand',
    'test-results',
    'media-history.json',
  );

  let rawConfig = {};
  try {
    const raw = await readFile(configPath, 'utf8');
    rawConfig = JSON.parse(raw).settings || {};
  } catch { /* use defaults */ }

  const config = normalizeRunConfig(rawConfig);
  const sessionStateStore = new SessionStateStore(sessionStatePath);
  await sessionStateStore.initialize();
  const mediaHistory = new MediaHistory(mediaHistoryPath);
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
    await ensureDeviceUnlocked(driver, {
      passcode: config.devicePasscode || '635026',
      log: (level, msg) => console.log(`[DEVICE-UNLOCK ${level.toUpperCase()}] ${msg}`),
    });

    console.log(`Configured accounts: [${config.profileSelectors.join(', ')}]`);
    console.log(`Operation mode: ${config.operationMode}`);
    console.log(`Profile mode: ${config.profileMode}`);

    const context = {
      driver,
      config,
      runId: `prod-run-${Date.now()}`,
      screenshotsDirectory: 'test-results/prod-screenshots',
      signal: new AbortController().signal,
      random: Math.random,
      sessionStateStore,
      mediaHistory,
      log: (level, message) => console.log(`[${new Date().toISOString()}] [${level.toUpperCase()}] ${message}`),
      setStage: stage => console.log(`[STAGE] -> ${stage}`),
      updateAction: action => console.log(`[ACTION] -> ${action}`),
      validationEventState: { searchDone: false, commentsDone: false },
    };

    console.log('[PROD PIPELINE] Executing daily multi-account cycle...');
    const steps = await runDailyQaCycle(context);
    console.log(`[PROD PIPELINE] Cycle completed successfully with ${steps} executed steps.`);
  } finally {
    try { await driver.deleteSession(); } catch {}
  }
}

startProductionPipeline().catch(err => {
  console.error('[PROD PIPELINE ERROR]', err);
});
