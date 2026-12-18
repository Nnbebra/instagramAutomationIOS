import { remote } from 'webdriverio';
import { createHash } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { normalizeRunConfig } from '../src/main/config.js';
import { localDateKey } from '../src/main/daily-schedule.js';
import { runDailyQaCycle } from '../src/main/daily-qa-runner.js';
import { MediaHistory } from '../src/main/media-history.js';
import { SessionStateStore } from '../src/main/session-state.js';
import { VideoVault } from '../src/main/video-vault.js';

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required.`);
  return value;
}

function isInside(parent: string, target: string): boolean {
  const relative = path.relative(parent, target);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

async function main(): Promise<void> {
  const projectRoot = process.cwd();
  const profileId = requiredEnv('IPAD_INSTAGRAM_PROFILE').replace(/^@+/, '').toLowerCase();
  if (!/^[a-z0-9._]{1,30}$/u.test(profileId)) throw new Error('IPAD_INSTAGRAM_PROFILE is not a valid Instagram handle.');
  const udid = requiredEnv('IPAD_UDID');
  const mediaPath = path.resolve(requiredEnv('LIVE_MEDIA_PATH'));
  const queueRoot = path.resolve(projectRoot, 'video-queue');
  const runDataRoot = path.resolve(requiredEnv('LIVE_TEST_DATA_DIR'));
  const allowedTestRoots = [path.resolve(projectRoot, '.tmp'), path.resolve(projectRoot, 'test-results')];
  if (!allowedTestRoots.some(root => runDataRoot === root || isInside(root, runDataRoot))) {
    throw new Error('LIVE_TEST_DATA_DIR must stay inside .tmp or test-results.');
  }
  const isolatedMediaRoot = path.join(runDataRoot, 'media');
  const shareAuthorized = process.env.LIVE_PUBLISH_APPROVED === 'YES';
  if (!isInside(queueRoot, mediaPath) && !isInside(isolatedMediaRoot, mediaPath)) {
    throw new Error('LIVE_MEDIA_PATH must point inside video-queue or this run’s isolated media folder.');
  }
  if (shareAuthorized && !isInside(isolatedMediaRoot, mediaPath)) {
    throw new Error('A real test Share is permitted only for a neutral clip in LIVE_TEST_DATA_DIR/media.');
  }
  const mediaStat = await stat(mediaPath);
  if (!mediaStat.isFile() || mediaStat.size < 1) throw new Error('The selected queue video is missing or empty.');
  await mkdir(runDataRoot, { recursive: true });

  const wdaUrl = process.env.IPAD_WDA_URL?.trim() || 'http://127.0.0.1:8101';
  const profileSelector = `-ios predicate string:type == "XCUIElementTypeButton" AND (name BEGINSWITH "Профиль (INSTAGRAM), ${profileId}" OR name BEGINSWITH "Profile (INSTAGRAM), ${profileId}" OR name == "${profileId}" OR label CONTAINS[c] "${profileId}")`;
  const config = normalizeRunConfig({
    scenario: 'master-pipeline',
    operationMode: 'warmup-publish',
    profileMode: 'single',
    sequentialAccountMode: false,
    activeProfileId: profileId,
    profileSelectors: [profileSelector],
    ipadProfileSelectors: [profileSelector],
    ipadActiveProfileId: profileId,
    ipadOperationMode: 'warmup-publish',
    deviceModel: 'ipad-5th-gen',
    deviceUdid: udid,
    deviceIosVersion: process.env.IPAD_IOS_VERSION?.trim() || '16.7.12',
    ipadWdaUrl: wdaUrl,
    mediaPath,
    mediaSeederBundleId: 'com.himaksim.MediaSeeder',
    useExistingPhotoLibraryMedia: false,
    photosInventoryScope: { kind: 'recent-videos', count: 20 },
    ipadPhotosInventoryScope: { kind: 'recent-videos', count: 20 },
    enableShareConfirm: shareAuthorized,
    publishConfirmed: shareAuthorized,
    ipadPublishConfirmed: shareAuthorized,
    validationSessionSeconds: 15,
    enableLiveInteractions: false,
    clickProbability: 0,
    maxAllowlistClicks: 0,
    enableCommentLiking: false,
    maxFollowsPerRun: 0,
    maxRepostsPerRun: 0,
    enableIosDeviceEcoMode: false,
    enableAirplaneModeIpRotation: false,
    profileVpnServers: {},
    vpnSwapProfileId: '',
    ipadVpnSwapProfileId: '',
    devicePasscode: '',
  });

  const vault = new VideoVault(path.join(runDataRoot, 'recap_analytics.sqlite'));
  const sessionStateStore = new SessionStateStore(path.join(runDataRoot, 'session-state.json'));
  const mediaHistory = new MediaHistory(path.join(runDataRoot, 'media-history.json'));
  await Promise.all([vault.initialize(), sessionStateStore.initialize(), mediaHistory.initialize()]);

  const unresolved = await vault.getUnresolvedPublicationAttempt(profileId);
  if (unresolved) throw new Error(`Existing attempt ${unresolved.attemptId} (${unresolved.state}) must be reconciled before this run.`);
  await sessionStateStore.ensure(profileId, localDateKey(), { warmupTargetSeconds: 15, plannedPublishMinute: 1 });

  const driver = await remote({
    hostname: process.env.APPIUM_HOST?.trim() || '127.0.0.1',
    port: Number(process.env.APPIUM_PORT || '4723'),
    path: '/',
    logLevel: 'error',
    capabilities: {
      platformName: 'iOS',
      'appium:automationName': 'XCUITest',
      'appium:deviceName': 'iPad (5th generation)',
      'appium:platformVersion': config.deviceIosVersion,
      'appium:udid': udid,
      'appium:webDriverAgentUrl': wdaUrl,
      'appium:noReset': true,
      'appium:autoDismissAlerts': false,
      'appium:newCommandTimeout': 300,
    },
  });

  const runId = `live-ipad-publish-${Date.now()}`;
  const logPath = path.join(runDataRoot, 'run.log');
  const log = async (level: string, message: string): Promise<void> => {
    const line = `${new Date().toISOString()} [${level.toUpperCase()}] ${message}`;
    console.log(line);
    await writeFile(logPath, `${line}\n`, { encoding: 'utf8', flag: 'a' });
  };
  let steps = 0;
  let runError: unknown;
  try {
    await log('warn', `Starting isolated iPad run: @${profileId}, ${path.basename(mediaPath)}, Share=${shareAuthorized ? 'explicitly authorized for neutral isolated test media' : 'dry-run'}.`);
    const context = {
      driver,
      config,
      runId,
      screenshotsDirectory: path.join(runDataRoot, 'screenshots'),
      signal: new AbortController().signal,
      random: Math.random,
      videoVault: vault,
      mediaHistory,
      sessionStateStore,
      log,
      setStage: (stage: string) => { void log('info', `[STAGE] ${stage}`); },
      setCurrentAction: (action: string) => { void log('info', `[ACTION] ${action}`); },
      updateAction: (action: string) => { void log('info', `[ACTION] ${action}`); },
      validationEventState: { searchDone: false, commentsDone: false, likesCount: 0, repostsCount: 0, commentsCount: 0 },
    };
    await mkdir(context.screenshotsDirectory, { recursive: true });
    steps = await runDailyQaCycle(context);
  } catch (error) {
    runError = error;
    await log('error', error instanceof Error ? error.stack ?? error.message : String(error));
  } finally {
    try { await driver.deleteSession(); } catch {}
  }

  const state = sessionStateStore.get(profileId);
  const records = await vault.getVideos({ profileId, limit: 500 });
  const sourceSha256 = createHash('sha256').update(await readFile(mediaPath)).digest('hex');
  const matchingRecord = records.find(record => record.filePath === mediaPath || record.fileHashSha256 === sourceSha256);
  const unresolvedAfterRun = await vault.getUnresolvedPublicationAttempt(profileId);
  const verified = Boolean(
    state?.publishDoneToday
    && matchingRecord?.status === 'published'
    && matchingRecord.publishedToProfileId === profileId,
  );
  const result = {
    runId,
    profileId,
    udid,
    mediaFile: path.basename(mediaPath),
    sourceSha256,
    shareAuthorized,
    steps,
    publishDoneToday: state?.publishDoneToday ?? false,
    vaultStatus: matchingRecord?.status ?? null,
    publishedToProfileId: matchingRecord?.publishedToProfileId ?? null,
    unresolvedAttempt: unresolvedAfterRun ? { attemptId: unresolvedAfterRun.attemptId, state: unresolvedAfterRun.state } : null,
    verified,
    error: runError instanceof Error ? runError.message : runError ? String(runError) : null,
  };
  await writeFile(path.join(runDataRoot, 'result.json'), JSON.stringify(result, null, 2), 'utf8');
  console.log('LIVE_IPAD_RESULT', JSON.stringify(result));
  if (runError) process.exitCode = 1;
  if (shareAuthorized && !verified) process.exitCode = 1;
}

main().catch(error => {
  console.error('[LIVE IPAD RUNNER ERROR]', error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
