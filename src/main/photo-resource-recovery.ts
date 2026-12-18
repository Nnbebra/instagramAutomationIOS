import { mediaSeederRead, mediaSeederWrite, mediaSeederRemove } from './local-mediaseeder-usb.js';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createMediaSeederCacheLease, createMediaSeederExportLease } from './mediaseeder-inventory-upload.js';
import type { Driver } from './scenarios/context.js';
import { throwIfAborted } from './scenarios/context.js';
import { extractVideoVisualFingerprint } from './video-visual-fingerprint.js';
import { hasIndependentPhotoFrames, validateManifest, validateMediaSeederExportResult, type PhotoLibraryAssetManifestEntry, type PhotoLibraryInventoryManifest } from './device-media-inventory.js';

/** Recover exact Photos resources and preserve their request/revision provenance. */
export async function recoverPhotoResourceFingerprints(
  driver: Driver, bundleId: string, inventory: PhotoLibraryInventoryManifest, signal: AbortSignal,
  onProgress?: (completed: number, total: number, exportStatus?: string) => void,
  peerAddress?: string,
): Promise<PhotoLibraryInventoryManifest> {
  if (inventory.enumerationEvidence !== 'stable-revisions-v1' || inventory.cancelled) return inventory;
  const button = await driver.$('~export.requested');
  if (!await button.isExisting().catch(() => false)) return inventory;
  const assets: PhotoLibraryAssetManifestEntry[] = [];
  const total = inventory.assets.filter(asset => asset.fingerprintStatus !== 'collected').length;
  let completed = 0;
  if (total) onProgress?.(completed, total);
  for (const asset of inventory.assets) {
    throwIfAborted(signal);
    if (asset.fingerprintStatus === 'collected') { assets.push(asset); continue; }
    const request = { requestId: randomUUID(), localIdentifier: asset.localIdentifier, revisionHash: asset.revisionHash };
    const prefix = `@${bundleId}:documents/`;
    const resultPath = `${prefix}export-result-${request.requestId}.json`;
    const videoPath = `${prefix}export-${request.requestId}.video`;
    let terminal = false;
    let exported = false;
    let state = '';
    let folder: string | undefined;
    let exportLease: Awaited<ReturnType<typeof createMediaSeederExportLease>> | undefined;
    let status = await driver.$('~export.status');
    try {
      try {
        await mediaSeederWrite(driver, bundleId, `${prefix}export-request.json`, Buffer.from(JSON.stringify(request)).toString('base64'));
      } catch (bridgeError) {
        if (process.env.LOCAL_IPHONE_EDITION === '1' || !peerAddress) throw bridgeError;
        exportLease = await createMediaSeederExportLease(peerAddress, request);
        await driver.executeScript('mobile: terminateApp', [{ bundleId }]);
        await driver.executeScript('mobile: launchApp', [{ bundleId, arguments: [
          `--export-upload-url=${exportLease.url}`, `--export-upload-token=${exportLease.token}`,
        ] }]);
        status = await driver.$('~export.status');
      }
      throwIfAborted(signal);
      const activeExportButton = exportLease ? await driver.$('~export.requested') : button;
      await activeExportButton.waitForDisplayed?.({ timeout: 10_000 });
      await activeExportButton.click();
      let cancellationRequested = false;
      await driver.waitUntil(async () => {
        if (signal.aborted && !cancellationRequested) {
          cancellationRequested = true;
          const cancel = await driver.$('~export.cancel');
          await cancel.click();
        }
        state = String(await status.getText());
        return state === `success:${request.requestId}` || state.startsWith('failed:')
          || state.startsWith(`failed:${request.requestId}:`);
      }, { timeout: 150_000, interval: 1000, timeoutMsg: 'MediaSeeder export did not reach a terminal state.' });
      terminal = true;
      exported = state.startsWith('success:');
      throwIfAborted(signal);
      if (!exported) { assets.push(asset); continue; }
      const transferred = exportLease ? await exportLease.result : undefined;
      const resultValue = transferred?.result
        ?? JSON.parse(Buffer.from(await mediaSeederRead(driver, bundleId, resultPath), 'base64').toString('utf8')) as unknown;
      const result = validateMediaSeederExportResult(resultValue, request);
      const payload = transferred?.payload ?? Buffer.from(await mediaSeederRead(driver, bundleId, videoPath), 'base64');
      if (payload.length !== result.bytes || createHash('sha256').update(payload).digest('hex') !== result.sha256) {
        throw new Error('Photos resource checksum or size mismatch.');
      }
      throwIfAborted(signal);
      folder = await mkdtemp(path.join(os.tmpdir(), 'photos-resource-'));
      const localPath = path.join(folder, result.fileName);
      await writeFile(localPath, payload, { mode: 0o600 });
      const fingerprint = await extractVideoVisualFingerprint(localPath);
      throwIfAborted(signal);
      const sameDuration = fingerprint.durationSeconds > 0 && Math.abs(fingerprint.durationSeconds - asset.durationSeconds) <= Math.max(0.5, asset.durationSeconds * 0.02);
      // Recovery establishes that the export produced enough independent,
      // informative frames. Fuzzy self-matching can be ambiguous for repetitive
      // motion even when the samples are valid; actual identity matching remains
      // a separate gate when comparing this asset with a queued source.
      const collected = sameDuration && hasIndependentPhotoFrames(fingerprint.frames);
      const fingerprintEvidence = { source: 'photos-resource-ffmpeg' as const, sha256: result.sha256,
        resourceType: result.resourceType,
        durationSeconds: fingerprint.durationSeconds > 0 ? fingerprint.durationSeconds : undefined,
        frameFingerprints: fingerprint.frames, verdict: collected ? 'collected' as const : 'insufficient' as const };
      if (collected) {
        assets.push({ ...asset, fingerprintStatus: 'collected', fingerprintError: null,
          frameFingerprints: fingerprint.frames, fingerprintEvidence });
      } else {
        assets.push({ ...asset, fingerprintEvidence });
      }
    } catch (error) {
      if (signal.aborted || !terminal) throw error;
      assets.push({ ...asset, fingerprintStatus: 'failed', fingerprintError: 'resource-recovery-failed' });
    } finally {
      await exportLease?.close();
      if (folder) await rm(folder, { recursive: true, force: true });
      if (exported && !exportLease) {
        for (const remotePath of [videoPath, resultPath]) {
          await mediaSeederRemove(driver, bundleId, remotePath).catch(() => {});
        }
      }
      if (terminal && !exportLease) {
        await mediaSeederRemove(driver, bundleId, prefix + 'export-request.json', Buffer.from(JSON.stringify(request)).toString('base64')).catch(() => {});
      }
      if (terminal) onProgress?.(++completed, total, state);
    }
  }
  return { ...inventory, assets, fingerprintsComplete: assets.every(asset => asset.fingerprintStatus === 'collected') };
}

/** Store verified recovered frames only in the same, unchanged scan generation. */
export async function cacheRecoveredPhotoFingerprints(
  driver: Driver, bundleId: string, original: PhotoLibraryInventoryManifest,
  recovered: PhotoLibraryInventoryManifest, signal: AbortSignal, peerAddress?: string,
): Promise<{ updated: number; evidenceOnlyUpdated: number; inventory: PhotoLibraryInventoryManifest }> {
  const originals = new Map(original.assets.map(asset => [asset.localIdentifier, asset]));
  const replacements = recovered.assets.filter(asset => {
    const prior = originals.get(asset.localIdentifier);
    const evidence = asset.fingerprintEvidence;
    return Boolean(prior && prior.fingerprintStatus !== 'collected' && prior.revisionHash === asset.revisionHash
      && evidence?.source === 'photos-resource-ffmpeg' && /^[a-f0-9]{64}$/iu.test(evidence.sha256)
      && ((asset.fingerprintStatus === 'collected' && evidence.verdict === 'collected')
        || (asset.fingerprintStatus === 'failed' && evidence.verdict === 'insufficient')));
  });
  if (!replacements.length) return { updated: 0, evidenceOnlyUpdated: 0, inventory: recovered };
  throwIfAborted(signal);
  if (process.env.LOCAL_IPHONE_EDITION === '1') {
    await driver.executeScript('mobile: activateApp', [{ bundleId }]);
    await driver.waitUntil(async () => {
      const info = await driver.executeScript('mobile: activeAppInfo', []);
      return !!info && typeof info === 'object' && 'bundleId' in info && info.bundleId === bundleId;
    }, { timeout: 10_000, timeoutMsg: 'MediaSeeder did not become active before verifying the Photos cache.' });
  }
  const status = await driver.$('~inventory.status');
  const terminal = String(await status.getText());
  const terminalMatch = /^(?:complete|partial):([0-9a-f-]+):\d+$/iu.exec(terminal);
  if (!terminalMatch || terminalMatch[1]!.toLowerCase() !== original.inventoryRunId.toLowerCase()) {
    throw new Error('The Photos inventory changed before recovered evidence could be cached.');
  }
  const manifestPath = `@${bundleId}:documents/video-library-inventory.json`;
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(await mediaSeederRead(driver, bundleId, manifestPath), 'base64').toString('utf8')) as unknown;
  } catch (bridgeError) {
    if (process.env.LOCAL_IPHONE_EDITION === '1' || !peerAddress) throw bridgeError;
    raw = original;
  }
  const current = validateManifest(raw);
  if (current.inventoryRunId !== original.inventoryRunId || current.inventoryRunId !== recovered.inventoryRunId
      || current.assets.length !== original.assets.length || current.enumerationEvidence !== 'stable-revisions-v1') {
    throw new Error('The Photos manifest changed before recovered evidence could be cached.');
  }
  const replacementMap = new Map(replacements.map(asset => [asset.localIdentifier, asset]));
  let updated = 0;
  let evidenceOnlyUpdated = 0;
  const assets = current.assets.map(asset => {
    const prior = originals.get(asset.localIdentifier);
    if (!prior || prior.revisionHash !== asset.revisionHash) throw new Error('Photos asset revisions changed before caching.');
    const replacement = replacementMap.get(asset.localIdentifier);
    if (!replacement) return asset;
    const evidence = replacement.fingerprintEvidence;
    if (replacement.revisionHash !== asset.revisionHash || prior.fingerprintStatus === 'collected'
        || evidence?.source !== 'photos-resource-ffmpeg' || !/^[a-f0-9]{64}$/iu.test(evidence.sha256)) {
      throw new Error('Recovered Photos evidence is not bound to the original asset revision.');
    }
    if (replacement.fingerprintStatus === 'collected' && evidence.verdict === 'collected'
        && JSON.stringify(evidence.frameFingerprints) === JSON.stringify(replacement.frameFingerprints)
        && hasIndependentPhotoFrames(replacement.frameFingerprints)) {
      updated += 1;
      return { ...asset, fingerprintStatus: 'collected' as const, fingerprintError: null,
        fingerprintExtractorVersion: 'server-ffmpeg-v4' as const, frameFingerprints: replacement.frameFingerprints,
        fingerprintEvidence: evidence };
    }
    if (replacement.fingerprintStatus === 'failed' && evidence.verdict === 'insufficient'
        && Array.isArray(evidence.frameFingerprints)) {
      // Preserve the byte identity of an exported resource even when its
      // visual evidence is insufficient. This can prove an exact duplicate,
      // but a non-matching SHA must still remain ambiguous for transformed
      // copies, and the asset must never be promoted to collected.
      evidenceOnlyUpdated += 1;
      return { ...asset, fingerprintStatus: 'failed' as const,
        fingerprintError: replacement.fingerprintError ?? 'insufficient-informative-frames',
        fingerprintEvidence: evidence };
    }
    throw new Error('Recovered Photos evidence is not valid for its reported fingerprint status.');
  });
  if (updated + evidenceOnlyUpdated !== replacements.length) throw new Error('Recovered Photos assets no longer match the current manifest.');
  const fingerprintsComplete = assets.every(asset => asset.fingerprintStatus === 'collected');
  const inventoryComplete = fingerprintsComplete && current.observedCount === current.expectedCount
    && current.authorization === 'authorized' && current.libraryStable
    && current.enumerationEvidence === 'stable-revisions-v1' && !current.cancelled;
  const next: PhotoLibraryInventoryManifest = {
    ...current, assets, fingerprintsComplete,
    coverage: inventoryComplete ? 'complete' : 'partial',
  };
  validateManifest(next);
  throwIfAborted(signal);
  if (String(await status.getText()) !== terminal) throw new Error('The Photos inventory changed while preparing its cache.');
  const payload = Buffer.from(JSON.stringify(next)).toString('base64');
  try {
    await mediaSeederWrite(driver, bundleId, manifestPath, payload);
    if (await mediaSeederRead(driver, bundleId, manifestPath) !== payload || String(await status.getText()) !== terminal) {
      throw new Error('The Photos cache could not be verified after writing.');
    }
  } catch (bridgeError) {
    if (process.env.LOCAL_IPHONE_EDITION === '1' || !peerAddress) throw bridgeError;
    const lease = await createMediaSeederCacheLease(peerAddress, next);
    try {
      await driver.executeScript('mobile: terminateApp', [{ bundleId }]);
      await driver.executeScript('mobile: launchApp', [{ bundleId, arguments: [
        `--inventory-cache-url=${lease.url}`, `--inventory-cache-token=${lease.token}`,
      ] }]);
      const cacheButton = await driver.$('~inventory.cache');
      await cacheButton.waitForDisplayed({ timeout: 10_000 });
      await cacheButton.click();
      const cacheStatus = await driver.$('~inventory.cache.status');
      await driver.waitUntil(async () => {
        const state = String(await cacheStatus.getText().catch(() => ''));
        if (/^failed:/iu.test(state) || /^unavailable:/iu.test(state)) throw new Error(`MediaSeeder cache transfer failed: ${state}`);
        return state === `cached:${next.inventoryRunId}`;
      }, { timeout: 45_000, interval: 500, timeoutMsg: 'MediaSeeder did not confirm the recovered inventory cache.' });
      await lease.result;
      const currentStatus = await driver.$('~inventory.status');
      if (String(await currentStatus.getText()) !== terminal) throw new Error('The Photos inventory changed during cache transfer.');
    } finally {
      await lease.close();
      try { await driver.executeScript('mobile: terminateApp', [{ bundleId }]); } catch { /* restore below */ }
      try { await driver.executeScript('mobile: activateApp', [{ bundleId }]); } catch { /* caller handles a dead WDA */ }
    }
  }
  return { updated, evidenceOnlyUpdated, inventory: next };
}
