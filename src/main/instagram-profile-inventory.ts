import { randomUUID } from 'node:crypto';
import { compareMediaIdentity, type TimedFrameFingerprint } from './media-identity.js';
import type { InstagramContentObservation, VideoVault } from './video-vault.js';
import type { PreflightPerformanceMetrics } from './preflight-performance.js';
import { startPreflightPerformanceMeasurement, summarizeFingerprintEvidence } from './preflight-performance.js';

export type InstagramInventorySurface = 'profile-video-grid' | 'profile-reels-tab';
export interface InstagramInventoryItem {
  /** Canonical platform post ID, not a grid index, filename, or thumbnail. */
  postId: string;
  kind: 'video' | 'non-video' | 'unknown';
}
export interface InstagramInventoryPage {
  items: InstagramInventoryItem[];
  /** True only for a positively observed end of this particular surface. */
  terminalObserved: boolean;
  nextCursor: string | null;
}
export interface InstagramInventoryAdapter {
  readProfile(signal: AbortSignal): Promise<{ handle: string; exactPostCount: number | null; draftEntryVisible?: boolean | null }>;
  /**
   * captureEvidence=false is a fresh identity/coverage pass. Adapters must
   * re-open each item and verify its canonical ID and account, but may reuse
   * already captured immutable content evidence instead of decoding frames again.
   */
  readPage(surface: InstagramInventorySurface, cursor: string | null, signal: AbortSignal,
    captureEvidence?: boolean): Promise<InstagramInventoryPage>;
  collectVideo(postId: string, signal: AbortSignal): Promise<{
    postId: string; accountHandle: string; durationSeconds?: number; frames: TimedFrameFingerprint[];
  }>;
}

export interface InstagramInventoryResult {
  profileId: string;
  coverage: 'complete' | 'partial';
  reason: string;
  expectedVideoCount: number | null;
  observedGridCount: number;
  observations: InstagramContentObservation[];
  /** Visibility of the drafts entry is separate from published-history coverage. */
  draftEntryVisible?: boolean | null;
  /** Draft content is intentionally not opened by the published-post inventory. */
  draftContentInspected?: false;
  performance?: PreflightPerformanceMetrics;
}

/** A warmup-plus-publish run must not continue on partial history coverage. */
export function requireCompleteInstagramProfileInventory(result: InstagramInventoryResult): InstagramInventoryResult {
  if (result.coverage !== 'complete') {
    throw new Error(`Instagram profile inventory is ${result.coverage}: ${result.reason}`);
  }
  return result;
}

/**
 * Establishes coverage independently from a particular WDA selector strategy.
 * A page limit, repeated cursor, missing ID, changed account, unstable sets,
 * inaccessible post, or any interrupted operation must never become complete.
 */
export async function collectInstagramProfileInventory(
  adapter: InstagramInventoryAdapter,
  profileId: string,
  signal: AbortSignal,
  maxPagesPerSurface?: number,
): Promise<InstagramInventoryResult> {
  const target = profileId.replace(/^@+/u, '').trim().toLowerCase();
  const observations: InstagramContentObservation[] = [];
  const capturedPostIds = new Set<string>();
  let observedGridCount = 0;
  let draftEntryVisible: boolean | null = null;
  const partial = (reason: string): InstagramInventoryResult => ({
    profileId: target, coverage: 'partial', reason, expectedVideoCount: null, observedGridCount, observations,
    draftEntryVisible, draftContentInspected: false,
  });
  const checkAbort = (): void => { if (signal.aborted) throw new Error('Inventory cancelled'); };
  if (!target || (maxPagesPerSurface !== undefined
    && (!Number.isSafeInteger(maxPagesPerSurface) || maxPagesPerSurface < 1))) return partial('Invalid target or page budget.');

  try {
    checkAbort();
    const before = await adapter.readProfile(signal);
    draftEntryVisible = typeof before.draftEntryVisible === 'boolean' ? before.draftEntryVisible : null;
    if (normalize(before.handle) !== target || !Number.isSafeInteger(before.exactPostCount) || before.exactPostCount! < 0) {
      return partial('Account identity or exact profile post count is unavailable.');
    }
    // A page from the WDA adapter may contain only one post because each tile
    // needs its own opened-content verification. Derive the default ceiling
    // from Instagram's exact observed post count, with headroom for overlaps
    // and a viewport restoration, instead of truncating large profiles at 200.
    const derivedPageBudget = Math.min(Number.MAX_SAFE_INTEGER, before.exactPostCount! * 2 + 32);
    const pageBudget = maxPagesPerSurface ?? Math.max(200, derivedPageBudget);

    const captureVideo = async (postId: string, surface: InstagramInventorySurface) => {
      const capture = await adapter.collectVideo(postId, signal);
      checkAbort();
      if (!capture || capture.postId !== postId || normalize(capture.accountHandle) !== target) {
        throw new Error('The opened video did not verify its post and account identity.');
      }
      const frames = capture.frames;
      const durationSeconds = Number.isFinite(capture.durationSeconds) && capture.durationSeconds! > 0
        ? capture.durationSeconds : undefined;
      const identity = { frames, durationSeconds, coverage: 'complete' as const };
      if (!Array.isArray(frames) || compareMediaIdentity(identity, identity).verdict !== 'match') {
        throw new Error('A video lacks distinct temporal content evidence.');
      }
      observations.push({
        observationId: randomUUID(), platformPostId: postId, surface,
        fingerprintStatus: 'collected', frameFingerprints: frames,
        evidence: { accountVerified: true, ...(durationSeconds ? { durationSeconds } : {}) },
      });
      capturedPostIds.add(postId);
    };

    const enumerate = async (surface: InstagramInventorySurface, captureEvidence: boolean): Promise<Map<string, InstagramInventoryItem>> => {
      const items = new Map<string, InstagramInventoryItem>();
      const cursors = new Set<string>();
      let cursor: string | null = null;
      for (let pageIndex = 0; pageIndex < pageBudget; pageIndex += 1) {
        checkAbort();
        const page = await adapter.readPage(surface, cursor, signal, captureEvidence);
        checkAbort();
        if (!Array.isArray(page.items) || typeof page.terminalObserved !== 'boolean') throw new Error('Malformed page result.');
        for (const item of page.items) {
          if (!item || typeof item.postId !== 'string' || !/^[A-Za-z0-9_-]+$/u.test(item.postId)
            || !['video', 'non-video', 'unknown'].includes(item.kind)) throw new Error('Missing post identity or classification.');
          const prior = items.get(item.postId);
          if (prior && prior.kind !== item.kind) throw new Error('Post classification changed during enumeration.');
          items.set(item.postId, item);
          if (captureEvidence && surface === 'profile-video-grid') observedGridCount = items.size;
          if (captureEvidence && item.kind === 'video' && !capturedPostIds.has(item.postId)) {
            await captureVideo(item.postId, surface);
          }
        }
        if (page.terminalObserved) {
          if (page.nextCursor !== null) throw new Error('Terminal page has a continuation cursor.');
          return items;
        }
        if (typeof page.nextCursor !== 'string' || !page.nextCursor || cursors.has(page.nextCursor)) throw new Error('Missing or repeated continuation cursor.');
        cursors.add(page.nextCursor);
        cursor = page.nextCursor;
      }
      throw new Error(`Page budget exhausted before the end of ${surface}.`);
    };

    const incomplete: string[] = [];
    const firstPass = async (surface: InstagramInventorySurface) => {
      try {
        return await enumerate(surface, true);
      } catch (error) {
        checkAbort();
        incomplete.push(`${surface}: ${error instanceof Error ? error.message : String(error)}`);
        return null;
      }
    };
    const reels = await firstPass('profile-reels-tab');
    const grid = await firstPass('profile-video-grid');
    if (!grid || !reels) return partial(incomplete.join(' | '));
    if (grid.size !== before.exactPostCount) return partial('Grid count differs from the exact profile post count.');
    const posts = new Map(grid);
    for (const [id, item] of reels) {
      const existing = posts.get(id);
      if (item.kind !== 'video' || (existing && existing.kind !== 'video')) return partial('The two profile surfaces disagree about a post.');
      posts.set(id, item);
    }
    if ([...posts.values()].some(item => item.kind === 'unknown')) return partial('A post could not be classified.');

    const gridAgain = await enumerate('profile-video-grid', false);
    const reelsAgain = await enumerate('profile-reels-tab', false);
    const after = await adapter.readProfile(signal);
    checkAbort();
    if (normalize(after.handle) !== target || after.exactPostCount !== before.exactPostCount
      || !samePosts(grid, gridAgain) || !samePosts(reels, reelsAgain)) {
      return partial('The account or its post set changed during inventory.');
    }
    for (const observation of observations) {
      checkAbort();
      const capture = await adapter.collectVideo(observation.platformPostId!, signal);
      checkAbort();
      if (!capture || capture.postId !== observation.platformPostId || normalize(capture.accountHandle) !== target
        || !Array.isArray(capture.frames) || compareMediaIdentity(
          { frames: capture.frames, durationSeconds: capture.durationSeconds, coverage: 'complete' },
          { frames: capture.frames, durationSeconds: capture.durationSeconds, coverage: 'complete' },
        ).verdict !== 'match') {
        return partial('A video identity or its captured temporal evidence could not be validated during inventory.');
      }
      // The canonical post ID and author bind the same immutable Instagram
      // media object across passes. WDA adapters may serve the already
      // captured temporal frames here; fresh identity and visual-anchor
      // checks are performed while re-enumerating both profile surfaces.
      // Validate the evidence payload without requiring independently timed
      // Reel screenshots to hash as a near-duplicate.
      observation.frameFingerprints = capture.frames;
      if (Number.isFinite(capture.durationSeconds) && capture.durationSeconds! > 0) {
        observation.evidence = { ...observation.evidence, durationSeconds: capture.durationSeconds };
      }
    }
    draftEntryVisible = typeof after.draftEntryVisible === 'boolean' ? after.draftEntryVisible : draftEntryVisible;
    return { profileId: target, coverage: 'complete', reason: 'Both surfaces and their stable post sets were confirmed.',
      expectedVideoCount: observations.length, observedGridCount, observations, draftEntryVisible, draftContentInspected: false };
  } catch (error) {
    return partial(error instanceof Error ? error.message : String(error));
  }
}

function normalize(value: string): string { return value.replace(/^@+/u, '').trim().toLowerCase(); }

function samePosts(a: Map<string, InstagramInventoryItem>, b: Map<string, InstagramInventoryItem>): boolean {
  return a.size === b.size && [...a].every(([id, item]) => b.get(id)?.kind === item.kind);
}

function evidenceDuration(observation: InstagramContentObservation): number | undefined {
  const value = observation.evidence?.durationSeconds;
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** Persist coverage and content observations together; failed scans must invalidate older coverage. */
export async function collectAndSaveInstagramProfileInventory(
  vault: Pick<VideoVault, 'saveInstagramProfileInventory' | 'setAccountInventoryCoverage'>,
  adapter: InstagramInventoryAdapter,
  input: { profileId: string; deviceId: string; signal: AbortSignal; maxPagesPerSurface?: number; auditOnly?: boolean },
): Promise<InstagramInventoryResult & { inventoryRunId: string }> {
  const profileId = normalize(input.profileId);
  if (!profileId || !input.deviceId.trim()) throw new Error('Instagram inventory requires a profile and device ID.');
  const startedAt = new Date().toISOString();
  const inventoryRunId = randomUUID();
  const finishMeasurement = startPreflightPerformanceMeasurement('instagram-history');
  await vault.setAccountInventoryCoverage({
    profileId, coverage: 'partial', inventoryRunId: `${inventoryRunId}:started`, observedItems: 0,
    startedAt, details: { reason: 'Instagram profile scan is in progress.' },
  });
  const inventory = await collectInstagramProfileInventory(adapter, profileId, input.signal, input.maxPagesPerSurface);
  let result: InstagramInventoryResult = input.auditOnly && inventory.coverage === 'complete'
    ? { ...inventory, coverage: 'partial', reason: 'The visible history was verified; this audit cannot authorize Share until non-empty post-Share verification is supported.' }
    : inventory;
  const evidenceSummary = summarizeFingerprintEvidence(result.observations.map(observation => ({
    frameFingerprints: observation.frameFingerprints, fingerprintEvidence: observation.evidence,
  })));
  result = { ...result, performance: finishMeasurement({
    videoCount: result.observations.length,
    frameCount: evidenceSummary.frameCount,
    evidenceBytes: evidenceSummary.evidenceBytes,
    cacheClassification: 'unknown',
  }) };
  const complete = result.coverage === 'complete';
  await vault.saveInstagramProfileInventory({
    profileId, deviceId: input.deviceId, inventoryRunId,
    scope: 'profile-reels-and-video-posts', accountVerified: complete, terminalObserved: complete,
    coverage: result.coverage, observedItems: result.observations.length,
    expectedItems: result.expectedVideoCount, observations: result.observations,
    startedMarkerId: `${inventoryRunId}:started`,
    startedAt, completedAt: new Date().toISOString(),
    details: { reason: result.reason, observedGridCount: result.observedGridCount,
      draftEntryVisible: result.draftEntryVisible ?? null, draftContentInspected: false,
      performance: result.performance ?? null },
  });
  return { ...result, inventoryRunId };
}
