import { randomUUID } from 'node:crypto';
import { delay, invalidatePageSourceCache, tapPoint, type ScenarioContext } from './scenarios/context.js';
import { parseXmlNodes } from './dom/fast-xml-index.js';
import { createInstagramWdaInventoryAdapter } from './instagram-wda-inventory.js';
import { resolvePreflightDeviceId } from './preflight-device-id.js';
import { compareMediaIdentity, type MediaIdentityInput, type TimedFrameFingerprint } from './media-identity.js';
import type { LocalPublicationBaseline } from './local-publication-test.js';
import { getAccountCooldownManager } from './account-cooldown-manager.js';
import { replayPublicationProjectionOutbox } from './publication-projection-outbox.js';

const surface = 'profile-video-grid';
const DEFAULT_LOCAL_POST_SHARE_TIMEOUT_MS = 180_000;
const DEFAULT_LOCAL_POST_SHARE_INTERVAL_MS = 3_000;

export interface ObserveLocalPublicationOptions {
  timeoutMs?: number;
  intervalMs?: number;
}

export interface LocalReconciliationResult {
  attempted: boolean;
  confirmed: boolean;
  attemptId?: string;
  postId?: string;
  publishedAt?: string;
  reason?: string;
}

export async function captureLocalPublicationBaseline(context: ScenarioContext, profileId: string): Promise<LocalPublicationBaseline> {
  const signal = AbortSignal.any([context.signal, AbortSignal.timeout(300_000)]);
  const adapter = createInstagramWdaInventoryAdapter(context.driver);
  const profile = await adapter.readProfile(signal);
  if (profile.handle !== profileId || profile.exactPostCount === null) {
    throw new Error('Cannot confirm exact account and post count for the local test.');
  }
  return { profileId, deviceId: resolvePreflightDeviceId(context), exactPostCount: profile.exactPostCount,
    capturedAt: new Date().toISOString() };
}

async function verifyAndRecordLocalPostMatch(
  context: ScenarioContext,
  adapter: ReturnType<typeof createInstagramWdaInventoryAdapter>,
  baseline: { profileId: string; deviceId: string; exactPostCount: number },
  attemptId: string,
  source: MediaIdentityInput,
  startedAt: string,
  signal: AbortSignal,
): Promise<{ observationId: string; postId: string }> {
  const first = (await adapter.readPage(surface, null, signal)).items[0];
  if (!first || first.kind !== 'video') {
    throw new Error('The profile does not show a new leading video after Share.');
  }
  const fresh = await adapter.collectVideo(first.postId, signal);
  if (fresh.accountHandle !== baseline.profileId || fresh.postId !== first.postId
    || compareMediaIdentity(source, { frames: fresh.frames, durationSeconds: fresh.durationSeconds, coverage: 'complete' }).verdict !== 'match') {
    throw new Error('The new post could not be matched to the selected local test video.');
  }
  const confirmed = await adapter.readProfile(signal);
  if (confirmed.handle !== baseline.profileId || confirmed.exactPostCount !== baseline.exactPostCount + 1) {
    throw new Error('The account or post count changed while verifying the local test.');
  }
  const observationId = randomUUID();
  await context.videoVault!.saveInstagramProfileInventory({
    profileId: baseline.profileId, deviceId: baseline.deviceId, inventoryRunId: randomUUID(),
    scope: 'profile-reels-and-video-posts', accountVerified: true, terminalObserved: false,
    coverage: 'partial', observedItems: 1, startedAt,
    details: { localPublicationAttemptId: attemptId, exactPostCount: confirmed.exactPostCount },
    observations: [{ observationId, platformPostId: first.postId, surface: 'post-share', fingerprintStatus: 'collected',
      frameFingerprints: fresh.frames, evidence: { accountVerified: true, durationSeconds: fresh.durationSeconds } }],
  });
  return { observationId, postId: first.postId };
}

/**
 * Pull-to-refresh on the active Instagram profile screen so iOS 15 updates the
 * cached post count and top grid tile after Share.
 */
export async function refreshLocalProfileGrid(
  context: ScenarioContext,
  signal: AbortSignal,
): Promise<boolean> {
  const { driver } = context;
  if (typeof driver?.performActions !== 'function' || typeof driver?.getWindowSize !== 'function') {
    return false;
  }
  signal.throwIfAborted();
  const { width, height } = await driver.getWindowSize().catch(() => ({ width: 414, height: 736 }));
  invalidatePageSourceCache(driver);
  await driver.performActions([{
    type: 'pointer',
    id: 'local-profile-pull-refresh',
    parameters: { pointerType: 'touch' },
    actions: [
      { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.30) },
      { type: 'pointerDown', button: 0 },
      { type: 'pointerMove', duration: 650, x: Math.round(width * 0.5), y: Math.round(height * 0.72) },
      { type: 'pointerUp', button: 0 },
    ],
  }]).catch(() => {});
  if (typeof driver.releaseActions === 'function') {
    await driver.releaseActions().catch(() => {});
  }
  await delay(1_200, signal);
  return true;
}

/**
 * Dismiss post-Share partial modal promo sheets (e.g., Meta Verified "Get more
 * from your next reel") that cover the Instagram TabBar and block profile-tab.
 */
export async function dismissPostSharePartialModalSheet(
  context: ScenarioContext,
  signal: AbortSignal,
): Promise<boolean> {
  const { driver } = context;
  if (typeof driver?.getPageSource !== 'function' || typeof driver?.performActions !== 'function') {
    return false;
  }
  signal.throwIfAborted();
  const xml = await driver.getPageSource().catch(() => '');
  if (!xml) return false;
  const nodes = parseXmlNodes(xml);
  const hasVisibleProfileTab = nodes.some(
    node => node.visible && node.name === 'profile-tab' && node.width > 0 && node.height > 0,
  );
  if (hasVisibleProfileTab) return false;

  const sheet = nodes.find(
    node => node.visible
      && (node.name === 'ig-partial-modal-sheet-view-controller-content' || node.name === 'bottom_sheet_background')
      && node.width > 0 && node.height > 0,
  );
  if (!sheet) return false;

  const { width, height } = typeof driver.getWindowSize === 'function'
    ? await driver.getWindowSize().catch(() => ({ width: 414, height: 736 }))
    : { width: 414, height: 736 };
  const sheetTopY = sheet.name === 'ig-partial-modal-sheet-view-controller-content' && sheet.y > 60
    ? sheet.y
    : Math.round(height * 0.5);
  context.log('info', `[Verify] Dismissing post-Share promo sheet (topY=${sheetTopY}, ${width}x${height}).`);
  invalidatePageSourceCache(driver);

  // Swipe the sheet grab-bar down first, then tap the dimmed backdrop if needed.
  const startY = Math.min(height - 80, Math.max(80, sheetTopY + 20));
  const endY = Math.round(height * 0.94);
  await driver.performActions([{
    type: 'pointer',
    id: 'post-share-sheet-dismiss',
    parameters: { pointerType: 'touch' },
    actions: [
      { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: startY },
      { type: 'pointerDown', button: 0 },
      { type: 'pointerMove', duration: 350, x: Math.round(width * 0.5), y: endY },
      { type: 'pointerUp', button: 0 },
    ],
  }]).catch(() => {});
  if (typeof driver.releaseActions === 'function') {
    await driver.releaseActions().catch(() => {});
  }
  await delay(600, signal);

  const afterXml = await driver.getPageSource().catch(() => '');
  const afterNodes = afterXml ? parseXmlNodes(afterXml) : [];
  const stillSheet = afterNodes.some(
    node => node.visible && node.name === 'ig-partial-modal-sheet-view-controller-content',
  );
  if (stillSheet && sheetTopY > 100) {
    invalidatePageSourceCache(driver);
    await tapPoint(driver, Math.round(width * 0.5), Math.max(60, Math.round(sheetTopY * 0.5))).catch(() => {});
    await delay(600, signal);
  }
  return true;
}

export async function observeLocalPublication(
  context: ScenarioContext,
  baseline: LocalPublicationBaseline,
  attemptId: string,
  source: MediaIdentityInput,
  options?: ObserveLocalPublicationOptions,
): Promise<string> {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_LOCAL_POST_SHARE_TIMEOUT_MS;
  const intervalMs = options?.intervalMs ?? DEFAULT_LOCAL_POST_SHARE_INTERVAL_MS;
  const signal = AbortSignal.any([context.signal, AbortSignal.timeout(Math.max(420_000, timeoutMs + 120_000))]);
  const startedAt = new Date().toISOString();
  const adapter = createInstagramWdaInventoryAdapter(context.driver);
  let pollCount = 0;
  await context.driver.waitUntil(async () => {
    signal.throwIfAborted();
    pollCount += 1;
    await dismissPostSharePartialModalSheet(context, signal).catch(() => false);
    let profile: Awaited<ReturnType<typeof adapter.readProfile>>;
    try {
      profile = await adapter.readProfile(signal);
    } catch (error) {
      const dismissed = await dismissPostSharePartialModalSheet(context, signal).catch(() => false);
      if (dismissed) return false;
      throw error;
    }
    if (profile.handle !== baseline.profileId) throw new Error('The account changed after Share.');
    if (profile.exactPostCount === baseline.exactPostCount + 1) return true;
    // iOS 15 Instagram often caches the profile header count until a pull-to-refresh gesture fires.
    if (pollCount === 1 || pollCount % 2 === 1) {
      await refreshLocalProfileGrid(context, signal).catch(() => false);
    }
    return false;
  }, { timeout: timeoutMs, interval: intervalMs, timeoutMsg: 'The exact profile count did not increase by one after Share.' });
  const { observationId, postId } = await verifyAndRecordLocalPostMatch(
    context, adapter, baseline, attemptId, source, startedAt, signal,
  );
  context.log('info', `[Verify] New local Reel @${baseline.profileId}: ${postId}`);
  return observationId;
}

/**
 * Resume post-Share verification for a local `submitted_unknown` or `submitting`
 * attempt after a delay or process restart without ever re-tapping Share or
 * releasing the reservation on an inconclusive check.
 */
export async function reconcileLocalPublicationAttempt(
  context: ScenarioContext,
  profileId: string,
): Promise<LocalReconciliationResult> {
  const cleanProfileId = profileId.replace(/^@+/u, '').trim().toLowerCase();
  if (!context.videoVault) {
    return { attempted: false, confirmed: false, reason: 'VideoVault is unavailable.' };
  }
  const attempt = await context.videoVault.getUnresolvedPublicationAttempt(cleanProfileId);
  if (!attempt || (attempt.state !== 'submitting' && attempt.state !== 'submitted_unknown')) {
    return { attempted: false, confirmed: false, reason: 'No unresolved post-submit attempt.' };
  }
  const baseline = await context.videoVault.getLocalPublicationBaseline(attempt.attemptId);
  if (!baseline || baseline.inventoryRunId !== 'local-post-count') {
    return {
      attempted: false,
      confirmed: false,
      attemptId: attempt.attemptId,
      reason: 'No local post-count baseline for unresolved attempt.',
    };
  }
  const selected = attempt.details?.selectedMedia as Record<string, unknown> | undefined;
  const durationSeconds = typeof selected?.durationSeconds === 'number' ? selected.durationSeconds : NaN;
  const frameFingerprints = Array.isArray(selected?.frameFingerprints)
    ? (selected.frameFingerprints as TimedFrameFingerprint[])
    : [];
  const sha256 = typeof selected?.sha256 === 'string' ? selected.sha256 : undefined;
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0 || frameFingerprints.length < 3) {
    return {
      attempted: true,
      confirmed: false,
      attemptId: attempt.attemptId,
      reason: 'Saved selected-media frames are unavailable for local reconciliation.',
    };
  }

  const signal = AbortSignal.any([context.signal, AbortSignal.timeout(300_000)]);
  const startedAt = new Date().toISOString();
  const adapter = createInstagramWdaInventoryAdapter(context.driver);
  try {
    await dismissPostSharePartialModalSheet(context, signal).catch(() => false);
    let profile = await adapter.readProfile(signal);
    if (profile.handle !== cleanProfileId) {
      return {
        attempted: true,
        confirmed: false,
        attemptId: attempt.attemptId,
        reason: `Active profile @${profile.handle ?? 'unknown'} does not match @${cleanProfileId}.`,
      };
    }
    if (profile.exactPostCount !== baseline.postCount + 1) {
      if (await refreshLocalProfileGrid(context, signal).catch(() => false)) {
        profile = await adapter.readProfile(signal);
      }
    }
    if (profile.exactPostCount !== baseline.postCount + 1) {
      return {
        attempted: true,
        confirmed: false,
        attemptId: attempt.attemptId,
        reason: `Profile post count is ${profile.exactPostCount ?? 'unavailable'}, expected ${baseline.postCount + 1}.`,
      };
    }
    const { observationId, postId } = await verifyAndRecordLocalPostMatch(
      context,
      adapter,
      { profileId: cleanProfileId, deviceId: attempt.deviceId, exactPostCount: baseline.postCount },
      attempt.attemptId,
      { sha256, durationSeconds, frames: frameFingerprints, coverage: 'complete' },
      startedAt,
      signal,
    );
    const reconciliation = await context.videoVault.reconcileUnknownAttemptFromObservation({
      attemptId: attempt.attemptId,
      ownerToken: attempt.reservationOwnerToken,
      observationId,
    });
    if (!reconciliation.confirmed) {
      return {
        attempted: true,
        confirmed: false,
        attemptId: attempt.attemptId,
        postId,
        reason: reconciliation.reason,
      };
    }
    if (context.mediaHistory?.markPublishedProjection && context.sessionStateStore) {
      const cooldownManager = getAccountCooldownManager();
      await cooldownManager.initialize();
      await replayPublicationProjectionOutbox({
        videoVault: context.videoVault,
        mediaHistory: context.mediaHistory as any,
        cooldownManager,
        sessionStateStore: context.sessionStateStore as any,
      });
    }
    const submittingAt = typeof attempt.details?.submittingAt === 'string' && Number.isFinite(Date.parse(attempt.details.submittingAt))
      ? attempt.details.submittingAt
      : attempt.createdAt;
    return {
      attempted: true,
      confirmed: true,
      attemptId: attempt.attemptId,
      postId,
      publishedAt: submittingAt,
      reason: reconciliation.reason,
    };
  } catch (error) {
    return {
      attempted: true,
      confirmed: false,
      attemptId: attempt.attemptId,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}
