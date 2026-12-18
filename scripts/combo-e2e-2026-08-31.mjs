/**
 * COMBO LIVE TEST (2026-08-31): warmup + account swap with VPN hub + publish.
 *
 * Full runDailyQaCycle in test-publish-mechanics mode with TWO accounts:
 *  - @wexblood007 (pinned: New York)  — first in queue
 *  - @wexblood6767 (pinned: Atlanta)  — second: triggers the swap flow
 * Hub: @wexbloodsoftware1.
 *
 * Verifies end-to-end:
 *  1. Warmup 5 min per account (test mode).
 *  2. Account swap: hub verified active BEFORE VPN rotation; each account
 *     boots under its own pinned server.
 *  3. Publish: strict PC-file identity matching (duration from mvhd vs
 *     gallery label), duplicate guard, grid-count verification.
 *
 * Screenshots into test-results/combo-e2e-2026-08-31/.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { remote } from 'webdriverio';
import { runDailyQaCycle } from '../out-test/main/daily-qa-runner.js';
import { SessionStateStore } from '../out-test/main/session-state.js';
import { MediaHistory } from '../out-test/main/media-history.js';
import { localDateKey } from '../out-test/main/daily-schedule.js';

const OUT = path.resolve('test-results', 'combo-e2e-2026-08-31');
const startedAt = Date.now();
const HARD_BUDGET_MS = 25 * 60 * 1000; // 2 accounts x (5min warmup + publish) + swaps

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

  const abort = new AbortController();
  const hardTimer = setTimeout(() => {
    log('error', `HARD ${HARD_BUDGET_MS / 60000}min cap reached -> aborting`);
    abort.abort();
  }, HARD_BUDGET_MS);

  const config = {
    scenario: 'master-pipeline',
    operationMode: 'warmup-publish',
    profileMode: 'rotate-all',
    activeProfileId: 'wexblood007',
    bundleId: 'com.burbn.instagram',
    cycles: 1,
    delayMinMs: 500,
    delayMaxMs: 1_000,
    clickProbability: 0,
    maxAllowlistClicks: 0,
    sequentialAccountMode: true,
    sessionTimeoutMinutes: 25,
    sessionJitterSeconds: 0,
    testKeywords: ['cs2', 'counterstrike', 's1mple', 'valve', 'navi'],
    seed: 42,
    allowedClickSelectors: [],
    profileSwitcherSelector: '~user-switch-title-button',
    profileSelectors: [
      '-ios predicate string:type == "XCUIElementTypeButton" AND name BEGINSWITH "Профиль (INSTAGRAM), wexblood007"',
      '-ios predicate string:type == "XCUIElementTypeButton" AND name BEGINSWITH "Профиль (INSTAGRAM), wexblood6767"',
    ],
    manageAppium: false,
    mediaPath: 'video-queue/IMG_2688.MOV',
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
      wexblood6767: 'Соединенные Штаты Америки - Atlanta',
    },
    vpnSwapProfileId: 'wexbloodsoftware1',
    enableAirplaneModeIpRotation: false,
  };

  const context = {
    driver,
    config,
    runId: `combo_${Date.now()}`,
    screenshotsDirectory: OUT,
    signal: abort.signal,
    random: () => 0.42,
    sessionStateStore: sessionStore,
    mediaHistory,
    log,
    setStage: stage => log('info', `[stage] ${stage}`),
    setCurrentAction: (action, totalSeconds) => log('info', `[action] ${action}${totalSeconds ? ` (${totalSeconds}s)` : ''}`),
    onSessionState: state => log('info', `[state] ${state.profileId}: warmup ${state.warmupSecondsAccumulated}/${state.warmupTargetSeconds}s, publishDoneToday=${state.publishDoneToday}`),
  };

  const results = { checks: {} };
  try {
    const dateKey = localDateKey();
    for (const id of ['wexblood007', 'wexblood6767']) {
      await sessionStore.ensure(id, dateKey, { warmupTargetSeconds: 300, plannedPublishMinute: 1 });
      await sessionStore.update(id, { publishDoneToday: false, warmupSecondsAccumulated: 0, lastPublishedAt: null });
    }

    log('info', '=== COMBO: warmup 5min + hub swap + publish, accounts [@wexblood007, @wexblood6767] ===');
    const steps = await runDailyQaCycle(context);
    results.checks.cycleSteps = steps;
    results.checks.cycleCompleted = true;

    const s1 = sessionStore.get('wexblood007');
    const s2 = sessionStore.get('wexblood6767');
    results.checks.wexblood007 = {
      warmup: `${s1?.warmupSecondsAccumulated}/${s1?.warmupTargetSeconds}`,
      published: s1?.publishDoneToday === true,
      lastPublishedAt: s1?.lastPublishedAt ?? null,
    };
    results.checks.wexblood6767 = {
      warmup: `${s2?.warmupSecondsAccumulated}/${s2?.warmupTargetSeconds}`,
      published: s2?.publishDoneToday === true,
      lastPublishedAt: s2?.lastPublishedAt ?? null,
    };
    const ledger = mediaHistory.publishedPaths('wexblood007').concat(mediaHistory.publishedPaths('wexblood6767'));
    results.checks.ledgerEntries = ledger;
    log('info', `=== RESULT: ${JSON.stringify(results.checks, null, 2)} ===`);
  } catch (error) {
    results.error = error instanceof Error ? error.message : String(error);
    log('error', `COMBO FAILED: ${results.error}`);
    try {
      const shot = await driver.saveScreenshot(path.join(OUT, 'combo_failure.png'));
      await writeFile(path.join(OUT, 'combo_failure.png'), Buffer.from(shot, 'base64'));
    } catch { /* best effort */ }
  } finally {
    clearTimeout(hardTimer);
    results.durationMin = ((Date.now() - startedAt) / 60_000).toFixed(1);
    await writeFile(path.join(OUT, 'combo-summary.json'), JSON.stringify(results, null, 2), 'utf8');
    await writeFile(path.join(OUT, 'combo-log.txt'), logLines.join('\n'), 'utf8');
    try { await driver.deleteSession(); } catch { /* gone */ }
    log('info', `Artifacts: ${OUT} (duration ${results.durationMin} min)`);
  }
}

await main();
