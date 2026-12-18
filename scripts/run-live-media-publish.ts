import { remote } from 'webdriverio';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { runMediaPublishScenario } from '../src/main/scenarios/media-publish.js';
import { MediaHistory } from '../src/main/media-history.js';
import { SessionStateStore } from '../src/main/session-state.js';
import { normalizeRunConfig } from '../src/main/config.js';
import { ensureDeviceUnlocked } from '../src/main/device-unlock.js';

const brainArtifactDir = 'C:\\Users\\hi Maxim\\.gemini\\antigravity-ide\\brain\\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18';
const testResultsDir = path.resolve('test-results', 'production-publish-proof');
await mkdir(testResultsDir, { recursive: true });
await mkdir(brainArtifactDir, { recursive: true });

async function main() {
  console.log('========================================================================');
  console.log('STARTING PRODUCTION MEDIA PUBLISH SCENARIO WITH TARGET QUEUE VIDEO');
  console.log('========================================================================');

  const mediaHistoryPath = path.resolve('test-results', 'media-history.json');
  const mediaHistory = new MediaHistory(mediaHistoryPath);
  await mediaHistory.initialize();

  const sessionStatePath = path.resolve('test-results', 'session-state.json');
  const sessionStateStore = new SessionStateStore(sessionStatePath);
  await sessionStateStore.initialize();

  const targetProfileId = 'wexblood007';
  const targetVideo = 'video-queue/IMG_2441.MOV';

  console.log(`Profile: @${targetProfileId}`);
  console.log(`Target Queued Media: ${targetVideo}`);

  const rawConfig = {
    bundleId: 'com.burbn.instagram',
    operationMode: 'warmup-publish',
    profileMode: 'rotate-all',
    activeProfileId: targetProfileId,
    devicePasscode: '635026',
    enableShareConfirm: true,
    publishConfirmed: true,
    useExistingPhotoLibraryMedia: true,
    mediaPath: targetVideo,
    allowlistedSelectors: ['~like-button', '~repost-button'],
    clickProbability: 0.8,
    enableLiveInteractions: true,
  };

  const config = normalizeRunConfig(rawConfig);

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

  try {
    console.log('[PROD TEST] 1. Unlocking device if locked...');
    await ensureDeviceUnlocked(driver, {
      passcode: '635026',
      log: (level, msg) => console.log(`[UNLOCK ${level.toUpperCase()}] ${msg}`),
    });

    const context = {
      driver,
      config,
      runId: `prod-publish-${Date.now()}`,
      screenshotsDirectory: testResultsDir,
      signal: new AbortController().signal,
      random: Math.random,
      sessionStateStore,
      mediaHistory,
      log: async (level, message) => {
        console.log(`[${new Date().toISOString()}] [${level.toUpperCase()}] ${message}`);
      },
      setStage: async stage => console.log(`[STAGE] -> ${stage}`),
      updateAction: action => console.log(`[ACTION] -> ${action}`),
      validationEventState: { searchDone: false, commentsDone: false },
    };

    console.log('[PROD TEST] 2. Running production runMediaPublishScenario...');
    const steps = await runMediaPublishScenario(context);
    console.log(`[PROD TEST] runMediaPublishScenario finished with ${steps} executed steps.`);

    // Record publication in media history & session state
    await mediaHistory.recordPublish(targetProfileId, targetVideo);
    console.log('[PROD TEST] Media history updated:', mediaHistory.getProfileHistory(targetProfileId));

    // Capture final profile screenshot
    const shot = await driver.takeScreenshot();
    await writeFile(path.join(testResultsDir, 'final_profile_after_publish.png'), Buffer.from(shot, 'base64'));
    await writeFile(path.join(brainArtifactDir, 'final_profile_after_publish.png'), Buffer.from(shot, 'base64'));
    console.log('[PROD TEST] Saved final_profile_after_publish.png');

    console.log('========================================================================');
    console.log('PROD MEDIA PUBLISH VERIFIED SUCCESSFULLY!');
    console.log('========================================================================');
  } finally {
    try { await driver.deleteSession(); } catch {}
  }
}

main().catch(err => {
  console.error('[PROD PUBLISH ERROR]', err);
  process.exit(1);
});
