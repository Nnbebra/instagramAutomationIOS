import { describe, expect, it, vi } from 'vitest';
import { acceptMediaSeederPhotosPermission, assertAddressedPhotosInventory, assertPublishableInventory, matchVideoToPhotosInventory, normalizePhotoLibraryScope, requirePhotoLibraryScope, resolveIphoneHotspotPeer, resolveMediaSeederPeerAddress, scanPhotoLibraryInventory, validateManifest, validateMediaSeederExportResult, validateMediaSeederImportResult } from './device-media-inventory.js';
import { compareMediaIdentity } from './media-identity.js';

const valid = {
  inventoryRunId: 'inventory-test-run',
  version: 2,
  fingerprintAlgorithm: 'temporal-dhash-phash-v2',
  source: 'photos-library',
  coverage: 'partial',
  authorization: 'authorized',
  observedCount: 1,
  expectedCount: 1,
  libraryStable: true,
  fingerprintsComplete: false,
  assets: [{ localIdentifier: 'asset/1', revisionHash: 'a'.repeat(64), creationDate: null, modificationDate: null, durationSeconds: 12, pixelWidth: 1080, pixelHeight: 1920, mediaSubtypes: 0, fingerprintStatus: 'not-collected', frameFingerprints: [] }],
  scannedAt: '2026-11-03T11:00:00.000Z',
} as const;

describe('MediaSeeder device network fallback', () => {
  it('matches an addressed Photos resource by its verified exact hash', () => {
    const frames = ['0123456789abcdef', 'fedcba9876543210', '0f0f0f0f0f0f0f0f']
      .map((hash, index) => ({ atSeconds: [1, 6, 11][index]!, hash, informative: true }));
    const otherFrames = ['aaaaaaaaaaaaaaaa', '5555555555555555', '0000000000000000']
      .map((hash, index) => ({ atSeconds: [1, 6, 11][index]!, hash, informative: true }));
    const sha256 = 'a'.repeat(64);
    const inventory = validateManifest({ ...valid, coverage: 'complete', fingerprintsComplete: true,
      enumerationEvidence: 'stable-revisions-v1', assets: [{ ...valid.assets[0], localIdentifier: 'imported/1',
        fingerprintStatus: 'collected', frameFingerprints: otherFrames,
        fingerprintEvidence: { source: 'photos-resource-ffmpeg', sha256, resourceType: 'original-video' } }] });
    const source = { sha256, durationSeconds: 12, frames, coverage: 'complete' as const };
    expect(matchVideoToPhotosInventory(source, inventory, 'imported/1', { verifyAddressedAssetOnly: true }).verdict).toBe('match');
    expect(matchVideoToPhotosInventory({ ...source, sha256: 'b'.repeat(64) }, inventory, 'imported/1',
      { verifyAddressedAssetOnly: true }).verdict).not.toBe('match');
  });
  it('selects the iPhone hotspot interface only when exactly one is available', () => {
    const hotspot = { address: '172.20.10.2', family: 'IPv4', internal: false, netmask: '255.255.255.240', mac: '00:00:00:00:00:00', cidr: '172.20.10.2/28' } as const;
    expect(resolveIphoneHotspotPeer({ wifi: [hotspot] })).toBe('172.20.10.1');
    expect(resolveIphoneHotspotPeer({ wifi: [{ ...hotspot, address: '192.168.1.2' }] })).toBeUndefined();
    expect(resolveIphoneHotspotPeer({ wifi: [hotspot], other: [{ ...hotspot, address: '172.20.10.3' }] })).toBeUndefined();
  });

  it('resolves the iPad LAN address from WDA even when Appium uses a loopback proxy', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ value: { ios: { ip: '192.168.1.39' } } }) });
    vi.stubGlobal('fetch', fetchMock);
    try {
      await expect(resolveMediaSeederPeerAddress('http://127.0.0.1:8101')).resolves.toBe('192.168.1.39');
      expect(fetchMock).toHaveBeenCalledWith(new URL('http://127.0.0.1:8101/status'), expect.objectContaining({ signal: expect.any(AbortSignal) }));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('fails closed when WDA does not report a private IPv4 device address', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ value: { ios: { ip: '127.0.0.1' } } }) });
    vi.stubGlobal('fetch', fetchMock);
    try {
      await expect(resolveMediaSeederPeerAddress('http://127.0.0.1:8101')).resolves.toBeUndefined();
      await expect(resolveMediaSeederPeerAddress(undefined)).resolves.toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('Photos inventory manifest', () => {
  it('requires a verifiable newest-20 boundary and binds the requested scope', () => {
    const scope = { kind: 'recent-videos' as const, count: 20 };
    const twenty = Array.from({ length: 20 }, (_, index) => ({ ...valid.assets[0], localIdentifier: `asset/${index}` }));
    const scoped = validateManifest({ ...valid, scope, assets: twenty, observedCount: 20, expectedCount: 20, sourceTotalCount: 112,
      recentBoundaryEvidence: 'unique-creation-date-v1' });
    // A 112-video source can report only the newest 20 in this scope.
    expect(() => requirePhotoLibraryScope(scoped, scope)).not.toThrow();
    expect(() => requirePhotoLibraryScope(scoped, { kind: 'full-library' })).toThrow(/scope differs/);
    expect(() => validateManifest({ ...valid, scope, sourceTotalCount: 112,
      recentBoundaryEvidence: 'unique-creation-date-v1' })).toThrow(/stable count/);
    expect(() => validateManifest({ ...valid, scope, sourceTotalCount: 1 })).toThrow(/boundary/);
    expect(() => normalizePhotoLibraryScope({ kind: 'recent-videos', count: 21 })).toThrow(/invalid/);
  });
  it('binds exported data to the requested Photos asset, revision and bounded file', () => {
    const request = { requestId: '12345678-1234-4234-9234-123456789abc', localIdentifier: 'asset/1', revisionHash: 'a'.repeat(64) };
    const result = { ...request, fileName: `export-${request.requestId}.video`, bytes: 123, sha256: 'b'.repeat(64), resourceType: 'original-video' };
    expect(validateMediaSeederExportResult(result, request)).toEqual(result);
    expect(() => validateMediaSeederExportResult({ ...result, localIdentifier: 'asset/2' }, request)).toThrow(/different asset/);
    expect(() => validateMediaSeederExportResult({ ...result, revisionHash: 'c'.repeat(64) }, request)).toThrow(/different asset/);
    expect(() => validateMediaSeederExportResult({ ...result, fileName: '../outside' }, request)).toThrow(/filename/);
    expect(() => validateMediaSeederExportResult({ ...result, bytes: 64 * 1024 * 1024 + 1 }, request)).toThrow(/size/);
    expect(() => validateMediaSeederExportResult({ ...result, sha256: 'invalid' }, request)).toThrow(/checksum/);
    expect(() => validateMediaSeederExportResult({ ...result, resourceType: 'unknown' }, request)).toThrow(/provenance/);
  });
  it('accepts only the MediaSeeder full-library prompt, never an unrelated alert', async () => {
    const driver = {
      getAlertText: vi.fn(async () => 'Приложение «MediaSeeder» запрашивает доступ к Фото.'),
      executeScript: vi.fn(async (_command: string, args: unknown[]) =>
        (args[0] as { action: string }).action === 'getButtons' ? ['Не разрешать', 'Разрешить доступ ко всем фото'] : null),
    };
    expect(await acceptMediaSeederPhotosPermission(driver as never)).toBe(true);
    expect(driver.executeScript).toHaveBeenLastCalledWith('mobile: alert', [{ action: 'accept', buttonLabel: 'Разрешить доступ ко всем фото' }]);
    driver.getAlertText.mockResolvedValueOnce('Another app requests Photos access');
    expect(await acceptMediaSeederPhotosPermission(driver as never)).toBe(false);
    expect(driver.executeScript).toHaveBeenCalledTimes(2);
  });
  it('accepts a structurally valid partial inventory', () => {
    expect(validateManifest(valid).assets).toHaveLength(1);
  });

  it('validates MediaSeeder cache-reuse counts and preserves them for cold/warm measurements', () => {
    expect(validateManifest({ ...valid, cacheReusedCount: 1 }).cacheReusedCount).toBe(1);
    expect(() => validateManifest({ ...valid, cacheReusedCount: -1 })).toThrow(/cache reuse count/);
    expect(() => validateManifest({ ...valid, cacheReusedCount: 2 })).toThrow(/cache reuse count/);
    expect(() => validateManifest({ ...valid, cacheReusedCount: 1.5 })).toThrow(/cache reuse count/);
  });

  it('records a full stable enumeration independently from unavailable frame evidence', () => {
    const partial = validateManifest({ ...valid, enumerationEvidence: 'stable-revisions-v1' });
    expect(partial.enumerationEvidence).toBe('stable-revisions-v1');
    expect(partial.coverage).toBe('partial');
    expect(() => assertPublishableInventory(partial)).not.toThrow();
    expect(matchVideoToPhotosInventory({ durationSeconds: 12, frames: [], coverage: 'unavailable' }, partial).verdict).toBe('unavailable');
    expect(() => validateManifest({ ...valid, enumerationEvidence: 'stable-revisions-v1', libraryStable: false })).toThrow(/contradicts/);
    expect(() => validateManifest({ ...valid, enumerationEvidence: 'stable-revisions-v1', authorization: 'limited' })).toThrow(/contradicts/);
    expect(() => validateManifest({ ...valid, enumerationEvidence: 'stable-revisions-v1', cancelled: true })).toThrow(/contradicts/);
  });

  it('keeps a candidate ambiguous when even a very short unknown asset could be a trim', () => {
    const frames = [
      { atSeconds: 0.5, hash: '0000000000000000', informative: true },
      { atSeconds: 2.5, hash: '1111111111111111', informative: true },
      { atSeconds: 4.5, hash: '00000000ffffffff', informative: true },
      { atSeconds: 6.5, hash: 'ffffffff00000000', informative: true },
    ];
    const inventory = validateManifest({
      ...valid,
      coverage: 'partial',
      enumerationEvidence: 'stable-revisions-v1',
      observedCount: 2,
      expectedCount: 2,
      assets: [
        { ...valid.assets[0], localIdentifier: 'asset/match', durationSeconds: 8, fingerprintStatus: 'collected', frameFingerprints: frames },
        { ...valid.assets[0], localIdentifier: 'asset/short-unknown', durationSeconds: 0.5667, fingerprintStatus: 'failed', frameFingerprints: [] },
      ],
    });
    expect(() => assertPublishableInventory(inventory)).not.toThrow();
    expect(matchVideoToPhotosInventory({ durationSeconds: 8, frames, coverage: 'complete' }, inventory))
      .toMatchObject({ verdict: 'ambiguous', localIdentifiers: ['asset/match'] });
  });

  it('uses an exact source SHA to identify an otherwise unreadable Photos asset', () => {
    const frames = [
      { atSeconds: 0.08, hash: '0000000000000000', informative: true },
      { atSeconds: 0.25, hash: '1111111111111111', informative: true },
      { atSeconds: 0.47, hash: '00000000ffffffff', informative: true },
    ];
    const sha256 = 'a'.repeat(64);
    const inventory = validateManifest({
      ...valid,
      enumerationEvidence: 'stable-revisions-v1',
      assets: [{ ...valid.assets[0], fingerprintStatus: 'failed', frameFingerprints: [], fingerprintEvidence: {
        source: 'photos-resource-ffmpeg', sha256, resourceType: 'original-video', durationSeconds: 0.5667,
        verdict: 'insufficient', frameFingerprints: [],
      } }],
    });
    expect(matchVideoToPhotosInventory({ sha256, durationSeconds: 0.5667, frames, coverage: 'complete' }, inventory))
      .toMatchObject({ verdict: 'match', localIdentifiers: ['asset/1'] });
    expect(matchVideoToPhotosInventory({ sha256: 'b'.repeat(64), durationSeconds: 8, frames, coverage: 'complete' }, inventory))
      .toMatchObject({ verdict: 'ambiguous', localIdentifiers: [] });
  });

  it('keeps a stable-inventory candidate ambiguous when an unknown asset could match', () => {
    const frames = [
      { atSeconds: 0.5, hash: '0000000000000000', informative: true },
      { atSeconds: 2.5, hash: '1111111111111111', informative: true },
      { atSeconds: 4.5, hash: '00000000ffffffff', informative: true },
      { atSeconds: 6.5, hash: 'ffffffff00000000', informative: true },
    ];
    const inventory = validateManifest({
      ...valid,
      coverage: 'partial',
      enumerationEvidence: 'stable-revisions-v1',
      observedCount: 2,
      expectedCount: 2,
      assets: [
        { ...valid.assets[0], localIdentifier: 'asset/match', durationSeconds: 8, fingerprintStatus: 'collected', frameFingerprints: frames },
        { ...valid.assets[0], localIdentifier: 'asset/unknown', durationSeconds: 7.5, fingerprintStatus: 'failed', frameFingerprints: [] },
      ],
    });
    expect(matchVideoToPhotosInventory({ durationSeconds: 8, frames, coverage: 'complete' }, inventory))
      .toMatchObject({ verdict: 'ambiguous', localIdentifiers: ['asset/match'] });
  });

  it('rejects limited access labeled as complete', () => {
    expect(() => validateManifest({ ...valid, coverage: 'complete', fingerprintsComplete: true, authorization: 'limited' })).toThrow(/cannot report complete/);
  });

  it('rejects incomplete counts, missing local identifiers, and invalid metadata', () => {
    expect(() => validateManifest({ ...valid, observedCount: 2 })).toThrow(/count does not match/);
    expect(() => validateManifest({ ...valid, assets: [{ ...valid.assets[0], localIdentifier: '' }], observedCount: 1 })).toThrow(/without a local identifier/);
    expect(() => validateManifest({ ...valid, assets: [{ ...valid.assets[0], durationSeconds: NaN }] })).toThrow(/invalid media metadata/);
    expect(() => validateManifest({
      ...valid,
      assets: [{ ...valid.assets[0], frameFingerprints: [{ atSeconds: 1, hash: '1234567890abcdef', pHash: 'invalid', informative: true }] }],
    })).toThrow(/invalid perceptual frame hash/);
  });

  it('accepts independent Photo frames when pHash stays stable but other hash channels vary', () => {
    const frameFingerprints = [
      { atSeconds: 0.3, hash: '1510202d56485011', pHash: 'a2f73304f11dc89d', squarePHash: 'a6f2264cf00dd99d', informative: true },
      { atSeconds: 1.0, hash: '1110200056000008', pHash: 'a2f73304f11dc89d', squarePHash: 'a6f2260cf80dd99d', informative: true },
      { atSeconds: 1.7, hash: '2110200056000008', pHash: 'a2f73304f11dc89d', squarePHash: 'a6f2260cf00dd99d', informative: true },
    ];
    const manifest = validateManifest({ ...valid, coverage: 'complete', fingerprintsComplete: true,
      enumerationEvidence: 'stable-revisions-v1', assets: [{ ...valid.assets[0], fingerprintStatus: 'collected', frameFingerprints }] });
    expect(() => assertPublishableInventory(manifest)).not.toThrow();
  });

  it('fails closed on partial library coverage or any asset without content fingerprints', () => {
    expect(() => assertPublishableInventory(undefined)).toThrow(/full-library Photos enumeration is unavailable/);
    const partial = validateManifest({ ...valid, coverage: 'partial', authorization: 'limited' });
    expect(() => assertPublishableInventory(partial)).toThrow(/full-library Photos enumeration is unavailable/);
    expect(() => assertPublishableInventory(validateManifest(valid))).toThrow(/full-library Photos enumeration is unavailable/);
    expect(() => validateManifest({ ...valid, coverage: 'complete', fingerprintsComplete: true })).toThrow(/fingerprint coverage flag/);
    const frameFingerprints = ['1234567890abcdef', 'fedcba0987654321', 'f0f0f0f0f0f0f0f0']
      .map((hash, atSeconds) => ({ atSeconds, hash, informative: true }));
    const complete = { ...valid, coverage: 'complete', fingerprintsComplete: true, assets: [{ ...valid.assets[0], fingerprintStatus: 'collected', frameFingerprints }] };
    const verified = validateManifest(complete);
    expect(() => assertPublishableInventory(verified)).not.toThrow();
    expect(() => validateManifest({ ...complete, cancelled: true })).toThrow(/complete without stable counts/);
    const repeated = frameFingerprints.map(frame => ({ ...frame, hash: '1234567890abcdef', pHash: '1234567890abcdef', squarePHash: '1234567890abcdef' }));
    expect(() => validateManifest({ ...complete, assets: [{ ...complete.assets[0], frameFingerprints: repeated }] }))
      .toThrow(/three distinct informative frames/);
    const legacyPartial = validateManifest({ ...complete, coverage: 'partial', assets: [{ ...complete.assets[0], frameFingerprints: repeated }] });
    expect(legacyPartial.fingerprintsComplete).toBe(false);
    expect(legacyPartial.assets[0]).toMatchObject({ fingerprintStatus: 'failed', fingerprintError: 'insufficient-distinct-temporal-evidence' });
  });

  it('keeps an addressed import ambiguous while any other Photos asset has no frames', () => {
    const frames = ['0123456789abcdef', 'fedcba9876543210', '0f0f0f0f0f0f0f0f']
      .map((hash, index) => ({ atSeconds: [1, 6, 11][index]!, hash, informative: true }));
    const inventory = validateManifest({ ...valid, coverage: 'partial', fingerprintsComplete: false,
      enumerationEvidence: 'stable-revisions-v1',
      observedCount: 2, expectedCount: 2, assets: [
        { ...valid.assets[0], localIdentifier: 'imported/1', fingerprintStatus: 'collected', frameFingerprints: frames },
        { ...valid.assets[0], localIdentifier: 'unrelated/2', fingerprintStatus: 'failed', frameFingerprints: [] },
      ] });
    expect(() => assertAddressedPhotosInventory(inventory)).not.toThrow();
    expect(() => assertPublishableInventory(inventory)).not.toThrow();
    const source = { durationSeconds: 12, frames, coverage: 'complete' as const };
    expect(matchVideoToPhotosInventory(source, inventory).verdict).toBe('ambiguous');
    expect(matchVideoToPhotosInventory(source, inventory, 'imported/1')).toMatchObject({
      verdict: 'ambiguous', localIdentifiers: ['imported/1'],
      reason: expect.stringContaining('could not be ruled out'),
    });
    expect(matchVideoToPhotosInventory(source, inventory, 'unrelated/2').verdict).toBe('unavailable');
    expect(matchVideoToPhotosInventory(source, inventory, 'imported/1', { verifyAddressedAssetOnly: true }))
      .toMatchObject({ verdict: 'match', localIdentifiers: ['imported/1'] });
    expect(matchVideoToPhotosInventory(source, inventory, 'unrelated/2', { verifyAddressedAssetOnly: true }).verdict).toBe('unavailable');
    expect(matchVideoToPhotosInventory(source, inventory, undefined, { verifyAddressedAssetOnly: true }).verdict).toBe('ambiguous');
    expect(() => assertAddressedPhotosInventory({ ...inventory, enumerationEvidence: undefined })).toThrow();
  });

  it('accepts an addressed import only when every other Photos asset is proven different', () => {
    const frames = ['0123456789abcdef', 'fedcba9876543210', '0f0f0f0f0f0f0f0f']
      .map((hash, index) => ({ atSeconds: [1, 6, 11][index]!, hash, informative: true }));
    const differentFrames = ['aaaaaaaaaaaaaaaa', '5555555555555555', '0000000000000000']
      .map((hash, index) => ({ atSeconds: [1, 6, 11][index]!, hash, informative: true }));
    const inventory = validateManifest({ ...valid, coverage: 'complete', fingerprintsComplete: true,
      enumerationEvidence: 'stable-revisions-v1',
      observedCount: 2, expectedCount: 2, assets: [
        { ...valid.assets[0], localIdentifier: 'imported/1', fingerprintStatus: 'collected', frameFingerprints: frames },
        { ...valid.assets[0], localIdentifier: 'other/2', fingerprintStatus: 'collected', frameFingerprints: differentFrames },
      ] });
    const result = matchVideoToPhotosInventory({ durationSeconds: 12, frames, coverage: 'complete' }, inventory, 'imported/1');
    expect(result).toMatchObject({ verdict: 'match', localIdentifiers: ['imported/1'] });
  });

  it('blocks an addressed import if another collected asset also matches', () => {
    const frames = ['0123456789abcdef', 'fedcba9876543210', '0f0f0f0f0f0f0f0f']
      .map((hash, index) => ({ atSeconds: [1, 6, 11][index]!, hash, informative: true }));
    const inventory = validateManifest({ ...valid, coverage: 'complete', fingerprintsComplete: true,
      enumerationEvidence: 'stable-revisions-v1',
      observedCount: 2, expectedCount: 2, assets: [
        { ...valid.assets[0], localIdentifier: 'imported/1', fingerprintStatus: 'collected', frameFingerprints: frames },
        { ...valid.assets[0], localIdentifier: 'duplicate/2', fingerprintStatus: 'collected', frameFingerprints: frames },
      ] });
    expect(matchVideoToPhotosInventory({ durationSeconds: 12, frames, coverage: 'complete' }, inventory, 'imported/1'))
      .toMatchObject({ verdict: 'ambiguous', localIdentifiers: ['imported/1', 'duplicate/2'] });
  });

  it('waits for a fresh terminal request and ignores the preceding scan result', async () => {
    const old = 'complete:aaaa:1';
    const getText = vi.fn().mockResolvedValueOnce(old).mockResolvedValueOnce(old)
      .mockResolvedValueOnce('scanning:bbbb:0/1').mockResolvedValueOnce('partial:bbbb:1');
    const driver = {
      $: vi.fn(async (selector: string) => selector === '~inventory.status' ? { getText }
        : { waitForDisplayed: async () => {}, click: async () => {} }),
      executeScript: vi.fn(async () => {}),
      pullFile: vi.fn(async () => Buffer.from(JSON.stringify({ ...valid, inventoryRunId: 'bbbb' })).toString('base64')),
    };
    const result = await scanPhotoLibraryInventory(driver as never, 'helper', new AbortController().signal);
    expect(result.inventoryRunId).toBe('bbbb');
    expect(getText).toHaveBeenCalledTimes(4);
    expect(driver.pullFile).toHaveBeenCalledTimes(1);
  });

  it('relaunches MediaSeeder with an exact recent scope and rejects a full-library response', async () => {
    const scope = { kind: 'recent-videos' as const, count: 20 };
    const getText = vi.fn().mockResolvedValueOnce('not-scanned')
      .mockResolvedValueOnce('scanning:bbbb:0/20').mockResolvedValueOnce('partial:bbbb:20');
    const driver = {
      $: vi.fn(async (selector: string) => selector === '~inventory.status' ? { getText }
        : { waitForDisplayed: async () => {}, click: async () => {} }),
      executeScript: vi.fn(async () => {}),
      pullFile: vi.fn(async () => Buffer.from(JSON.stringify({ ...valid, inventoryRunId: 'bbbb',
        assets: Array.from({ length: 20 }, (_, index) => ({ ...valid.assets[0], localIdentifier: `asset/${index}` })),
        observedCount: 20, expectedCount: 20, sourceTotalCount: 112,
        scope, recentBoundaryEvidence: 'unique-creation-date-v1' })).toString('base64')),
    };
    await expect(scanPhotoLibraryInventory(driver as never, 'helper', new AbortController().signal,
      undefined, undefined, scope)).resolves.toMatchObject({ scope, observedCount: 20 });
    expect(driver.executeScript).toHaveBeenCalledWith('mobile: launchApp', [{ bundleId: 'helper',
      arguments: ['--inventory-recent-count=20'] }]);

    getText.mockReset().mockResolvedValueOnce('not-scanned')
      .mockResolvedValueOnce('scanning:cccc:0/20').mockResolvedValueOnce('partial:cccc:20');
    driver.pullFile.mockResolvedValueOnce(Buffer.from(JSON.stringify({ ...valid,
      inventoryRunId: 'cccc', observedCount: 20, expectedCount: 20,
      assets: Array.from({ length: 20 }, (_, index) => ({ ...valid.assets[0], localIdentifier: `asset/${index}` }))
    })).toString('base64'));
    await expect(scanPhotoLibraryInventory(driver as never, 'helper', new AbortController().signal,
      undefined, undefined, scope)).rejects.toThrow(/scope differs/);
  });

  it('accepts the explicit Photos prompt while a newly installed helper still says not-scanned', async () => {
    const requestId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const order: string[] = [];
    const getText = vi.fn()
      .mockImplementationOnce(async () => { order.push('previous-status'); return 'not-scanned'; })
      .mockImplementationOnce(async () => { order.push('scanning-status'); return `scanning:${requestId}:starting`; })
      .mockImplementationOnce(async () => { order.push('terminal-status'); return `partial:${requestId}:1`; });
    const driver = {
      $: vi.fn(async (selector: string) => selector === '~inventory.status' ? { getText }
        : { waitForDisplayed: async () => {}, click: async () => { order.push('scan-click'); } }),
      getAlertText: vi.fn(async () => { order.push('photos-alert'); return 'Приложение «MediaSeeder» запрашивает доступ к Фото.'; }),
      executeScript: vi.fn(async (command: string, args?: unknown[]) => {
        if (command === 'mobile: alert' && (args?.[0] as { action?: string })?.action === 'getButtons') {
          return ['Не разрешать', 'Разрешить доступ ко всем фото'];
        }
        if (command === 'mobile: alert') order.push('allow-full-photos');
        return undefined;
      }),
      pullFile: vi.fn(async () => Buffer.from(JSON.stringify({ ...valid, inventoryRunId: requestId })).toString('base64')),
    };

    await scanPhotoLibraryInventory(driver as never, 'helper', new AbortController().signal);

    expect(order).toEqual(['previous-status', 'scan-click', 'photos-alert', 'allow-full-photos', 'scanning-status', 'terminal-status']);
  });

  it('sends cancellation when the run stops between status polls and waits for the terminal status', async () => {
    const controller = new AbortController();
    const getText = vi.fn().mockResolvedValueOnce('not-scanned')
      .mockImplementationOnce(async () => {
        setTimeout(() => controller.abort(), 1);
        return 'scanning:bbbb:0/1';
      }).mockResolvedValueOnce('partial:bbbb:1');
    const cancel = vi.fn(async () => {});
    const driver = {
      $: vi.fn(async (selector: string) => {
        if (selector === '~inventory.status') return { getText };
        if (selector === '~inventory.cancel') return { click: cancel };
        return { waitForDisplayed: async () => {}, click: async () => {} };
      }),
      executeScript: vi.fn(async () => {}),
      pullFile: vi.fn(),
    };
    await expect(scanPhotoLibraryInventory(driver as never, 'helper', controller.signal)).rejects.toThrow(/Run stopped by user/);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(getText).toHaveBeenCalledTimes(3);
    expect(driver.pullFile).not.toHaveBeenCalled();
  });

  it('matches an imported source to one Photos asset and refuses duplicate or partial matches', () => {
    const frames = [
      { atSeconds: 0.5, hash: '0000000000000000', informative: true },
      { atSeconds: 1.5, hash: '1111111111111111', informative: true },
      { atSeconds: 2.5, hash: '00000000ffffffff', informative: true },
      { atSeconds: 3.5, hash: 'ffffffff00000000', informative: true },
    ];
    const complete = validateManifest({
      ...valid, coverage: 'complete', fingerprintsComplete: true,
      assets: [{ ...valid.assets[0], fingerprintStatus: 'collected', frameFingerprints: frames }],
    });
    const video = { durationSeconds: 4, frames, coverage: 'complete' as const };
    expect(matchVideoToPhotosInventory(video, complete).verdict).toBe('match');
    expect(matchVideoToPhotosInventory(video, { ...complete, coverage: 'partial' }).verdict).toBe('unavailable');
    const duplicateAssets = validateManifest({ ...complete, observedCount: 2, expectedCount: 2, assets: [complete.assets[0]!, { ...complete.assets[0]!, localIdentifier: 'asset/2' }] });
    expect(matchVideoToPhotosInventory(video, duplicateAssets).verdict).toBe('ambiguous');
  });

  it('does not identify a single match while another asset remains ambiguous', () => {
    const frames = [
      { atSeconds: 0.5, hash: '0000000000000000', informative: true },
      { atSeconds: 1.5, hash: '1111111111111111', informative: true },
      { atSeconds: 2.5, hash: '00000000ffffffff', informative: true },
      { atSeconds: 3.5, hash: 'ffffffff00000000', informative: true },
    ];
    const uncertainFrames = frames.map(frame => ({
      ...frame,
      hash: (BigInt(`0x${frame.hash}`) ^ 0x7fffn).toString(16).padStart(16, '0'),
    }));
    const video = { durationSeconds: 4, frames, coverage: 'complete' as const };
    expect(compareMediaIdentity(video, { durationSeconds: 4, frames: uncertainFrames, coverage: 'complete' }).verdict).toBe('ambiguous');
    const asset = { ...valid.assets[0], durationSeconds: 4, fingerprintStatus: 'collected', frameFingerprints: frames };
    const inventory = validateManifest({
      ...valid, coverage: 'complete', fingerprintsComplete: true, observedCount: 2, expectedCount: 2,
      assets: [asset, { ...asset, localIdentifier: 'asset/2', frameFingerprints: uncertainFrames }],
    });
    expect(matchVideoToPhotosInventory(video, inventory)).toMatchObject({ verdict: 'ambiguous', localIdentifiers: ['asset/1'] });
  });

  it('binds MediaSeeder import results to the exact request, bytes, and created Photos asset', () => {
    const request = { requestId: 'request-a', fileName: 'clip.mp4', sha256: 'a'.repeat(64) };
    const result = { ...request, status: 'success', localIdentifier: 'photos/local-id' };
    expect(validateMediaSeederImportResult(result, request).localIdentifier).toBe('photos/local-id');
    expect(() => validateMediaSeederImportResult({ ...result, requestId: 'request-b' }, request)).toThrow(/different request/);
    expect(() => validateMediaSeederImportResult({ ...result, fileName: 'other.mp4' }, request)).toThrow(/different file/);
    expect(() => validateMediaSeederImportResult({ ...result, sha256: 'b'.repeat(64) }, request)).toThrow(/checksum/);
    expect(() => validateMediaSeederImportResult({ ...result, localIdentifier: '' }, request)).toThrow(/localIdentifier/);
    expect(() => validateMediaSeederImportResult({ requestId: request.requestId, status: 'failed', error: 'denied' }, request)).toThrow(/denied/);
  });
});
