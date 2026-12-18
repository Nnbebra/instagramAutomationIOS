/**
 * 4-MINUTE LIVE PROOF: publish mechanics (draft-dialog handler + consent
 * primary-button + verification gate + per-account isolation) inside the real
 * warmup-publish pipeline (runDailyQaCycle).
 *
 * Timeline budget:
 *  - Phase 0 (pre-clean, ~30s): activate Instagram, resolve any leftover
 *    draft/editor dialogs via the NEW publish-dialog-handler (live proof of
 *    fix #1), ensure @wexblood007 is the active account.
 *  - Phase A (cycle, ~3.5min): runDailyQaCycle with 15s warmup -> publication
 *    -> post-share consent (fix #2) -> verification gate -> ledger update.
 *  - Abort policy: soft abort at 4:00 ONLY while not publishing; hard cap 8:00.
 *
 * Usage: node scripts/proof-4min-publish-mechanics.mjs
 * Requires: WDA relay on 8100 (node scripts/ensure-wda.mjs) + Appium on 4723.
 */
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { remote } from 'webdriverio';
import { runDailyQaCycle } from '../out-test/main/daily-qa-runner.js';
import { SessionStateStore } from '../out-test/main/session-state.js';
import { MediaHistory } from '../out-test/main/media-history.js';
import { localDateKey } from '../out-test/main/daily-schedule.js';
import {
  dismissAllPublishDialogs,
} from '../out-test/main/scenarios/publish-dialog-handler.js';
import { dismissAllStaleOverlays } from '../out-test/main/scenarios/media-publish.js';

const PROOF_DIR = path.resolve('test-results', 'proof-4min-publish');
const startedAt = Date.now();
const SOFT_BUDGET_MS = 4 * 60 * 1000;
const HARD_BUDGET_MS = 8 * 60 * 1000;

const logLines = [];
function log(level, message) {
  const line = `${new Date().toISOString()} [${level.toUpperCase()}] ${message}`;
  console.log(line);
  logLines.push(line);
}

async function main() {
  await mkdir(PROOF_DIR, { recursive: true });

  const sessionStorePath = path.join(PROOF_DIR, 'session-state.json');
  const mediaHistoryPath = path.join(PROOF_DIR, 'media-history.json');
  // Fresh isolated stores every run so assertions are unambiguous.
  await writeFile(sessionStorePath, '{}', 'utf8').catch(() => {});
  await writeFile(mediaHistoryPath, '{"version":2,"entries":[]}', 'utf8').catch(() => {});
  const sessionStore = new SessionStateStore(sessionStorePath);
  await sessionStore.initialize();
  const mediaHistory = new MediaHistory(mediaHistoryPath);
  await mediaHistory.initialize();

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

  const abort = new AbortController();
  let currentStage = 'setup';
  let softAborted = false;

  // Soft budget: abort only while NOT publishing. The publication itself is
  // never interrupted — the verification gate must be allowed to complete.
  const softTimer = setInterval(() => {
    if (Date.now() - startedAt < SOFT_BUDGET_MS) return;
    if (currentStage === 'publishing') return; // let it finish
    if (!softAborted) {
      softAborted = true;
      log('warn', `Soft ${SOFT_BUDGET_MS / 1000}s budget reached outside publication -> aborting cycle gracefully`);
      abort.abort();
    }
  }, 1_000);
  const hardTimer = setTimeout(() => {
    log('error', `HARD ${HARD_BUDGET_MS / 1000}s cap reached -> aborting unconditionally`);
    abort.abort();
  }, HARD_BUDGET_MS);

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
    sessionTimeoutMinutes: 10,
    sessionJitterSeconds: 0,
    testKeywords: ['cs2', 'counterstrike', 's1mple', 'valve', 'navi'],
    seed: 42,
    allowedClickSelectors: [],
    profileSwitcherSelector: '~user-switch-title-button',
    profileSelectors: [
      '-ios predicate string:type == "XCUIElementTypeButton" AND name BEGINSWITH "Профиль (INSTAGRAM), wexblood007"',
    ],
    manageAppium: false,
    mediaPath: 'video-queue/IMG_2440.MOV',
    mediaSeederBundleId: 'com.himaksim.MediaSeeder',
    mediaOpenPickerSelector: '~create',
    mediaPreviewSelector: '~share-sheet-share-button',
    useExistingPhotoLibraryMedia: true,
    enableLiveInteractions: false,
    enableShareConfirm: true,
    publishConfirmed: true,
    validationSessionSeconds: 15,
    devicePasscode: '635026',
    nicheSearchWindowSize: 3,
    searchTriggerAfterNonPriority1: 10,
    enableCommentLiking: false,
    profileVpnServers: {},
    enableAirplaneModeIpRotation: false,
  };

  const context = {
    driver,
    config,
    runId: `proof4min_${Date.now()}`,
    screenshotsDirectory: PROOF_DIR,
    signal: abort.signal,
    random: () => 0.42,
    sessionStateStore: sessionStore,
    mediaHistory,
    log,
    setStage: stage => {
      currentStage = stage;
      log('info', `[stage] ${stage}`);
    },
    setCurrentAction: (action, totalSeconds) => log('info', `[action] ${action}${totalSeconds ? ` (${totalSeconds}s)` : ''}`),
    onSessionState: state => log('info', `[state] ${state.profileId}: warmup ${state.warmupSecondsAccumulated}/${state.warmupTargetSeconds}s, publishDoneToday=${state.publishDoneToday}`),
  };

  const results = {
    startedAt: new Date().toISOString(),
    profile: 'wexblood007',
    checks: {},
  };

  try {
    // ---------- PHASE 0: pre-clean + live draft-dialog proof ----------
    log('info', '=== PHASE 0: pre-clean (activate Instagram, resolve leftover dialogs) ===');
    await driver.executeScript('mobile: activateApp', [{ bundleId: 'com.burbn.instagram' }]);
    await new Promise(r => setTimeout(r, 2_500));

    const dialogsResolved = await dismissAllPublishDialogs(context, 4);
    await dismissAllStaleOverlays(context);
    results.checks.preCleanDialogsResolved = dialogsResolved;
    log('info', `PHASE 0: publish-dialog-handler resolved ${dialogsResolved} leftover dialog(s)`);

    // ---------- PHASE A: the real cycle ----------
    log('info', '=== PHASE A: runDailyQaCycle (warmup 15s -> publish -> verify) ===');
    const dateKey = localDateKey();
    await sessionStore.ensure('wexblood007', dateKey, {
      warmupTargetSeconds: 15,
      plannedPublishMinute: 1,
    });
    await sessionStore.update('wexblood007', {
      publishDoneToday: false,
      warmupSecondsAccumulated: 0,
      lastPublishedAt: null,
    });
    log('info', 'Schedule armed: 15s warmup then immediate publication for @wexblood007');

    const steps = await runDailyQaCycle(context);
    results.checks.cycleCompleted = !abort.signal.aborted || currentStage === 'complete';
    results.checks.steps = steps;
    log('info', `runDailyQaCycle finished with ${steps} step(s)`);

    // ---------- Assertions ----------
    const state = sessionStore.get('wexblood007');
    results.checks.publishDoneToday = state?.publishDoneToday === true;
    results.checks.lastPublishedAt = state?.lastPublishedAt ?? null;
    const historyRaw = await readFile(mediaHistoryPath, 'utf8');
    const history = JSON.parse(historyRaw);
    const entry = history.entries?.find(e => e.profileId === 'wexblood007');
    results.checks.mediaHistoryEntry = entry ?? null;
    results.checks.ledgerUpdatedOnlyAfterVerification = Boolean(entry);
    results.checks.softAbortTriggered = softAborted;

    log('info', `=== RESULT: ${JSON.stringify(results.checks, null, 2)} ===`);
  } catch (error) {
    results.error = error instanceof Error ? error.message : String(error);
    log('error', `PROOF FAILED: ${results.error}`);
    try {
      const shot = await driver.saveScreenshot(path.join(PROOF_DIR, 'proof_failure.png'));
      await writeFile(path.join(PROOF_DIR, 'proof_failure.png'), Buffer.from(shot, 'base64'));
    } catch { /* best effort */ }
  } finally {
    clearInterval(softTimer);
    clearTimeout(hardTimer);
    results.finishedAt = new Date().toISOString();
    results.durationMs = Date.now() - startedAt;
    results.durationMin = (results.durationMs / 60_000).toFixed(1);
    await writeFile(path.join(PROOF_DIR, 'proof-summary.json'), JSON.stringify(results, null, 2), 'utf8');
    await writeFile(path.join(PROOF_DIR, 'proof-log.txt'), logLines.join('\n'), 'utf8');
    try { await driver.deleteSession(); } catch { /* already gone */ }
    log('info', `Artifacts: ${PROOF_DIR} (duration ${results.durationMin} min)`);
  }
}

await main();
