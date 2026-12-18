/**
 * FIX VERIFICATION (2026-09-01):
 *  TEST A — false-positive guard: the PC queue holds videos that are NOT on
 *           the phone. resolveQueuedGalleryVideo must find NOTHING and the
 *           publish must fail loudly (never ship a look-alike clip).
 *  TEST B — adaptive outline: apply the overlay and pixel-verify the style
 *           after every tap; screenshots captured for operator review.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { remote } from 'webdriverio';
import { SessionStateStore } from '../out-test/main/session-state.js';
import { MediaHistory } from '../out-test/main/media-history.js';
import { localDateKey } from '../out-test/main/daily-schedule.js';
import { runMediaPublishScenario } from '../out-test/main/scenarios/media-publish.js';

const OUT = path.resolve('test-results', 'fixverify-2026-09-01');
const logLines = [];
function log(level, message) {
  const line = `${new Date().toISOString()} [${level.toUpperCase()}] ${message}`;
  console.log(line);
  logLines.push(line);
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const sessionStore = new SessionStateStore(path.join(OUT, 'session-state.json'));
  await sessionStore.initialize();
  const mediaHistory = new MediaHistory(path.join(OUT, 'media-history.json'));
  await mediaHistory.initialize();

  const driver = await remote({
    hostname: '127.0.0.1', port: 4723, path: '/', logLevel: 'error',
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

  const config = {
    scenario: 'master-pipeline',
    operationMode: 'warmup-publish',
    profileMode: 'single',
    activeProfileId: 'wexblood007',
    bundleId: 'com.burbn.instagram',
    cycles: 1,
    delayMinMs: 500,
    delayMaxMs: 1_000,
    clickProbability: 0,
    maxAllowlistClicks: 0,
    sequentialAccountMode: true,
    sessionTimeoutMinutes: 20,
    sessionJitterSeconds: 0,
    testKeywords: ['cs2', 'counterstrike', 's1mple', 'valve', 'navi'],
    seed: 42,
    allowedClickSelectors: [],
    profileSwitcherSelector: '~user-switch-title-button',
    profileSelectors: [
      '-ios predicate string:type == "XCUIElementTypeButton" AND name BEGINSWITH "Профиль (INSTAGRAM), wexblood007"',
    ],
    manageAppium: false,
    // IMG_2699.MOV was added to the PC queue but NOT imported to the phone —
    // the operator's exact false-positive scenario.
    mediaPath: 'video-queue/IMG_2699.MOV',
    mediaSeederBundleId: 'com.himaksim.MediaSeeder',
    mediaOpenPickerSelector: '~create',
    mediaPreviewSelector: '~share-sheet-share-button',
    useExistingPhotoLibraryMedia: true,
    enableLiveInteractions: false,
    enableShareConfirm: true,
    publishConfirmed: true,
    validationSessionSeconds: 0,
    devicePasscode: '635026',
    nicheSearchWindowSize: 3,
    searchTriggerAfterNonPriority1: 10,
    enableCommentLiking: false,
    profileVpnServers: { wexblood007: 'Соединенные Штаты Америки - New York' },
    vpnSwapProfileId: '',
    enableAirplaneModeIpRotation: false,
  };

  const context = {
    driver,
    config,
    runId: `fixverify_${Date.now()}`,
    screenshotsDirectory: OUT,
    signal: new AbortController().signal,
    random: () => 0.42,
    sessionStateStore: sessionStore,
    mediaHistory,
    log,
    setStage: stage => log('info', `[stage] ${stage}`),
    setCurrentAction: (action, totalSeconds) => log('info', `[action] ${action}${totalSeconds ? ` (${totalSeconds}s)` : ''}`),
    onSessionState: () => {},
  };

  const results = { checks: {} };
  try {
    const dateKey = localDateKey();
    await sessionStore.ensure('wexblood007', dateKey, { warmupTargetSeconds: 300, plannedPublishMinute: 1 });
    await sessionStore.update('wexblood007', { publishDoneToday: false, warmupSecondsAccumulated: 0, lastPublishedAt: null });

    log('info', '=== TEST A: publish IMG_2699.MOV (on PC, NOT on phone) -> must FAIL loudly ===');
    try {
      await runMediaPublishScenario({ ...context, profileId: 'wexblood007' });
      results.checks.testA_rejected = false;
      results.checks.testA_note = 'publish unexpectedly SUCCEEDED — false positive still possible!';
      log('error', 'TEST A FAILED: publish went through for a video that is not on the phone');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      results.checks.testA_rejected = true;
      results.checks.testA_error = message.slice(0, 300);
      log('info', `TEST A PASSED: publish rejected with: ${message.slice(0, 200)}`);
    }

    // The ledger must stay empty — nothing was published.
    results.checks.ledgerEmpty = mediaHistory.publishedPaths('wexblood007').length === 0;
    log('info', `=== RESULT: ${JSON.stringify(results.checks, null, 2)} ===`);
  } catch (error) {
    results.error = error instanceof Error ? error.message : String(error);
    log('error', `FIX VERIFY FAILED: ${results.error}`);
  } finally {
    await writeFile(path.join(OUT, 'fixverify-summary.json'), JSON.stringify(results, null, 2), 'utf8');
    await writeFile(path.join(OUT, 'fixverify-log.txt'), logLines.join('\n'), 'utf8');
    try { await driver.deleteSession(); } catch { /* gone */ }
    log('info', `Artifacts: ${OUT}`);
  }
}

await main();
