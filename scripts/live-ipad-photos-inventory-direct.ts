import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  assertPublishableInventory,
  requirePhotoLibraryScope,
  resolveMediaSeederPeerAddress,
  scanPhotoLibraryInventory,
  type PhotoLibraryInventoryScope,
} from '../src/main/device-media-inventory.js';
import { cacheRecoveredPhotoFingerprints, recoverPhotoResourceFingerprints } from '../src/main/photo-resource-recovery.js';
import { DirectWdaDriver } from './live-ipad-profile-inventory-direct.js';

async function main() {
  const udid = process.env.IPAD_UDID?.trim() || 'f4c8e7b9bf415c1347bdfe7c2a8cecd89acda53a';
  const baseUrl = process.env.IPAD_WDA_URL?.trim() || 'http://192.168.1.39:8100';
  const mediaSeederBundleId = process.env.MEDIA_SEEDER_BUNDLE_ID?.trim() || 'com.himaksim.MediaSeeder.AdaptiveTest';
  const recentCount = Number(process.env.IPAD_PHOTOS_RECENT_COUNT ?? 20);
  const expectedScope: PhotoLibraryInventoryScope = { kind: 'recent-videos', count: recentCount };

  const resultDir = path.resolve(
    process.env.IPAD_PHOTOS_RESULT_DIR ?? `test-results/photos-inventory-live-${Date.now()}`,
  );
  await mkdir(resultDir, { recursive: true });

  console.log(`Connecting to iPad WDA (${baseUrl}) for Photos inventory (recent-${recentCount})...`);
  const driver = await DirectWdaDriver.create(baseUrl, udid);

  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(new Error('Photos inventory exceeded its 45-minute budget.')),
    45 * 60_000,
  );
  let originalBundleId = '';

  try {
    const active = (await driver.executeScript('mobile: activeAppInfo', [])) as { bundleId?: string };
    originalBundleId = active?.bundleId ?? '';
    const peerAddress = await resolveMediaSeederPeerAddress(baseUrl);
    console.log(`Resolved peer address: ${peerAddress}`);

    const original = await scanPhotoLibraryInventory(
      driver as any,
      mediaSeederBundleId,
      controller.signal,
      progress => {
        if (progress.completed === progress.total || (progress.completed ?? 0) % 5 === 0) {
          console.log(JSON.stringify({ state: progress.state, completed: progress.completed, total: progress.total }));
        }
      },
      peerAddress,
      expectedScope,
    );
    console.log(`Initial scan complete: ${original.assets.length} assets found.`);
    assertPublishableInventory(original);
    requirePhotoLibraryScope(original, expectedScope);

    const recovered = await recoverPhotoResourceFingerprints(
      driver as any,
      mediaSeederBundleId,
      original,
      controller.signal,
      (completed, total, status) => {
        console.log(JSON.stringify({ recovery: 'scanning', completed, total, status: status ?? null }));
      },
      peerAddress,
    );

    const cacheResult = await cacheRecoveredPhotoFingerprints(
      driver as any,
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
      inventoryRunId: inventory.inventoryRunId,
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
      recoveredFingerprints: recovered.assets.filter(
        asset =>
          asset.fingerprintStatus === 'collected' &&
          original.assets.find(originalAsset => originalAsset.localIdentifier === asset.localIdentifier)
            ?.fingerprintStatus !== 'collected',
      ).length,
      cachedRecoveredFingerprints: cacheResult.updated,
      cachedEvidenceOnlyFingerprints: cacheResult.evidenceOnlyUpdated,
      unresolvedAssets: inventory.assets
        .filter(asset => asset.fingerprintStatus !== 'collected')
        .map(asset => ({
          localIdentifier: asset.localIdentifier,
          durationSeconds: asset.durationSeconds,
          fingerprintStatus: asset.fingerprintStatus,
          fingerprintError: asset.fingerprintError ?? null,
        })),
      publishableEnumerationGate: true,
      scannedAt: inventory.scannedAt,
    };

    const manifestPath = path.join(resultDir, 'photos-inventory-manifest.json');
    const summaryPath = path.join(resultDir, 'photos-inventory-summary.json');
    await writeFile(manifestPath, `${JSON.stringify(inventory, null, 2)}\n`, 'utf8');
    await writeFile(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
    console.log(JSON.stringify({ ...summary, manifestPath }, null, 2));
  } catch (error) {
    const summary = { device: udid, completed: false, error: error instanceof Error ? error.message : String(error) };
    await writeFile(
      path.join(resultDir, 'photos-inventory-summary.json'),
      `${JSON.stringify(summary, null, 2)}\n`,
      'utf8',
    );
    throw error;
  } finally {
    clearTimeout(timeout);
    if (originalBundleId)
      await driver.executeScript('mobile: activateApp', [{ bundleId: originalBundleId }]).catch(() => {});
    await driver.deleteSession().catch(() => {});
  }
}

main().catch(err => {
  console.error('Fatal error in photos inventory direct:', err);
  process.exit(1);
});
