import { createHash, randomUUID } from 'node:crypto';
import type { PhotoLibraryInventoryManifest } from './device-media-inventory.js';
import { matchVideoToPhotosInventory } from './device-media-inventory.js';
import type { InstagramPickerCoverage } from './instagram-picker-inventory.js';
import { compareMediaIdentity, MEDIA_IDENTITY_ALGORITHM } from './media-identity.js';
import type { MatchEvidenceRecord, VideoVault, VideoVaultRecord } from './video-vault.js';

export interface StartupPublicationQueueItem {
  video: VideoVaultRecord;
  sourceStatus: 'ready-for-identity-check' | 'blocked';
  reason: string;
}

export interface StartupPublicationQueueSnapshot {
  runId: string;
  deviceId: string;
  directory: string;
  capturedAt: string;
  importedCount: number;
  generationSha256: string;
  items: StartupPublicationQueueItem[];
}

export interface WarmupPublishStartupPreflightResult {
  queue: StartupPublicationQueueSnapshot | null;
  queueError: string | null;
  initialActiveProfile: string | null;
}

export interface StartupQueueCandidateAudit {
  videoId: string;
  profileId: string;
  verdict: 'duplicate' | 'clear' | 'unknown' | 'blocked';
  reason: string;
  photosVerdict: 'match' | 'different' | 'ambiguous' | 'unavailable';
  instagramVerdict: 'duplicate' | 'clear' | 'unknown';
  pickerStatus: 'pending' | 'linked';
  photosReconciliationPersisted?: boolean;
}

/** Synchronize queue files before touching Photos, picker or Instagram. */
export async function collectStartupPublicationQueue(
  vault: Pick<VideoVault, 'syncFromDirectory' | 'getVideos'>,
  input: { directory: string; runId: string; deviceId: string },
): Promise<StartupPublicationQueueSnapshot> {
  const importedCount = await vault.syncFromDirectory(input.directory);
  const videos = await vault.getVideos({ status: 'queued' });
  const ordered = [...videos].sort((a, b) => a.videoId.localeCompare(b.videoId));
  const items = ordered.map(video => {
    const informativeFrames = video.frameFingerprints.filter(frame => frame.informative).length;
    const sourceValid = /^[a-f0-9]{64}$/iu.test(video.fileHashSha256)
      && Number.isFinite(video.durationSeconds) && video.durationSeconds > 0
      && informativeFrames >= 3;
    return {
      video,
      sourceStatus: sourceValid ? 'ready-for-identity-check' as const : 'blocked' as const,
      reason: sourceValid
        ? 'Source hash, duration and temporal fingerprints are present; Photos, picker and account identity remain to be checked.'
        : 'Source is missing a valid SHA-256, duration, or three informative temporal fingerprints.',
    };
  });
  const generationSha256 = createHash('sha256').update(JSON.stringify(items.map(({ video }) => ({
    videoId: video.videoId,
    fileHashSha256: video.fileHashSha256.toLowerCase(),
    fileSizeBytes: video.fileSizeBytes,
    durationSeconds: video.durationSeconds,
    frameFingerprints: video.frameFingerprints,
    targetProfileId: normalizeProfile(video.targetProfileId ?? ''),
  })))).digest('hex');
  return {
    runId: input.runId,
    deviceId: input.deviceId,
    directory: input.directory,
    capturedAt: new Date().toISOString(),
    importedCount,
    generationSha256,
    items,
  };
}

export interface PhotosAssetQueueReconciliation {
  localIdentifier: string;
  revisionHash: string;
  verdict: 'match' | 'different' | 'ambiguous' | 'unavailable';
  matchedVideoId?: string;
  reason: string;
  pairwiseComparisons: Array<{
    videoId: string;
    verdict: 'match' | 'different' | 'ambiguous' | 'unavailable';
    reason: string;
    score?: number;
  }>;
}

export interface PhotosQueueReconciliationResult {
  photosRunId: string | null;
  queueGenerationSha256: string;
  reconciledAt: string;
  assetCount: number;
  matchedCount: number;
  unmatchedCount: number;
  ambiguousCount: number;
  unavailableCount: number;
  assets: PhotosAssetQueueReconciliation[];
  evidenceRecords: MatchEvidenceRecord[];
}

/**
 * Perform pairwise reconciliation between all inventoried Photos assets and
 * queued video sources. Emits durable pairwise and asset-level records suitable
 * for match_evidence.
 */
export function reconcilePhotosInventoryWithQueue(input: {
  snapshot: StartupPublicationQueueSnapshot;
  photosInventory?: PhotoLibraryInventoryManifest;
}): PhotosQueueReconciliationResult {
  const reconciledAt = new Date().toISOString();
  const photosRunId = input.photosInventory?.inventoryRunId ?? null;
  const queueGenerationSha256 = input.snapshot.generationSha256;
  const assets = input.photosInventory?.assets ?? [];
  const items = input.snapshot.items;

  const evidenceRecords: MatchEvidenceRecord[] = [];
  const assetReconciliations: PhotosAssetQueueReconciliation[] = [];

  let matchedCount = 0;
  let unmatchedCount = 0;
  let ambiguousCount = 0;
  let unavailableCount = 0;

  for (const asset of assets) {
    const assetSha256 = asset.fingerprintEvidence?.sha256?.toLowerCase();
    const pairwiseComparisons: PhotosAssetQueueReconciliation['pairwiseComparisons'] = [];

    for (const item of items) {
      const video = item.video;
      const informativeFrames = video.frameFingerprints?.filter(f => f.informative).length ?? 0;
      const sourceValid = item.sourceStatus === 'ready-for-identity-check'
        && /^[a-f0-9]{64}$/iu.test(video.fileHashSha256)
        && Number.isFinite(video.durationSeconds) && video.durationSeconds > 0
        && informativeFrames >= 3;

      let pairVerdict: 'match' | 'different' | 'ambiguous' | 'unavailable';
      let pairReason: string;
      let score: number | undefined;

      if (!sourceValid) {
        pairVerdict = 'unavailable';
        pairReason = `Queued video ${video.videoId} content evidence is insufficient: ${item.reason}`;
      } else if (asset.fingerprintStatus !== 'collected' || !Array.isArray(asset.frameFingerprints) || asset.frameFingerprints.length < 3) {
        pairVerdict = 'unavailable';
        pairReason = asset.fingerprintError || `Photos asset ${asset.localIdentifier} has no sufficient temporal frame fingerprints.`;
      } else if (video.fileHashSha256.toLowerCase() === assetSha256) {
        pairVerdict = 'match';
        pairReason = 'Exact SHA-256 content match.';
        score = 1;
      } else {
        const comparison = compareMediaIdentity(
          {
            sha256: video.fileHashSha256,
            durationSeconds: video.durationSeconds,
            frames: video.frameFingerprints,
            coverage: 'complete',
          },
          {
            sha256: assetSha256,
            durationSeconds: asset.durationSeconds,
            frames: asset.frameFingerprints,
            coverage: 'complete',
          },
        );
        pairVerdict = comparison.verdict;
        pairReason = comparison.reason;
        score = comparison.meanHammingDistance != null
          ? (comparison.meanHammingDistance === 0 ? 1 : Math.max(0, 1 - comparison.meanHammingDistance / 64))
          : (comparison.verdict === 'match' ? 1 : 0);
      }

      pairwiseComparisons.push({
        videoId: video.videoId,
        verdict: pairVerdict,
        reason: pairReason,
        score,
      });

      evidenceRecords.push({
        evidenceId: `photos-pair:${photosRunId ?? 'norun'}:${queueGenerationSha256 || 'noqueue'}:${video.videoId}:${asset.localIdentifier}`,
        sourceType: 'queued-video',
        sourceId: video.videoId,
        candidateType: 'photos-asset',
        candidateId: asset.localIdentifier,
        verdict: pairVerdict,
        algorithmVersion: MEDIA_IDENTITY_ALGORITHM,
        scoresJson: {
          score,
          assetSha256,
          sourceSha256: video.fileHashSha256,
          revisionHash: asset.revisionHash,
        },
        evidenceJson: {
          photosRunId,
          queueGenerationSha256,
          videoId: video.videoId,
          localIdentifier: asset.localIdentifier,
          reason: pairReason,
        },
        createdAt: reconciledAt,
      });
    }

    let assetVerdict: 'match' | 'different' | 'ambiguous' | 'unavailable';
    let assetReason: string;
    let matchedVideoId: string | undefined;

    if (asset.fingerprintStatus !== 'collected' || !Array.isArray(asset.frameFingerprints) || asset.frameFingerprints.length < 3) {
      assetVerdict = 'unavailable';
      assetReason = asset.fingerprintError || `Photos asset ${asset.localIdentifier} fingerprinting unavailable.`;
      unavailableCount++;
    } else {
      const matchedPairs = pairwiseComparisons.filter(p => p.verdict === 'match');
      const ambiguousPairs = pairwiseComparisons.filter(p => p.verdict === 'ambiguous');
      const unavailablePairs = pairwiseComparisons.filter(p => p.verdict === 'unavailable');
      const differentPairs = pairwiseComparisons.filter(p => p.verdict === 'different');

      if (matchedPairs.length > 1) {
        assetVerdict = 'ambiguous';
        assetReason = `Photos asset matches multiple queued sources: ${matchedPairs.map(m => m.videoId).join(', ')}.`;
        ambiguousCount++;
      } else if (matchedPairs.length === 1 && unavailablePairs.length > 0) {
        assetVerdict = 'unavailable';
        assetReason = `Photos asset matches queued source ${matchedPairs[0]!.videoId}, but comparison with ${unavailablePairs.map(u => u.videoId).join(', ')} is unavailable (uniqueness cannot be proven).`;
        unavailableCount++;
      } else if (matchedPairs.length === 1 && ambiguousPairs.length > 0) {
        assetVerdict = 'ambiguous';
        assetReason = `Photos asset matches queued source ${matchedPairs[0]!.videoId}, but comparison with ${ambiguousPairs.map(a => a.videoId).join(', ')} is ambiguous.`;
        ambiguousCount++;
      } else if (matchedPairs.length === 1) {
        assetVerdict = 'match';
        matchedVideoId = matchedPairs[0]!.videoId;
        assetReason = `Photos asset matches queued source ${matchedVideoId}.`;
        matchedCount++;
      } else if (ambiguousPairs.length > 0) {
        assetVerdict = 'ambiguous';
        assetReason = `Photos asset has ambiguous match with queued sources: ${ambiguousPairs.map(m => m.videoId).join(', ')}.`;
        ambiguousCount++;
      } else if (unavailablePairs.length > 0) {
        assetVerdict = 'unavailable';
        assetReason = `Photos asset cannot be proven distinct; comparison with ${unavailablePairs.map(u => u.videoId).join(', ')} is unavailable.`;
        unavailableCount++;
      } else if (items.length === 0 || differentPairs.length === items.length) {
        assetVerdict = 'different';
        assetReason = items.length > 0
          ? 'Photos asset is distinct from all queued sources (unmatched on device).'
          : 'Queue is empty; device media asset is unmatched.';
        unmatchedCount++;
      } else {
        assetVerdict = 'unavailable';
        assetReason = 'Photos asset comparison with queue could not be definitively resolved.';
        unavailableCount++;
      }
    }

    assetReconciliations.push({
      localIdentifier: asset.localIdentifier,
      revisionHash: asset.revisionHash,
      verdict: assetVerdict,
      matchedVideoId,
      reason: assetReason,
      pairwiseComparisons,
    });

    evidenceRecords.push({
      evidenceId: `photos-asset:${photosRunId ?? 'norun'}:${queueGenerationSha256 || 'noqueue'}:${asset.localIdentifier}`,
      sourceType: 'photos-asset',
      sourceId: asset.localIdentifier,
      candidateType: 'startup-queue',
      candidateId: queueGenerationSha256 || 'startup-queue',
      verdict: assetVerdict,
      algorithmVersion: MEDIA_IDENTITY_ALGORITHM,
      scoresJson: {
        assetSha256,
        revisionHash: asset.revisionHash,
        pairwiseCount: pairwiseComparisons.length,
      },
      evidenceJson: {
        photosRunId,
        queueGenerationSha256,
        localIdentifier: asset.localIdentifier,
        matchedVideoId,
        reason: assetReason,
      },
      createdAt: reconciledAt,
    });
  }

  return {
    photosRunId,
    queueGenerationSha256,
    reconciledAt,
    assetCount: assets.length,
    matchedCount,
    unmatchedCount,
    ambiguousCount,
    unavailableCount,
    assets: assetReconciliations,
    evidenceRecords,
  };
}

/**
 * Persist a per-account candidate check against this run's Photos and Instagram
 * generations. Startup picker coverage is recorded as pending unless a prior
 * content-bound selection link exists; it is never inferred from tile order.
 */
export async function auditStartupPublicationQueueForProfile(input: {
  vault: Pick<VideoVault, 'checkTemporalDuplicateForProfile' | 'recordInstagramDuplicateGateAudit'> & {
    recordMatchEvidence?: (records: MatchEvidenceRecord[]) => Promise<void>;
  };
  snapshot: StartupPublicationQueueSnapshot;
  profileId: string;
  instagramInventoryRunId: string;
  photosInventory?: PhotoLibraryInventoryManifest;
  pickerInventory?: InstagramPickerCoverage;
  pickerInventoryRunId?: string;
  pickerGenerationSha256?: string;
  pickerProfileId?: string;
}): Promise<StartupQueueCandidateAudit[]> {
  const profileId = normalizeProfile(input.profileId);
  if (!profileId || !input.instagramInventoryRunId.trim()) {
    throw new Error('Startup queue audit requires an exact profile and current Instagram inventory generation.');
  }
  if (input.photosInventory) {
    if (typeof input.vault.recordMatchEvidence !== 'function') {
      throw new Error('Startup queue audit requires recordMatchEvidence when Photos inventory is provided.');
    }
    const reconciliation = reconcilePhotosInventoryWithQueue({
      snapshot: input.snapshot,
      photosInventory: input.photosInventory,
    });
    if (reconciliation.evidenceRecords.length > 0) {
      await input.vault.recordMatchEvidence(reconciliation.evidenceRecords);
    }
  }
  const videos = input.snapshot.items.filter(item => {
    const target = normalizeProfile(item.video.targetProfileId ?? '');
    return !target || target === 'any' || target === profileId;
  });
  const audits: StartupQueueCandidateAudit[] = [];
  for (const item of videos) {
    const video = item.video;
    const informativeFrames = video.frameFingerprints.filter(frame => frame.informative).length;
    const sourceValid = item.sourceStatus === 'ready-for-identity-check'
      && /^[a-f0-9]{64}$/iu.test(video.fileHashSha256)
      && Number.isFinite(video.durationSeconds) && video.durationSeconds > 0
      && informativeFrames >= 3;
    const photos = sourceValid
      ? matchVideoToPhotosInventory({ sha256: video.fileHashSha256, durationSeconds: video.durationSeconds,
        frames: video.frameFingerprints, coverage: 'complete' }, input.photosInventory)
      : { verdict: 'unavailable' as const, localIdentifiers: [], reason: item.reason };
    const pickerLinked = input.pickerInventory?.coverage === 'complete'
      && normalizeProfile(input.pickerProfileId ?? '') === profileId
      && input.pickerInventory.tiles.some(tile => tile.identityOutcome.verdict === 'match'
        && tile.identityOutcome.sourceVideoId === video.videoId
        && tile.identityOutcome.sourceRevisionSha256.toLowerCase() === video.fileHashSha256.toLowerCase());
    const duplicate = sourceValid
      ? await input.vault.checkTemporalDuplicateForProfile(profileId, {
        sha256: video.fileHashSha256,
        durationSeconds: video.durationSeconds,
        frames: video.frameFingerprints,
        coverage: 'complete',
      }, { requiredInventoryRunId: input.instagramInventoryRunId })
      : { verdict: 'unknown' as const, reason: 'Source content evidence is insufficient.' };

    let verdict: StartupQueueCandidateAudit['verdict'];
    let reason: string;
    if (!sourceValid) {
      verdict = 'blocked';
      reason = item.reason;
    } else if (duplicate.verdict === 'duplicate') {
      verdict = 'duplicate';
      reason = duplicate.reason;
    } else if (duplicate.verdict !== 'clear') {
      verdict = 'unknown';
      reason = `Instagram inventory did not prove duplicate clearance: ${duplicate.reason}`;
    } else if (photos.verdict === 'different' || photos.verdict === 'ambiguous') {
      verdict = 'blocked';
      reason = `Photos identity is ${photos.verdict}: ${photos.reason}`;
    } else if (photos.verdict !== 'match') {
      verdict = 'unknown';
      reason = `Photos identity is unavailable: ${photos.reason}`;
    } else if (!pickerLinked || !input.pickerInventoryRunId || !input.pickerGenerationSha256
      || input.pickerProfileId?.replace(/^@+/u, '').trim().toLowerCase() !== profileId) {
      verdict = 'unknown';
      reason = 'Photos and Instagram are checked; picker content link remains pending until the candidate preview is verified.';
    } else {
      verdict = 'clear';
      reason = 'Source, Photos, picker content and current Instagram history are linked.';
    }

    const matcherEvidence = {
      stage: 'startup-queue-candidate',
      queue: { generationSha256: input.snapshot.generationSha256, capturedAt: input.snapshot.capturedAt,
        directory: input.snapshot.directory, sourceStatus: item.sourceStatus },
      photos: { inventoryRunId: input.photosInventory?.inventoryRunId ?? null,
        coverage: input.photosInventory?.coverage ?? 'unavailable', verdict: photos.verdict,
        localIdentifiers: photos.localIdentifiers, reason: photos.reason,
        reconciliationPersisted: Boolean(input.photosInventory) },
      picker: { inventoryRunId: input.pickerInventoryRunId ?? null,
        generationSha256: input.pickerGenerationSha256 ?? null,
        profileId: normalizeProfile(input.pickerProfileId ?? '') || null,
        coverage: input.pickerInventory?.coverage ?? 'unavailable',
        status: pickerLinked ? 'linked' : 'pending' },
      instagram: { inventoryRunId: input.instagramInventoryRunId,
        verdict: duplicate.verdict, reason: duplicate.reason, matchedIdentifier: duplicate.matchedIdentifier ?? null },
      source: { videoId: video.videoId, sha256: video.fileHashSha256, informativeFrameCount: informativeFrames },
    };
    await input.vault.recordInstagramDuplicateGateAudit({
      gateId: randomUUID(), profileId, runId: input.snapshot.runId, deviceId: input.snapshot.deviceId,
      sourceVideoSha256: video.fileHashSha256 || undefined,
      contentSha256: video.fileHashSha256 || undefined,
      sourceLocator: video.videoId, phase: 'candidate', verdict,
      algorithmVersion: duplicate.evidence?.algorithm ?? MEDIA_IDENTITY_ALGORITHM,
      reason, matchedIdentifier: duplicate.matchedIdentifier, matcherEvidence,
    });
    audits.push({ videoId: video.videoId, profileId, verdict, reason, photosVerdict: photos.verdict,
      instagramVerdict: duplicate.verdict, pickerStatus: pickerLinked ? 'linked' : 'pending',
      photosReconciliationPersisted: Boolean(input.photosInventory) });
  }
  return audits;
}

/**
 * Exercise the real startup ordering through injectable steps. Queue failure is
 * returned as a blocking result, while independent device inventories continue
 * so warmup can proceed with publishing disabled for this run.
 */
export async function runWarmupPublishStartupPreflight(input: {
  catalogQueue: () => Promise<StartupPublicationQueueSnapshot>;
  scanPhotos: () => Promise<void>;
  detectActiveProfile: () => Promise<string | null>;
  scanPicker: () => Promise<void>;
  onQueueError?: (reason: string) => void;
}): Promise<WarmupPublishStartupPreflightResult> {
  let queue: StartupPublicationQueueSnapshot | null = null;
  let queueError: string | null = null;
  try {
    queue = await input.catalogQueue();
  } catch (error) {
    queueError = error instanceof Error ? error.message : String(error);
    input.onQueueError?.(queueError);
  }
  await input.scanPhotos();
  const initialActiveProfile = await input.detectActiveProfile();
  await input.scanPicker();
  return { queue, queueError, initialActiveProfile };
}

/** Audit every successfully inventoried profile before releasing the warmup barrier. */
export async function auditStartupQueueBeforeWarmup(input: {
  profileIds: string[];
  auditProfile: (profileId: string) => Promise<void>;
  enterWarmupBarrier?: () => Promise<void>;
}): Promise<void> {
  for (const profileId of input.profileIds) await input.auditProfile(profileId);
  await input.enterWarmupBarrier?.();
}

function normalizeProfile(profileId: string): string {
  return profileId.replace(/^@+/u, '').trim().toLowerCase();
}
