import { runMasterPipeline } from '../src/main/master-pipeline.js';
import { SessionStateStore } from '../src/main/session-state.js';
import { MediaHistory } from '../src/main/media-history.js';
import { remote } from 'webdriverio';
import { execSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';

const ARTIFACTS_DIR = 'C:\\Users\\hi Maxim\\.gemini\\antigravity-ide\\brain\\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18\\.tempmediaStorage';
fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });

function capturePhone(name) {
  const p = path.join(ARTIFACTS_DIR, `live_${name}.png`);
  try {
    execSync(`py -m tidevice -u 28524b0cfd99874281c1f9cc998870c9f4137c2c screenshot "${p}"`, { windowsHide: true });
    console.log(`[Phone Screenshot] Saved ${p}`);
  } catch (e) {
    console.log(`[Phone Screenshot Error] ${e.message}`);
  }
}

async function main() {
  console.log('=== STARTING LIVE ENGINE TEST ON PHYSICAL IPHONE ===');
  capturePhone('00_before_start');

  const capabilities = {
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
  };

  const driver = await remote({
    hostname: '127.0.0.1',
    port: 4723,
    path: '/',
    logLevel: 'error',
    capabilities,
  });

  console.log('[Driver] Appium session created successfully!');
  capturePhone('01_driver_ready');

  const sessionStore = new SessionStateStore(path.resolve('./test-session-state.json'));
  await sessionStore.initialize();
  const mediaHistory = new MediaHistory(path.resolve('./test-media-history.json'));
  await mediaHistory.initialize();

  const config = {
    scenario: 'master-pipeline',
    operationMode: 'warmup-publish',
    profileMode: 'single',
    activeProfileId: 'wexblood676767',
    bundleId: 'com.burbn.instagram',
    cycles: 2, // 2 reels cycles for quick verification
    delayMinMs: 1000,
    delayMaxMs: 2500,
    clickProbability: 0.5,
    maxAllowlistClicks: 1,
    sequentialAccountMode: true,
    sessionTimeoutMinutes: 30,
    sessionJitterSeconds: 60,
    testKeywords: ['cs2', 'counterstrike', 's1mple', 'valve', 'navi'],
    seed: Date.now(),
    allowedClickSelectors: [],
    profileSwitcherSelector: '~user-switch-title-button',
    profileSelectors: [
      '-ios predicate string:type == "XCUIElementTypeButton" AND name BEGINSWITH "Профиль (INSTAGRAM), wexblood676767"',
    ],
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
  };

  const abortController = new AbortController();

  const context = {
    driver,
    config,
    runId: 'live-test-' + Date.now(),
    screenshotsDirectory: ARTIFACTS_DIR,
    signal: abortController.signal,
    random: Math.random,
    log: (level, msg) => {
      console.log(`[ENGINE ${level.toUpperCase()}] ${msg}`);
      if (msg.includes('Reels') || msg.includes('CyberGhost') || msg.includes('Account Switcher') || msg.includes('Инициализация')) {
        capturePhone(`step_${Date.now()}`);
      }
    },
    mediaHistory,
    sessionStateStore: sessionStore,
    setStage: (stage) => console.log(`[STAGE] ${stage}`),
    setCurrentAction: (action) => console.log(`[ACTION] ${action}`),
    onSessionState: (s) => console.log(`[STATE] ${s.profileId}: warmup=${s.warmupSecondsAccumulated}s published=${s.publishDoneToday}`),
  };

  try {
    const steps = await runMasterPipeline(context);
    console.log(`=== LIVE MASTER PIPELINE FINISHED! Total steps: ${steps} ===`);
    capturePhone('99_final_success');
  } catch (err) {
    console.error('=== LIVE MASTER PIPELINE FAILED ===', err);
    capturePhone('99_final_error');
  } finally {
    try { await driver.deleteSession(); } catch {}
  }
}

main().catch(console.error);
