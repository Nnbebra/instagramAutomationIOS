import { mediaSeederRead } from './local-mediaseeder-usb.js';
import { networkInterfaces } from 'node:os';
import type { Driver } from './scenarios/context.js';
import { delay, throwIfAborted } from './scenarios/context.js';
import type { TimedFrameFingerprint } from './media-identity.js';
import { compareMediaIdentity } from './media-identity.js';
import { createMediaSeederInventoryUploadLease } from './mediaseeder-inventory-upload.js';
import { instrumentPreflightWdaDriver, type PreflightPerformanceMetrics, type PreflightWdaCommandRecorder } from './preflight-performance.js';

export type PhotoLibraryInventoryScope =
  | { kind: 'full-library' }
  | { kind: 'album'; localIdentifier: string; title: string }
  | { kind: 'recent-videos'; count: number };

export const FULL_PHOTO_LIBRARY_SCOPE: PhotoLibraryInventoryScope = { kind: 'full-library' };

export function normalizePhotoLibraryScope(value: unknown): PhotoLibraryInventoryScope {
  if (!value || typeof value !== 'object') throw new Error('Photos inventory scope is invalid');
  const scope = value as Partial<PhotoLibraryInventoryScope>;
  if (scope.kind === 'full-library' && Object.keys(scope).length === 1) return FULL_PHOTO_LIBRARY_SCOPE;
  if (scope.kind === 'recent-videos' && Number.isSafeInteger(scope.count)
    && scope.count! >= 15 && scope.count! <= 20
    && Object.keys(scope).sort().join(',') === 'count,kind') {
    return { kind: 'recent-videos', count: scope.count! };
  }
  if (scope.kind === 'album' && typeof scope.localIdentifier === 'string'
    && scope.localIdentifier.length > 0 && scope.localIdentifier.length <= 128
    && !/[\u0000-\u001f\u007f]/u.test(scope.localIdentifier)
    && typeof scope.title === 'string' && scope.title.length > 0 && scope.title.length <= 100
    && scope.title === scope.title.trim() && !/[\u0000-\u001f\u007f]/u.test(scope.title)
    && Object.keys(scope).sort().join(',') === 'kind,localIdentifier,title') {
    return { kind: 'album', localIdentifier: scope.localIdentifier, title: scope.title };
  }
  throw new Error('Photos inventory scope is invalid');
}

export function requirePhotoLibraryScope(
  inventory: PhotoLibraryInventoryManifest | undefined,
  expected: PhotoLibraryInventoryScope = FULL_PHOTO_LIBRARY_SCOPE,
): void {
  if (!inventory) throw new Error('Photos inventory is missing for the configured scope.');
  const actual = normalizePhotoLibraryScope(inventory.scope ?? FULL_PHOTO_LIBRARY_SCOPE);
  const required = normalizePhotoLibraryScope(expected);
  if (JSON.stringify(actual) !== JSON.stringify(required)) {
    throw new Error(`Photos inventory scope differs from the configured scope (${actual.kind} vs ${required.kind}).`);
  }
}

export interface PhotoLibraryAssetManifestEntry {
  localIdentifier: string;
  revisionHash: string;
  creationDate: string | null;
  modificationDate: string | null;
  durationSeconds: number;
  pixelWidth: number;
  pixelHeight: number;
  mediaSubtypes: number;
  fingerprintStatus: 'not-collected' | 'collected' | 'failed';
  fingerprintError?: string | null;
  fingerprintEvidence?: {
    source: 'photos-resource-ffmpeg' | 'photos-resource-afc';
    sha256: string;
    resourceType: 'original-video' | 'modified-video';
    durationSeconds?: number;
    frameFingerprints?: TimedFrameFingerprint[];
    verdict?: 'collected' | 'insufficient';
  };
  frameFingerprints: TimedFrameFingerprint[];
}

export interface PhotoLibraryInventoryManifest {
  inventoryRunId: string;
  version: 2;
  fingerprintAlgorithm: 'temporal-dhash-phash-v2';
  source: 'photos-library';
  /** Absent in older full-library manifests. Album scope must be explicit. */
  scope?: PhotoLibraryInventoryScope;
  availableAlbums?: Array<{ localIdentifier: string; title: string; videoCount: number }>;
  sourceTotalCount?: number;
  recentBoundaryEvidence?: 'unique-creation-date-v1';
  coverage: 'complete' | 'partial';
  authorization: 'authorized' | 'limited';
  observedCount: number;
  expectedCount: number;
  /** Number of unchanged asset fingerprints reused from MediaSeeder's prior manifest. */
  cacheReusedCount?: number;
  libraryStable: boolean;
  enumerationEvidence?: 'stable-revisions-v1';
  fingerprintsComplete: boolean;
  cancelled?: boolean;
  assets: PhotoLibraryAssetManifestEntry[];
  scannedAt: string;
  scanStartedAt?: string;
  /** Main-process resource sample for the inventory/fingerprint phase. */
  performance?: PreflightPerformanceMetrics;
}

export interface PhotoAssetIdentityComparison {
  localIdentifier: string;
  revisionHash: string;
  verdict: 'match' | 'different' | 'ambiguous' | 'unavailable';
  reason: string;
  score?: number;
}

export interface PhotoLibraryInventoryProgress {
  state: 'scanning' | 'complete' | 'partial';
  completed: number;
  total: number | null;
  coverage?: 'complete' | 'partial';
}

export interface MediaSeederImportRequest {
  requestId: string;
  fileName: string;
  sha256: string;
}

export interface MediaSeederImportResult extends MediaSeederImportRequest {
  status: 'success';
  localIdentifier: string;
}

export interface MediaSeederExportRequest {
  requestId: string;
  localIdentifier: string;
  revisionHash: string;
}

export interface MediaSeederExportResult extends MediaSeederExportRequest {
  fileName: string;
  bytes: number;
  sha256: string;
  resourceType: 'original-video' | 'modified-video';
}

/** Resolve the device's private LAN address from the WDA currently attached to it.
 * The configured WDA URL may be a server-side USB proxy on 127.0.0.1, which is
 * not reachable from MediaSeeder running on the iPad.
 */
export async function resolveMediaSeederPeerAddress(wdaUrl?: string): Promise<string | undefined> {
  if (!wdaUrl) return undefined;
  try {
    const endpoint = new URL('/status', wdaUrl);
    const response = await fetch(endpoint, { signal: AbortSignal.timeout(3_000) });
    if (!response.ok) return undefined;
    const body = await response.json() as { value?: { ready?: boolean; ios?: { ip?: unknown } } };
    const address = body.value?.ios?.ip;
    if (typeof address === 'string' && isPrivateIpv4(address)) return address;
    // On an iPhone's Personal Hotspot WDA may report no Wi-Fi address. The
    // peer value selects the laptop interface for the one-shot receiver; the
    // phone still initiates the authenticated transfer itself.
    if (address == null && body.value?.ready === true && process.env.LOCAL_IPHONE_EDITION === '1'
      && endpoint.hostname === '127.0.0.1' && endpoint.port === '8100') {
      return resolveIphoneHotspotPeer(networkInterfaces());
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function resolveIphoneHotspotPeer(interfaces: ReturnType<typeof networkInterfaces>): string | undefined {
  const candidates = Object.values(interfaces).flatMap(entries => entries ?? [])
    .filter(entry => entry.family === 'IPv4' && !entry.internal
      && /^172\.20\.10\.\d+$/u.test(entry.address) && entry.address !== '172.20.10.1');
  return candidates.length === 1 ? '172.20.10.1' : undefined;
}

function isPrivateIpv4(value: string): boolean {
  const octets = value.split('.');
  if (octets.length !== 4 || octets.some(octet => !/^\d{1,3}$/u.test(octet))) return false;
  const numbers = octets.map(Number);
  if (numbers.some(octet => octet < 0 || octet > 255) || numbers.map(String).join('.') !== value) return false;
  const [first, second] = numbers;
  return first === 10 || (first === 172 && second! >= 16 && second! <= 31)
    || (first === 192 && second === 168);
}

/** Bind an exported Photos resource to its request, revision and bounded payload. */
export function validateMediaSeederExportResult(value: unknown, request: MediaSeederExportRequest): MediaSeederExportResult {
  if (!value || typeof value !== 'object') throw new Error('MediaSeeder export result is not an object');
  const result = value as Partial<MediaSeederExportResult>;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(request.requestId)
      || !request.localIdentifier.trim() || !/^[0-9a-f]{64}$/u.test(request.revisionHash)) {
    throw new Error('MediaSeeder export request has invalid identity or revision');
  }
  if (result.requestId !== request.requestId || result.localIdentifier !== request.localIdentifier
      || result.revisionHash !== request.revisionHash) {
    throw new Error('MediaSeeder export result belongs to a different asset, revision or request');
  }
  if (result.fileName !== `export-${request.requestId}.video`) throw new Error('MediaSeeder export filename is invalid');
  if (!Number.isSafeInteger(result.bytes) || result.bytes! <= 0 || result.bytes! > 64 * 1024 * 1024) {
    throw new Error('MediaSeeder export size is invalid');
  }
  if (typeof result.sha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(result.sha256)) {
    throw new Error('MediaSeeder export checksum is invalid');
  }
  if (result.resourceType !== 'original-video' && result.resourceType !== 'modified-video') {
    throw new Error('MediaSeeder export resource provenance is invalid');
  }
  return result as MediaSeederExportResult;
}

export function validateMediaSeederImportResult(value: unknown, request: MediaSeederImportRequest): MediaSeederImportResult {
  if (!value || typeof value !== 'object') throw new Error('MediaSeeder import result is not an object');
  const result = value as Partial<MediaSeederImportResult>;
  if (result.status !== 'success') throw new Error(`MediaSeeder import failed: ${String((value as any).error ?? 'unknown result')}`);
  if (result.requestId !== request.requestId) throw new Error('MediaSeeder import result belongs to a different request');
  if (result.fileName !== request.fileName) throw new Error('MediaSeeder imported a different file than requested');
  if (typeof result.sha256 !== 'string' || result.sha256.toLowerCase() !== request.sha256.toLowerCase()) {
    throw new Error('MediaSeeder import checksum does not match the requested source');
  }
  if (typeof result.localIdentifier !== 'string' || !result.localIdentifier.trim()) {
    throw new Error('MediaSeeder did not return the created Photos localIdentifier');
  }
  return result as MediaSeederImportResult;
}

/**
 * Requests a fresh Photos inventory from MediaSeeder and pulls its manifest
 * over the Appium file bridge. Limited authorization remains partial.
 */
export async function scanPhotoLibraryInventory(
  rawDriver: Driver,
  bundleId: string,
  signal: AbortSignal,
  onProgress?: (progress: PhotoLibraryInventoryProgress) => void,
  peerAddress?: string,
  expectedScope: PhotoLibraryInventoryScope = FULL_PHOTO_LIBRARY_SCOPE,
  wdaRecorder?: PreflightWdaCommandRecorder,
): Promise<PhotoLibraryInventoryManifest> {
  const driver = wdaRecorder ? instrumentPreflightWdaDriver(rawDriver, wdaRecorder) : rawDriver;
  throwIfAborted(signal);
  const scope = normalizePhotoLibraryScope(expectedScope);
  onProgress?.({ state: 'scanning', completed: 0, total: null });
  // Relaunch for every scope, including full library, so a previous scoped
  // MediaSeeder process cannot silently reuse stale launch arguments.
  await driver.executeScript('mobile: terminateApp', [{ bundleId }]);
  await driver.executeScript('mobile: launchApp', [{ bundleId, arguments: [
    ...(scope.kind === 'album' ? [`--inventory-album-id=${scope.localIdentifier}`, `--inventory-album-title=${scope.title}`] : []),
    ...(scope.kind === 'recent-videos' ? [`--inventory-recent-count=${scope.count}`] : []),
  ] }]);
  await driver.executeScript('mobile: activateApp', [{ bundleId }]);
  const button = await driver.$('~inventory.videos');
  await button.waitForDisplayed({ timeout: 10_000 });
  const status = await driver.$('~inventory.status');
  const previousStatus = String(await status.getText().catch(() => ''));
  if (/^scanning:/iu.test(previousStatus)) throw new Error('MediaSeeder already has an active inventory request.');
  throwIfAborted(signal);
  const scanStartedAt = new Date().toISOString();
  await button.click();

  const deadline = Date.now() + 45 * 60_000;
  let statusText = '';
  let requestId = '';
  let lastProgressKey = '';
  let cancellationDeadline: number | null = null;
  let nextPermissionCheckAt = 0;
  while (cancellationDeadline === null || Date.now() < cancellationDeadline) {
    if ((signal.aborted || Date.now() >= deadline) && cancellationDeadline === null) {
      await requestMediaSeederInventoryCancellation(driver);
      cancellationDeadline = Date.now() + 60_000;
    }
    if (Date.now() >= nextPermissionCheckAt) {
      const permissionAccepted = await acceptMediaSeederPhotosPermission(driver);
      // A newly installed helper can still report `not-scanned` while iOS
      // presents the Photos prompt. Check the explicit alert before waiting
      // for the helper's status to change, otherwise the scan never starts.
      nextPermissionCheckAt = Date.now() + (permissionAccepted ? 10_000 : 5_000);
    }
    statusText = String(await status.getText().catch(() => ''));
    const scanMatch = /^scanning:([0-9a-f-]+):(?:(\d+)\/(\d+)|starting)$/iu.exec(statusText);
    if (scanMatch) {
      if (requestId && requestId !== scanMatch[1]) throw new Error('MediaSeeder changed inventory request ID while scanning');
      requestId = scanMatch[1]!;
      const completed = Number(scanMatch[2] ?? 0);
      const total = scanMatch[3] ? Number(scanMatch[3]) : null;
      const progressKey = `${requestId}:${completed}/${total ?? '?'}`;
      if (progressKey !== lastProgressKey) {
        lastProgressKey = progressKey;
        onProgress?.({ state: 'scanning', completed, total });
      }
    }
    if (statusText !== previousStatus && (
      /^(complete|partial):[0-9a-f-]+:\d+$/iu.test(statusText) || /^(failed|unavailable):/iu.test(statusText)
    )) break;
    try {
      await delay(500, cancellationDeadline === null ? signal : undefined);
    } catch (error) {
      // Enter the cancellation branch even when the signal arrived during
      // the sleep between two status reads.
      if (!signal.aborted) throw error;
    }
  }
  throwIfAborted(signal);
  if (cancellationDeadline !== null) throw new Error('Photos inventory exceeded its time budget.');
  const terminal = /^(complete|partial):([0-9a-f-]+):(\d+)$/iu.exec(statusText);
  if (!terminal) {
    throw new Error(`Photos inventory did not complete: ${statusText || 'timeout'}`);
  }
  if (requestId && terminal[2]!.toLowerCase() !== requestId.toLowerCase()) {
    throw new Error('Photos inventory terminal status belongs to a different request');
  }

  let parsed: unknown;
  try {
    const encoded = await mediaSeederRead(driver, bundleId, `@${bundleId}:documents/video-library-inventory.json`);
    parsed = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')) as unknown;
  } catch (bridgeError) {
    if (process.env.LOCAL_IPHONE_EDITION === '1') throw bridgeError;
    if (!peerAddress) {
      throw new Error(`[MediaSeeder transfer] Appium manifest pull failed and no reachable private device address is available for fallback: ${errorText(bridgeError)}`, { cause: bridgeError });
    }
    try {
      parsed = await receiveManifestOverLocalNetwork(driver, bundleId, peerAddress, signal, scope);
    } catch (fallbackError) {
      throw new Error(`[MediaSeeder transfer] Appium manifest pull failed (${errorText(bridgeError)}); local-network fallback failed: ${errorText(fallbackError)}`, { cause: fallbackError });
    }
  }
  const validated = validateManifest(parsed);
  requirePhotoLibraryScope(validated, scope);
  if (validated.inventoryRunId.toLowerCase() !== terminal[2]!.toLowerCase()) {
    throw new Error('Photos manifest does not belong to the completed inventory request');
  }
  const terminalCount = Number(terminal[3]);
  if (validated.observedCount !== terminalCount) throw new Error('Photos manifest count does not match the terminal scan status');
  if (validated.coverage !== terminal[1]) throw new Error('Photos manifest coverage does not match the terminal scan status');
  const inventory = { ...validated, scanStartedAt };
  onProgress?.({
    state: inventory.coverage,
    completed: inventory.observedCount,
    total: inventory.observedCount,
    coverage: inventory.coverage,
  });
  return inventory;
}

async function receiveManifestOverLocalNetwork(
  driver: Driver, bundleId: string, peerAddress: string, signal: AbortSignal,
  scope: PhotoLibraryInventoryScope,
): Promise<unknown> {
  throwIfAborted(signal);
  let lease: Awaited<ReturnType<typeof createMediaSeederInventoryUploadLease>>;
  try {
    lease = await createMediaSeederInventoryUploadLease(peerAddress);
  } catch (error) {
    throw new Error(`receiver-start: could not bind the MediaSeeder upload receiver for device ${peerAddress}: ${errorText(error)}`, { cause: error });
  }
  try {
    try {
      await driver.executeScript('mobile: terminateApp', [{ bundleId }]);
      await driver.executeScript('mobile: launchApp', [{ bundleId, arguments: [
        `--inventory-upload-url=${lease.url}`, `--inventory-upload-token=${lease.token}`,
        ...(scope.kind === 'album' ? [`--inventory-album-id=${scope.localIdentifier}`, `--inventory-album-title=${scope.title}`] : []),
        ...(scope.kind === 'recent-videos' ? [`--inventory-recent-count=${scope.count}`] : []),
      ] }]);
    } catch (error) {
      throw new Error(`app-launch: could not relaunch MediaSeeder with the one-shot upload configuration: ${errorText(error)}`, { cause: error });
    }
    let uploadButton;
    try {
      uploadButton = await driver.$('~inventory.upload');
      await uploadButton.waitForDisplayed({ timeout: 10_000 });
      await uploadButton.click();
    } catch (error) {
      throw new Error(`app-ui: the inventory upload control is unavailable or could not be activated: ${errorText(error)}`, { cause: error });
    }
    const uploadStatus = await driver.$('~inventory.upload.status');
    for (let attempt = 0; attempt < 120; attempt += 1) {
      throwIfAborted(signal);
      const statusText = String(await uploadStatus.getText().catch(() => ''));
      if (/^(?:failed|unavailable):/iu.test(statusText)) throw new Error(`MediaSeeder inventory transfer failed: ${statusText}`);
      if (/^accepted:/iu.test(statusText)) return await lease.result;
      await acceptMediaSeederLocalNetworkPermission(driver).catch(() => false);
      await delay(500, signal);
    }
    return await Promise.race([
      lease.result,
      new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(new Error('Run stopped by user')), { once: true })),
    ]);
  } finally {
    await lease.close();
    try { await driver.executeScript('mobile: terminateApp', [{ bundleId }]); } catch { /* restore below */ }
    try { await driver.executeScript('mobile: activateApp', [{ bundleId }]); } catch { /* caller reports app state if needed */ }
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function acceptMediaSeederLocalNetworkPermission(driver: Driver): Promise<boolean> {
  let text: string;
  try { text = String(await driver.getAlertText()); } catch { return false; }
  if (!/MediaSeeder/iu.test(text) || !/(?:local network|локальн\w+ сеть)/iu.test(text)) return false;
  const buttons = await driver.executeScript('mobile: alert', [{ action: 'getButtons' }]);
  if (!Array.isArray(buttons)) return false;
  const allow = ['Allow', 'Разрешить'].find(label => buttons.includes(label));
  if (!allow) return false;
  await driver.executeScript('mobile: alert', [{ action: 'accept', buttonLabel: allow }]);
  return true;
}

/** Accept only this helper's explicit full Photos permission prompt. */
export async function acceptMediaSeederPhotosPermission(driver: Pick<Driver, 'getAlertText' | 'executeScript'>): Promise<boolean> {
  let text: string;
  try { text = String(await driver.getAlertText()); } catch { return false; }
  if (!/MediaSeeder/iu.test(text) || !/(?:photos?|фото|медиатек)/iu.test(text)) return false;
  const buttons = await driver.executeScript('mobile: alert', [{ action: 'getButtons' }]);
  if (!Array.isArray(buttons)) return false;
  const allowed = ['Allow Full Access', 'Allow Access to All Photos', 'Разрешить доступ ко всем фото'];
  const buttonLabel = allowed.find(label => buttons.includes(label));
  if (!buttonLabel) return false;
  await driver.executeScript('mobile: alert', [{ action: 'accept', buttonLabel }]);
  return true;
}

async function requestMediaSeederInventoryCancellation(driver: Driver): Promise<void> {
  try {
    const button = await driver.$('~inventory.cancel');
    await button.click();
  } catch {
    // The helper may have reached a terminal state before the cancel tap.
    // Its status must still be polled before releasing the device.
  }
}

export function hasIndependentPhotoFrames(frames: TimedFrameFingerprint[]): boolean {
  const informative = frames.filter(frame => frame?.informative === true
    && Number.isFinite(frame.atSeconds) && frame.atSeconds >= 0 && /^[a-f0-9]{16}$/iu.test(frame.hash));
  const times = new Set(informative.map(frame => frame.atSeconds));
  const hashes = new Set(informative.map(frame => [frame.pHash ?? '', frame.squarePHash ?? '', frame.hash].join(':').toLowerCase()));
  return times.size >= 3 && hashes.size >= 3;
}

export function validateManifest(value: unknown): PhotoLibraryInventoryManifest {
  if (!value || typeof value !== 'object') throw new Error('Photos inventory manifest is not an object');
  const input = value as Partial<PhotoLibraryInventoryManifest>;
  if (input.version !== 2 || input.fingerprintAlgorithm !== 'temporal-dhash-phash-v2' || input.source !== 'photos-library') throw new Error('Unsupported Photos inventory manifest version or fingerprint algorithm');
  const scope = normalizePhotoLibraryScope(input.scope ?? FULL_PHOTO_LIBRARY_SCOPE);
  if (input.sourceTotalCount !== undefined && (!Number.isSafeInteger(input.sourceTotalCount)
    || input.sourceTotalCount < 0 || input.sourceTotalCount < (input.expectedCount ?? 0))) {
    throw new Error('Photos source total count is invalid');
  }
  if (scope.kind === 'recent-videos') {
    if (!Number.isSafeInteger(input.sourceTotalCount) || input.sourceTotalCount! < 0
      || input.expectedCount !== Math.min(scope.count, input.sourceTotalCount!)
      || input.recentBoundaryEvidence !== 'unique-creation-date-v1') {
      throw new Error('Recent Photos video scope lacks stable count or boundary evidence');
    }
  } else if (input.recentBoundaryEvidence !== undefined) {
    throw new Error('Unexpected recent Photos boundary evidence');
  }
  if (input.availableAlbums !== undefined) {
    if (!Array.isArray(input.availableAlbums) || input.availableAlbums.some(album =>
      !album || typeof album.localIdentifier !== 'string' || !album.localIdentifier.trim()
      || typeof album.title !== 'string' || !album.title.trim()
      || !Number.isSafeInteger(album.videoCount) || album.videoCount < 0)
      || new Set(input.availableAlbums.map(album => album.localIdentifier)).size !== input.availableAlbums.length) {
      throw new Error('Photos album catalogue is invalid');
    }
    if (scope.kind === 'album') {
      const selected = input.availableAlbums.filter(album => album.localIdentifier === scope.localIdentifier && album.title === scope.title);
      if (selected.length !== 1 || selected[0]!.videoCount !== input.expectedCount
        || input.availableAlbums.filter(album => album.title === scope.title).length !== 1) {
        throw new Error('Selected Photos album is not unique or its video count changed');
      }
    }
  } else if (scope.kind === 'album') throw new Error('Scoped Photos manifest has no album catalogue');
  if (typeof input.inventoryRunId !== 'string' || !input.inventoryRunId.trim()) throw new Error('Photos manifest has no request ID');
  if (input.coverage !== 'complete' && input.coverage !== 'partial') throw new Error('Invalid Photos inventory coverage');
  if (input.authorization !== 'authorized' && input.authorization !== 'limited') throw new Error('Invalid Photos authorization state');
  if (input.authorization === 'limited' && input.coverage === 'complete') throw new Error('Limited Photos authorization cannot report complete library coverage');
  if (!Array.isArray(input.assets) || !Number.isInteger(input.observedCount) || input.observedCount !== input.assets.length) {
    throw new Error('Photos inventory count does not match its asset list');
  }
  if (!Number.isInteger(input.expectedCount) || (input.expectedCount ?? -1) < 0) throw new Error('Photos inventory expected count is invalid');
  if (input.cacheReusedCount !== undefined && (!Number.isSafeInteger(input.cacheReusedCount)
    || input.cacheReusedCount < 0 || input.cacheReusedCount > input.observedCount)) {
    throw new Error('Photos inventory cache reuse count is invalid');
  }
  if (typeof input.libraryStable !== 'boolean' || typeof input.fingerprintsComplete !== 'boolean') {
    throw new Error('Photos inventory is missing library stability or fingerprint coverage');
  }
  if (input.cancelled !== undefined && typeof input.cancelled !== 'boolean') throw new Error('Invalid Photos inventory cancellation state');
  if (input.enumerationEvidence !== undefined && input.enumerationEvidence !== 'stable-revisions-v1') {
    throw new Error('Unsupported Photos enumeration evidence');
  }
  if (input.enumerationEvidence && (input.authorization !== 'authorized' || !input.libraryStable
      || input.cancelled === true || input.expectedCount !== input.observedCount)) {
    throw new Error('Photos enumeration evidence contradicts the library state');
  }
  const assets = input.assets.map((asset): PhotoLibraryAssetManifestEntry => {
    if (!asset || typeof asset.localIdentifier !== 'string' || !asset.localIdentifier.trim()) throw new Error('Photos inventory contains an asset without a local identifier');
    if (typeof asset.revisionHash !== 'string' || !/^[a-f0-9]{64}$/iu.test(asset.revisionHash)) throw new Error('Photos inventory contains an invalid asset revision hash');
    if (![asset.durationSeconds, asset.pixelWidth, asset.pixelHeight, asset.mediaSubtypes].every(Number.isFinite)) throw new Error('Photos inventory contains invalid media metadata');
    if (asset.modificationDate !== null && (typeof asset.modificationDate !== 'string' || !Number.isFinite(Date.parse(asset.modificationDate)))) {
      throw new Error('Photos inventory contains an invalid asset modification date');
    }
    if (!['not-collected', 'collected', 'failed'].includes(asset.fingerprintStatus)) throw new Error('Photos inventory contains an invalid fingerprint status');
    if (!Array.isArray(asset.frameFingerprints)) throw new Error('Photos inventory contains no frame fingerprint list');
    if (asset.fingerprintEvidence && (
      !['photos-resource-ffmpeg', 'photos-resource-afc'].includes(asset.fingerprintEvidence.source)
      || !/^[a-f0-9]{64}$/u.test(asset.fingerprintEvidence.sha256)
      || !['original-video', 'modified-video'].includes(asset.fingerprintEvidence.resourceType)
      || (asset.fingerprintEvidence.durationSeconds !== undefined
        && (!Number.isFinite(asset.fingerprintEvidence.durationSeconds) || asset.fingerprintEvidence.durationSeconds <= 0))
      || (asset.fingerprintEvidence.verdict !== undefined
        && !['collected', 'insufficient'].includes(asset.fingerprintEvidence.verdict))
      || (asset.fingerprintEvidence.frameFingerprints !== undefined && (
        !Array.isArray(asset.fingerprintEvidence.frameFingerprints)
        || asset.fingerprintEvidence.frameFingerprints.some(frame => !frame || !Number.isFinite(frame.atSeconds)
          || frame.atSeconds < 0 || typeof frame.informative !== 'boolean' || !/^[a-f0-9]{16}$/iu.test(frame.hash)
          || (frame.pHash !== undefined && !/^[a-f0-9]{16}$/iu.test(frame.pHash))
          || (frame.squarePHash !== undefined && !/^[a-f0-9]{16}$/iu.test(frame.squarePHash)))
      ))
    )) throw new Error('Photos inventory contains invalid fingerprint provenance');
    if (asset.frameFingerprints.some(frame =>
      !frame || typeof frame.informative !== 'boolean' || !Number.isFinite(frame.atSeconds) || frame.atSeconds < 0 ||
      typeof frame.hash !== 'string' || !/^[a-f0-9]{16}$/iu.test(frame.hash) ||
      (frame.pHash !== undefined && !/^[a-f0-9]{16}$/iu.test(frame.pHash)) ||
      (frame.squarePHash !== undefined && !/^[a-f0-9]{16}$/iu.test(frame.squarePHash)),
    )) {
      throw new Error('Photos inventory contains an invalid perceptual frame hash');
    }
    if (asset.fingerprintStatus === 'collected' && !hasIndependentPhotoFrames(asset.frameFingerprints)) {
      if (input.coverage === 'complete') {
        throw new Error('Photos inventory marks a video collected without three distinct informative frames');
      }
      return { ...asset, fingerprintStatus: 'failed', fingerprintError: 'insufficient-distinct-temporal-evidence' };
    }
    if (asset.fingerprintError !== undefined && asset.fingerprintError !== null && typeof asset.fingerprintError !== 'string') throw new Error('Photos inventory fingerprint error is invalid');
    return asset;
  });
  if (new Set(assets.map(asset => asset.localIdentifier)).size !== assets.length) {
    throw new Error('Photos inventory contains duplicate local identifiers');
  }
  const reportedFingerprintCoverage = input.assets.every(asset => asset.fingerprintStatus === 'collected');
  if (input.fingerprintsComplete !== reportedFingerprintCoverage) {
    throw new Error('Photos inventory fingerprint coverage flag does not match its assets');
  }
  if (input.coverage === 'complete' && (
    input.cancelled === true || input.expectedCount !== input.observedCount || !input.libraryStable || !input.fingerprintsComplete
    || assets.some(asset => asset.fingerprintStatus !== 'collected')
  )) throw new Error('Photos inventory reports complete without stable counts and fingerprints for every asset');
  if (typeof input.scannedAt !== 'string' || !Number.isFinite(Date.parse(input.scannedAt))) throw new Error('Photos inventory timestamp is invalid');
  if (input.scanStartedAt !== undefined && (typeof input.scanStartedAt !== 'string' || !Number.isFinite(Date.parse(input.scanStartedAt)))) {
    throw new Error('Photos inventory start timestamp is invalid');
  }
  return { ...input, scope, assets, fingerprintsComplete: assets.every(asset => asset.fingerprintStatus === 'collected') } as PhotoLibraryInventoryManifest;
}

export function assertPublishableInventory(
  inventory: PhotoLibraryInventoryManifest | undefined,
  failureReason?: string,
): void {
  // A stable, complete enumeration is the coverage gate. Individual assets
  // without usable frames are handled by matchVideoToPhotosInventory: they
  // block only when they could plausibly be an alternative match for the
  // selected source. This lets known-distinct assets coexist with a confirmed
  // candidate without weakening ambiguous matches.
  const stableEnumeration = inventory?.enumerationEvidence === 'stable-revisions-v1'
    && inventory.libraryStable === true && inventory.expectedCount === inventory.observedCount;
  const completeFingerprintSet = inventory?.coverage === 'complete' && inventory.fingerprintsComplete === true;
  if (!inventory || (!stableEnumeration && !completeFingerprintSet) || inventory.authorization !== 'authorized'
    || inventory.cancelled === true
    || inventory.expectedCount !== inventory.observedCount || inventory.libraryStable !== true
    || new Set(inventory.assets.map(asset => asset.localIdentifier)).size !== inventory.assets.length) {
    throw new Error(`Publication blocked: complete, stable full-library Photos enumeration is unavailable. ${failureReason ?? 'Run the device inventory first.'}`);
  }
}

/** A fresh, addressed import can be eligible while unrelated unreadable assets remain excluded. */
export function assertAddressedPhotosInventory(inventory: PhotoLibraryInventoryManifest | undefined): asserts inventory is PhotoLibraryInventoryManifest {
  if (!inventory || inventory.authorization !== 'authorized' || inventory.cancelled === true
    || inventory.enumerationEvidence !== 'stable-revisions-v1' || inventory.libraryStable !== true
    || inventory.expectedCount !== inventory.observedCount || inventory.assets.length !== inventory.observedCount
    || new Set(inventory.assets.map(asset => asset.localIdentifier)).size !== inventory.assets.length) {
    throw new Error('Publication blocked: the complete stable Photos asset and revision set is unavailable.');
  }
}

export function matchVideoToPhotosInventory(
  video: { sha256?: string; durationSeconds: number; frames: TimedFrameFingerprint[]; coverage: 'complete' | 'partial' | 'unavailable' },
  inventory: PhotoLibraryInventoryManifest | undefined,
  addressedLocalIdentifier?: string,
  options?: { verifyAddressedAssetOnly?: boolean },
): { verdict: 'match' | 'different' | 'ambiguous' | 'unavailable'; localIdentifiers: string[]; reason: string } {
  if (!inventory || inventory.authorization !== 'authorized' || inventory.cancelled === true
    || (inventory.enumerationEvidence !== 'stable-revisions-v1' && !(inventory.coverage === 'complete' && inventory.fingerprintsComplete))
    || inventory.libraryStable !== true || inventory.expectedCount !== inventory.observedCount
    || inventory.assets.length !== inventory.observedCount
    || new Set(inventory.assets.map(asset => asset.localIdentifier)).size !== inventory.assets.length) {
    return { verdict: 'unavailable', localIdentifiers: [], reason: 'Photos inventory is not complete.' };
  }
  if (video.frames.filter(frame => frame.informative).length < 3) {
    return { verdict: 'unavailable', localIdentifiers: [], reason: 'Source video has fewer than three informative frame fingerprints.' };
  }
  if (addressedLocalIdentifier) {
    const asset = inventory.assets.find(item => item.localIdentifier === addressedLocalIdentifier);
    if (!asset || asset.fingerprintStatus !== 'collected' || !hasIndependentPhotoFrames(asset.frameFingerprints)) {
      return { verdict: 'unavailable', localIdentifiers: [], reason: 'The exact imported Photos asset has no collected content evidence.' };
    }
    const result = compareMediaIdentity(video, { sha256: asset.fingerprintEvidence?.sha256, durationSeconds: asset.durationSeconds,
      frames: asset.frameFingerprints, coverage: 'complete' });
    if (result.verdict !== 'match') {
      return { verdict: result.verdict, localIdentifiers: [],
        reason: `The addressed Photos asset does not prove the source: ${result.reason}` };
    }
    if (options?.verifyAddressedAssetOnly) {
      return { verdict: 'match', localIdentifiers: [asset.localIdentifier],
        reason: 'The exact addressed Photos asset matches the source across ordered frames.' };
    }

    const matches = [asset.localIdentifier];
    let uncertain = false;
    for (const alternative of inventory.assets) {
      if (alternative.localIdentifier === addressedLocalIdentifier) continue;
      if (alternative.fingerprintStatus !== 'collected' || !hasIndependentPhotoFrames(alternative.frameFingerprints)) {
        // Exact byte equality proves a duplicate. Byte inequality alone does
        // not rule out a re-encoded, trimmed, or otherwise transformed copy.
        const alternativeSha256 = alternative.fingerprintEvidence?.sha256?.toLowerCase();
        if (video.sha256 && alternativeSha256 && video.sha256.toLowerCase() === alternativeSha256) {
          matches.push(alternative.localIdentifier);
        } else {
          uncertain = true;
        }
        continue;
      }
      const alternativeResult = compareMediaIdentity(video, {
        durationSeconds: alternative.durationSeconds,
        frames: alternative.frameFingerprints,
        coverage: 'complete',
      });
      if (alternativeResult.verdict === 'match') matches.push(alternative.localIdentifier);
      else if (alternativeResult.verdict !== 'different') uncertain = true;
    }
    if (matches.length > 1) return { verdict: 'ambiguous', localIdentifiers: matches,
      reason: 'The addressed import matches, but another Photos asset may contain the same video.' };
    if (uncertain) return { verdict: 'ambiguous', localIdentifiers: matches,
      reason: 'The addressed import matches, but at least one other Photos asset could not be ruled out as an alternative.' };
    return { verdict: 'match', localIdentifiers: matches,
      reason: 'The addressed import matches the source across ordered frames and every other Photos asset was ruled different.' };
  }
  const matches: string[] = [];
  let uncertain = false;
  for (const asset of inventory.assets) {
    if (asset.fingerprintStatus !== 'collected' || !hasIndependentPhotoFrames(asset.frameFingerprints)) {
      const assetSha256 = asset.fingerprintEvidence?.sha256?.toLowerCase();
      if (video.sha256 && assetSha256 && video.sha256.toLowerCase() === assetSha256) {
        matches.push(asset.localIdentifier);
        continue;
      }
      // Duration cannot exclude a trimmed duplicate: offsets can align a
      // short clip with a segment of a longer source. Without a content hash
      // match or independent frames, the asset remains a possible alternative.
      uncertain = true;
      continue;
    }
    const result = compareMediaIdentity(video, {
      durationSeconds: asset.durationSeconds,
      frames: asset.frameFingerprints,
      coverage: 'complete',
    });
    if (result.verdict === 'match') matches.push(asset.localIdentifier);
    else if (result.verdict !== 'different') uncertain = true;
  }
  if (matches.length > 1) return { verdict: 'ambiguous', localIdentifiers: matches, reason: 'Multiple Photos assets match; picker selection must be identified separately.' };
  if (uncertain) return { verdict: 'ambiguous', localIdentifiers: matches, reason: 'At least one Photos asset could not be ruled out as an alternative match.' };
  if (matches.length === 1) return { verdict: 'match', localIdentifiers: matches, reason: 'One Photos asset matches the source video across ordered frames and all alternatives were ruled out.' };
  return { verdict: 'different', localIdentifiers: [], reason: 'No Photos asset matches the source video.' };
}

/** Compare one source independently with every asset in the declared Photos scope. */
export function compareVideoToPhotosAssets(
  video: { sha256?: string; durationSeconds: number; frames: TimedFrameFingerprint[]; coverage?: 'complete' | 'partial' | 'unavailable' },
  inventory: PhotoLibraryInventoryManifest,
): PhotoAssetIdentityComparison[] {
  return inventory.assets.map(asset => {
    const assetSha256 = asset.fingerprintEvidence?.sha256?.toLowerCase();
    if (video.sha256 && assetSha256 && video.sha256.toLowerCase() === assetSha256) {
      return {
        localIdentifier: asset.localIdentifier,
        revisionHash: asset.revisionHash,
        verdict: 'match' as const,
        reason: 'Exact SHA-256 content match.',
        score: 1,
      };
    }
    if (asset.fingerprintStatus !== 'collected' || !hasIndependentPhotoFrames(asset.frameFingerprints)) {
      return {
        localIdentifier: asset.localIdentifier,
        revisionHash: asset.revisionHash,
        verdict: 'unavailable' as const,
        reason: asset.fingerprintError || 'Photos asset has no sufficient temporal content fingerprints.',
      };
    }
    const comparison = compareMediaIdentity(
      { ...video, coverage: video.coverage ?? 'complete' },
      {
        sha256: assetSha256,
        durationSeconds: asset.durationSeconds,
        frames: asset.frameFingerprints,
        coverage: 'complete',
      },
    );
    const score = comparison.meanHammingDistance != null
      ? (comparison.meanHammingDistance === 0 ? 1 : Math.max(0, 1 - comparison.meanHammingDistance / 64))
      : (comparison.verdict === 'match' ? 1 : 0);
    return {
      localIdentifier: asset.localIdentifier,
      revisionHash: asset.revisionHash,
      verdict: comparison.verdict,
      reason: comparison.reason,
      score,
    };
  });
}
