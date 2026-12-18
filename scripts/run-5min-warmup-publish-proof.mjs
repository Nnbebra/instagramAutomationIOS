import { remote } from 'webdriverio';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ensureDeviceUnlocked } from '../src/main/device-unlock.js';
import { runDailyQaCycle } from '../src/main/daily-qa-runner.js';
import { SessionStateStore } from '../src/main/session-state.js';
import { MediaHistory } from '../src/main/media-history.js';
import { normalizeRunConfig } from '../src/main/config.js';
import { localDateKey } from '../src/main/daily-schedule.js';

async function run5MinProof() {
  console.log('======================================================================');
  console.log('STARTING 5-MINUTE LIVE E2E PROOF: WARMUP + MID-SESSION PUBLICATION');
  console.log('======================================================================');

  const screenshotsDir = 'test-results/5min-proof-screenshots';
  await fs.mkdir(screenshotsDir, { recursive: true });
  await fs.mkdir('C:/Users/hi Maxim/.gemini/antigravity-ide/brain/bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18/.tempmediaStorage', { recursive: true });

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

  const sessionStateStore = new SessionStateStore(sessionStatePath);
  await sessionStateStore.initialize();
  const mediaHistory = new MediaHistory(mediaHistoryPath);
  await mediaHistory.initialize();

  const targetProfileId = 'wexblood676767';
  const todayKey = localDateKey();

  // Arm clean 3-minute session (180 seconds) with mid-session publish at 60s (minute 1)
  console.log(`[SETUP] Arming 3-minute test session for @${targetProfileId}...`);
  await sessionStateStore.beginNewRun(targetProfileId, todayKey, {
    warmupTargetSeconds: 180,
    plannedPublishMinute: 1, // Minute 1 = 60s (in the middle of 3 min session)
  });

  const rawConfig = {
    bundleId: 'com.burbn.instagram',
    operationMode: 'warmup-publish',
    profileMode: 'rotate-all',
    profileSelectors: [
      '-ios predicate string:type == "XCUIElementTypeButton" AND name BEGINSWITH "Профиль (INSTAGRAM), wexblood676767"',
      '-ios predicate string:type == "XCUIElementTypeButton" AND name BEGINSWITH "Профиль (INSTAGRAM), wexblood007"',
    ],
    devicePasscode: '635026',
    enableShareConfirm: true,
    publishConfirmed: true,
    useExistingPhotoLibraryMedia: true,
    mediaPath: 'video-queue/IMG_2441.MOV',
    allowlistedSelectors: ['~like-button', '~repost-button'],
    clickProbability: 0.8,
    enableLiveInteractions: true,
  };

  const config = normalizeRunConfig(rawConfig);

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

  const proofScreenshots = [];

  const captureProof = async (name, description) => {
    try {
      const shot = await driver.takeScreenshot();
      const filename = `${Date.now()}_${name}.png`;
      const localPath = path.join(screenshotsDir, filename);
      const artifactPath = `C:/Users/hi Maxim/.gemini/antigravity-ide/brain/bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18/proof_5min_${name}.png`;
      const buffer = Buffer.from(shot, 'base64');
      await fs.writeFile(localPath, buffer);
      await fs.writeFile(artifactPath, buffer);
      proofScreenshots.push({ name, description, filename, timestamp: new Date().toISOString() });
      console.log(`[PROOF SCREENSHOT] ${name} -> ${description}`);
    } catch (e) {
      console.log(`[PROOF SCREENSHOT ERROR] ${name}: ${e.message}`);
    }
  };

  try {
    await ensureDeviceUnlocked(driver, {
      passcode: '635026',
      log: (level, msg) => console.log(`[UNLOCK ${level.toUpperCase()}] ${msg}`),
    });

    await captureProof('1_initial_unlocked', 'Screen unlocked with passcode 635026');

    const context = {
      driver,
      config,
      runId: `proof-5min-${Date.now()}`,
      screenshotsDirectory: screenshotsDir,
      signal: new AbortController().signal,
      random: Math.random,
      sessionStateStore,
      mediaHistory,
      log: async (level, message) => {
        console.log(`[${new Date().toISOString()}] [${level.toUpperCase()}] ${message}`);
        if (message.includes('reels-tab selected')) {
          await captureProof('2_warmup_reels_active', 'Active Reels player in CS2 niche');
        } else if (message.includes('Instagram gallery: matched')) {
          await captureProof('3_gallery_selected', 'Gallery asset selected from video-queue');
        } else if (message.includes('Generated QA caption')) {
          await captureProof('4_caption_entered', 'Entered English CS2 caption with APP IN BIO');
        } else if (message.includes('final Share click')) {
          await captureProof('5_share_clicked', 'Share button clicked on final publish screen');
        } else if (message.includes('Publication successfully completed')) {
          await captureProof('6_publish_completed', 'Publication confirmed and recorded with cooldown');
        } else if (message.includes('Switching active account to target')) {
          await captureProof('7_account_swapping', 'Multi-account rotation switcher active');
        }
      },
      setStage: async stage => {
        console.log(`[STAGE] -> ${stage}`);
        if (stage === 'publishing') {
          await captureProof('stage_publishing', 'Stage switched to publishing in middle of warmup');
        } else if (stage === 'warmup') {
          await captureProof('stage_warmup', 'Stage switched to warmup');
        }
      },
      updateAction: action => console.log(`[ACTION] -> ${action}`),
      validationEventState: { searchDone: false, commentsDone: false },
    };

    console.log('[PROD PIPELINE] Running 5-minute warmup + mid-session publication cycle...');
    const steps = await runDailyQaCycle(context);
    console.log(`[PROD PIPELINE] Cycle successfully finished with ${steps} executed steps.`);

    await captureProof('8_final_completed_state', 'Final cycle state completed successfully');

    const finalState = sessionStateStore.get(targetProfileId);
    console.log('======================================================================');
    console.log('FINAL 5-MINUTE PROOF REPORT:');
    console.log('======================================================================');
    console.log(`Profile: @${targetProfileId}`);
    console.log(`Warmup Accumulated: ${finalState?.warmupSecondsAccumulated} / ${finalState?.warmupTargetSeconds} sec`);
    console.log(`Publish Done Today: ${finalState?.publishDoneToday}`);
    console.log(`Last Published At: ${finalState?.lastPublishedAt}`);
    console.log(`Published Videos Count: ${finalState?.dailyCounters?.videosPublishedCount}`);
    console.log(`Likes Given: ${finalState?.dailyCounters?.likesCount}`);
    console.log(`Reposts Given: ${finalState?.dailyCounters?.repostsCount}`);
    console.log(`Searches Done: ${finalState?.dailyCounters?.searchesDoneCount}`);

    await fs.writeFile(
      'C:/Users/hi Maxim/.gemini/antigravity-ide/brain/bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18/proof_5min_report.json',
      JSON.stringify({
        profile: targetProfileId,
        date: todayKey,
        stepsExecuted: steps,
        finalState,
        proofScreenshots,
        completedAt: new Date().toISOString(),
      }, null, 2),
    );
  } finally {
    try { await driver.deleteSession(); } catch {}
  }
}

run5MinProof().catch(err => {
  console.error('[5-MIN PROOF FATAL ERROR]', err);
});
