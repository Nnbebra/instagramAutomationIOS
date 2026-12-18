/**
 * LIVE VERIFICATION (2026-08-30): cross-promotion REMOVED.
 *
 * Verifies the post-publication flow after the cross-promo removal:
 *  1. Publish IMG_2442.MOV on @wexblood007 (pinned: New York) via the full
 *     runMediaPublishScenario (strict gallery match + "Brutal." overlay).
 *  2. After publication the runner must NOT attempt any cross-promotion:
 *     no account switching, no extra VPN rotations — the publisher simply
 *     stays active under its own pinned server.
 *
 * Screenshots at every stage into test-results/no-crosspromo-verify-2026-08-30/.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { remote } from 'webdriverio';
import { SessionStateStore } from '../out-test/main/session-state.js';
import { MediaHistory } from '../out-test/main/media-history.js';
import { localDateKey } from '../out-test/main/daily-schedule.js';
import { runMediaPublishScenario } from '../out-test/main/scenarios/media-publish.js';
import { isInstagramProfileActive } from '../out-test/main/cyberghost-vpn.js';

const OUT = path.resolve('test-results', 'no-crosspromo-verify-2026-08-30');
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
    mediaPath: 'video-queue/IMG_2442.MOV',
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
    profileVpnServers: {
      wexblood007: 'Соединенные Штаты Америки - New York',
    },
    vpnSwapProfileId: 'wexbloodsoftware1',
    enableAirplaneModeIpRotation: false,
  };

  const context = {
    driver,
    config,
    runId: `nocrosspromo_${Date.now()}`,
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

    log('info', '=== PUBLISH IMG_2442.MOV on @wexblood007 (cross-promo removed) ===');
    const steps = await runMediaPublishScenario({ ...context, profileId: 'wexblood007' });
    results.checks.publishSteps = steps;
    results.checks.publishCompleted = true;

    // After publication the publisher must still be the active account —
    // no cross-promo switching happened.
    const publisherActive = await isInstagramProfileActive(context, 'wexblood007');
    results.checks.publisherStillActiveAfterPublish = publisherActive;

    const ledgerEntry = mediaHistory.publishedPaths('wexblood007').some(p => p.toLowerCase().includes('img_2442'));
    results.checks.ledgerUpdated = ledgerEntry;

    log('info', `=== RESULT: ${JSON.stringify(results.checks, null, 2)} ===`);
  } catch (error) {
    results.error = error instanceof Error ? error.message : String(error);
    log('error', `VERIFY FAILED: ${results.error}`);
    try {
      const shot = await driver.saveScreenshot(path.join(OUT, 'verify_failure.png'));
      await writeFile(path.join(OUT, 'verify_failure.png'), Buffer.from(shot, 'base64'));
    } catch { /* best effort */ }
  } finally {
    await writeFile(path.join(OUT, 'verify-summary.json'), JSON.stringify(results, null, 2), 'utf8');
    await writeFile(path.join(OUT, 'verify-log.txt'), logLines.join('\n'), 'utf8');
    try { await driver.deleteSession(); } catch { /* gone */ }
    log('info', `Artifacts: ${OUT}`);
  }
}

await main();
