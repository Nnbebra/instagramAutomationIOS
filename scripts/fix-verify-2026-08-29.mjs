/**
 * LIVE FIX VERIFICATION (2026-08-29):
 *  1. VPN swap via hub account to "San Francisco" (previously missing city
 *     that silently fell back to a random server).
 *  2. Hub verification: VPN rotation must be cancelled if the hub account is
 *     not confirmed active on screen.
 *  3. Publish flow with strict gallery matching (no blind coordinate taps)
 *     and the "Brutal." overlay with double-tap outline.
 *
 * Screenshots at every stage into test-results/fix-verify-2026-08-29/.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { remote } from 'webdriverio';
import { SessionStateStore } from '../out-test/main/session-state.js';
import { MediaHistory } from '../out-test/main/media-history.js';
import { localDateKey } from '../out-test/main/daily-schedule.js';
import { rotateVpnViaSwapAccount } from '../out-test/main/cyberghost-vpn.js';
import { runMediaPublishScenario } from '../out-test/main/scenarios/media-publish.js';

const OUT = path.resolve('test-results', 'fix-verify-2026-08-29');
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
    profileMode: 'rotate-all',
    activeProfileId: 'wexblood67',
    bundleId: 'com.burbn.instagram',
    cycles: 1,
    delayMinMs: 500,
    delayMaxMs: 1_000,
    clickProbability: 0,
    maxAllowlistClicks: 0,
    sequentialAccountMode: true,
    sessionTimeoutMinutes: 15,
    sessionJitterSeconds: 0,
    testKeywords: ['cs2', 'counterstrike', 's1mple', 'valve', 'navi'],
    seed: 42,
    allowedClickSelectors: [],
    profileSwitcherSelector: '~user-switch-title-button',
    profileSelectors: [
      '-ios predicate string:type == "XCUIElementTypeButton" AND name BEGINSWITH "Профиль (INSTAGRAM), wexblood67"',
    ],
    manageAppium: false,
    mediaPath: 'video-queue/IMG_2441.MOV',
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
    // FIX 1 target: wexblood67 pinned to San Francisco (previously missing).
    profileVpnServers: {
      wexblood67: 'Соединенные Штаты Америки - San Francisco',
    },
    // FIX 2: hub account for VPN rotation.
    vpnSwapProfileId: 'wexbloodsoftware1',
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
    // ---------- TEST 1+2: VPN swap via hub to San Francisco ----------
    log('info', '=== TEST 1/2: VPN swap via hub @wexbloodsoftware1 -> San Francisco for @wexblood67 ===');
    const dateKey = localDateKey();
    await sessionStore.ensure('wexblood67', dateKey, { warmupTargetSeconds: 300, plannedPublishMinute: 1 });
    await sessionStore.ensure('wexbloodsoftware1', dateKey, { warmupTargetSeconds: 300, plannedPublishMinute: 1 });

    const vpnOk = await rotateVpnViaSwapAccount(context, 'wexblood67');
    results.checks.vpnSwapToSanFrancisco = vpnOk;
    log('info', `TEST 1+2 RESULT: vpnSwapOk=${vpnOk} (expected true; hub must be verified active BEFORE rotation)`);

    // ---------- TEST 3: publish with strict gallery + Brutal overlay ----------
    // NOTE: publish mechanics were already verified live in the previous run
    // (see fix-verify-log.txt). This pass focuses on the VPN swap fix.
    if (process.env.RUN_PUBLISH === 'YES') {
      log('info', '=== TEST 3: publish IMG_2441.MOV (strict gallery match + Brutal. overlay + double outline) ===');
      await sessionStore.update('wexblood67', { publishDoneToday: false, warmupSecondsAccumulated: 0, lastPublishedAt: null });
      const steps = await runMediaPublishScenario({ ...context, profileId: 'wexblood67' });
      results.checks.publishSteps = steps;
      results.checks.publishCompleted = true;
      log('info', `TEST 3 RESULT: publish completed with ${steps} step(s)`);
    } else {
      log('info', 'TEST 3 skipped (set RUN_PUBLISH=YES to include the publish flow)');
    }
  } catch (error) {
    results.error = error instanceof Error ? error.message : String(error);
    log('error', `FIX VERIFY FAILED: ${results.error}`);
    try {
      const shot = await driver.saveScreenshot(path.join(OUT, 'fix_verify_failure.png'));
      await writeFile(path.join(OUT, 'fix_verify_failure.png'), Buffer.from(shot, 'base64'));
    } catch { /* best effort */ }
  } finally {
    await writeFile(path.join(OUT, 'fix-verify-summary.json'), JSON.stringify(results, null, 2), 'utf8');
    await writeFile(path.join(OUT, 'fix-verify-log.txt'), logLines.join('\n'), 'utf8');
    try { await driver.deleteSession(); } catch { /* gone */ }
    log('info', `Artifacts: ${OUT}`);
  }
}

await main();
