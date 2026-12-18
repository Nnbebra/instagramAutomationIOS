/**
 * LIVE CROSS-PROMO + VPN HUB VERIFICATION (2026-08-29):
 * Publisher @wexblood007 (pinned: New York) publishes nothing here — we
 * simulate a published reel and run the cross-promotion campaign:
 *  1. Promoter @wexblood67 (pinned: San Francisco): VPN must rotate to SF
 *     THROUGH THE HUB @wexbloodsoftware1, then switch to the promoter.
 *  2. Like + repost the publisher's top reel from the promoter.
 *  3. Publisher restore: VPN must rotate back to New York via the hub and
 *     the publisher account must become active again.
 *
 * Screenshots at every stage into test-results/crosspromo-verify-2026-08-29/.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { remote } from 'webdriverio';
import { SessionStateStore } from '../out-test/main/session-state.js';
import { MediaHistory } from '../out-test/main/media-history.js';
import { localDateKey } from '../out-test/main/daily-schedule.js';
import { runCrossPromotionForPublishedReel } from '../out-test/main/cross-promotion.js';
import { isInstagramProfileActive } from '../out-test/main/cyberghost-vpn.js';

const OUT = path.resolve('test-results', 'crosspromo-verify-2026-08-29');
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
      '-ios predicate string:type == "XCUIElementTypeButton" AND name BEGINSWITH "Профиль (INSTAGRAM), wexblood67"',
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
    validationSessionSeconds: 0,
    devicePasscode: '635026',
    nicheSearchWindowSize: 3,
    searchTriggerAfterNonPriority1: 10,
    enableCommentLiking: false,
    profileVpnServers: {
      wexblood007: 'Соединенные Штаты Америки - New York',
      wexblood67: 'Соединенные Штаты Америки - San Francisco',
    },
    vpnSwapProfileId: 'wexbloodsoftware1',
    enableAirplaneModeIpRotation: false,
  };

  const context = {
    driver,
    config,
    runId: `crosspromo_${Date.now()}`,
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
    await sessionStore.ensure('wexblood67', dateKey, { warmupTargetSeconds: 300, plannedPublishMinute: 1 });
    await sessionStore.ensure('wexbloodsoftware1', dateKey, { warmupTargetSeconds: 300, plannedPublishMinute: 1 });

    log('info', '=== CROSS-PROMO: publisher @wexblood007 (NY), promoter @wexblood67 (SF), hub @wexbloodsoftware1 ===');
    const campaign = await runCrossPromotionForPublishedReel(
      context,
      { publisherProfileId: 'wexblood007', publishedAt: new Date().toISOString() },
      ['wexblood007', 'wexblood67', 'wexbloodsoftware1'],
    );
    results.checks.campaign = campaign;

    // Final assertions: publisher must be active again under its own server.
    const publisherActive = await isInstagramProfileActive(context, 'wexblood007');
    results.checks.publisherRestoredActive = publisherActive;
    log('info', `=== RESULT: ${JSON.stringify(results.checks, null, 2)} ===`);
  } catch (error) {
    results.error = error instanceof Error ? error.message : String(error);
    log('error', `CROSS-PROMO VERIFY FAILED: ${results.error}`);
    try {
      const shot = await driver.saveScreenshot(path.join(OUT, 'crosspromo_failure.png'));
      await writeFile(path.join(OUT, 'crosspromo_failure.png'), Buffer.from(shot, 'base64'));
    } catch { /* best effort */ }
  } finally {
    await writeFile(path.join(OUT, 'crosspromo-summary.json'), JSON.stringify(results, null, 2), 'utf8');
    await writeFile(path.join(OUT, 'crosspromo-log.txt'), logLines.join('\n'), 'utf8');
    try { await driver.deleteSession(); } catch { /* gone */ }
    log('info', `Artifacts: ${OUT}`);
  }
}

await main();
