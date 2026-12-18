import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { remote } from 'webdriverio';
import {
  assertPublishableInventory,
  requirePhotoLibraryScope,
  resolveMediaSeederPeerAddress,
  scanPhotoLibraryInventory,
} from '../src/main/device-media-inventory.js';
import { cacheRecoveredPhotoFingerprints, recoverPhotoResourceFingerprints } from '../src/main/photo-resource-recovery.js';

const udid = process.env.IPAD_UDID?.trim();
if (!udid) throw new Error('Set IPAD_UDID to bind the Photos inventory check to the intended iPad.');

const mediaSeederBundleId = process.env.MEDIA_SEEDER_BUNDLE_ID?.trim() || 'com.himaksim.MediaSeeder.AdaptiveTest';
const appiumHost = process.env.APPIUM_HOST?.trim() || '127.0.0.1';
const appiumPort = Number(process.env.APPIUM_PORT ?? 4723);
const appiumPath = process.env.APPIUM_PATH?.trim() || '/';
const recentCount = process.env.IPAD_PHOTOS_RECENT_COUNT?.trim();
if (recentCount && !/^(?:1[5-9]|20)$/u.test(recentCount)) throw new Error('IPAD_PHOTOS_RECENT_COUNT must be 15–20.');
const expectedScope = recentCount ? { kind: 'recent-videos' as const, count: Number(recentCount) } : undefined;
const wdaUrl = process.env.APPIUM_WDA_URL?.trim() || 'http://127.0.0.1:8101';
const peerDiscoveryUrl = process.env.IPAD_WDA_URL?.trim() || wdaUrl;
const resultDir = path.resolve(process.env.IPAD_PHOTOS_RESULT_DIR ?? path.join('test-results', 'codex-ipad-live-current'));
await mkdir(resultDir, { recursive: true });

const driver = await remote({
  hostname: appiumHost,
  port: appiumPort,
  path: appiumPath,
  logLevel: 'error',
  capabilities: {
    platformName: 'iOS',
    'appium:automationName': 'XCUITest',
    'appium:deviceName': 'iPad',
    'appium:udid': udid,
    'appium:webDriverAgentUrl': wdaUrl,
    'appium:useNewWDA': false,
    'appium:noReset': true,
    'appium:autoLaunch': false,
    'appium:newCommandTimeout': 2_700,
  },
});

const controller = new AbortController();
const timeout = setTimeout(() => controller.abort(new Error('Photos inventory exceeded its 45-minute budget.')), 45 * 60_000);
let originalBundleId = '';

try {
  const active = await driver.executeScript('mobile: activeAppInfo', []) as { bundleId?: string };
  originalBundleId = active?.bundleId ?? '';
  const peerAddress = await resolveMediaSeederPeerAddress(peerDiscoveryUrl);
  const original = await scanPhotoLibraryInventory(
    driver,
    mediaSeederBundleId,
    controller.signal,
    progress => {
      if (progress.completed === progress.total || progress.completed % 10 === 0) {
        console.log(JSON.stringify({ state: progress.state, completed: progress.completed, total: progress.total }));
      }
    },
    peerAddress,
    expectedScope,
  );
  assertPublishableInventory(original);
  requirePhotoLibraryScope(original, expectedScope);
  const recovered = await recoverPhotoResourceFingerprints(
    driver,
    mediaSeederBundleId,
    original,
    controller.signal,
    (completed, total, status) => {
      console.log(JSON.stringify({ recovery: 'scanning', completed, total, status: status ?? null }));
    },
    peerAddress,
  );
  const cacheResult = await cacheRecoveredPhotoFingerprints(
    driver,
    mediaSeederBundleId,
    original,
    recovered,
    controller.signal,
    peerAddress,
  );
  const inventory = cacheResult.inventory;
  assertPublishableInventory(inventory);
  requirePhotoLibraryScope(inventory, expectedScope);

  const summary = {
    device: udid,
    source: inventory.source,
    scope: inventory.scope,
    sourceTotalCount: inventory.sourceTotalCount ?? null,
    recentBoundaryEvidence: inventory.recentBoundaryEvidence ?? null,
    coverage: inventory.coverage,
    authorization: inventory.authorization,
    observedCount: inventory.observedCount,
    expectedCount: inventory.expectedCount,
    libraryStable: inventory.libraryStable,
    enumerationEvidence: inventory.enumerationEvidence ?? null,
    fingerprintsComplete: inventory.fingerprintsComplete,
    collectedFingerprints: inventory.assets.filter(asset => asset.fingerprintStatus === 'collected').length,
    failedFingerprints: inventory.assets.filter(asset => asset.fingerprintStatus === 'failed').length,
    notCollectedFingerprints: inventory.assets.filter(asset => asset.fingerprintStatus === 'not-collected').length,
    recoveredFingerprints: recovered.assets.filter(asset => asset.fingerprintStatus === 'collected'
      && original.assets.find(originalAsset => originalAsset.localIdentifier === asset.localIdentifier)?.fingerprintStatus !== 'collected').length,
    cachedRecoveredFingerprints: cacheResult.updated,
    cachedEvidenceOnlyFingerprints: cacheResult.evidenceOnlyUpdated,
    unresolvedAssets: inventory.assets.filter(asset => asset.fingerprintStatus !== 'collected').map(asset => ({
      localIdentifier: asset.localIdentifier,
      durationSeconds: asset.durationSeconds,
      fingerprintStatus: asset.fingerprintStatus,
      fingerprintError: asset.fingerprintError ?? null,
      resourceFingerprint: asset.fingerprintEvidence ? {
        sha256: asset.fingerprintEvidence.sha256,
        resourceType: asset.fingerprintEvidence.resourceType,
        durationSeconds: asset.fingerprintEvidence.durationSeconds ?? null,
        frameCount: asset.fingerprintEvidence.frameFingerprints?.length ?? 0,
        informativeFrameCount: asset.fingerprintEvidence.frameFingerprints?.filter(frame => frame.informative).length ?? 0,
        distinctInformativeFrameCount: new Set(asset.fingerprintEvidence.frameFingerprints
          ?.filter(frame => frame.informative)
          .map(frame => [frame.hash, frame.pHash ?? '', frame.squarePHash ?? ''].join(':')) ?? []).size,
        sampleTimes: asset.fingerprintEvidence.frameFingerprints?.map(frame => Number(frame.atSeconds.toFixed(3))) ?? [],
        verdict: asset.fingerprintEvidence.verdict ?? null,
      } : null,
    })),
    publishableEnumerationGate: true,
    scannedAt: inventory.scannedAt,
  };
  await writeFile(path.join(resultDir, 'photos-inventory-manifest.json'), `${JSON.stringify(inventory, null, 2)}\n`, 'utf8');
  await writeFile(path.join(resultDir, 'photos-inventory-summary.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify(summary));
} catch (error) {
  const summary = { device: udid, completed: false, error: error instanceof Error ? error.message : String(error) };
  await writeFile(path.join(resultDir, 'photos-inventory-summary.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  throw error;
} finally {
  clearTimeout(timeout);
  if (originalBundleId) await driver.executeScript('mobile: activateApp', [{ bundleId: originalBundleId }]).catch(() => {});
  await driver.deleteSession().catch(() => {});
}
