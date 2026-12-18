import { describe, expect, it, vi } from 'vitest';
import {
  auditStartupPublicationQueueForProfile,
  auditStartupQueueBeforeWarmup,
  collectStartupPublicationQueue,
  reconcilePhotosInventoryWithQueue,
  runWarmupPublishStartupPreflight,
  type StartupPublicationQueueSnapshot,
} from './publication-queue-preflight.js';
import type { PhotoLibraryInventoryManifest } from './device-media-inventory.js';
import type { InstagramPickerCoverage } from './instagram-picker-inventory.js';
import type { VideoVault, VideoVaultRecord } from './video-vault.js';

const sha = 'a'.repeat(64);
const frames = [
  { atSeconds: 0.5, hash: '0123456789abcdef', pHash: '0123456789abcdef', squarePHash: '0123456789abcdef', informative: true },
  { atSeconds: 1.5, hash: 'fedcba9876543210', pHash: 'fedcba9876543210', squarePHash: 'fedcba9876543210', informative: true },
  { atSeconds: 2.5, hash: '0f0f0f0f0f0f0f0f', pHash: '0f0f0f0f0f0f0f', squarePHash: '0f0f0f0f0f0f0f0f', informative: true },
];

function queuedVideo(overrides: Partial<VideoVaultRecord> = {}): VideoVaultRecord {
  return {
    id: 1, videoId: 'queued-1', fileName: 'clip.mp4', filePath: 'video-queue/clip.mp4',
    fileSizeBytes: 1024, fileHashSha256: sha, durationSeconds: 3, durationLabel: '0:03',
    width: 1080, height: 1920, rotationDegrees: null, geometrySource: 'ffmpeg',
    visualHash: '0123456789abcdef', squareVisualHash: '0123456789abcdef', colorSignature: [],
    frameFingerprints: frames, status: 'queued', uploadedVia: 'filesystem', createdAt: '2026-11-12T10:00:00.000Z',
    ...overrides,
  };
}

function photosInventory(overrides: Partial<PhotoLibraryInventoryManifest> = {}): PhotoLibraryInventoryManifest {
  return {
    inventoryRunId: 'photos-run', version: 2, fingerprintAlgorithm: 'temporal-dhash-phash-v2',
    source: 'photos-library', scope: { kind: 'full-library' }, coverage: 'complete', authorization: 'authorized',
    observedCount: 1, expectedCount: 1, libraryStable: true, enumerationEvidence: 'stable-revisions-v1',
    fingerprintsComplete: false, assets: [{ localIdentifier: 'photo-local-id', revisionHash: 'b'.repeat(64),
      creationDate: null, modificationDate: null, durationSeconds: 3, pixelWidth: 1080, pixelHeight: 1920,
      mediaSubtypes: 0, fingerprintStatus: 'collected', frameFingerprints: frames,
      fingerprintEvidence: { source: 'photos-resource-ffmpeg', sha256: sha, resourceType: 'original-video', durationSeconds: 3, verdict: 'collected', frameFingerprints: frames } }],
    scannedAt: '2026-11-12T10:00:00.000Z', ...overrides,
  };
}

function pickerInventory(): InstagramPickerCoverage {
  return { coverage: 'complete', reason: 'terminal boundary verified', tiles: [{ ordinal: 0, kind: 'video', name: 'clip', label: '0:03',
    durationSeconds: 3, creationDay: null, fullyVisible: true, selectable: true, x: 0, y: 0, width: 100, height: 100,
    identityOutcome: { verdict: 'unknown', reason: 'video-preview-not-collected' } }] };
}

function queueSnapshot(video = queuedVideo()): StartupPublicationQueueSnapshot {
  return { runId: 'warmup-run', deviceId: 'ipad-5th-gen', directory: 'video-queue',
    capturedAt: '2026-11-12T10:00:00.000Z', importedCount: 1, generationSha256: 'c'.repeat(64),
    items: [{ video, sourceStatus: 'ready-for-identity-check', reason: 'source evidence valid' }] };
}

describe('warmup + publish queue preflight', () => {
  it('syncs the queue before device inventories and completes account queue checks before releasing warmup', async () => {
    const events: string[] = [];
    const result = await runWarmupPublishStartupPreflight({
      catalogQueue: async () => { events.push('queue-sync'); return queueSnapshot(); },
      scanPhotos: async () => { events.push('photos'); },
      detectActiveProfile: async () => { events.push('active-profile'); return 'target'; },
      scanPicker: async () => { events.push('picker'); },
    });
    expect(result.queue?.items).toHaveLength(1);
    await auditStartupQueueBeforeWarmup({
      profileIds: ['target', 'second'],
      auditProfile: async profile => { events.push(`queue-audit:${profile}`); },
      enterWarmupBarrier: async () => { events.push('warmup'); },
    });
    expect(events).toEqual(['queue-sync', 'photos', 'active-profile', 'picker', 'queue-audit:target', 'queue-audit:second', 'warmup']);
  });

  it('keeps device inventories independent after queue sync failure and reports a publication blocker', async () => {
    const events: string[] = [];
    const onQueueError = vi.fn((reason: string) => events.push(`blocked:${reason}`));
    const result = await runWarmupPublishStartupPreflight({
      catalogQueue: async () => { events.push('queue-sync'); throw new Error('queue unavailable'); },
      scanPhotos: async () => { events.push('photos'); },
      detectActiveProfile: async () => { events.push('active-profile'); return 'target'; },
      scanPicker: async () => { events.push('picker'); },
      onQueueError,
    });
    expect(result).toMatchObject({ queue: null, queueError: 'queue unavailable', initialActiveProfile: 'target' });
    expect(events).toEqual(['queue-sync', 'blocked:queue unavailable', 'photos', 'active-profile', 'picker']);
  });

  it('snapshots every queued asset and marks incomplete source evidence blocked', async () => {
    const invalid = queuedVideo({ videoId: 'invalid', fileHashSha256: '', frameFingerprints: [] });
    const syncFromDirectory = vi.fn(async () => 1);
    const getVideos = vi.fn(async () => [queuedVideo(), invalid]);
    const snapshot = await collectStartupPublicationQueue({ syncFromDirectory, getVideos } as never,
      { directory: 'video-queue', runId: 'warmup-run', deviceId: 'ipad-5th-gen' });
    expect(syncFromDirectory).toHaveBeenCalledWith('video-queue');
    expect(snapshot.items.map(item => [item.video.videoId, item.sourceStatus])).toEqual([
      ['invalid', 'blocked'], ['queued-1', 'ready-for-identity-check'],
    ]);
    expect(snapshot.generationSha256).toMatch(/^[a-f0-9]{64}$/u);
  });

  it('binds the pre-warmup candidate result to exact Photos and Instagram runs, keeping picker pending without content proof', async () => {
    const checkTemporalDuplicateForProfile = vi.fn(async () => ({ verdict: 'clear' as const, reason: 'complete verified account history', inventoryRunId: 'instagram-run' }));
    const recordInstagramDuplicateGateAudit = vi.fn(async (audit: Record<string, unknown>) => audit);
    const recordMatchEvidence = vi.fn(async (_records: unknown[]) => {});
    const result = await auditStartupPublicationQueueForProfile({
      vault: { checkTemporalDuplicateForProfile, recordInstagramDuplicateGateAudit, recordMatchEvidence } as unknown as VideoVault,
      snapshot: queueSnapshot(), profileId: '@Target', instagramInventoryRunId: 'instagram-run',
      photosInventory: photosInventory(), pickerInventory: pickerInventory(), pickerInventoryRunId: 'picker-run',
      pickerGenerationSha256: 'd'.repeat(64), pickerProfileId: 'target',
    });
    expect(result).toEqual([expect.objectContaining({
      videoId: 'queued-1', profileId: 'target', verdict: 'unknown',
      photosVerdict: 'match', instagramVerdict: 'clear', pickerStatus: 'pending',
      photosReconciliationPersisted: true,
    })]);
    expect(checkTemporalDuplicateForProfile).toHaveBeenCalledWith('target', expect.objectContaining({ sha256: sha }),
      { requiredInventoryRunId: 'instagram-run' });
    expect(recordMatchEvidence).toHaveBeenCalledTimes(1);
    expect(recordInstagramDuplicateGateAudit).toHaveBeenCalledWith(expect.objectContaining({
      profileId: 'target', runId: 'warmup-run', deviceId: 'ipad-5th-gen', phase: 'candidate', verdict: 'unknown',
      matcherEvidence: expect.objectContaining({
        queue: expect.objectContaining({ generationSha256: 'c'.repeat(64) }),
        photos: expect.objectContaining({ inventoryRunId: 'photos-run', verdict: 'match', reconciliationPersisted: true }),
        instagram: expect.objectContaining({ inventoryRunId: 'instagram-run', verdict: 'clear' }),
        picker: expect.objectContaining({ inventoryRunId: 'picker-run', status: 'pending' }),
      }),
    }));
  });

  it('keeps partial Photos or Instagram evidence unknown and blocks a source with insufficient frames', async () => {
    const recordInstagramDuplicateGateAudit = vi.fn(async (audit: Record<string, unknown>) => audit);
    const checkTemporalDuplicateForProfile = vi.fn(async () => ({ verdict: 'unknown' as const, reason: 'partial profile inventory' }));
    const recordMatchEvidence = vi.fn(async (_records: unknown[]) => {});
    const vault = { checkTemporalDuplicateForProfile, recordInstagramDuplicateGateAudit, recordMatchEvidence } as unknown as VideoVault;
    const unknown = await auditStartupPublicationQueueForProfile({
      vault, snapshot: queueSnapshot(), profileId: 'target', instagramInventoryRunId: 'partial-run',
      photosInventory: photosInventory({ coverage: 'partial' }), pickerInventory: pickerInventory(),
      pickerInventoryRunId: 'picker-run', pickerGenerationSha256: 'd'.repeat(64), pickerProfileId: 'target',
    });
    expect(unknown[0]?.verdict).toBe('unknown');
    expect(unknown[0]?.photosVerdict).toBe('match');
    expect(unknown[0]?.instagramVerdict).toBe('unknown');
    expect(unknown[0]?.photosReconciliationPersisted).toBe(true);
    const blocked = await auditStartupPublicationQueueForProfile({
      vault, snapshot: queueSnapshot(queuedVideo({ frameFingerprints: [] })), profileId: 'target',
      instagramInventoryRunId: 'partial-run', photosInventory: photosInventory(), pickerInventory: pickerInventory(),
      pickerInventoryRunId: 'picker-run', pickerGenerationSha256: 'd'.repeat(64), pickerProfileId: 'target',
    });
    expect(blocked[0]?.verdict).toBe('blocked');
    expect(checkTemporalDuplicateForProfile).toHaveBeenCalledTimes(1);
  });

  it('reconciles Photos inventory against queued sources with pairwise and asset-level resolution', () => {
    const assetMatched = {
      localIdentifier: 'asset-match-1',
      revisionHash: 'rev-1',
      creationDate: null,
      modificationDate: null,
      durationSeconds: 3,
      pixelWidth: 1080,
      pixelHeight: 1920,
      mediaSubtypes: 0,
      fingerprintStatus: 'collected' as const,
      frameFingerprints: frames,
      fingerprintEvidence: { source: 'photos-resource-ffmpeg' as const, sha256: sha, resourceType: 'original-video' as const, durationSeconds: 3, verdict: 'collected' as const, frameFingerprints: frames },
    };

    const assetDistinct = {
      localIdentifier: 'asset-distinct-2',
      revisionHash: 'rev-2',
      creationDate: null,
      modificationDate: null,
      durationSeconds: 3,
      pixelWidth: 1080,
      pixelHeight: 1920,
      mediaSubtypes: 0,
      fingerprintStatus: 'collected' as const,
      frameFingerprints: [
        { atSeconds: 0.5, hash: 'ffffffffffffffff', pHash: 'ffffffffffffffff', squarePHash: 'ffffffffffffffff', informative: true },
        { atSeconds: 1.5, hash: 'eeeeeeeeeeeeeeee', pHash: 'eeeeeeeeeeeeeeee', squarePHash: 'eeeeeeeeeeeeeeee', informative: true },
        { atSeconds: 2.5, hash: 'dddddddddddddddd', pHash: 'dddddddddddddddd', squarePHash: 'dddddddddddddddd', informative: true },
      ],
      fingerprintEvidence: { source: 'photos-resource-ffmpeg' as const, sha256: 'e'.repeat(64), resourceType: 'original-video' as const, durationSeconds: 3, verdict: 'collected' as const, frameFingerprints: [] },
    };

    const assetUnavailable = {
      localIdentifier: 'asset-unavail-3',
      revisionHash: 'rev-3',
      creationDate: null,
      modificationDate: null,
      durationSeconds: 3,
      pixelWidth: 1080,
      pixelHeight: 1920,
      mediaSubtypes: 0,
      fingerprintStatus: 'failed' as const,
      fingerprintError: 'insufficient-informative-frames',
      frameFingerprints: [],
    };

    const inv = photosInventory({
      inventoryRunId: 'test-run-123',
      observedCount: 3,
      expectedCount: 3,
      assets: [assetMatched, assetDistinct, assetUnavailable],
    });

    const snapshot = queueSnapshot();
    const result = reconcilePhotosInventoryWithQueue({ snapshot, photosInventory: inv });

    expect(result.photosRunId).toBe('test-run-123');
    expect(result.assetCount).toBe(3);
    expect(result.matchedCount).toBe(1);
    expect(result.unmatchedCount).toBe(1);
    expect(result.unavailableCount).toBe(1);
    expect(result.ambiguousCount).toBe(0);

    const matchRes = result.assets.find(a => a.localIdentifier === 'asset-match-1');
    expect(matchRes).toMatchObject({
      localIdentifier: 'asset-match-1',
      verdict: 'match',
      matchedVideoId: 'queued-1',
    });

    const distinctRes = result.assets.find(a => a.localIdentifier === 'asset-distinct-2');
    expect(distinctRes).toMatchObject({
      localIdentifier: 'asset-distinct-2',
      verdict: 'different',
    });
    expect(distinctRes?.matchedVideoId).toBeUndefined();

    const unavailRes = result.assets.find(a => a.localIdentifier === 'asset-unavail-3');
    expect(unavailRes).toMatchObject({
      localIdentifier: 'asset-unavail-3',
      verdict: 'unavailable',
    });

    // Verify pairwise and per-asset evidence records
    expect(result.evidenceRecords.length).toBe(6); // 3 assets * 1 queue item pairwise + 3 asset-level
    const pairRecords = result.evidenceRecords.filter(r => r.sourceType === 'queued-video');
    expect(pairRecords).toHaveLength(3);
    expect(pairRecords.find(r => r.candidateId === 'asset-match-1')?.verdict).toBe('match');
    expect(pairRecords.find(r => r.candidateId === 'asset-distinct-2')?.verdict).toBe('different');
    expect(pairRecords.find(r => r.candidateId === 'asset-unavail-3')?.verdict).toBe('unavailable');

    const assetRecords = result.evidenceRecords.filter(r => r.sourceType === 'photos-asset');
    expect(assetRecords).toHaveLength(3);
    expect(assetRecords.find(r => r.sourceId === 'asset-match-1')?.verdict).toBe('match');
    expect(assetRecords.find(r => r.sourceId === 'asset-distinct-2')?.verdict).toBe('different');
    expect(assetRecords.find(r => r.sourceId === 'asset-unavail-3')?.verdict).toBe('unavailable');
  });

  it('persists match evidence in auditStartupPublicationQueueForProfile when recordMatchEvidence is provided', async () => {
    const recordInstagramDuplicateGateAudit = vi.fn(async (audit: Record<string, unknown>) => audit);
    const checkTemporalDuplicateForProfile = vi.fn(async () => ({ verdict: 'clear' as const, reason: 'clear', inventoryRunId: 'inst-run' }));
    const recordMatchEvidence = vi.fn(async (_records: unknown[]) => {});

    const vault = {
      checkTemporalDuplicateForProfile,
      recordInstagramDuplicateGateAudit,
      recordMatchEvidence,
    } as unknown as VideoVault;

    await auditStartupPublicationQueueForProfile({
      vault,
      snapshot: queueSnapshot(),
      profileId: 'target',
      instagramInventoryRunId: 'inst-run',
      photosInventory: photosInventory(),
    });

    expect(recordMatchEvidence).toHaveBeenCalledTimes(1);
    const passedRecords = recordMatchEvidence.mock.calls[0]![0] as Array<{ evidenceId: string; verdict: string }>;
    expect(passedRecords.length).toBeGreaterThanOrEqual(2);
    expect(passedRecords.some(r => r.evidenceId.startsWith('photos-pair:'))).toBe(true);
    expect(passedRecords.some(r => r.evidenceId.startsWith('photos-asset:'))).toBe(true);
  });

  it('yields unavailable (not different) when a valid Photos asset is compared against an unavailable queue source', () => {
    const asset = {
      localIdentifier: 'asset-valid-1',
      revisionHash: 'rev-valid-1',
      creationDate: null,
      modificationDate: null,
      durationSeconds: 3,
      pixelWidth: 1080,
      pixelHeight: 1920,
      mediaSubtypes: 0,
      fingerprintStatus: 'collected' as const,
      frameFingerprints: frames,
      fingerprintEvidence: { source: 'photos-resource-ffmpeg' as const, sha256: sha, resourceType: 'original-video' as const, durationSeconds: 3, verdict: 'collected' as const, frameFingerprints: frames },
    };
    const inv = photosInventory({ assets: [asset], observedCount: 1, expectedCount: 1 });
    const blockedQueueVideo = queuedVideo({ videoId: 'blocked-1', fileHashSha256: '', frameFingerprints: [] });
    const snapshot: StartupPublicationQueueSnapshot = {
      runId: 'run-1', deviceId: 'dev-1', directory: 'queue',
      capturedAt: '2026-11-12T10:00:00.000Z', importedCount: 1, generationSha256: 'e'.repeat(64),
      items: [{ video: blockedQueueVideo, sourceStatus: 'blocked', reason: 'Insufficient frame fingerprints' }],
    };
    const result = reconcilePhotosInventoryWithQueue({ snapshot, photosInventory: inv });
    expect(result.assets[0]?.verdict).toBe('unavailable');
    expect(result.unavailableCount).toBe(1);
    expect(result.unmatchedCount).toBe(0);
    expect(result.matchedCount).toBe(0);
    expect(result.assets[0]?.pairwiseComparisons[0]?.verdict).toBe('unavailable');
  });

  it('yields unavailable when 1 pair matches and 1 pair is unavailable, avoiding false unique match', () => {
    const asset = {
      localIdentifier: 'asset-valid-2',
      revisionHash: 'rev-valid-2',
      creationDate: null,
      modificationDate: null,
      durationSeconds: 3,
      pixelWidth: 1080,
      pixelHeight: 1920,
      mediaSubtypes: 0,
      fingerprintStatus: 'collected' as const,
      frameFingerprints: frames,
      fingerprintEvidence: { source: 'photos-resource-ffmpeg' as const, sha256: sha, resourceType: 'original-video' as const, durationSeconds: 3, verdict: 'collected' as const, frameFingerprints: frames },
    };
    const inv = photosInventory({ assets: [asset], observedCount: 1, expectedCount: 1 });
    const matchingVideo = queuedVideo({ videoId: 'matching-1' });
    const blockedVideo = queuedVideo({ videoId: 'blocked-2', fileHashSha256: '', frameFingerprints: [] });
    const snapshot: StartupPublicationQueueSnapshot = {
      runId: 'run-2', deviceId: 'dev-1', directory: 'queue',
      capturedAt: '2026-11-12T10:00:00.000Z', importedCount: 2, generationSha256: 'f'.repeat(64),
      items: [
        { video: matchingVideo, sourceStatus: 'ready-for-identity-check', reason: 'valid' },
        { video: blockedVideo, sourceStatus: 'blocked', reason: 'insufficient fingerprints' },
      ],
    };
    const result = reconcilePhotosInventoryWithQueue({ snapshot, photosInventory: inv });
    expect(result.assets[0]?.verdict).toBe('unavailable');
    expect(result.unavailableCount).toBe(1);
    expect(result.matchedCount).toBe(0);
    expect(result.assets[0]?.pairwiseComparisons).toEqual([
      expect.objectContaining({ videoId: 'matching-1', verdict: 'match' }),
      expect.objectContaining({ videoId: 'blocked-2', verdict: 'unavailable' }),
    ]);
  });

  it('yields different when all pairs are proven different', () => {
    const asset = {
      localIdentifier: 'asset-distinct-all',
      revisionHash: 'rev-distinct-all',
      creationDate: null,
      modificationDate: null,
      durationSeconds: 3,
      pixelWidth: 1080,
      pixelHeight: 1920,
      mediaSubtypes: 0,
      fingerprintStatus: 'collected' as const,
      frameFingerprints: [
        { atSeconds: 0.5, hash: 'ffffffffffffffff', pHash: 'ffffffffffffffff', squarePHash: 'ffffffffffffffff', informative: true },
        { atSeconds: 1.5, hash: 'eeeeeeeeeeeeeeee', pHash: 'eeeeeeeeeeeeeeee', squarePHash: 'eeeeeeeeeeeeeeee', informative: true },
        { atSeconds: 2.5, hash: 'dddddddddddddddd', pHash: 'dddddddddddddddd', squarePHash: 'dddddddddddddddd', informative: true },
      ],
      fingerprintEvidence: { source: 'photos-resource-ffmpeg' as const, sha256: 'b'.repeat(64), resourceType: 'original-video' as const, durationSeconds: 3, verdict: 'collected' as const, frameFingerprints: [] },
    };
    const inv = photosInventory({ assets: [asset], observedCount: 1, expectedCount: 1 });
    const video1 = queuedVideo({ videoId: 'video-diff-1', fileHashSha256: '1'.repeat(64) });
    const video2 = queuedVideo({ videoId: 'video-diff-2', fileHashSha256: '2'.repeat(64) });
    const snapshot: StartupPublicationQueueSnapshot = {
      runId: 'run-3', deviceId: 'dev-1', directory: 'queue',
      capturedAt: '2026-11-12T10:00:00.000Z', importedCount: 2, generationSha256: '1'.repeat(64),
      items: [
        { video: video1, sourceStatus: 'ready-for-identity-check', reason: 'valid' },
        { video: video2, sourceStatus: 'ready-for-identity-check', reason: 'valid' },
      ],
    };
    const result = reconcilePhotosInventoryWithQueue({ snapshot, photosInventory: inv });
    expect(result.assets[0]?.verdict).toBe('different');
    expect(result.unmatchedCount).toBe(1);
    expect(result.matchedCount).toBe(0);
    expect(result.unavailableCount).toBe(0);
    expect(result.assets[0]?.pairwiseComparisons.every(p => p.verdict === 'different')).toBe(true);
  });

  it('throws and safely halts audit when recordMatchEvidence is missing when photosInventory is provided', async () => {
    const vault = {
      checkTemporalDuplicateForProfile: vi.fn(),
      recordInstagramDuplicateGateAudit: vi.fn(),
    } as unknown as VideoVault;
    await expect(auditStartupPublicationQueueForProfile({
      vault,
      snapshot: queueSnapshot(),
      profileId: 'target',
      instagramInventoryRunId: 'inst-run',
      photosInventory: photosInventory(),
    })).rejects.toThrow('Startup queue audit requires recordMatchEvidence when Photos inventory is provided.');
    expect(vault.recordInstagramDuplicateGateAudit).not.toHaveBeenCalled();
  });

  it('propagates error when recordMatchEvidence rejects, terminating candidate audit safely', async () => {
    const vault = {
      checkTemporalDuplicateForProfile: vi.fn(),
      recordInstagramDuplicateGateAudit: vi.fn(),
      recordMatchEvidence: vi.fn().mockRejectedValue(new Error('SQLite busy: database is locked')),
    } as unknown as VideoVault;
    await expect(auditStartupPublicationQueueForProfile({
      vault,
      snapshot: queueSnapshot(),
      profileId: 'target',
      instagramInventoryRunId: 'inst-run',
      photosInventory: photosInventory(),
    })).rejects.toThrow('SQLite busy: database is locked');
    expect(vault.recordInstagramDuplicateGateAudit).not.toHaveBeenCalled();
  });

  it('awards verdict: clear to healthy candidate when all 4 gates pass', async () => {
    const checkTemporalDuplicateForProfile = vi.fn(async () => ({ verdict: 'clear' as const, reason: 'clear', inventoryRunId: 'inst-run' }));
    const recordInstagramDuplicateGateAudit = vi.fn(async (audit: Record<string, unknown>) => audit);
    const recordMatchEvidence = vi.fn(async () => {});
    const vault = {
      checkTemporalDuplicateForProfile,
      recordInstagramDuplicateGateAudit,
      recordMatchEvidence,
    } as unknown as VideoVault;

    const linkedPicker: InstagramPickerCoverage = {
      coverage: 'complete',
      reason: 'terminal boundary verified',
      tiles: [{
        ordinal: 0,
        kind: 'video',
        name: 'clip.mp4',
        label: '0:03',
        durationSeconds: 3,
        creationDay: null,
        fullyVisible: true,
        selectable: true,
        x: 0,
        y: 0,
        width: 100,
        height: 100,
        identityOutcome: {
          verdict: 'match',
          sourceVideoId: 'queued-1',
          sourceRevisionSha256: sha,
          variantId: 'variant-1',
          variantSha256: sha,
          previewEvidenceId: 'preview-ev-1',
          matchedFrameCount: 3,
          previewFrames: frames,
        },
      }],
    };

    const results = await auditStartupPublicationQueueForProfile({
      vault,
      snapshot: queueSnapshot(),
      profileId: 'target',
      instagramInventoryRunId: 'inst-run',
      photosInventory: photosInventory(),
      pickerInventory: linkedPicker,
      pickerInventoryRunId: 'picker-run-1',
      pickerGenerationSha256: 'picker-gen-1',
      pickerProfileId: 'target',
    });

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      videoId: 'queued-1',
      profileId: 'target',
      verdict: 'clear',
      photosVerdict: 'match',
      instagramVerdict: 'clear',
      pickerStatus: 'linked',
      photosReconciliationPersisted: true,
    });
    expect(recordInstagramDuplicateGateAudit).toHaveBeenCalledWith(expect.objectContaining({
      verdict: 'clear',
      phase: 'candidate',
      matcherEvidence: expect.objectContaining({
        picker: expect.objectContaining({ status: 'linked', coverage: 'complete' }),
        photos: expect.objectContaining({ verdict: 'match', reconciliationPersisted: true }),
        instagram: expect.objectContaining({ verdict: 'clear' }),
      }),
    }));
  });
});
