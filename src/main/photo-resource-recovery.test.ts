import { createHash } from 'node:crypto';
import { compareMediaIdentity } from './media-identity.js';
import { describe, expect, it, vi } from 'vitest';
import { validateManifest, type PhotoLibraryInventoryManifest } from './device-media-inventory.js';

vi.mock('./video-visual-fingerprint.js', async importOriginal => ({
  ...await importOriginal<typeof import('./video-visual-fingerprint.js')>(),
  extractVideoVisualFingerprint: vi.fn(async () => ({ durationSeconds: 4, frames: [
    { atSeconds: 0.5, hash: '0123456789abcdef', informative: true },
    { atSeconds: 1.5, hash: 'fedcba9876543210', informative: true },
    { atSeconds: 2.5, hash: '0f0f0f0f0f0f0f0f', informative: true },
  ] })),
}));
import { cacheRecoveredPhotoFingerprints, recoverPhotoResourceFingerprints } from './photo-resource-recovery.js';
import { extractVideoVisualFingerprint } from './video-visual-fingerprint.js';

const inventory: PhotoLibraryInventoryManifest = {
  inventoryRunId: 'run', version: 2, fingerprintAlgorithm: 'temporal-dhash-phash-v2', source: 'photos-library',
  coverage: 'partial', authorization: 'authorized', observedCount: 1, expectedCount: 1, libraryStable: true,
  enumerationEvidence: 'stable-revisions-v1', fingerprintsComplete: false, scannedAt: '2026-11-06T00:00:00Z',
  assets: [{ localIdentifier: 'asset/1', revisionHash: 'a'.repeat(64), creationDate: null, modificationDate: null,
    durationSeconds: 4, pixelWidth: 720, pixelHeight: 1280, mediaSubtypes: 0, fingerprintStatus: 'failed', frameFingerprints: [] }],
};

function driverFor(corrupt: boolean) {
  let request: any;
  const bytes = Buffer.from('known test video');
  const executeScript = vi.fn(async () => null);
  return {
    executeScript,
    $: vi.fn(async (selector: string) => selector === '~export.requested'
      ? { isExisting: async () => true, click: async () => {} }
      : { getText: async () => `success:${request.requestId}` }),
    pushFile: vi.fn(async (_path: string, payload: string) => { request = JSON.parse(Buffer.from(payload, 'base64').toString()); }),
    pullFile: vi.fn(async (remote: string) => remote.endsWith('.json')
      ? Buffer.from(JSON.stringify({ ...request, fileName: `export-${request.requestId}.video`, bytes: bytes.length,
          sha256: corrupt ? 'f'.repeat(64) : createHash('sha256').update(bytes).digest('hex'), resourceType: 'original-video' })).toString('base64')
      : bytes.toString('base64')),
    waitUntil: vi.fn(async (predicate: () => Promise<boolean>) => { if (!await predicate()) throw new Error('No terminal status'); }),
  };
}

describe('Photos resource recovery', () => {
  it('promotes only a complete stable inventory after revision-bound recovery', async () => {
    const driver = driverFor(false);
    const recovered = await recoverPhotoResourceFingerprints(driver as never, 'helper', inventory, new AbortController().signal);
    expect(recovered.coverage).toBe('partial');
    expect(recovered.assets[0]).toMatchObject({ fingerprintStatus: 'collected', fingerprintEvidence: { source: 'photos-resource-ffmpeg' } });
    expect(driver.executeScript).toHaveBeenCalledTimes(3);
  });

  it('keeps valid repetitive frame evidence when fuzzy self-alignment is ambiguous', async () => {
    const hashes = ['0123456789abcdef', 'fedcba9876543210', '0f0f0f0f0f0f0f0f',
      '0123456789abcdef', 'fedcba9876543210', '0f0f0f0f0f0f0f0f',
      '0123456789abcdef', 'fedcba9876543210'];
    const frames = hashes.map((hash, index) => ({ atSeconds: 0.1875 + index * 0.375, hash, informative: true }));
    expect(compareMediaIdentity({ frames, coverage: 'complete' }, { frames, coverage: 'complete' }).verdict).toBe('ambiguous');
    vi.mocked(extractVideoVisualFingerprint).mockResolvedValueOnce({ durationSeconds: 4, frames } as never);

    const recovered = await recoverPhotoResourceFingerprints(driverFor(false) as never, 'helper', inventory, new AbortController().signal);
    expect(recovered.assets[0]).toMatchObject({ fingerprintStatus: 'collected',
      fingerprintEvidence: { source: 'photos-resource-ffmpeg', verdict: 'collected', frameFingerprints: frames } });
    expect(recovered.coverage).toBe('partial');
  });

  it('keeps a checksum mismatch failed and removes the exported files', async () => {
    const driver = driverFor(true);
    const recovered = await recoverPhotoResourceFingerprints(driver as never, 'helper', inventory, new AbortController().signal);
    expect(recovered.assets[0]).toMatchObject({ fingerprintStatus: 'failed', fingerprintError: 'resource-recovery-failed' });
    expect(driver.executeScript).toHaveBeenCalledTimes(3);
  });

  it('preserves weak decoded frames without upgrading an ambiguous asset', async () => {
    vi.mocked(extractVideoVisualFingerprint).mockResolvedValueOnce({
      durationSeconds: 4, frames: [0, 1, 2, 3].map(atSeconds => ({
        atSeconds, hash: '0123456789abcdef', informative: true,
      })),
    } as never);
    const driver = driverFor(false);
    const recovered = await recoverPhotoResourceFingerprints(driver as never, 'helper', inventory, new AbortController().signal);
    expect(recovered.assets[0]).toMatchObject({ fingerprintStatus: 'failed',
      fingerprintEvidence: { source: 'photos-resource-ffmpeg', verdict: 'insufficient' } });
    expect(recovered.assets[0]?.fingerprintEvidence?.frameFingerprints).toHaveLength(4);
    expect(recovered.coverage).toBe('partial');
  });

  it('cleans a successful export even if cancellation arrives at its terminal status', async () => {
    const controller = new AbortController();
    const driver = driverFor(false);
    const originalWait = driver.waitUntil;
    driver.waitUntil = vi.fn(async predicate => { await originalWait(predicate); controller.abort(); });
    await expect(recoverPhotoResourceFingerprints(driver as never, 'helper', inventory, controller.signal)).rejects.toThrow(/stopped/);
    expect(driver.executeScript).toHaveBeenCalledTimes(3);
  });

  it('caches recovered frames only for the unchanged inventory generation and revision', async () => {
    const original = { ...inventory, inventoryRunId: 'aaaa' };
    const recovered = await recoverPhotoResourceFingerprints(driverFor(false) as never, 'helper', original, new AbortController().signal);
    let cached = Buffer.from(JSON.stringify(original)).toString('base64');
    const driver = {
      $: vi.fn(async () => ({ getText: async () => 'partial:aaaa:1' })),
      pullFile: vi.fn(async () => cached),
      pushFile: vi.fn(async (_path: string, value: string) => { cached = value; }),
    };
    const commit = await cacheRecoveredPhotoFingerprints(driver as never, 'helper', original, recovered, new AbortController().signal);
    expect(commit.updated).toBe(1);
    expect(commit.inventory.coverage).toBe('complete');
    const saved = JSON.parse(Buffer.from(cached, 'base64').toString());
    expect(saved.coverage).toBe('complete');
    expect(saved.assets[0]).toMatchObject({ fingerprintExtractorVersion: 'server-ffmpeg-v4', fingerprintStatus: 'collected' });

    cached = Buffer.from(JSON.stringify({ ...original, assets: [{ ...original.assets[0], revisionHash: 'c'.repeat(64) }] })).toString('base64');
    await expect(cacheRecoveredPhotoFingerprints(driver as never, 'helper', original, recovered, new AbortController().signal)).rejects.toThrow(/revisions changed/);
    expect(driver.pushFile).toHaveBeenCalledTimes(1);
  });

  it('caches exact resource SHA evidence without promoting an insufficient short asset', async () => {
    const shortInventory: PhotoLibraryInventoryManifest = {
      ...inventory,
      inventoryRunId: 'aaaaaaaa',
      assets: [{ ...inventory.assets[0]!, durationSeconds: 0.5667 }],
    };
    vi.mocked(extractVideoVisualFingerprint).mockResolvedValueOnce({ durationSeconds: 0.5667, frames: [
      { atSeconds: 0.1, hash: '1111111111111111', pHash: '1111111111111111', squarePHash: '1111111111111111', informative: false },
      { atSeconds: 0.28, hash: '2222222222222222', pHash: '2222222222222222', squarePHash: '2222222222222222', informative: false },
      { atSeconds: 0.47, hash: '3333333333333333', pHash: '3333333333333333', squarePHash: '3333333333333333', informative: false },
    ] } as never);
    const recovered = await recoverPhotoResourceFingerprints(
      driverFor(false) as never, 'helper', shortInventory, new AbortController().signal,
    );
    expect(recovered.assets[0]).toMatchObject({ fingerprintStatus: 'failed',
      fingerprintEvidence: { source: 'photos-resource-ffmpeg', verdict: 'insufficient', sha256: expect.stringMatching(/^[a-f0-9]{64}$/u) } });

    let cached = Buffer.from(JSON.stringify(shortInventory)).toString('base64');
    const cacheDriver = {
      $: vi.fn(async () => ({ getText: async () => 'partial:aaaaaaaa:1' })),
      pullFile: vi.fn(async () => cached),
      pushFile: vi.fn(async (_path: string, payload: string) => { cached = payload; }),
    };
    const result = await cacheRecoveredPhotoFingerprints(
      cacheDriver as never, 'helper', shortInventory, recovered, new AbortController().signal,
    );
    expect(result).toMatchObject({ updated: 0, evidenceOnlyUpdated: 1,
      inventory: { coverage: 'partial', fingerprintsComplete: false,
        assets: [{ fingerprintStatus: 'failed', fingerprintError: 'insufficient-informative-frames' }] } });
    const saved = JSON.parse(Buffer.from(cached, 'base64').toString()) as PhotoLibraryInventoryManifest;
    expect(saved.assets[0]?.fingerprintEvidence?.sha256).toBe(recovered.assets[0]?.fingerprintEvidence?.sha256);
    expect(saved.assets[0]?.fingerprintStatus).toBe('failed');
    expect(saved.coverage).toBe('partial');
    expect(validateManifest(saved).fingerprintsComplete).toBe(false);
  });
});
