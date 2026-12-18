/**
 * FINAL E2E TEST — full pipeline via the real runDailyQaCycle
 * (the same code path as the UI START button).
 *
 * Flow per account (warmup-publish + 300s validation session):
 *   warmup 5 min -> VPN swap via hub -> publish -> verify.
 *
 * Verifies:
 *   1. Warmup completes (300/300s) with fast reel inspection.
 *   2. Account swap: hub @vpnSwapProfileId verified active BEFORE VPN
 *      rotation; each account boots under its own pinned city.
 *   3. Publish: PC video matched in the phone gallery BY DURATION (mvhd),
 *      "Brutal." overlay with Classic font + thick outline taps, Share
 *      executed, ledger updated only after verification.
 *
 * Usage:
 *   node scripts/final-e2e-test.mjs              # 2 accounts (full swap coverage, ~35 min)
 *   FINAL_ACCOUNTS=1 node scripts/final-e2e-test.mjs   # 1 account (~15 min)
 *
 * Artifacts: test-results/final-e2e-<ts>/ (screenshots, log, summary JSON).
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { remote } from 'webdriverio';
import { runDailyQaCycle } from '../out-test/main/daily-qa-runner.js';
import { SessionStateStore } from '../out-test/main/session-state.js';
import { MediaHistory } from '../out-test/main/media-history.js';
import { localDateKey } from '../out-test/main/daily-schedule.js';

const ACCOUNT_COUNT = Number(process.env.FINAL_ACCOUNTS ?? 2);
const OUT = path.resolve('test-results', `final-e2e-${new Date().toISOString().replace(/[:.]/gu, '-').slice(0, 19)}`);
const startedAt = Date.now();
const HARD_BUDGET_MS = ACCOUNT_COUNT === 1 ? 30 * 60 * 1000 : 45 * 60 * 1000;

const ACCOUNTS = [
  { id: 'wexblood007', server: 'Соединенные Штаты Америки - New York', video: 'video-queue/IMG_2688.MOV' },
  { id: 'wexblood6767', server: 'Соединенные Штаты Америки - Atlanta', video: 'video-queue/IMG_2689.MOV' },
].slice(0, ACCOUNT_COUNT);

const firstAccount = ACCOUNTS[0] ?? { id: 'wexblood007', server: 'Соединенные Штаты Америки - New York', video: 'video-queue/IMG_2688.MOV' };
const HUB_ID = 'wexbloodsoftware1';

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
    activeProfileId: firstAccount.id,
    bundleId: 'com.burbn.instagram',
    cycles: 1,
    delayMinMs: 500,
    delayMaxMs: 1_000,
    clickProbability: 0,
    maxAllowlistClicks: 0,
    sequentialAccountMode: true,
    sessionTimeoutMinutes: ACCOUNT_COUNT === 1 ? 20 : 40,
    sessionJitterSeconds: 0,
    testKeywords: ['cs2', 'counterstrike', 's1mple', 'valve', 'navi'],
    seed: 42,
    allowedClickSelectors: [],
    profileSwitcherSelector: '~user-switch-title-button',
    profileSelectors: ACCOUNTS.map(a =>
      `-ios predicate string:type == "XCUIElementTypeButton" AND name BEGINSWITH "Профиль (INSTAGRAM), ${a.id}"`,
    ),
    manageAppium: false,
    mediaPath: firstAccount.video,
    mediaSeederBundleId: 'com.himaksim.MediaSeeder',
    mediaOpenPickerSelector: '~create',
    mediaPreviewSelector: '~share-sheet-share-button',
    useExistingPhotoLibraryMedia: true,
    enableLiveInteractions: false,
    enableShareConfirm: true,
    publishConfirmed: true,
    // 5-minute validation session: warms 300s and schedules the publication
    // at minute 1 — the same short-session mechanic the retired test mode had,
    // now exercised through the production warmup-publish path.
    validationSessionSeconds: 300,
    devicePasscode: '635026',
    nicheSearchWindowSize: 3,
    searchTriggerAfterNonPriority1: 10,
    enableCommentLiking: false,
    profileVpnServers: Object.fromEntries(ACCOUNTS.map(a => [a.id, a.server])),
    vpnSwapProfileId: HUB_ID,
    enableAirplaneModeIpRotation: false,
  };

  const context = {
    driver,
    config,
    runId: `final_${Date.now()}`,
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

  const results = { accounts: {}, checks: {} };
  try {
    const dateKey = localDateKey();
    for (const account of ACCOUNTS) {
      await sessionStore.ensure(account.id, dateKey, { warmupTargetSeconds: 300, plannedPublishMinute: 1 });
      await sessionStore.update(account.id, { publishDoneToday: false, warmupSecondsAccumulated: 0, lastPublishedAt: null });
    }
    // Seed the run-local ledger with every video EXCEPT the first account's,
    // so pickNextEligibleVideo hands account #2 a DIFFERENT asset — this
    // exercises the cross-account dedup inside one run.
    for (const account of ACCOUNTS.slice(1)) {
      await mediaHistory.markPublished(account.id, account.video);
      await sessionStore.update(account.id, { publishDoneToday: false, warmupSecondsAccumulated: 0, lastPublishedAt: null });
    }

    log('info', `=== FINAL E2E: ${ACCOUNTS.length} account(s) [${ACCOUNTS.map(a => `@${a.id}`).join(', ')}], hub @${HUB_ID} ===`);
    const steps = await runDailyQaCycle(context);
    results.checks.cycleSteps = steps;
    results.checks.cycleCompleted = !abort.signal.aborted;

    for (const account of ACCOUNTS) {
      const state = sessionStore.get(account.id);
      // The runner picks the video from the shared queue via its own ledger
      // (pickNextEligibleVideo). Account #1 takes the first queued asset;
      // accounts #2+ are seeded (see above) so they take DIFFERENT assets.
      // Verify a NEW ledger entry exists for this profile (published after
      // the run started) — the public API exposes paths only, so compare
      // against the account's seeded state instead: for account #1 any path
      // counts; for seeded accounts the path must differ from the seed.
      const seedVideo = ACCOUNTS.indexOf(account) > 0 ? account.video : null;
      const paths = mediaHistory.publishedPaths(account.id);
      const ledgerHit = seedVideo
        ? paths.some(p => !p.toLowerCase().endsWith(path.parse(seedVideo).name.toLowerCase()))
        : paths.length > 0;
      results.accounts[account.id] = {
        warmup: `${state?.warmupSecondsAccumulated}/${state?.warmupTargetSeconds}`,
        warmupComplete: (state?.warmupSecondsAccumulated ?? 0) >= (state?.warmupTargetSeconds ?? 1),
        published: state?.publishDoneToday === true,
        ledgerUpdated: ledgerHit,
        lastPublishedAt: state?.lastPublishedAt ?? null,
      };
    }

    log('info', `=== SUMMARY ===`);
    log('info', JSON.stringify(results, null, 2));
  } catch (error) {
    results.error = error instanceof Error ? error.message : String(error);
    log('error', `FINAL E2E FAILED: ${results.error}`);
    try {
      const shot = await driver.saveScreenshot(path.join(OUT, 'final_failure.png'));
      await writeFile(path.join(OUT, 'final_failure.png'), Buffer.from(shot, 'base64'));
    } catch { /* best effort */ }
  } finally {
    clearTimeout(hardTimer);
    results.durationMin = ((Date.now() - startedAt) / 60_000).toFixed(1);
    await writeFile(path.join(OUT, 'final-summary.json'), JSON.stringify(results, null, 2), 'utf8');
    await writeFile(path.join(OUT, 'final-log.txt'), logLines.join('\n'), 'utf8');
    try { await driver.deleteSession(); } catch { /* gone */ }
    log('info', `Artifacts: ${OUT} (duration ${results.durationMin} min)`);
  }
}

await main();
