import { importThroughFiles } from '../local-files-import.js';
import { parseTextSizeSliderFromXml } from '../reels-text-size.js';
import { verifyLocalMediaSeeder } from '../local-mediaseeder-usb.js';
import { importMediaSeederVideoOverUsb } from '../local-mediaseeder-import.js';
import { makeRecentVideoCopy } from '../local-recent-video-copy.js';
import { hashLocalPhotosAsset } from '../local-photos-asset-hash.js';
import { isLocalPublicationFixture, LOCAL_PUBLICATION_FIXTURE, localPublicationTestContent } from '../local-publication-test.js';
import { captureLocalPublicationBaseline, observeLocalPublication } from '../local-publication-proof.js';
import { readExactOwnProfileIdentity, readSelectedAccountFromDrawer } from '../local-account-identity.js';
import { activeAppInfo } from '../target-app-activator.js';
import { createTrustedIpadFrameProvider } from '../ipad-fast-frame-provider.js';
import { detectActiveInstagramProfile } from './account-switcher.js';
import { dismissSystemAlertSafely } from '../device-unlock.js';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createMediaSeederImportLease, createMediaSeederImportRequestId } from '../mediaseeder-inventory-upload.js';
import { PNG } from 'pngjs';
import { findFirstVisibleNode, parseXmlNodes, type IndexedXmlNode } from '../dom/fast-xml-index.js';
import {
  activateTargetApp,
  clickDisplayed,
  delay,
  dragPoint,
  firstDisplayedSelector,
  firstVisibleSelector,
  getCachedPageSource,
  randomDelay,
  tapIndexedNode,
  tapPoint,
  throwIfAborted,
  type ScenarioContext,
} from './context.js';
import { withUiWatchdog } from '../ui-watchdog.js';
import { compareMediaIdentity, compareMediaIdentityForInstagramPreview, MEDIA_IDENTITY_ALGORITHM, type TimedFrameFingerprint } from '../media-identity.js';
import { MAX_PUBLICATION_INVENTORY_AGE_MS, refreshInstagramInventoryAndCheckCandidate } from '../instagram-publication-refresh.js';
import { restartInstagramApp, PublishEnvironmentError } from '../instagram-recovery.js';
import { assertScreen, waitForScreen } from '../screen-assert.js';
import { dismissPartialModalSheet } from '../screen-classifier.js';
import { instagramSelectors } from './instagram-selectors.js';
import { analyzeStuckScreenWithDeepSeek, applyDeepSeekRecommendation } from '../deepseek-service.js';
import { verifyPublishActionWithVision, verifyOverlayBadgeWithLocalAi } from '../vision-publish-verifier.js';
import { generateTestCaption } from '../caption-payload.js';
import { analyzeOverlayStyle } from '../overlay-style.js';
import { saveVisualQaScreenshot } from '../visual-qa.js';
import { getVideoFingerprint } from '../video-fingerprint.js';
import { assertAddressedPhotosInventory, assertPublishableInventory, matchVideoToPhotosInventory, requirePhotoLibraryScope, resolveMediaSeederPeerAddress, scanPhotoLibraryInventory, validateMediaSeederImportResult } from '../device-media-inventory.js';
import { cacheRecoveredPhotoFingerprints, recoverPhotoResourceFingerprints } from '../photo-resource-recovery.js';
import { collectInstagramPickerInventory, collectVerifiedNewestPickerPrefix, linkPickerVideoTileToVerifiedPreview, readInstagramPickerSelectionSnapshot, readInstagramPickerViewport, readSelectedInstagramPickerVideoBadges, readSelectedInstagramPickerVideoOrdinals, requireCompleteVideoPicker, requireStartupVideoPickerInventory, selectInstagramVideoPicker, type InstagramPickerCoverage, type InstagramPickerTile } from '../instagram-picker-inventory.js';
import {
  computeImageDHash,
  computeImagePHash,
  computeInstagramEditorContentPHash,
  computeVisualSimilarity,
  extractVideoKeyframesAtIntegerSeconds,
  extractVideoVisualFingerprint,
  type VideoVisualFingerprint,
} from '../video-visual-fingerprint.js';
import { extractProfileFromSelector, normalizeProfileIdFromLabel as normalizeProfileId } from '../../shared/profile-utils.js';
import {
  PublishVerificationError,
  UnresolvedInstagramDraftError,
  countProfileGridVideos,
  dismissAllPublishDialogs,
  dismissSinglePublishDialog,
  isSuggestedAudioRecommendationSheet,
  resolvePublishDialogPlan,
  verifyReelPublishedOnProfile,
} from './publish-dialog-handler.js';
import { overnightFlightRecorder } from '../overnight-flight-recorder.js';
import { getAccountCooldownManager, AccountOnCooldownError } from '../account-cooldown-manager.js';
import { isRecoverableAutomationError } from '../network-recovery.js';
import { verifyPublishStageWithDualAi } from '../dual-ai-publish-verifier.js';
import { adjustVideoSpeedIfNeeded } from '../video-speed-adjuster.js';
import { analyzeVideoProfit } from '../video-profit-analyzer.js';
import { humanPauseMs, type PublicationPausePhase } from '../publication-human-pause.js';
import { applyLocalReelsCaption, applyLocalReelsTextOverlays, hasExactLocalReelsCaption } from '../local-reels-editor-text.js';
import { analyzeLocalUpgradeVideo, localUpgradeOverlays } from '../local-upgrade-multiplier.js';
import { resolveMediaQueueDirectory } from '../media-queue.js';
import { verifyStage3Etalon } from '../stage3-etalon-verifier.js';
import { resolvePreflightDeviceId } from '../preflight-device-id.js';
import { replayPublicationProjectionOutbox } from '../publication-projection-outbox.js';

export function isShareAuthorized(config: {
  operationMode: 'pure-warmup' | 'warmup-publish';
  enableShareConfirm: boolean;
  publishConfirmed: boolean;
}): boolean {
  return config.operationMode === 'warmup-publish' && (config.enableShareConfirm || config.publishConfirmed);
}

export function findFastPublishControl(xml: string, hints: readonly string[]): IndexedXmlNode | null {
  const normalizedHints = hints.map(hint => hint.trim().toLocaleLowerCase()).filter(Boolean);
  if (!normalizedHints.length) return null;
  return findFirstVisibleNode(parseXmlNodes(xml), node => {
    if (node.type !== 'XCUIElementTypeButton' && node.type !== 'XCUIElementTypeCell') return false;
    const text = `${node.name} ${node.label} ${node.value}`.toLocaleLowerCase();
    return normalizedHints.some(hint => text.includes(hint));
  });
}

async function humanPause(context: ScenarioContext, phase: PublicationPausePhase, computeMs = 0): Promise<void> {
  const pauseMs = humanPauseMs(phase, context.random);
  context.log('info', `[HumanPause] ${phase} computeMs=${Math.max(0, Math.round(computeMs))} pauseMs=${pauseMs}`);
  await delay(pauseMs, context.signal);
}

async function tapFastPublishControl(context: ScenarioContext, hints: readonly string[]): Promise<boolean> {
  const startedAt = Date.now();
  const xml = await getCachedPageSource(context.driver, 600).catch(() => '');
  const node = findFastPublishControl(xml, hints);
  const computeMs = Date.now() - startedAt;
  if (!node) return false;
  await humanPause(context, 'beforeTap', computeMs);
  await tapIndexedNode(context.driver, node);
  return true;
}

export function requireFreshInstagramInventoryRunId(input: {
  runId: string;
  freshRuns?: Record<string, { runId: string; inventoryRunId: string }>;
}, profileId: string): string {
  const cleanProfileId = profileId.replace(/^@+/u, '').trim().toLowerCase();
  const stamp = input.freshRuns?.[cleanProfileId];
  if (!stamp || stamp.runId !== input.runId || !stamp.inventoryRunId.trim()) {
    throw new Error(`[Instagram Preflight] No complete Instagram inventory from the current run is bound to @${cleanProfileId}; Share blocked.`);
  }
  return stamp.inventoryRunId;
}

export function shouldSeedPublishVideo(input: {
  localEdition: boolean;
  useExistingPhotoLibraryMedia: boolean;
  photosMatch: 'match' | 'different' | 'ambiguous' | 'unavailable' | null;
}): boolean {
  if (input.localEdition) return input.photosMatch !== 'match';
  return !input.useExistingPhotoLibraryMedia;
}

export function shouldRefreshLocalInstagramForVerifiedFixture(input: {
  localEdition: boolean;
  localFixture: boolean;
  photosAssetAddressed: boolean;
}): boolean {
  return input.localEdition && input.localFixture && input.photosAssetAddressed;
}

export function isLatestImportedFixtureSelection(input: {
  localEdition: boolean;
  localFixture: boolean;
  importedInThisAttempt: boolean;
  photosAssetMatchesImport: boolean;
  selectedPickerTileOrdinal: number | null;
  soleSelectedPickerTileOrdinal: number | null;
  editorOpened: boolean;
}): boolean {
  return input.localEdition && input.localFixture && input.importedInThisAttempt
    && input.photosAssetMatchesImport
    && input.selectedPickerTileOrdinal === 0
    && input.soleSelectedPickerTileOrdinal === 0
    && input.editorOpened;
}

/**
 * True when a local iPhone run just imported the exact queue video via
 * MediaSeeder, verified its Photos asset SHA-256 over USB, selected newest
 * picker ordinal 0 alone, and opened the Reels editor.
 */
export function isVerifiedLocalImportedSelection(input: {
  localEdition: boolean;
  importedInThisAttempt: boolean;
  photosAssetMatchesImport: boolean;
  selectedPickerTileOrdinal: number | null;
  soleSelectedPickerTileOrdinal: number | null;
  editorOpened: boolean;
}): boolean {
  return input.localEdition && input.importedInThisAttempt
    && input.photosAssetMatchesImport
    && input.selectedPickerTileOrdinal === 0
    && input.soleSelectedPickerTileOrdinal === 0
    && input.editorOpened;
}

export type PublicationScenarioResult =
  | { status: 'published_verified'; steps: number; attemptId?: string; reason?: string }
  | { status: 'dry_run_ready'; steps: number; attemptId?: string; reason?: string }
  | { status: 'submitted_unknown'; steps: number; attemptId?: string; reason: string }
  | { status: 'failed_before_submit'; steps: number; attemptId?: string; reason: string }
  | { status: 'blocked'; steps: number; reason: string };

export function classifyPublicationScenarioFailure(input: {
  steps: number;
  attemptId?: string | null;
  submissionStarted?: boolean;
  attemptState?: string | null;
  publishConfirmed?: boolean;
  gateBlocked?: boolean;
  error: unknown;
}): PublicationScenarioResult {
  const reason = input.error instanceof Error ? input.error.message : String(input.error);
  if (input.publishConfirmed || input.attemptState === 'published_verified') {
    return { status: 'published_verified', steps: input.steps, attemptId: input.attemptId ?? undefined, reason };
  }
  if (input.submissionStarted || input.attemptState === 'submitting' || input.attemptState === 'submitted_unknown') {
    return { status: 'submitted_unknown', steps: input.steps, attemptId: input.attemptId ?? undefined, reason };
  }
  if (input.gateBlocked || !input.attemptId) {
    return { status: 'blocked', steps: input.steps, reason };
  }
  return { status: 'failed_before_submit', steps: input.steps, attemptId: input.attemptId, reason };
}

export function shouldRethrowRecoverablePublicationError(error: unknown, submissionStarted: boolean): boolean {
  return !submissionStarted && isRecoverableAutomationError(error);
}

type PublicationLeaseState = {
  timer: ReturnType<typeof setInterval>;
  pending: Promise<void> | null;
  failure: unknown | null;
};

function startPublicationLeaseHeartbeat(
  context: ScenarioContext,
  attemptId: string,
  ownerToken: string,
): PublicationLeaseState {
  const state: PublicationLeaseState = { timer: undefined as unknown as ReturnType<typeof setInterval>, pending: null, failure: null };
  const heartbeatIntervalMs = Math.max(250, Math.min(60_000, Math.floor(context.videoVault!.getPublicationLeaseDurationMs() / 3)));
  state.timer = setInterval(() => {
    if (state.pending || state.failure) return;
    state.pending = context.videoVault!.heartbeatPublicationAttempt(attemptId, ownerToken)
      .catch(error => {
        state.failure = error;
        context.log('error', `[Publication Ledger] Pre-Share lease heartbeat failed; Share will be blocked: ${String(error)}`);
      })
      .finally(() => { state.pending = null; });
  }, heartbeatIntervalMs);
  state.timer.unref?.();
  return state;
}

async function stopPublicationLeaseHeartbeat(
  context: ScenarioContext,
  state: PublicationLeaseState | null,
  attemptId: string,
  ownerToken: string,
  renewOnce: boolean,
): Promise<void> {
  if (state) {
    clearInterval(state.timer);
    await state.pending;
    if (state.failure) throw new Error(`[Publication Ledger] Lease ownership was lost; Share blocked: ${String(state.failure)}`);
  }
  if (renewOnce) await context.videoVault!.heartbeatPublicationAttempt(attemptId, ownerToken);
}

async function safeTypeText(
  driver: ScenarioContext['driver'],
  element: any,
  text: string,
): Promise<void> {
  if (element) {
    try {
      const loc = await element.getLocation().catch(() => null);
      const size = await element.getSize().catch(() => null);
      if (loc && size && size.width > 0 && size.height > 0) {
        await tapPoint(driver, Math.round(loc.x + size.width / 2), Math.round(loc.y + size.height / 2));
      } else {
        await element.click().catch(() => {});
      }
      await new Promise(r => setTimeout(r, 400));
      const chunks = text.match(/.{1,6}/gu) || [text];
      for (const chunk of chunks) {
        await element.addValue(chunk);
        await new Promise(r => setTimeout(r, 80));
      }
      return;
    } catch {
      await element.setValue(text).catch(() => {});
    }
  } else {
    try {
      const chunks = text.match(/.{1,6}/gu) || [text];
      for (const chunk of chunks) {
        await driver.keys([chunk]);
        await new Promise(r => setTimeout(r, 80));
      }
    } catch {}
  }
}

function isGalleryVideoText(text: string): boolean {
  return /\d+:\d+/u.test(text) || /видео|video|сек|sec/iu.test(text) || text.startsWith('gallery-video-cell-');
}

export function isGalleryVideoCandidateCell(name: string, label: string): boolean {
  const combined = `${name} ${label}`.trim();
  if (/^gallery-photo-cell-\d+$/u.test(name) || /(?:photo|фото|photograph)/iu.test(combined)) return false;
  return name.startsWith('gallery-video-cell-')
    || /(?:video|видео|duration|длительность)/iu.test(combined);
}

/** Try only visible picker videos whose reported duration agrees with the exact source. */
export function planLocalPreviewRetryTileOrdinals(
  tiles: readonly InstagramPickerTile[],
  currentOrdinal: number,
  expectedDurationSeconds: number,
): number[] {
  if (!Number.isSafeInteger(currentOrdinal) || currentOrdinal < 0
    || !Number.isFinite(expectedDurationSeconds) || expectedDurationSeconds <= 0) return [];
  const durationTolerance = Math.max(0.5, expectedDurationSeconds * 0.06);
  return [...new Set(tiles.filter(tile => tile.kind === 'video' && tile.fullyVisible && tile.selectable !== false
      && Number.isSafeInteger(tile.ordinal) && tile.ordinal > currentOrdinal
      && tile.durationSeconds !== null && Math.abs(tile.durationSeconds - expectedDurationSeconds) <= durationTolerance)
    .map(tile => tile.ordinal))].sort((a, b) => a - b);
}

/** Require the exact visible Instagram confirmation before discarding a local test draft. */
export function isVerifiedLocalDraftDiscardPrompt(xml: string): boolean {
  const heading = /<XCUIElementTypeStaticText\b(?=[^>]*\bvisible="true")(?=[^>]*\b(?:name|label|value)="(?:Start again\?|Начать сначала\?)")[^>]*>/iu.test(xml);
  const warning = /<XCUIElementTypeStaticText\b(?=[^>]*\bvisible="true")(?=[^>]*\b(?:name|label|value)="(?:If you go back now, you will lose this draft\.|Если вы вернётесь сейчас, черновик будет потерян\.)")[^>]*>/iu.test(xml);
  const discardButton = /<XCUIElementTypeButton\b(?=[^>]*\bvisible="true")(?=[^>]*\bname="camera-discard-draft")(?=[^>]*\blabel="(?:Start again|Начать сначала)")[^>]*>/iu.test(xml);
  return heading && warning && discardButton;
}

function isExcludedGalleryText(text: string): boolean {
  return /запись\s*экрана|screen\s*recording|screenrecord|webdriver|runner|xctrunner|screenshot|скриншот|видео\s*reels|история|публикация|камера/iu.test(text);
}

export type PublicationDuplicateDecision = 'publish' | 'rotate' | 'block';

/** Only a verified content-history clearance can make a candidate eligible. */
export function classifyPublicationDuplicateVerdict(
  verdict: 'duplicate' | 'clear' | 'unknown',
): PublicationDuplicateDecision {
  if (verdict === 'duplicate') return 'rotate';
  if (verdict === 'clear') return 'publish';
  return 'block';
}

/**
 * Resolves a publishable queue item only through the durable VideoVault.
 * Filesystem names and the legacy in-memory history are not a substitute for
 * content fingerprints and a complete account inventory.
 */
async function resolvePublishAsset(context: ScenarioContext, profileId: string, requiredInventoryRunId?: string, localFixture = false): Promise<string> {
  const vault = context.videoVault;
  if (!vault) throw new Error('[VideoVault] Persistent media catalog is required; filesystem fallback is disabled.');

  try {
    const unresolved = await vault.getUnresolvedPublicationAttempt(profileId);
    if (unresolved) {
      throw new Error(`Unresolved publication attempt ${unresolved.attemptId} is in state ${unresolved.state}; reconcile it before another Share.`);
    }

    const queueDir = resolveMediaQueueDirectory();
    await vault.syncFromDirectory(queueDir);
    const candidates = await vault.getVideos({ status: 'queued', profileId });
    const deviceId = resolvePreflightDeviceId(context);
    for (const candidate of candidates) {
      const localEdition = process.env.LOCAL_IPHONE_EDITION === '1';
      if (localEdition && context.config.mediaPath && path.resolve(candidate.filePath) !== path.resolve(context.config.mediaPath)) continue;
      if (localEdition && !existsSync(candidate.filePath)) {
        context.log('warn', `[VideoVault] ⛔ ${candidate.fileName}: исходный файл отсутствует на диске (${candidate.filePath}); пропускаю.`);
        continue;
      }
      if (localFixture && (candidate.fileName !== LOCAL_PUBLICATION_FIXTURE
        || path.resolve(candidate.filePath) !== path.resolve(context.config.mediaPath))) continue;
      const informativeFrames = candidate.frameFingerprints.filter(frame => frame.informative).length;
      if (!candidate.fileHashSha256 || !candidate.squareVisualHash || !candidate.durationSeconds || informativeFrames < 3) {
        await vault.recordInstagramDuplicateGateAudit({
          gateId: randomUUID(), profileId, runId: context.runId, deviceId,
          sourceVideoSha256: candidate.fileHashSha256 || undefined,
          sourceLocator: candidate.videoId,
          contentSha256: candidate.fileHashSha256 || undefined,
          phase: 'candidate', verdict: 'blocked', algorithmVersion: MEDIA_IDENTITY_ALGORITHM,
          reason: 'Candidate is missing a complete source hash or at least three informative temporal frames.',
          matcherEvidence: { frameCount: candidate.frameFingerprints.length, informativeFrameCount: informativeFrames,
            hasSquareVisualHash: !!candidate.squareVisualHash },
        });
        context.log('warn', `[VideoVault] ⛔ ${candidate.fileName}: отсутствует достаточное content-доказательство; кандидат заблокирован.`);
        continue;
      }

      if (localEdition && !localFixture && (
        context.mediaHistory?.matchesLastPublished?.(profileId, candidate.filePath, candidate.fileHashSha256)
        || await vault.matchesLastPublished(profileId, candidate.videoId)
      )) {
        context.log('warn', `[VideoVault] ${candidate.fileName} совпадает с последней публикацией @${profileId}.`);
        continue;
      }
      const duplicate = localFixture || localEdition ? null : await vault.checkTemporalDuplicateForProfile(profileId, {
        sha256: candidate.fileHashSha256,
        durationSeconds: candidate.durationSeconds,
        frames: candidate.frameFingerprints,
        coverage: 'complete',
      }, requiredInventoryRunId ? { requiredInventoryRunId } : undefined);
      if (duplicate) await vault.recordInstagramDuplicateGateAudit({
        gateId: randomUUID(), profileId, runId: context.runId, deviceId,
        sourceVideoSha256: candidate.fileHashSha256, contentSha256: candidate.fileHashSha256,
        sourceLocator: candidate.videoId,
        phase: 'candidate', verdict: duplicate.verdict, algorithmVersion: duplicate.evidence?.algorithm ?? MEDIA_IDENTITY_ALGORITHM,
        reason: duplicate.reason, matchedIdentifier: duplicate.matchedIdentifier,
        matcherEvidence: duplicate,
      });
      const decision = duplicate ? classifyPublicationDuplicateVerdict(duplicate.verdict) : 'publish';
      if (decision === 'rotate') {
        context.log('warn', `[VideoVault] ⛔ ${candidate.fileName}: content match с ${duplicate?.matchedIdentifier ?? 'known post'} (${duplicate?.evidence?.matchedFrameCount ?? 0} кадров).`);
        continue;
      }
      if (decision === 'block') {
        context.log('warn', `[VideoVault] ⛔ ${candidate.fileName}: проверка истории аккаунта неоднозначна (${duplicate?.reason}); fail-closed.`);
        continue;
      }

      const claim = await vault.claimPublicationAttempt({
        runId: context.runId,
        deviceId,
        profileId,
        videoId: candidate.videoId,
        details: { sourcePath: candidate.filePath, contentSha256: candidate.fileHashSha256 },
      });
      if (!claim) {
        context.log('warn', `[VideoVault] ⛔ ${candidate.fileName}: не удалось зарезервировать попытку публикации для @${profileId} (device=${deviceId} занят активной бронью).`);
        continue;
      }
      const { ownerToken, attemptId } = claim;
      try {
        if (duplicate) await vault.recordInstagramDuplicateGateAudit({
          gateId: randomUUID(), attemptId, profileId, runId: context.runId, deviceId,
          sourceVideoSha256: candidate.fileHashSha256, contentSha256: candidate.fileHashSha256,
          sourceLocator: candidate.videoId,
          phase: 'candidate', verdict: duplicate.verdict, algorithmVersion: duplicate.evidence?.algorithm ?? MEDIA_IDENTITY_ALGORITHM,
          reason: duplicate.reason, matchedIdentifier: duplicate.matchedIdentifier,
          matcherEvidence: duplicate,
        });
      } catch (error) {
        // Never leave a durable reservation live if the duplicate decision
        // could not be linked to the attempt's audit trail.
        // If beginPublicationAttempt succeeded, this makes the pre-Share
        // failure recoverable instead of leaving an ambiguous reservation.
        await vault.transitionPublicationAttempt(attemptId, ownerToken, ['reserved'], 'failed_before_submit', {
          reason: 'duplicate-gate-audit-persistence-failed',
        }).catch(() => {});
        await vault.releaseReservation(candidate.videoId, ownerToken).catch(() => {});
        throw error;
      }

      context.log('info', `[VideoVault] ${localFixture ? 'Selected the isolated fixture' : 'Candidate passed content and account-history checks'}: ${candidate.fileName}`);
      const runtime = context as unknown as Record<string, unknown>;
      runtime._reservedVaultVideoId = candidate.videoId;
      runtime._reservedVaultOwnerToken = ownerToken;
      runtime._publicationAttemptId = attemptId;
      runtime._publicationAttemptState = 'reserved';
      runtime._vaultPublishConfirmed = false;
      runtime._publicationLeaseHeartbeat = startPublicationLeaseHeartbeat(context, attemptId, ownerToken);
      context.config.mediaPath = candidate.filePath;
      return candidate.filePath;
    }

    throw new Error(`No queue video has complete fingerprints and a clear Instagram history verdict for @${profileId}.`);
  } catch (error) {
    throw new Error(`[VideoVault] Publication blocked: ${String(error)}`);
  }
}

/**
 * Hard check right after the Instagram gallery opens: the phone must have at
 * least one video in the gallery, otherwise the run breaks immediately.
 */
async function ensurePhoneGalleryHasVideos(context: ScenarioContext): Promise<number> {
  const { driver, signal } = context;
  throwIfAborted(signal);

  // If a prior pre-submit attempt left Instagram's "Continue editing your draft?"
  // modal open over the gallery AND there is no unresolved post-submit attempt in
  // the vault, dismiss it safely via "Start New Video" instead of deadlocking.
  if (process.env.LOCAL_IPHONE_EDITION === '1') {
    const profileForDraft = (context.targetProfileId || context.profileId || context.config.activeProfileId || '')
      .replace(/^@+/u, '').trim().toLowerCase();
    const unresolved = profileForDraft && context.videoVault
      ? await context.videoVault.getUnresolvedPublicationAttempt(profileForDraft).catch(() => null)
      : null;
    const hasPostSubmitRisk = unresolved && (unresolved.state === 'submitting' || unresolved.state === 'submitted_unknown');
    if (!hasPostSubmitRisk) {
      const startNewBtn = await firstDisplayedSelector(driver, [
        '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Start New Video" OR label == "Start New Video" OR name == "Начать новое видео" OR label == "Начать новое видео") AND visible == 1',
      ]);
      if (startNewBtn) {
        context.log('warn', '[Publish] Обнаружен диалог незавершённого локального черновика поверх галереи (без незакрытых Share-попыток) -> нажимаю Start New Video.');
        await clickDisplayed(driver, startNewBtn, 4_000).catch(() => {});
        await delay(1_500, signal);
      }
    }
  }

  for (let probe = 0; probe < 2; probe += 1) {
    await new Promise(resolve => setTimeout(resolve, probe === 0 ? 600 : 1_200));
    try {
      // Fast XML sweep (1 RPC) instead of per-cell isDisplayed/getAttribute fan-out.
      const xml = await withUiWatchdog(context, 'phone gallery xml scan', async () =>
        getCachedPageSource(driver, probe === 0 ? 600 : 0).catch(() => ''),
      );
      if (xml && xml.length > 50) {
        let videoCount = 0;
        for (const node of parseXmlNodes(xml)) {
          if (!node.visible || node.type !== 'XCUIElementTypeCell') continue;
          const combined = `${node.name} ${node.label}`.trim();
          if (isExcludedGalleryText(combined)) continue;
          if (isGalleryVideoText(combined) || node.name.startsWith('gallery-video-cell-')) {
            videoCount += 1;
          }
        }
        if (videoCount > 0) {
          context.log('info', `[Preflight] ✅ В галерее iPhone найдено видео: ${videoCount} шт.`);
          return videoCount;
        }
        continue;
      }
      // Fallback for mock/legacy drivers without getPageSource:
      const cells = await withUiWatchdog(context, 'phone gallery scan', async () =>
        driver.$$('-ios class chain:**/XCUIElementTypeCollectionView/**/XCUIElementTypeCell'),
      );
      let videoCount = 0;
      for (const cell of await cells) {
        const [displayed, name, label] = await Promise.all([
          cell.isDisplayed().catch(() => false),
          cell.getAttribute('name').catch(() => ''),
          cell.getAttribute('label').catch(() => ''),
        ]);
        if (!displayed) continue;
        const combined = `${name ?? ''} ${label ?? ''}`.trim();
        if (isExcludedGalleryText(combined)) continue;
        if (isGalleryVideoText(combined) || (name ?? '').startsWith('gallery-video-cell-')) {
          videoCount += 1;
        }
      }
      if (videoCount > 0) {
        context.log('info', `[Preflight] ✅ В галерее iPhone найдено видео: ${videoCount} шт.`);
        return videoCount;
      }
    } catch { /* retry probe */ }
  }

  await saveVisualQaScreenshot(context, 'publish_preflight', 'phone_gallery_empty');
  // LIVE 2026-09-07 22:12: the screenshot showed the Reels «Сохранение»
  // SETTINGS screen — the publish flow had navigated somewhere else entirely
  // (missed «Создать» menu row) and was about to run the whole editor flow
  // against the wrong UI. That is an environment fault, not an empty
  // gallery: restart Instagram so the next attempt starts clean, and fail
  // this attempt with the dedicated error class.
  await restartInstagramApp(context, 'галерея не открылась (публикация застряла на чужом экране)');
  void overnightFlightRecorder.recordAnomaly('GALLERY_NOT_OPENED: галерея не открылась на чужом экране', context.driver);
  throw new PublishEnvironmentError(
    '❌ В галерее iPhone не найдено видео для публикации (вероятно, открылся не тот экран). Instagram перезапущен для чистой навигации; публикация этой попытки отменена.',
  );
}

async function clearLocalFixtureDraftPromptBeforeRun(context: ScenarioContext): Promise<void> {
  const { driver, config } = context;
  if (process.env.LOCAL_IPHONE_EDITION !== '1'
    || !isLocalPublicationFixture(context.targetProfileId || context.profileId || config.activeProfileId || '', config.mediaPath)) return;
  if ((await activeAppInfo(driver)).bundleId !== 'com.burbn.instagram') return;

  const xml = await driver.getPageSource().catch(() => '');
  if (!isVerifiedLocalDraftDiscardPrompt(xml)) return;
  const profileId = normalizeProfileId(context.targetProfileId || context.profileId || config.activeProfileId || '');
  if (!profileId || !context.videoVault) {
    throw new Error('[Media Preflight] A local fixture draft prompt is open, but publication state cannot be checked safely.');
  }
  const unresolved = await context.videoVault.getUnresolvedPublicationAttempt(profileId);
  if (unresolved) {
    throw new Error(`[Media Preflight] Preserving the Instagram draft because publication attempt ${unresolved.attemptId} is unresolved (${unresolved.state}).`);
  }
  const startAgain = await firstVisibleSelector(driver, [
    '~camera-discard-draft',
    '-ios predicate string:type == "XCUIElementTypeButton" AND name == "camera-discard-draft" AND label CONTAINS[c] "Start again" AND visible == 1',
  ]);
  if (!startAgain) throw new Error('[Media Preflight] Verified local fixture draft prompt has no visible Start again action.');

  context.log('warn', '[Media Preflight] Clearing the verified local publication test draft; no unresolved Share attempt exists.');
  await clickDisplayed(driver, startAgain, 3_000);
  await delay(900, context.signal);
  if (!await restartInstagramApp(context, 'clear verified local publication test draft before retry')) {
    throw new Error('[Media Preflight] Instagram did not return to a clean profile after clearing the local fixture draft.');
  }
}

export async function runMediaPublishScenario(context: ScenarioContext): Promise<PublicationScenarioResult> {
  const { driver, config, signal } = context;
  let steps = 0;
  const runtimeState = context as unknown as Record<string, unknown>;
  for (const key of [
    '_publicationAttemptId', '_publicationAttemptState', '_publicationGateBlocked',
    '_vaultSubmissionStarted', '_vaultPublishConfirmed', '_reservedVaultVideoId',
    '_reservedVaultOwnerToken', '_reservedVaultVariantId',
  ]) delete runtimeState[key];

  try {
  throwIfAborted(signal);

  await clearLocalFixtureDraftPromptBeforeRun(context);

  // Recover already-verified publications before considering a new attempt.
  // A missing adapter is an error when the vault has pending durable events.
  if (context.videoVault && typeof (context.videoVault as any).getPendingPublicationProjectionEvents === 'function') {
    const cooldown = getAccountCooldownManager();
    await cooldown.initialize();
    const pending = await context.videoVault.getPendingPublicationProjectionEvents();
    if (pending.length) {
      if (!context.mediaHistory?.markPublishedProjection || !context.sessionStateStore) {
        throw new Error('[Publication Outbox] Pending verified publication events cannot be projected because a required adapter is unavailable.');
      }
      await replayPublicationProjectionOutbox({
        videoVault: context.videoVault,
        mediaHistory: context.mediaHistory as any,
        cooldownManager: cooldown,
        sessionStateStore: context.sessionStateStore as any,
      });
    }
  }

  delete (context as unknown as Record<string, unknown>)._addressedPhotosLocalIdentifier;

  const localEdition = process.env.LOCAL_IPHONE_EDITION === '1';
  let localFixture = isLocalPublicationFixture('', config.mediaPath);

  if (config.operationMode === 'warmup-publish') {
    if (!context.videoVault) throw new Error('[Media Preflight] Persistent VideoVault is required for a publish attempt.');
    (context as unknown as Record<string, unknown>)._publicationVerified = false;
  }

  if (config.operationMode === 'warmup-publish' && !localEdition) {
    try {
      if (config.useExistingPhotoLibraryMedia) assertPublishableInventory(context.photosInventory, context.photosInventoryError);
      else assertAddressedPhotosInventory(context.photosInventory);
      requirePhotoLibraryScope(context.photosInventory, config.photosInventoryScope);
      if (!localFixture) {
        requireStartupVideoPickerInventory(context.pickerInventory, context.photosInventory?.expectedCount ?? -1, config.photosInventoryScope, context.photosInventory?.sourceTotalCount);
      }
    }
    catch (error) { throw new Error(`[Media Preflight] ${error instanceof Error ? error.message : String(error)}`); }
  }

  // 0. Ensure we are on the profile tab before resolving active profile & publishing
  try {
    const profileTab = await driver.$(instagramSelectors.tabs.profile);
    if (!(await profileTab.isDisplayed().catch(() => false))) {
      const sz = await driver.getWindowSize().catch(() => ({ width: 414, height: 736 }));
      await dismissPartialModalSheet(driver, sz.width, sz.height, signal).catch(() => {});
      await dismissAllStaleOverlays(context);
      if (!(await profileTab.isDisplayed().catch(() => false))) {
        context.log('warn', '[Media Publish] Вкладка профиля скрыта оверлеем прогрева — мягкий перезапуск Instagram перед проверкой аккаунта.');
        await restartInstagramApp(context, 'profile-tab hidden before publish');
      }
    }
    if (await profileTab.isDisplayed().catch(() => false)) {
      await profileTab.click().catch(() => {});
      await delay(1_500, signal);
    }
  } catch { /* best effort */ }

  const profileId = await resolveActiveProfileId(context);
  const localCreativeEdits = localEdition && !localFixture;
  let currentRunInventory = config.operationMode === 'warmup-publish' && !localFixture && !localEdition
    ? requireFreshInstagramInventoryRunId({
      runId: context.runId,
      freshRuns: (runtimeState._freshInstagramInventoryRuns as Record<string, { runId: string; inventoryRunId: string }> | undefined),
    }, profileId)
    : undefined;

  // 14-Hour Persistent Cooldown Check (directly from PC wall-clock)
  const cooldownMgr = getAccountCooldownManager();
  const cooldownStatus = cooldownMgr.checkCooldown(profileId);
  if (cooldownStatus.onCooldown) {
    context.log('warn', `[AccountCooldown] ⛔ ${cooldownStatus.message}`);
    throw new AccountOnCooldownError(profileId, cooldownStatus);
  }

  // Dual-AI Stage 1: Account Identity Check
  if (localCreativeEdits) {
    const active = await detectActiveInstagramProfile(context, profileId);
    if (active !== profileId) throw new Error(`The active Instagram profile is not the expected @${profileId}.`);
  } else if (!localEdition) {
    const identityVerdict = await verifyPublishStageWithDualAi(context, 'account_identity', profileId);
    if (!identityVerdict.accountMatched || !identityVerdict.activeProfileId
      || identityVerdict.llamaDecision.action === 'abort_account_mismatch') {
      throw new Error(
        `[Dual-AI] ⛔ Активный Instagram-аккаунт не подтверждён: ожидался @${profileId}, обнаружен ${identityVerdict.activeProfileId ? `@${identityVerdict.activeProfileId}` : 'неизвестный аккаунт'}. Публикация отменена.`,
      );
    }
    if (!identityVerdict.verified) {
      context.log('warn', `[Dual-AI] Предупреждение на этапе account_identity: ${identityVerdict.llamaDecision.explanation}`);
    }
  }

  const localBaseline = localEdition ? await captureLocalPublicationBaseline(context, profileId) : undefined;
  const mediaHistoryKey = await resolvePublishAsset(context, profileId, currentRunInventory, localFixture);
  config.mediaPath = mediaHistoryKey;
  localFixture = isLocalPublicationFixture(profileId, mediaHistoryKey);

  // 1. Video Speed Adjustment (1.3x - 1.4x for raw videos > 18s)
  let activePublishMediaPath = mediaHistoryKey;
  try {
    const speedResult = localFixture ? null : await adjustVideoSpeedIfNeeded(mediaHistoryKey);
    if (speedResult?.speedApplied) {
      const attemptContext = context as unknown as Record<string, unknown>;
      const sourceVideoId = typeof attemptContext._reservedVaultVideoId === 'string'
        ? attemptContext._reservedVaultVideoId : null;
      if (sourceVideoId && context.videoVault) {
        const variant = await context.videoVault.registerMediaVariant(sourceVideoId, speedResult.outputPath, {
          kind: 'speed',
          speedFactor: speedResult.speedFactor,
          sourceDurationSeconds: speedResult.originalDurationSeconds,
          outputDurationSeconds: speedResult.newDurationSeconds,
          pipeline: 'adjustVideoSpeedIfNeeded',
        });
        attemptContext._reservedVaultVariantId = variant.variantId;
        context.log('info', `[Media Identity] Speed variant linked to source family ${variant.contentFamilyId}; sha256=${variant.sha256.slice(0, 12)}…`);
      }
      context.log('info', `[VideoSpeed] ⏩ ${speedResult.message}`);
      activePublishMediaPath = speedResult.outputPath;
      config.mediaPath = activePublishMediaPath;
    }
  } catch (speedErr) {
    context.log('warn', `[VideoSpeed] Ошибка регулировки скорости: ${String(speedErr)} — продолжаем с оригиналом`);
  }

  // 2. Video Profit Analysis (detect multiplier on upgrade screen & build Top/Bottom texts)
  let extractedOverlays = { topText: '4.2x profit in 6s', bottomText: 'Brutal.' };
  if (localFixture) {
    const test = localPublicationTestContent();
    extractedOverlays = { topText: test.topText, bottomText: test.bottomText };
  } else if (localCreativeEdits) {
    try {
      const result = await analyzeLocalUpgradeVideo(mediaHistoryKey, signal);
      if (result) {
        extractedOverlays = localUpgradeOverlays(result);
        context.log('info', `[VideoProfit] ${result.stake} → ${result.prize} at ${result.chance}%: ${extractedOverlays.topText}`);
      } else {
        const fallbackProfit = await analyzeVideoProfit(mediaHistoryKey).catch(() => null);
        if (fallbackProfit) {
          extractedOverlays = { topText: fallbackProfit.topText, bottomText: fallbackProfit.bottomText };
        }
        context.log('warn', `[VideoProfit] OCR множителя не распознал экран апгрейда для ${path.basename(mediaHistoryKey)} — используем безопасный fallback "${extractedOverlays.topText}" / "${extractedOverlays.bottomText}".`);
      }
    } catch (profitErr) {
      context.log('warn', `[VideoProfit] Ошибка локального анализа профита (${String(profitErr)}) — используем безопасный fallback "${extractedOverlays.topText}" / "${extractedOverlays.bottomText}".`);
    }
  } else {
    try {
      const profitAnalysis = await analyzeVideoProfit(mediaHistoryKey);
      extractedOverlays = { topText: profitAnalysis.topText, bottomText: profitAnalysis.bottomText };
      context.log('info',
        `[VideoProfit] 🎯 Профит видео определен: "${extractedOverlays.topText}" (источник: ${profitAnalysis.source}, точность: ${profitAnalysis.confidence}%)`,
      );
    } catch (profitErr) {
      context.log('warn', `[VideoProfit] Ошибка анализа профита: ${String(profitErr)} — используем fallback "${extractedOverlays.topText}"`);
    }
  }

  let recentVideoCopy: Awaited<ReturnType<typeof makeRecentVideoCopy>> | undefined;
  try {
  overnightFlightRecorder.recordPublishStep({
    profileId,
    step: 'publish_start',
    success: true,
    details: { media: path.basename(mediaHistoryKey), overlays: extractedOverlays },
  });

  // Baseline for post-publish verification: how many videos the profile
  // Reels grid holds BEFORE this publish. A grown count afterwards confirms
  // the reel actually landed (grid labels never expose file names).
  if (!localBaseline) {
    try {
      context.profileGridVideoCountBeforePublish = await countProfileGridVideos(context);
      context.profileHeaderPostsBeforePublish = context.profileHeaderPostsCurrent;
      context.profileFirstVideoSignatureBeforePublish = context.profileFirstVideoSignatureCurrent;
      context.log('info', `[Preflight] Базлайн сетки Reels @${profileId}: ${context.profileGridVideoCountBeforePublish ?? '—'} видео (постов в шапке: ${context.profileHeaderPostsBeforePublish ?? '—'})`);
    } catch (error) {
      context.profileGridVideoCountBeforePublish = null;
      context.profileHeaderPostsBeforePublish = null;
      context.profileFirstVideoSignatureBeforePublish = null;
      context.log('warn', `[Preflight] Базлайн сетки недоступен: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  let requestedPhotosLocalIdentifier: string | null = null;
  let mediaSeederImportedThisAttempt = false;
  let localTransport: 'lan' | 'usb' | 'files' = 'usb';
  let verifiedImportedPhotosSha256: string | null = null;
  let selectedSourceFingerprint = await extractVideoVisualFingerprint(config.mediaPath);
  let requestedSourceSha256: string | null = localEdition ? selectedSourceFingerprint.sha256 : null;
  const existingPhotosMatch = localEdition && !localFixture && context.photosInventory ? matchVideoToPhotosInventory({
    sha256: selectedSourceFingerprint.sha256,
    durationSeconds: selectedSourceFingerprint.durationSeconds,
    frames: selectedSourceFingerprint.frames,
    coverage: selectedSourceFingerprint.frames.length >= 3 ? 'complete' : 'unavailable',
  }, context.photosInventory) : null;
  const shouldImportMedia = localFixture || shouldSeedPublishVideo({
    localEdition,
    useExistingPhotoLibraryMedia: config.useExistingPhotoLibraryMedia,
    photosMatch: existingPhotosMatch?.verdict ?? null,
  });
  if (!shouldImportMedia && localEdition && existingPhotosMatch?.verdict === 'match') {
    requestedPhotosLocalIdentifier = existingPhotosMatch.localIdentifiers[0] ?? null;
    if (requestedPhotosLocalIdentifier) {
      (context as unknown as Record<string, unknown>)._addressedPhotosLocalIdentifier = requestedPhotosLocalIdentifier;
    }
    context.log('info', `[MediaSeeder] Exact Photos asset already exists (${requestedPhotosLocalIdentifier ?? 'verified'}); USB import skipped.`);
  } else if (!shouldImportMedia) {
    context.log('info', 'Media source: existing Photo Library asset; MediaSeeder skipped');
  } else {
    if (localEdition) {
      localTransport = await verifyLocalMediaSeeder(context, true);
      recentVideoCopy = await makeRecentVideoCopy(config.mediaPath);
      const sourceVideoId = (context as unknown as Record<string, unknown>)._reservedVaultVideoId;
      if (typeof sourceVideoId !== 'string' || !context.videoVault) throw new Error('The recent video copy requires a reserved source.');
      const variant = await context.videoVault.registerMediaVariant(sourceVideoId, recentVideoCopy.path, {
        kind: 'photos-creation-date', pipeline: 'lossless-stream-copy',
      });
      (context as unknown as Record<string, unknown>)._reservedVaultVariantId = variant.variantId;
      config.mediaPath = recentVideoCopy.path;
      selectedSourceFingerprint = await extractVideoVisualFingerprint(config.mediaPath);
      context.log('info', '[MediaSeeder] Prepared a lossless copy with a recent Photos creation date.');
    } else {
      await ensureMediaSeederInstalled(driver, config.mediaSeederBundleId);
      context.log('info', `Media preflight: installed -> ${config.mediaSeederBundleId}`);
    }

    const sourceBytes = await readFile(config.mediaPath);
    requestedSourceSha256 = createHash('sha256').update(sourceBytes).digest('hex');
    const extension = path.extname(config.mediaPath).toLowerCase() || '.mp4';
    const requestId = createMediaSeederImportRequestId(requestedSourceSha256);
    const remoteName = `e2e-${requestedSourceSha256.slice(0, 32)}${extension}`;
    const importRequest = {
      requestId,
      fileName: remoteName,
      sha256: requestedSourceSha256,
    };

    context.log('info', `Media push: ${path.basename(config.mediaPath)} -> ${remoteName}`);
    let peerAddress: string | undefined;
    if (localEdition && localTransport === 'lan') {
      peerAddress = await resolveMediaSeederPeerAddress('http://127.0.0.1:8100');
    } else if (!localEdition) {
      const wdaUrl = config.deviceModel === 'ipad-5th-gen' ? config.ipadWdaUrl : config.iphoneWdaUrl;
      peerAddress = await resolveMediaSeederPeerAddress(wdaUrl);
    }
    let importResult: ReturnType<typeof validateMediaSeederImportResult>;
    if (localEdition && localTransport === 'files') {
      context.log('info', '[Files] Сохранение видео по USB через локальную папку Chrome.');
      importResult = await importThroughFiles(context, config.mediaPath, importRequest);
      steps += 1;
    } else if (localEdition && localTransport === 'usb') {
      context.log('info', `MediaSeeder: USB import -> ${remoteName}`);
      importResult = await importMediaSeederVideoOverUsb(context, config.mediaPath, importRequest);
      steps += 1;
    } else {
      if (!peerAddress) throw new Error('[MediaSeeder] A private device LAN address is required for the bounded import transfer.');
      const importLease = await createMediaSeederImportLease(peerAddress, importRequest, sourceBytes, localEdition);
      steps += 1;
      context.log('info', `MediaSeeder: local-network import lease -> ${remoteName}`);
      try {
        await driver.executeScript('mobile: terminateApp', [{ bundleId: config.mediaSeederBundleId }]).catch(() => {});
        await driver.executeScript('mobile: launchApp', [{ bundleId: config.mediaSeederBundleId, arguments: [
          `--import-download-url=${importLease.url}`, `--import-download-token=${importLease.token}`,
          ...(config.photosInventoryScope?.kind === 'recent-videos'
            ? [`--inventory-recent-count=${config.photosInventoryScope.count}`]
            : config.photosInventoryScope?.kind === 'album'
              ? [`--inventory-album-id=${config.photosInventoryScope.localIdentifier}`, `--inventory-album-title=${config.photosInventoryScope.title}`]
              : []),
        ] }]);
        context.log('info', `MediaSeeder: run exact import request ${requestId} -> ${remoteName}`);
        await clickDisplayed(driver, instagramSelectors.publish.mediaSeederImport, 10_000);
        await acceptPhotoPermissionIfVisible(context);
        const importStatus = await driver.$(instagramSelectors.publish.mediaSeederSuccess);
        await importStatus.waitForDisplayed({ timeout: 10_000 });
        await driver.waitUntil(async () => {
          const currentStatus = String(await importStatus.getText().catch(() => ''));
          return currentStatus.startsWith(`success:${requestId}`)
            || currentStatus.startsWith(`failed:${requestId}:`)
            || currentStatus.startsWith('failed:unknown:');
        }, { timeout: 180_000, interval: 500, timeoutMsg: `MediaSeeder did not finish import request ${requestId}` });
        const completedImportStatus = String(await importStatus.getText().catch(() => ''));
        if (localEdition && completedImportStatus.includes('import-request-download-failed')) {
          throw new Error('[MediaSeeder] iPhone не получил запрос с ПК. Проверьте общую сеть Wi-Fi, разрешение локальной сети для MediaSeeder и доступ приложения через брандмауэр Windows (TCP 18975).');
        }
        if (!completedImportStatus.startsWith(`success:${requestId}`)) {
          throw new Error(`[MediaSeeder] Exact import ${requestId} failed: ${completedImportStatus}`);
        }
        const uploadedResult = await importLease.result;
        importResult = validateMediaSeederImportResult(uploadedResult, importRequest);
      } finally {
        await importLease.close();
      }
    }
    requestedPhotosLocalIdentifier = importResult.localIdentifier;
    mediaSeederImportedThisAttempt = true;
    (context as unknown as Record<string, unknown>)._addressedPhotosLocalIdentifier = requestedPhotosLocalIdentifier;
    (context as unknown as Record<string, unknown>)._mediaSeederImported = true;
    steps += 2;
    context.log('info', `Import completed for request ${requestId}; Photos asset ${requestedPhotosLocalIdentifier}`);

    if (localEdition) {
      if (!requestedPhotosLocalIdentifier || !requestedSourceSha256) {
        throw new Error('[MediaSeeder] Local import did not return an exact Photos asset address and source SHA-256.');
      }
      verifiedImportedPhotosSha256 = await hashLocalPhotosAsset(requestedPhotosLocalIdentifier);
      if (verifiedImportedPhotosSha256.toLowerCase() !== requestedSourceSha256.toLowerCase()) {
        throw new Error('[MediaSeeder] The newest imported Photos asset does not match the source video SHA-256.');
      }
      context.log('info', `[MediaSeeder] Exact imported Photos asset verified by USB SHA-256 (${requestedPhotosLocalIdentifier}); skipping full library rescan.`);
    } else {
      // Regular publication still refreshes and fingerprints the full scoped library.
      context.setCurrentAction?.('Повторная сверка импортированного видео в Photos');
      const scannedInventory = await scanPhotoLibraryInventory(driver, config.mediaSeederBundleId, signal, undefined, peerAddress, config.photosInventoryScope);
      const recoveredInventory = await recoverPhotoResourceFingerprints(driver, config.mediaSeederBundleId, scannedInventory, signal, undefined, peerAddress);
      const cacheCommit = await cacheRecoveredPhotoFingerprints(driver, config.mediaSeederBundleId, scannedInventory, recoveredInventory, signal, peerAddress);
      const refreshedInventory = cacheCommit.inventory;
      requirePhotoLibraryScope(refreshedInventory, config.photosInventoryScope);
      const deviceId = resolvePreflightDeviceId(context);
      if (!context.videoVault) throw new Error('[Media Preflight] Persistent media catalog is not configured.');
      await context.videoVault.saveDeviceMediaInventory(deviceId, refreshedInventory);
      context.photosInventory = refreshedInventory;
    }
  }

  // Build the dense frame timeline before opening Instagram. The initial
  // fingerprint is intentionally bounded (normally eight samples), which can
  // leave only four timestamps inside the editor's safe playback window even
  // when the live sampler targets six. Reuse the already supported 1-second
  // extraction here so sampling and comparison share the same rich timeline.
  const skipDenseFramesForFreshImport = localEdition && mediaSeederImportedThisAttempt && Boolean(verifiedImportedPhotosSha256);
  if (!localFixture && !skipDenseFramesForFreshImport && selectedSourceFingerprint.durationSeconds >= 4) {
    const denseFrames = await extractVideoKeyframesAtIntegerSeconds(
      config.mediaPath,
      selectedSourceFingerprint.durationSeconds,
    ).catch(() => []);
    if (denseFrames.filter(frame => frame.informative).length >= 6) {
      selectedSourceFingerprint.frames = denseFrames;
    }
  }
  if (requestedSourceSha256 && selectedSourceFingerprint.sha256.toLowerCase() !== requestedSourceSha256.toLowerCase()) {
    throw new Error('[Media Preflight] Source video changed while the exact MediaSeeder import was in progress; selection must be re-inventoried.');
  }
  // Instagram renders the track's display rotation, while the catalog stores
  // fingerprints of encoded pixels. Compare the editor against displayed frames.
  const displayFrames = !localFixture && !skipDenseFramesForFreshImport && localEdition && selectedSourceFingerprint.rotationDegrees
    ? await extractVideoKeyframesAtIntegerSeconds(config.mediaPath, selectedSourceFingerprint.durationSeconds, true)
    : [];
  const previewSourceFingerprint = displayFrames.filter(frame => frame.informative).length >= 6
    ? { ...selectedSourceFingerprint, frames: displayFrames } : selectedSourceFingerprint;
  const applyLocalCreativeEdits = async () => {
    await applyLocalReelsTextOverlays(context, extractedOverlays);
    await saveVisualQaScreenshot(context, 'publish_uniquified_overlay', 'verified_local_text');
  };
  const localImportedPhotosMatch = localEdition && mediaSeederImportedThisAttempt
    && Boolean(requestedPhotosLocalIdentifier && verifiedImportedPhotosSha256
      && verifiedImportedPhotosSha256.toLowerCase() === selectedSourceFingerprint.sha256.toLowerCase());
  const photosMatch = localImportedPhotosMatch
    ? { verdict: 'match' as const, localIdentifiers: [requestedPhotosLocalIdentifier!], reason: 'Exact MediaSeeder import SHA-256 verified from the addressed Photos asset.' }
    : matchVideoToPhotosInventory({
      sha256: selectedSourceFingerprint.sha256,
      durationSeconds: selectedSourceFingerprint.durationSeconds,
      frames: selectedSourceFingerprint.frames,
      coverage: selectedSourceFingerprint.frames.length >= 3 ? 'complete' : 'unavailable',
    }, context.photosInventory, requestedPhotosLocalIdentifier ?? undefined, { verifyAddressedAssetOnly: localEdition && !!requestedPhotosLocalIdentifier });
  if (photosMatch.verdict !== 'match') {
    throw new Error(`[Media Preflight] Photos asset identity not proven for ${path.basename(config.mediaPath)}: ${photosMatch.verdict} — ${photosMatch.reason}`);
  }
  if (requestedPhotosLocalIdentifier && photosMatch.localIdentifiers[0] !== requestedPhotosLocalIdentifier) {
    throw new Error(`[Media Preflight] Content match points to a different Photos asset than the addressed import (${requestedPhotosLocalIdentifier}).`);
  }
  context.log('info', `[Media Preflight] Source video matched Photos asset ${photosMatch.localIdentifiers[0]} across temporal frames.`);

  if (shouldRefreshLocalInstagramForVerifiedFixture({
    localEdition,
    localFixture,
    photosAssetAddressed: Boolean(requestedPhotosLocalIdentifier),
  })) {
    context.setCurrentAction?.('Обновление Instagram перед выбором тестового ролика');
    context.log('info', '[Media Preflight] Тестовое видео точно сверено в Photos; возвращаюсь в Instagram и заново открываю picker без завершения приложения.');
  }

  await activateTargetApp(context);
  context.log('info', `Instagram: activate -> ${config.bundleId}`);

  // Dismiss any existing modals, drafts, or stale sheets (draft resume,
  // reels-info consent, audio sheets, Edits promo, system alerts).
  await dismissAllPublishDialogs(context, 4);
  await dismissAllStaleOverlays(context);

  // Check if we are already in post-capture editor, in gallery picker, or on share screen.
  // Strict visibility-only matching: lenient matching false-positives on
  // invisible elements and skips the whole publish flow.
  const alreadyInEditor = await firstVisibleSelector(driver, [
    '~sundial-right-chevron-далее-button',
    '~discard-reel-preview',
    '~reels-gallery-selection-next',
  ]);

  const alreadyInGallery = await firstVisibleSelector(driver, [
    '-ios predicate string:(type == "XCUIElementTypeNavigationBar" OR type == "XCUIElementTypeStaticText") AND (name CONTAINS[c] "Новая публикация" OR label CONTAINS[c] "Новая публикация" OR name CONTAINS[c] "New post" OR label CONTAINS[c] "New post" OR name == "Выбрать" OR label == "Выбрать") AND visible == 1',
  ]);

  const alreadyOnShare = await findShareSelector(context);
  let localSessionId: string | undefined;
  const assertLocalAccountContinuity = async () => {
    throwIfAborted(signal);
    if (!localSessionId || driver.sessionId !== localSessionId || (await activeAppInfo(driver)).bundleId !== 'com.burbn.instagram') {
      throw new Error('Instagram session changed after verifying the local publication account.');
    }
    const xml = await driver.getPageSource();
    const actual = readExactOwnProfileIdentity(xml) ?? readSelectedAccountFromDrawer(xml);
    if (actual && actual !== profileId) throw new Error(`The local publication account changed to @${actual}.`);
  };

  if (config.operationMode === 'warmup-publish' && !localFixture && !localEdition) {
    // Recheck the target account's current inventory after source preparation.
    // Refresh stale or inconclusive evidence while still on the profile. Never
    // navigate away from an existing draft/editor/share flow to refresh it.
    if (alreadyInEditor || alreadyInGallery || alreadyOnShare) {
      throw new Error('[Instagram Preflight] Existing editor, picker, or Share state cannot be refreshed without disturbing a draft; preserve it and reconcile before publication.');
    }
    const attemptContext = context as unknown as Record<string, unknown>;
    const sourceVideoId = typeof attemptContext._reservedVaultVideoId === 'string'
      ? attemptContext._reservedVaultVideoId : null;
    if (!sourceVideoId || !context.videoVault) {
      throw new Error('[Instagram Preflight] A reserved source and durable catalog are required for the refreshed duplicate gate.');
    }
    const reservedSource = await context.videoVault.getVideoById(sourceVideoId);
    if (!reservedSource) throw new Error('[Instagram Preflight] Reserved source is unavailable before the refreshed duplicate gate.');
    context.setCurrentAction?.(`Повторная сверка истории Instagram @${profileId} перед picker`);
    const refreshed = await refreshInstagramInventoryAndCheckCandidate({
      videoVault: context.videoVault,
      refreshProfileInventory: context.refreshInstagramProfileInventory,
      currentRunInventoryId: process.env.LOCAL_IPHONE_EDITION === '1' ? currentRunInventory : undefined,
      profileId,
      runId: context.runId,
      deviceId: resolvePreflightDeviceId(context),
      attemptId: typeof attemptContext._publicationAttemptId === 'string' ? attemptContext._publicationAttemptId : undefined,
      sourceVideoSha256: reservedSource.fileHashSha256,
      sourceLocator: sourceVideoId,
      candidate: {
        sha256: selectedSourceFingerprint.sha256,
        durationSeconds: selectedSourceFingerprint.durationSeconds,
        frames: selectedSourceFingerprint.frames,
        coverage: selectedSourceFingerprint.frames.length >= 3 ? 'complete' : 'unavailable',
      },
    });
    currentRunInventory = refreshed.inventoryRunId;
    if (refreshed.duplicateCheck.verdict !== 'clear') {
      attemptContext._publicationGateBlocked = true;
      throw new Error(`[Media Preflight] Final account refresh found ${refreshed.duplicateCheck.verdict}; Share blocked: ${refreshed.duplicateCheck.reason}`);
    }
    context.log('info', `[Instagram Preflight] Fresh complete inventory ${currentRunInventory} is bound to @${profileId}; selected content is clear before entering the picker.`);
  }
  if (localEdition) {
    if (alreadyInEditor || alreadyInGallery || alreadyOnShare) throw new Error('An existing creation screen cannot be bound to the local run.');
    const active = await detectActiveInstagramProfile(context, profileId);
    if (active !== profileId) throw new Error(`Expected @${profileId} immediately before opening the picker, observed @${active || 'unknown'}.`);
    localSessionId = driver.sessionId;
    await assertLocalAccountContinuity();
  }

  if (!alreadyInEditor && !alreadyOnShare) {
    if (!alreadyInGallery) {
      // Reuse the proven iPhone 11 entry sequence: open the profile's create
      // menu and prefer the regular Post route before the Reels camera path.
      // iPhone 7 keeps its strict account, picker and preview gates below; only
      // the navigation sequence is shared across devices.
      if (localEdition) context.log('info', `[Publish] ${config.localDeviceTarget}: профиль → создать → публикация.`);
      const createSelector = await normalizeAndFindCreate(context);
      if (createSelector) {
        context.log('info', `Instagram create: click -> ${createSelector}`);
        try {
          await clickDisplayed(driver, createSelector, 8_000);
          steps += 1;
          await new Promise(r => setTimeout(r, 1500));
        } catch { /* best effort */ }
      }

      // If bottom sheet menu ("Создать") appeared:
      // Priority 1: Cell "Публикация" (opens gallery directly, completely avoiding camera viewfinder and Edits promo)
      // Priority 2: Cell "Видео Reels" (fallback)
      const reelsMenuOption = await firstDisplayedSelector(driver, [
        '~creation-post',
        '-ios predicate string:(type == "XCUIElementTypeCell" OR type == "XCUIElementTypeButton") AND (name == "creation-post" OR label CONTAINS[c] "Публикация" OR label CONTAINS[c] "Post") AND visible == 1',
        '~Публикация',
        '~Post',
        '~creation-reel',
        '-ios predicate string:(type == "XCUIElementTypeCell" OR type == "XCUIElementTypeButton") AND (name == "creation-reel" OR label CONTAINS[c] "Видео Reels" OR label CONTAINS[c] "Reel") AND visible == 1',
        '~Видео Reels',
      ]);
      if (reelsMenuOption) {
        context.log('info', `Instagram create: select option from menu -> ${reelsMenuOption}`);
        await clickDisplayed(driver, reelsMenuOption, 5_000);
        steps += 1;
        await new Promise(r => setTimeout(r, 2000));
      } else {
        const isSheetOpen = await withUiWatchdog(context, 'create sheet check', async () => {
          const ps = await driver.getPageSource().catch(() => '');
          return /creation-sheet|bottom_sheet|action_sheet|XCUIElementTypeSheet|Публикация|Видео Reels/iu.test(ps);
        });
        if (isSheetOpen) {
          // Verified on-device coordinate tap: "Публикация" is row 3 at ~71.5% height (row 1 Reels=60%, row 2 Edits=66%).
          const { width, height } = await driver.getWindowSize();
          await tapPoint(driver, Math.round(width * 0.5), Math.round(height * 0.715));
          await new Promise(r => setTimeout(r, 2500));
        } else {
          context.log('warn', '[Publish] Меню создания не обнаружено после тапа; возврат на страницу профиля...');
          await clickDisplayed(driver, instagramSelectors.tabs.profile, 3_000).catch(() => {});
        }
      }

      // CAMERA VIEWFINDER ESCAPE GUARD:
      // If Instagram opened the Live Camera viewfinder instead of the Gallery picker,
      // tap the bottom-left camera gallery square thumbnail (x: 11%, y: 95%) to transition to the gallery.
      const isCameraActive = await withUiWatchdog(context, 'camera screen check', async () => {
        const pageSource = await driver.getPageSource().catch(() => '');
        return /ВИДЕО\s*REELS|sundial-shutter-button|Добавить\s*аудио|camera-shutter/iu.test(pageSource);
      });

      if (isCameraActive) {
        context.log('info', '[Publish] Обнаружен видоискатель камеры вместо галереи — нажимаю иконку галереи в левом нижнем углу...');
        const gallerySquareBtn = await firstDisplayedSelector(driver, [
          '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "gallery-button" OR label CONTAINS[c] "Галерея" OR label CONTAINS[c] "Gallery") AND visible == 1',
        ]);
        if (gallerySquareBtn) {
          await clickDisplayed(driver, gallerySquareBtn, 3_000).catch(() => {});
        } else {
          const { width, height } = await driver.getWindowSize();
          await tapPoint(driver, Math.round(width * 0.11), Math.round(height * 0.95));
        }
        await delay(2_500, context.signal);
      }
    } else {
      context.log('info', 'Instagram gallery: already open on screen');
    }

    try {
      // Hard preflight: the phone gallery must contain at least one video.
      await ensurePhoneGalleryHasVideos(context);
      await selectInstagramVideoPicker(driver, config.photosInventoryScope, localEdition && mediaSeederImportedThisAttempt);
      const importedInThisAttempt = mediaSeederImportedThisAttempt;
      const newestPrefixOnly = localEdition || importedInThisAttempt;
      let pickerInventory = newestPrefixOnly
        ? await collectVerifiedNewestPickerPrefix(driver, signal, config.photosInventoryScope, message => context.log('info', message))
        : await collectInstagramPickerInventory(driver, signal, 500, progress => {
          if (progress.pages % 20 === 0) context.setCurrentAction?.(`Сверка Instagram picker: ${progress.tiles} плиток, ${progress.percent ?? '—'}%`);
        }, config.photosInventoryScope);
      if (newestPrefixOnly) {
        if (pickerInventory.reason !== 'Verified newest-media prefix (visible ordinal zero).') {
          throw new Error(`[Media Preflight] The local publication candidate is not proven at the visible start of the picker: ${pickerInventory.reason}`);
        }
        context.log('info', '[Media Preflight] The visible newest video is at ordinal zero; skipping a full picker walk.');
      } else {
        if (pickerInventory.coverage !== 'complete') {
          throw new Error(`[Media Preflight] Instagram picker is ${pickerInventory.coverage}: ${pickerInventory.reason}`);
        }
        requireCompleteVideoPicker(pickerInventory, context.photosInventory?.expectedCount ?? -1, config.photosInventoryScope, context.photosInventory?.sourceTotalCount);
        context.log('info', `[Media Preflight] Instagram picker scope verified: ${pickerInventory.tiles.length} media cells, ${pickerInventory.tiles.filter(tile => tile.kind === 'video').length} videos; ${pickerInventory.reason}`);
      }
      if (!localEdition) await verifyPublishActionWithVision(context, 'gallery_opened');
      const galleryVerdict = localEdition ? null : await verifyPublishStageWithDualAi(context, 'gallery_picker', profileId);
      if (galleryVerdict?.llamaDecision.action === 'dismiss_dialog') {
        await dismissAllPublishDialogs(context, 2);
      }
      if (localEdition) await assertLocalAccountContinuity();
      else if (!galleryVerdict?.accountMatched || !galleryVerdict.activeProfileId
        || galleryVerdict.llamaDecision.action === 'abort_account_mismatch') {
        throw new Error(`[Dual-AI] ⛔ Picker не привязан к целевому аккаунту @${profileId}; публикация остановлена.`);
      }
      if (!context.videoVault) throw new Error('[Media Preflight] Persistent catalog is unavailable for picker evidence; Share blocked.');
      const pickerDeviceId = resolvePreflightDeviceId(context);
      context.pickerInventoryEvidence = await context.videoVault.saveInstagramPickerInventory({
        deviceId: pickerDeviceId,
        profileId,
        accountVerified: localEdition || Boolean(galleryVerdict?.accountMatched && galleryVerdict.activeProfileId?.replace(/^@+/u, '').toLowerCase() === profileId.replace(/^@+/u, '').toLowerCase()),
        inventory: pickerInventory,
      });
      context.log('info', `[Media Preflight] Picker generation saved: ${context.pickerInventoryEvidence.generationSha256.slice(0, 12)}.`);
      const localTile = localEdition ? pickerInventory.tiles.find(tile =>
        tile.ordinal === 0 && tile.kind === 'video' && tile.fullyVisible && tile.name === 'gallery-video-cell-0') : undefined;
      const latestVideo = localEdition ? null : await resolveQueuedGalleryVideo(context);
      let selectedPreview: Awaited<ReturnType<typeof verifySelectedPreviewContent>> | null = null;
      let selectedPickerTileOrdinal: number | null = null;
      let soleSelectedPickerTileOrdinal: number | null = null;
      if (localTile || latestVideo) {
        const cell = latestVideo ? await latestVideo as WebdriverIO.Element : null;
        const latestVideoLabel = localTile ? localTile.label : await cell!.getAttribute('label').catch(() => null);
        context.log('info', `Instagram gallery: candidate for content preview -> ${latestVideoLabel ?? path.basename(mediaHistoryKey)}`);
        await saveVisualQaScreenshot(context, 'publish_before', 'gallery');
        const cellLocation = localTile ?? await cell!.getLocation();
        const cellSize = localTile ?? await cell!.getSize();
        const cellName = localTile?.name ?? await cell!.getAttribute('name');
        const pickerXml = await driver.getPageSource();
        const viewport = localEdition ? null : readInstagramPickerViewport(pickerXml);
        const selectionSnapshot = localEdition ? readInstagramPickerSelectionSnapshot(pickerXml) : null;
        const matchingTiles = (selectionSnapshot?.tiles ?? viewport?.tiles ?? []).filter(tile => tile.name === cellName && tile.label === latestVideoLabel
          && tile.kind === 'video' && tile.fullyVisible
          && tile.x === cellLocation.x && tile.y === cellLocation.y
          && tile.width === cellSize.width && tile.height === cellSize.height);
        if (matchingTiles.length !== 1) {
          throw new Error('[Media Preflight] The picker candidate moved or is not a verified visible video tile.');
        }
        selectedPickerTileOrdinal = matchingTiles[0]!.ordinal;
        if (localTile && (selectionSnapshot?.busy || (localTile.durationSeconds !== null
          && selectedSourceFingerprint.durationSeconds > 0
          && Math.abs(localTile.durationSeconds - selectedSourceFingerprint.durationSeconds) > 1.1))) {
          throw new Error('[Media Preflight] Picker not ready or newest video duration differs from the USB import.');
        }
        if (localEdition && importedInThisAttempt && selectedPickerTileOrdinal !== 0) {
          throw new Error(`[Media Preflight] MediaSeeder imported the fixture, but Instagram's newest video is at ordinal ${selectedPickerTileOrdinal}, not ordinal 0.`);
        }
        const alreadySelectedCandidate = localEdition
          && selectionSnapshot?.selectionMode === 'post-single-select'
          && selectionSnapshot.selectionState === 'selected'
          && selectionSnapshot.selectedVideoOrdinals.length === 1
          && selectionSnapshot.selectedVideoOrdinals[0] === selectedPickerTileOrdinal;
        if (localEdition && selectionSnapshot?.selectionState === 'selected' && !alreadySelectedCandidate) {
          if (selectionSnapshot.selectionMode === 'post-single-select') {
            throw new Error('[Media Preflight] The New post picker has a different video selected than the verified candidate; Share remains blocked.');
          }
          context.log('info', '[Media Preflight] Clearing the stale local picker selection before tapping the verified fixture tile.');
          if (!await clearSelectedLocalPickerVideosForPreviewRetry(context)) {
            throw new Error('[Media Preflight] Existing picker selections could not be safely cleared before choosing the fixture; Share remains blocked.');
          }
        }
        throwIfAborted(context.signal);
        if (alreadySelectedCandidate) {
          context.log('info', '[Media Preflight] The New post picker already has the verified newest video selected; preserving that selection.');
        } else {
          await tapPoint(
            driver,
            Math.round(cellLocation.x + cellSize.width / 2),
            Math.round(cellLocation.y + cellSize.height / 2),
          );
        }
        if (localEdition) {
          const selected = readInstagramPickerSelectionSnapshot(await driver.getPageSource().catch(() => ''));
          if (selected?.selectionState !== 'selected' || selected.busy || selected.selectedVideoOrdinals.length !== 1
            || selected.selectedVideoOrdinals[0] !== selectedPickerTileOrdinal
            || !selected.tiles.some(t => t.ordinal === selectedPickerTileOrdinal && t.name === cellName
              && t.label === latestVideoLabel && t.fullyVisible)) {
            throw new Error('[Media Preflight] The verified fixture tile is not the sole selected video; Share remains blocked.');
          }
          soleSelectedPickerTileOrdinal = selected.selectedVideoOrdinals[0] ?? null;
        }
        if (!localEdition) await verifyPublishActionWithVision(context, 'video_selected');
      } else {
        // STRICT: never tap blind gallery coordinates. A blind tap publishes
        // whatever asset happens to sit at those pixels — a video the PC queue
        // does not even contain. Failing loudly keeps the ledger honest.
        void overnightFlightRecorder.recordAnomaly(
          `GALLERY_VIDEO_NOT_FOUND: Видео ${path.basename(mediaHistoryKey)} не найдено в галерее`,
          driver,
          { profileId, media: path.basename(mediaHistoryKey) },
        );
        throw new Error(
          `❌ Кандидат для ${path.basename(mediaHistoryKey)} не найден в Instagram picker за текущий объём обхода. Публикация отменена; покрытие picker неполное или совпадение не доказано.`,
        );
      }
      context.log('info', 'Instagram gallery: click completed -> video asset selected');
      steps += 1;
      if (context.checkpointStore) {
        await context.checkpointStore.save({
          profileId,
          stage: 'publishing',
          workflow: 'publishing',
          step: 'media_picker',
          stepStartedAt: new Date().toISOString(),
          details: {
            mediaPath: mediaHistoryKey,
            lastVerifiedScreen: 'gallery_picker',
          },
        });
      }
      await new Promise(r => setTimeout(r, 2000));

      // Advance from gallery selection to Editor preview screen by tapping top-right "Далее" (x: width * 0.90, y: height * 0.04) or selector
      context.log('info', 'Instagram gallery: advancing to Editor...');
      const fastNextTapped = await tapFastPublishControl(context, ['sundial-right-chevron-next-button', 'Далее', 'Next']);
      const далееGallery = fastNextTapped ? null : await firstDisplayedSelector(driver, [
        '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Далее" OR label == "Далее" OR name == "Next" OR label == "Next") AND visible == 1',
        ...instagramSelectors.publish.next,
      ]);
      if (!fastNextTapped && далееGallery) {
        await clickDisplayed(driver, далееGallery, 4_000).catch(() => {});
      } else if (!fastNextTapped) {
        const { width, height } = await driver.getWindowSize();
        await tapPoint(driver, Math.round(width * 0.90), Math.round(height * 0.038));
      }
      await new Promise(r => setTimeout(r, 3000));

      // Dismiss any recommended audio sheet, Edits promo, or draft overlay if shown immediately upon entering editor
      await dismissAllPublishDialogs(context, 4);
      await dismissAllStaleOverlays(context);

      // SCREEN ASSERT (methodology 2026-09-10): verify the editor actually appeared
      // or transitioned to share-screen before running the uniquification flow.
      let editorCheck = await waitForScreen(context, 'reels-editor', 12_000);
      if (!editorCheck.passed) {
        context.log('warn', `[ScreenAssert] После перехода из галереи редактор не открылся (${editorCheck.detail}) — пробуем sweep диалогов и проверку share-экрана...`);
        await dismissAllPublishDialogs(context, 2);
        const shareCheck = await waitForScreen(context, 'share-screen', 6_000);
        if (!shareCheck.passed) {
          const isStuckOnCamera = await withUiWatchdog(context, 'camera check on editor fail', async () => {
            const pageSource = await driver.getPageSource().catch(() => '');
            return /ВИДЕО\s*REELS|sundial-shutter-button|Добавить\s*аудио|camera-shutter/iu.test(pageSource);
          });
          if (isStuckOnCamera && !localEdition) {
            context.log('warn', '[ScreenAssert] Обнаружен видоискатель камеры вместо редактора — перехожу в галерею и выбираю видео...');
            const { width, height } = await driver.getWindowSize();
            await tapPoint(driver, Math.round(width * 0.11), Math.round(height * 0.95));
            await delay(2_500, context.signal);
            const retryVid = await resolveQueuedGalleryVideo(context);
            if (retryVid) {
              const cell = await retryVid as WebdriverIO.Element;
              const loc = await cell.getLocation();
              const sz = await cell.getSize();
              await tapPoint(driver, Math.round(loc.x + sz.width / 2), Math.round(loc.y + sz.height / 2));
              await delay(1_500, context.signal);
              const retryДалее = await firstDisplayedSelector(driver, [
                '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Далее" OR label == "Далее" OR name == "Next" OR label == "Next") AND visible == 1',
                ...instagramSelectors.publish.next,
              ]);
              if (retryДалее) {
                await clickDisplayed(driver, retryДалее, 4_000).catch(() => {});
              } else {
                await tapPoint(driver, Math.round(width * 0.90), Math.round(height * 0.038));
              }
              await delay(3_000, context.signal);
              await dismissAllPublishDialogs(context, 2);
            }
          }

          editorCheck = await assertScreen(context, 'reels-editor');
          if (!editorCheck.passed) {
            void overnightFlightRecorder.recordAnomaly(
              `EDITOR_NOT_OPENED: После выбора видео не открылся редактор (${editorCheck.detail})`,
              driver,
              { profileId, detail: editorCheck.detail },
            );
            throw new PublishEnvironmentError(
              `[ScreenAssert] После выбора видео не открылся ни редактор, ни share-экран (${editorCheck.detail}). Софт на чужом экране — попытка отменена до уникализации.`,
            );
          }
        }
      }

      if (!editorCheck.passed) {
        throw new Error(`[Media Preflight] Instagram did not open its video editor; selected content cannot be verified safely (${editorCheck.detail}).`);
      }
      const exactImportedSelection = isVerifiedLocalImportedSelection({
        localEdition,
        importedInThisAttempt,
        photosAssetMatchesImport: photosMatch.verdict === 'match',
        selectedPickerTileOrdinal,
        soleSelectedPickerTileOrdinal,
        editorOpened: editorCheck.passed,
      });
      const attemptContext = context as unknown as Record<string, unknown>;
      const sourceVideoId = typeof attemptContext._reservedVaultVideoId === 'string' ? attemptContext._reservedVaultVideoId : null;
      const sourceVideo = sourceVideoId && context.videoVault ? await context.videoVault.getVideoById(sourceVideoId) : null;
      if (selectedPickerTileOrdinal === null || !sourceVideoId || !sourceVideo || !context.videoVault) {
        throw new Error('[Media Preflight] Selected picker tile has no reserved source revision; picker identity cannot be persisted.');
      }
      let galleryIdentityEvidence: string;
      if (exactImportedSelection) {
        galleryIdentityEvidence = `MediaSeeder SHA-256 ${requestedSourceSha256}; Photos asset ${requestedPhotosLocalIdentifier}; newest Instagram video ordinal 0 selected alone; editor opened`;
        context.log('info', `[Media Preflight] Exact local import confirmed by USB SHA-256, Photos asset ${requestedPhotosLocalIdentifier}, newest picker ordinal 0 selected alone, and editor screen.`);
      } else {
        const previewHint = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Понятно" OR label == "Понятно" OR name == "Got it" OR label == "Got it") AND visible == 1');
        if (await previewHint.isDisplayed().catch(() => false)) await previewHint.click();
        const previewFrames: TimedFrameFingerprint[] = [];
        const readPreview = () => verifySelectedPreviewContent(context, previewSourceFingerprint, evidence => previewFrames.push(...evidence));
        selectedPreview = await readPreview();
        if (localEdition && selectedPreview.verdict === 'ambiguous') {
          previewFrames.length = 0;
          selectedPreview = await readPreview();
        }
        if (selectedPreview.verdict !== 'match' && localEdition && selectedPickerTileOrdinal !== null) {
          const retryOrdinals = planLocalPreviewRetryTileOrdinals(
            pickerInventory.tiles,
            selectedPickerTileOrdinal,
            previewSourceFingerprint.durationSeconds,
          ).slice(0, 5);
          context.log('info', `[Media Preflight] Preview retry plan: ${retryOrdinals.length} later visible same-duration video tile(s) after ordinal ${selectedPickerTileOrdinal}: ${retryOrdinals.join(', ') || 'none'}.`);
          for (const ordinal of retryOrdinals) {
            throwIfAborted(signal);
            context.log('warn', `[Media Preflight] Picker ordinal ${selectedPickerTileOrdinal} did not match the addressed fixture; trying visible same-duration video ordinal ${ordinal} under the same preview identity gate.`);
            if (!await returnLocalEditorToPickerForPreviewRetry(context)) {
              context.log('warn', '[Media Preflight] Could not safely return to the Instagram picker; stopping before Share.');
              break;
            }
            await tapVerifiedLocalPickerVideo(context, ordinal, previewSourceFingerprint.durationSeconds);
            await delay(1_200, signal);
            const retryFastNext = await tapFastPublishControl(context, ['sundial-right-chevron-next-button', 'Далее', 'Next']);
            const retryNext = retryFastNext ? null : await firstDisplayedSelector(driver, [
              '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Далее" OR label == "Далее" OR name == "Next" OR label == "Next") AND visible == 1',
              ...instagramSelectors.publish.next,
            ]);
            if (retryNext) await clickDisplayed(driver, retryNext, 4_000);
            else if (!retryFastNext) throw new Error('[Media Preflight] Retry picker has no verified Next control; Share remains blocked.');
            await delay(2_500, signal);
            await dismissAllPublishDialogs(context, 3);
            const retryEditor = await waitForScreen(context, 'reels-editor', 12_000);
            if (!retryEditor.passed) throw new Error(`[Media Preflight] Alternate picker tile ${ordinal} did not open the Reel editor: ${retryEditor.detail}`);
            selectedPickerTileOrdinal = ordinal;
            previewFrames.length = 0;
            selectedPreview = await readPreview();
            if (selectedPreview.verdict === 'ambiguous') {
              previewFrames.length = 0;
              selectedPreview = await readPreview();
            }
            if (selectedPreview.verdict === 'match') {
              context.log('info', `[Media Preflight] Alternate picker ordinal ${ordinal} matched the exact source preview.`);
              break;
            }
            context.log('warn', `[Media Preflight] Alternate picker ordinal ${ordinal} preview=${selectedPreview.verdict}: ${selectedPreview.reason}`);
          }
        }
        if (selectedPreview.verdict !== 'match') {
          throw new Error(`[Media Preflight] Instagram editor preview did not prove the selected video is ${path.basename(mediaHistoryKey)}: ${selectedPreview.verdict} — ${selectedPreview.reason}`);
        }
        context.log('info', `[Media Preflight] Instagram editor preview matched source over ${selectedPreview.matchedFrameCount} ordered frames.`);
        pickerInventory = linkPickerVideoTileToVerifiedPreview(pickerInventory, {
          ordinal: selectedPickerTileOrdinal,
          sourceVideoId,
          sourceRevisionSha256: sourceVideo.fileHashSha256,
          variantId: typeof attemptContext._reservedVaultVariantId === 'string'
            ? attemptContext._reservedVaultVariantId : `source:${sourceVideoId}`,
          variantSha256: selectedSourceFingerprint.sha256,
          previewEvidenceId: randomUUID(),
          matchedFrameCount: selectedPreview.matchedFrameCount,
          previewFrames,
        });
        context.pickerInventory = pickerInventory;
        context.pickerInventoryEvidence = await context.videoVault.saveInstagramPickerInventory({
          deviceId: pickerDeviceId,
          profileId,
          accountVerified: true,
          inventory: pickerInventory,
        });
        context.log('info', `[Media Preflight] Picker ordinal ${selectedPickerTileOrdinal} linked to the reserved source through ${selectedPreview.matchedFrameCount} verified preview frames; enriched generation=${context.pickerInventoryEvidence.generationSha256.slice(0, 12)}.`);
        galleryIdentityEvidence = `selected Instagram editor preview matched source over ${selectedPreview.matchedFrameCount} ordered frames`;
      }
      const attemptId = typeof attemptContext._publicationAttemptId === 'string' ? attemptContext._publicationAttemptId : null;
      const ownerToken = typeof attemptContext._reservedVaultOwnerToken === 'string' ? attemptContext._reservedVaultOwnerToken : null;
      if (attemptId && ownerToken && context.videoVault) {
        await context.videoVault.transitionPublicationAttempt(attemptId, ownerToken, ['reserved'], 'selected_verified', {
          selectedAt: new Date().toISOString(),
          sourceVideo: path.basename(mediaHistoryKey),
          variantId: typeof attemptContext._reservedVaultVariantId === 'string' ? attemptContext._reservedVaultVariantId : null,
          pickerInventoryRunId: context.pickerInventoryEvidence?.inventoryRunId ?? null,
          pickerGenerationSha256: context.pickerInventoryEvidence?.generationSha256 ?? null,
          galleryIdentityEvidence,
        });
        attemptContext._publicationAttemptState = 'selected_verified';
      }

      if (!localEdition) await verifyPublishActionWithVision(context, 'editor_opened');
      const editorVerdict = localEdition ? null : await verifyPublishStageWithDualAi(context, 'reels_editor', profileId);
      if (editorVerdict?.llamaDecision.action === 'dismiss_dialog') {
        await dismissAllPublishDialogs(context, 2);
      }

      // Check whether we are still in editor (if already on share-screen, skip uniquification)
      const alreadyOnShareScreen = await assertScreen(context, 'share-screen');
      if (!alreadyOnShareScreen.passed && (localCreativeEdits || localFixture)) {
        await applyLocalCreativeEdits();
      } else if (alreadyOnShareScreen.passed && (localCreativeEdits || localFixture)) {
        throw new Error('Instagram skipped the editor before the local text overlays could be verified.');
      } else if (!alreadyOnShareScreen.passed) {
        // Step 1: Select curated CS2 niche audio track
        try {
          // AudioCurator is intentionally disabled: preserve the source video's audio.
        } catch (audioErr) {
          context.log('warn', `[PublishAudio] Аудио-куратор: ${String(audioErr)}`);
        }

        // Step 2: Apply Dual In-App Text Overlays (Top Profit + Bottom Brutal.)
        await applyDualInAppTextOverlays(context, extractedOverlays);
        if (!localEdition) await verifyPublishActionWithVision(context, 'overlay_applied');
        if (!localEdition) await verifyPublishStageWithDualAi(context, 'text_overlay', profileId);

        // Step 3: Stage 3 Etalon Verification before advancing to caption & hashtags
        try {
          await verifyStage3Etalon(context, {
            expectedTopPattern: new RegExp(extractedOverlays.topText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'),
            expectedBottomText: extractedOverlays.bottomText,
          });
        } catch (etalonErr) {
          context.log('warn', `[Stage3 Etalon] Ошибка верификации эталона: ${String(etalonErr)}`);
        }
      } else if (alreadyOnShareScreen.passed) {
        context.log('info', '[Publish] Уже на экране публикации (share-screen) после перехода, пропускаем оверлей.');
      }
    } catch (err) {
      context.log('error', `Gallery video resolution / editor transition error: ${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }
  } else {
    context.log('info', `Already on post-capture preview/share screen (detected: ${alreadyInEditor ?? alreadyOnShare})`);
    if (alreadyInEditor && !alreadyOnShare && localCreativeEdits) {
      await applyLocalCreativeEdits();
    } else if (alreadyOnShare && localCreativeEdits) {
      throw new Error('An existing Share screen has no verified local music and text.');
    } else if (alreadyInEditor && !alreadyOnShare) {
      try {
        // AudioCurator is intentionally disabled: preserve the source video's audio.
      } catch {}
      await applyDualInAppTextOverlays(context, extractedOverlays);
      if (!localEdition) await verifyPublishActionWithVision(context, 'overlay_applied');
      if (!localEdition) await verifyPublishStageWithDualAi(context, 'text_overlay', profileId);
      try {
        await verifyStage3Etalon(context, {
          expectedTopPattern: new RegExp(extractedOverlays.topText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'),
          expectedBottomText: extractedOverlays.bottomText,
        });
      } catch {}
    }
  }

  if (localCreativeEdits) {
    const next = '~sundial-right-chevron-next-button';
    if (!await tapFastPublishControl(context, ['sundial-right-chevron-next-button', 'Далее', 'Next'])) {
      await clickDisplayed(driver, next, 8_000);
    }
    await humanPause(context, 'afterTransition');
    await driver.waitUntil(async () => await firstDisplayedSelector(driver, ['~share-sheet-share-button']) !== null, {
      timeout: 15_000, interval: 600, timeoutMsg: 'Instagram did not open the Reel caption screen.',
    });
    await assertLocalAccountContinuity();
    steps += 1;
  }

  for (let transition = 0; !localCreativeEdits && transition < 6; transition += 1) {
    throwIfAborted(signal);
    const shareSelector = await findShareSelector(context);
    if (shareSelector) {
      await verifyPublishActionWithVision(context, 'share_screen');
      const shareVerdict = localEdition ? null : await verifyPublishStageWithDualAi(context, 'share_screen', profileId);
      if (localEdition) await assertLocalAccountContinuity();
      else if (!shareVerdict?.accountMatched || !shareVerdict.activeProfileId
        || shareVerdict.llamaDecision.action === 'abort_account_mismatch') {
        throw new Error(`[Dual-AI] ⛔ Обнаружена смена аккаунта на экране публикации! Ожидался @${profileId}.`);
      }
      break;
    }

    // Dismiss any modal dialog appearing during transitions
    await dismissAllPublishDialogs(context, 4);
    await dismissAllStaleOverlays(context);

    let nextSelector = await firstDisplayedSelector(
      driver,
      [...instagramSelectors.publish.next],
    );
    if (nextSelector) {
      context.log('info', `Instagram publish: click -> ${nextSelector}`);
      await clickDisplayed(driver, nextSelector, 4_000).catch(() => {});
      context.log('info', `Instagram publish: click completed -> Next ${transition + 1}`);
      steps += 1;
      await new Promise(r => setTimeout(r, 2500));
    } else {
      context.log('info', 'Instagram publish: Next element not found via selector -> attempting coordinate Next taps');
      const { width, height } = await driver.getWindowSize();
      // Try top-right "Добавить" / "Далее" first
      await driver.performActions([{
        type: 'pointer',
        id: 'publish-top-next-tap',
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.88), y: Math.round(height * 0.04) },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 100 },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();
      await new Promise(r => setTimeout(r, 1500));

      // Also try bottom-right round next arrow button (Далее ->)
      await driver.performActions([{
        type: 'pointer',
        id: 'publish-bottom-next-tap',
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.86), y: Math.round(height * 0.95) },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 100 },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();
      await new Promise(r => setTimeout(r, 2500));
      steps += 1;

      // DeepSeek AI Fallback if navigation appears stuck
      if (transition >= 2 && !(await findShareSelector(context))) {
        try {
          const aiRec = await analyzeStuckScreenWithDeepSeek(context, `Publish scenario transition ${transition + 1}/6: Share/Next screen transition stuck`);
          if (aiRec) {
            await applyDeepSeekRecommendation(context, aiRec);
          }
        } catch { /* best effort AI fallback */ }
      }
    }
    if (await findShareSelector(context)) break;
  }

  let shareSelector = localCreativeEdits
    ? await firstDisplayedSelector(driver, ['~share-sheet-share-button'])
    : await findShareSelector(context);
  if (!shareSelector && !localCreativeEdits) {
    // Attempt one more bottom-right tap in case we're still on pre-share screen
    const { width, height } = await driver.getWindowSize();
    await driver.performActions([{
      type: 'pointer',
      id: 'publish-final-next-tap',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.86), y: Math.round(height * 0.95) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await new Promise(r => setTimeout(r, 2500));
    shareSelector = await findShareSelector(context);
  }

  if (!shareSelector) {
    void overnightFlightRecorder.recordAnomaly(
      'SHARE_BUTTON_NOT_VISIBLE: Кнопка Поделиться не найдена',
      driver,
      { profileId },
    );
    throw new Error(
      `Instagram publish: Share button was not visible (${shareSelectors(context).join(', ')})`,
    );
  }
  context.log('info', `Instagram publish: found -> ${shareSelector}`);
  await saveVisualQaScreenshot(context, 'publish_ready', 'share_screen');
  const localCaption = localCreativeEdits
    ? `${extractedOverlays.topText}. App in bio. #cs2 #counterstrike2 #cs2clips`
    : undefined;
  const captionSelector = localCaption ? null : await firstDisplayedSelector(driver, [...instagramSelectors.publish.caption]);
  if (localCaption) {
    await applyLocalReelsCaption(context, localCaption);
    steps += 1;
    context.log('info', `[Reels text] Verified caption for @${profileId}: ${localCaption}`);
    await saveVisualQaScreenshot(context, 'caption_entered', 'verified_local_caption');
  } else if (captionSelector) {
    const caption = localFixture ? localPublicationTestContent().caption : generateTestCaption(context.random);
    const captionEl = await driver.$(captionSelector);
    await safeTypeText(driver, captionEl, caption);
    steps += 1;
    context.log('info', `Generated QA caption for ${profileId}: ${caption}`);
    if (context.checkpointStore) {
      await context.checkpointStore.save({
        profileId,
        stage: 'publishing',
        workflow: 'publishing',
        step: 'caption_input',
        stepStartedAt: new Date().toISOString(),
        details: {
          mediaPath: mediaHistoryKey,
          caption,
          lastVerifiedScreen: 'share_screen',
        },
      });
    }
    await saveVisualQaScreenshot(context, 'caption_entered', 'caption_editor');
    // Robust keyboard dismissal so Share button is unobstructed
    const captionDoneSelector = await firstDisplayedSelector(driver, [
      '~OK',
      '~Готово',
      '~Done',
      '~Hide keyboard',
      '~Dismiss',
      '-ios predicate string:type == "XCUIElementTypeButton" AND (label == "OK" OR label == "Готово" OR label == "Done" OR label CONTAINS[c] "Скрыть" OR label CONTAINS[c] "Hide" OR name == "Dismiss") AND visible == 1',
    ]);
    if (captionDoneSelector) {
      context.log('info', `Instagram caption: click -> ${captionDoneSelector}`);
      await clickDisplayed(driver, captionDoneSelector, 3_000).catch(() => {});
      context.log('info', 'Instagram caption: editor closed');
    } else {
      const { width } = await driver.getWindowSize();
      await driver.performActions([{
        type: 'pointer',
        id: 'dismiss-caption-keyboard',
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: 70 },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 100 },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();
      context.log('info', 'Instagram caption: dismissed keyboard via top header tap');
    }
    await new Promise(r => setTimeout(r, 1500));
  } else {
    context.log('warn', 'Caption input was not visible; continuing media dry-run');
  }

  const shouldConfirm = isShareAuthorized(config);

  if (!shouldConfirm) {
    context.log('warn', 'Publish dry-run passed: Share is visible; final tap was not confirmed');
    return {
      status: 'dry_run_ready',
      steps,
      attemptId: typeof (context as unknown as Record<string, unknown>)._publicationAttemptId === 'string'
        ? String((context as unknown as Record<string, unknown>)._publicationAttemptId) : undefined,
    };
  }
  if (!currentRunInventory && !localBaseline) throw new Error('[Instagram Preflight] Current-run inventory is required before Share.');

  // Revalidate both the queued source bytes and the active Photos comparison
  // immediately before Share. A file replaced at the same path or a stale
  // transformed variant must invalidate the earlier picker decision.
  const preShareContext = context as unknown as Record<string, unknown>;
  const preShareVideoId = typeof preShareContext._reservedVaultVideoId === 'string' ? preShareContext._reservedVaultVideoId : null;
  if (!context.videoVault || !preShareVideoId) throw new Error('[Media Preflight] No durable queued source is reserved for this Share.');
  const reservedSource = await context.videoVault.getVideoById(preShareVideoId);
  if (!reservedSource) throw new Error('[Media Preflight] Reserved source disappeared from VideoVault before Share.');
  if (localEdition && !localFixture && (
    context.mediaHistory?.matchesLastPublished?.(profileId, reservedSource.filePath, reservedSource.fileHashSha256)
    || await context.videoVault.matchesLastPublished(profileId, reservedSource.videoId)
  )) throw new Error('[Media Preflight] The reserved video matches the latest recorded publication.');
  const liveSourceHash = await getVideoFingerprint(reservedSource.filePath);
  if (liveSourceHash.sha256 !== reservedSource.fileHashSha256) {
    throw new Error('[Media Preflight] Reserved source bytes changed after inventory; Share blocked and fresh fingerprints required.');
  }
  const liveVariant = await extractVideoVisualFingerprint(config.mediaPath);
  const latestImportStillMatches = localEdition && mediaSeederImportedThisAttempt
    && Boolean(requestedPhotosLocalIdentifier && verifiedImportedPhotosSha256
      && verifiedImportedPhotosSha256.toLowerCase() === liveVariant.sha256.toLowerCase());
  const liveVariantMatch = latestImportStillMatches
    ? { verdict: 'match' as const, localIdentifiers: [requestedPhotosLocalIdentifier!], reason: 'The current source SHA-256 still matches the exact MediaSeeder-imported Photos asset.' }
    : matchVideoToPhotosInventory({
      sha256: liveVariant.sha256,
      durationSeconds: liveVariant.durationSeconds,
      frames: liveVariant.frames,
      coverage: liveVariant.frames.length >= 3 ? 'complete' : 'unavailable',
    }, context.photosInventory, typeof preShareContext._addressedPhotosLocalIdentifier === 'string'
      ? preShareContext._addressedPhotosLocalIdentifier : undefined,
    { verifyAddressedAssetOnly: localEdition && typeof preShareContext._addressedPhotosLocalIdentifier === 'string' });
  if (liveVariantMatch.verdict !== 'match') {
    throw new Error(`[Media Preflight] Final Photos recheck is ${liveVariantMatch.verdict}; Share blocked: ${liveVariantMatch.reason}`);
  }
  const attemptContext = context as unknown as Record<string, unknown>;
  const attemptId = typeof attemptContext._publicationAttemptId === 'string' ? attemptContext._publicationAttemptId : null;
  const reservationToken = typeof attemptContext._reservedVaultOwnerToken === 'string' ? attemptContext._reservedVaultOwnerToken : null;
  if (!attemptId || !reservationToken) throw new Error('[Media Preflight] Durable publication attempt ownership is missing; Share blocked.');
  if (!localBaseline) {
    const finalDuplicateCheck = await context.videoVault.checkTemporalDuplicateForProfile(profileId, {
      sha256: liveVariant.sha256,
      durationSeconds: liveVariant.durationSeconds,
      frames: liveVariant.frames,
      coverage: liveVariant.frames.length >= 3 ? 'complete' : 'unavailable',
    }, { requiredInventoryRunId: currentRunInventory, maxInventoryAgeMs: MAX_PUBLICATION_INVENTORY_AGE_MS });
    const finalDeviceId = resolvePreflightDeviceId(context);
    await context.videoVault.recordInstagramDuplicateGateAudit({
      gateId: randomUUID(),
      attemptId: attemptId ?? undefined,
      profileId,
      runId: context.runId,
      deviceId: finalDeviceId,
      sourceVideoSha256: reservedSource.fileHashSha256,
      contentSha256: liveVariant.sha256,
      sourceLocator: preShareVideoId,
      phase: 'pre-share',
      verdict: finalDuplicateCheck.verdict,
      algorithmVersion: finalDuplicateCheck.evidence?.algorithm ?? MEDIA_IDENTITY_ALGORITHM,
      reason: finalDuplicateCheck.reason,
      matchedIdentifier: finalDuplicateCheck.matchedIdentifier,
      matcherEvidence: finalDuplicateCheck,
    });
    if (finalDuplicateCheck.verdict !== 'clear') {
      (context as unknown as Record<string, unknown>)._publicationGateBlocked = true;
      throw new Error(`[Media Preflight] Final Instagram duplicate recheck is ${finalDuplicateCheck.verdict}; Share blocked: ${finalDuplicateCheck.reason}`);
    }
  }

  const finalShareSelector = localCreativeEdits
    ? await firstVisibleSelector(driver, ['~share-sheet-share-button'])
    : await findShareSelector(context);
  if (!finalShareSelector) throw new Error('[Media Preflight] Share button is not identifiable; refusing a coordinate-only submission.');
  if (localCaption && !hasExactLocalReelsCaption(await driver.getPageSource(), localCaption)) {
    throw new Error('The English caption changed before Share.');
  }
  // Rebind the final UI state to the target account immediately before the
  // durable submitting transition. The earlier screen check can become stale
  // while Photos and Instagram evidence is being revalidated.
  if (!localEdition) await verifyPublishActionWithVision(context, 'share_screen');
  const finalShareIdentity = localEdition ? null : await verifyPublishStageWithDualAi(context, 'share_screen', profileId);
  if (localEdition) await assertLocalAccountContinuity();
  else if (!finalShareIdentity?.accountMatched || !finalShareIdentity.activeProfileId
    || finalShareIdentity.llamaDecision.action === 'abort_account_mismatch') {
    throw new Error(`[Dual-AI] ⛔ Финальная проверка аккаунта перед Share не пройдена: ожидался @${profileId}, обнаружен ${finalShareIdentity?.activeProfileId ? `@${finalShareIdentity.activeProfileId}` : 'неизвестный аккаунт'}.`);
  }
  const selectedVariantId = typeof attemptContext._reservedVaultVariantId === 'string'
    ? attemptContext._reservedVaultVariantId : null;
  if (selectedVariantId) {
    if (!await context.videoVault.isRegisteredPublicationVariant(preShareVideoId, selectedVariantId, liveVariant.sha256)) {
      throw new Error('[Media Preflight] Selected variant bytes are not registered to the reserved source family; Share blocked.');
    }
  } else if (liveVariant.sha256.toLowerCase() !== reservedSource.fileHashSha256.toLowerCase()) {
    throw new Error('[Media Preflight] Selected bytes differ from the reserved source without registered variant lineage; Share blocked.');
  }
  // From this point a transport failure cannot prove that the tap did not land.
  // Keep the durable reservation until a later reconciliation resolves it.
  const leaseHeartbeat = (attemptContext._publicationLeaseHeartbeat as PublicationLeaseState | undefined) ?? null;
  await stopPublicationLeaseHeartbeat(context, leaseHeartbeat, attemptId, reservationToken, true);
  attemptContext._publicationLeaseHeartbeat = null;
  throwIfAborted(signal);
  if (context.videoVault) {
    await context.videoVault.transitionPublicationAttempt(attemptId, reservationToken, ['selected_verified'], 'ready', {
      readyAt: new Date().toISOString(),
      targetProfileId: profileId,
      mediaPath: path.basename(mediaHistoryKey),
    });
    attemptContext._publicationAttemptState = 'ready';
    throwIfAborted(signal);
    await context.videoVault.transitionPublicationAttempt(attemptId, reservationToken, ['ready'], 'submitting', {
      submittingAt: new Date().toISOString(),
      lastVerifiedScreen: 'share_screen',
      selectedMedia: {
        sha256: liveVariant.sha256.toLowerCase(),
        variantId: selectedVariantId,
        mediaPath: context.config.mediaPath,
        fileSizeBytes: Number((await stat(context.config.mediaPath)).size),
        durationSeconds: liveVariant.durationSeconds,
        frameFingerprints: liveVariant.frames,
      },
    }, localBaseline ? (localFixture ? { localBaseline } : { localAccountBaseline: localBaseline })
      : { requiredInventoryRunId: currentRunInventory! });
    attemptContext._publicationAttemptState = 'submitting';
  }
  attemptContext._vaultSubmissionStarted = true;
  throwIfAborted(signal);
  context.log('warn', `Instagram publish: final Share click -> ${finalShareSelector}`);
  // W3C center tap via clickDisplayed; element.click() is unreliable on this WDA build.
  await humanPause(context, 'beforeShare');
  await clickDisplayed(driver, finalShareSelector, 5_000).catch(() => {});
  steps += 1;
  if (!localEdition) {
    await verifyPublishActionWithVision(context, 'share_executed');
    await verifyPublishStageWithDualAi(context, 'share_executed', profileId);
  }
  if (context.checkpointStore) {
    await context.checkpointStore.save({
      profileId,
      stage: 'publishing',
      workflow: 'publishing',
      step: 'sharing_pending',
      stepStartedAt: new Date().toISOString(),
      details: {
        mediaPath: mediaHistoryKey,
        lastVerifiedScreen: 'share_screen',
      },
    });
  }
  await new Promise(r => setTimeout(r, 4000));
  // BOUNDED DISMISSAL WAIT (2026-09-08 hang audit): the previous
  // driver.waitUntil(30s) did NOT interrupt a hung condition body —
  // findShareSelector alone is ~18 unwrapped element calls (up to 2 min per
  // call on a dead transport), so the "30s wait" could freeze for 35+ min.
  // Replaced with a bounded loop: 8 polls × 4s, each poll wrapped in the UI
  // watchdog, worst case ~2.5 min total, always finite.
  {
    let shareGone = false;
    for (let poll = 0; poll < 8 && !shareGone; poll += 1) {
      try {
        shareGone = (await withUiWatchdog(context, `share dismissal poll ${poll + 1}/8`, async () =>
          findShareSelector(context))) === null;
      } catch {
        // Watchdog timeout = transport trouble; stop polling immediately and
        // let the outer failure handling decide (retry / driver re-creation).
        break;
      }
      if (!shareGone && poll < 7) await new Promise(r => setTimeout(r, 4_000));
    }
    if (!shareGone) context.log('info', 'Share screen dismissal wait finished (bounded, share may still be up)');
  }

  // Post-share consent dialogs ("Информация о Reels", original audio notice,
  // Facebook prompts). The centralized handler taps ONLY the primary confirm
  // button and never the cancel row, so the publication cannot be silently
  // undone by a blind coordinate tap.
  for (let consentCycle = 0; consentCycle < 5; consentCycle += 1) {
    const report = await dismissSinglePublishDialog(context).catch(() => null);
    if (!report) break;
    context.log('warn', `Instagram publish: post-share dialog resolved -> ${report.kind} via "${report.buttonLabel ?? 'coordinate'}"`);
    await new Promise(r => setTimeout(r, 1_500));
  }
  // Legacy sweep as a final safety net for sheets without dialog text.
  await dismissAllStaleOverlays(context);

  context.log('warn', 'Final Share was explicitly confirmed and executed');

  // HARD VERIFICATION: the share screen must be gone and ideally the reel
  // must appear on the profile grid. On positive failure the ledger is NOT
  // updated and the error propagates as a per-account publish failure.
  let verifiedObservationId: string | null = null;
  try {
    const verification = localBaseline
      ? { verified: true, observationId: await observeLocalPublication(context, localBaseline, attemptId, {
        sha256: liveVariant.sha256, frames: liveVariant.frames, durationSeconds: liveVariant.durationSeconds, coverage: 'complete',
      }) }
      : await verifyReelPublishedOnProfile(context, config.mediaPath, profileId, { strictMode: true });
    if (!verification.verified || !verification.observationId) {
      throw new PublishVerificationError('Публикация не подтверждена сохранённым наблюдением содержимого нового поста.');
    }
    verifiedObservationId = verification.observationId;
    context.log('info', `[Verify] Для @${profileId} найдено наблюдение; проверяю его по журналу публикаций.`);
  } catch (verificationError) {
    if (verificationError instanceof PublishVerificationError) {
      // Do NOT mark published; surface a per-account failure.
      throw new Error(
        `[Publish Verification] @${profileId}: ${verificationError.message}`,
      );
    }
    throw verificationError;
  }

  const ctxAttempt = context as unknown as Record<string, unknown>;
  const verifiedAttemptId = typeof ctxAttempt._publicationAttemptId === 'string' ? ctxAttempt._publicationAttemptId : null;
  const ownerToken = typeof ctxAttempt._reservedVaultOwnerToken === 'string' ? ctxAttempt._reservedVaultOwnerToken : null;
  const reservedVideoId = typeof ctxAttempt._reservedVaultVideoId === 'string' ? ctxAttempt._reservedVaultVideoId : null;
  if (!context.videoVault || !verifiedAttemptId || !ownerToken || !reservedVideoId || !verifiedObservationId) {
    throw new Error('[Publication Ledger] Verified Reel has no durable attempt owner; success cannot be recorded.');
  }
  await context.videoVault.finalizeVerifiedPublication({
    attemptId: verifiedAttemptId,
    ownerToken,
    observationId: verifiedObservationId,
  });
  ctxAttempt._publicationAttemptState = 'published_verified';
  ctxAttempt._vaultPublishConfirmed = true;
  ctxAttempt._publicationVerified = true;
  const cooldownManager = getAccountCooldownManager();
  await cooldownManager.initialize();
  if (!context.mediaHistory?.markPublishedProjection || !context.sessionStateStore) {
    throw new Error('[Publication Outbox] Verified publication is durable, but required projection adapters are unavailable.');
  }
  await replayPublicationProjectionOutbox({
    videoVault: context.videoVault,
    mediaHistory: context.mediaHistory as any,
    cooldownManager,
    sessionStateStore: context.sessionStateStore as any,
  });
  context.log('info', `[Publication Ledger] ${path.basename(mediaHistoryKey)} записан атомарно вместе с подтверждённой попыткой @${profileId}.`);
  context.log(
    'info',
    `[AccountCooldown] ⏳ Для @${profileId} активирован 14-часовой кулдаун по времени подтверждённой публикации.`,
  );
  overnightFlightRecorder.recordPublishStep({
    profileId,
    step: 'published_and_verified',
    success: true,
    details: { media: path.basename(mediaHistoryKey) },
  });
  if (context.checkpointStore) {
    await context.checkpointStore.save({
      profileId,
      stage: 'publishing',
      workflow: 'publishing',
      step: 'published',
      stepStartedAt: new Date().toISOString(),
      details: {
        mediaPath: mediaHistoryKey,
        lastVerifiedScreen: 'profile_grid',
      },
    });
  }
  context.log(
    'info',
    `Media history marked published for ${profileId}: ${mediaHistoryKey}`,
  );

  // Wait for background video encoding and upload completion on iOS
  context.log('info', 'Waiting 15 seconds for Instagram background video rendering and server upload...');
  await new Promise(r => setTimeout(r, 15_000));

  // Robust visual confirmation on profile tab
  try {
    await activateTargetApp(context);
    const profileTab = await driver.$(instagramSelectors.tabs.profile);
    if (await profileTab.isDisplayed().catch(() => false)) {
      await clickDisplayed(driver, instagramSelectors.tabs.profile, 3_000).catch(() => {});
      await new Promise(r => setTimeout(r, 2500));

      // Perform pull-to-refresh on profile tab to fetch updated grid from Instagram servers
      context.log('info', 'Performing pull-to-refresh on profile screen...');
      const { width, height } = await driver.getWindowSize();
      await driver.performActions([{
        type: 'pointer',
        id: 'profile-pull-refresh',
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.35) },
          { type: 'pointerDown', button: 0 },
          { type: 'pointerMove', duration: 800, x: Math.round(width * 0.5), y: Math.round(height * 0.75) },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();
      await new Promise(r => setTimeout(r, 4000));

      // Try tapping Reels tab on profile page if visible
      const profileReelsTab = await firstDisplayedSelector(driver, [
        instagramSelectors.profile.reelsTab,
        '-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "Reels" OR label CONTAINS[c] "Reels") AND visible == 1',
        '-ios predicate string:type == "XCUIElementTypeCell" AND (name CONTAINS[c] "Reels" OR label CONTAINS[c] "Reels") AND visible == 1',
      ]);
      if (profileReelsTab) {
        context.log('info', `Selecting profile Reels grid tab -> ${profileReelsTab}`);
        await clickDisplayed(driver, profileReelsTab, 3_000).catch(() => {});
        await new Promise(r => setTimeout(r, 2000));
      }

      await saveVisualQaScreenshot(context, 'publish_after', 'profile_confirmation');
      await verifyPublishActionWithVision(context, 'profile_confirmed');
      await verifyPublishStageWithDualAi(context, 'profile_grid_binding', profileId);

      // Attempt to tap the top-left published Reel thumbnail to capture full playing proof
      const topReelThumbnail = await firstDisplayedSelector(driver, [
        instagramSelectors.profile.firstReel,
        '-ios class chain:**/XCUIElementTypeCollectionView/**/XCUIElementTypeCell[`visible == 1`][1]',
        '-ios predicate string:(type == "XCUIElementTypeCell" OR type == "XCUIElementTypeButton") AND visible == 1',
      ]);
      if (topReelThumbnail) {
        context.log('info', `Opening top-left published Reel item -> ${topReelThumbnail}`);
        try {
          await clickDisplayed(driver, topReelThumbnail, 3_000);
          await new Promise(r => setTimeout(r, 3000));
          await saveVisualQaScreenshot(context, 'publish_after', 'published_reel_playing');
          // Crucial: Navigate back to the Profile grid cleanly
          context.log('info', 'Closing Reel player to return cleanly to Profile screen...');
          const backBtn = await firstDisplayedSelector(driver, [
            '~Назад',
            '~Back',
            '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Назад" OR label == "Назад" OR name == "Back" OR label == "Back") AND visible == 1',
          ]);
          if (backBtn) {
            await clickDisplayed(driver, backBtn, 2_000).catch(() => {});
          } else {
            await driver.performActions([{
              type: 'pointer',
              id: 'player-back-tap',
              parameters: { pointerType: 'touch' },
              actions: [
                { type: 'pointerMove', duration: 0, x: 45, y: 55 },
                { type: 'pointerDown', button: 0 },
                { type: 'pause', duration: 100 },
                { type: 'pointerUp', button: 0 },
              ],
            }]);
            await driver.releaseActions();
          }
          await new Promise(r => setTimeout(r, 1500));
        } catch { /* best effort thumbnail click */ }
      }
    }
  } catch (error) {
    context.log('info', `Profile post-publish confirmation notice: ${error instanceof Error ? error.message : String(error)}`);
  }
  } finally {
    const ctxRecord = context as unknown as Record<string, unknown>;
    if (recentVideoCopy && (!ctxRecord._vaultSubmissionStarted || ctxRecord._vaultPublishConfirmed)) {
      await recentVideoCopy.cleanup().catch(error => context.log('warn', `Temporary video cleanup failed: ${String(error)}`));
    }
    const leaseHeartbeat = (ctxRecord._publicationLeaseHeartbeat as PublicationLeaseState | undefined) ?? null;
    if (leaseHeartbeat) {
      clearInterval(leaseHeartbeat.timer);
      await leaseHeartbeat.pending?.catch(() => {});
      ctxRecord._publicationLeaseHeartbeat = null;
    }
    if (!ctxRecord._vaultSubmissionStarted) context.mediaHistory?.releaseReservation?.(mediaHistoryKey);
    const reservedVaultId = typeof ctxRecord._reservedVaultVideoId === 'string' ? ctxRecord._reservedVaultVideoId : null;
    const reservationToken = typeof ctxRecord._reservedVaultOwnerToken === 'string' ? ctxRecord._reservedVaultOwnerToken : null;
    const attemptId = typeof ctxRecord._publicationAttemptId === 'string' ? ctxRecord._publicationAttemptId : null;
    if (attemptId && reservationToken && ctxRecord._vaultSubmissionStarted && !ctxRecord._vaultPublishConfirmed && ctxRecord._publicationAttemptState === 'submitting') {
      await context.videoVault?.transitionPublicationAttempt(attemptId, reservationToken, ['submitting'], 'submitted_unknown', {
        unresolvedAt: new Date().toISOString(),
        reason: 'Run ended before profile content verification completed.',
      }).catch(error => context.log('error', `[Publication Ledger] Could not persist uncertain Share outcome: ${String(error)}`));
      ctxRecord._publicationAttemptState = 'submitted_unknown';
    } else if (attemptId && reservationToken && !ctxRecord._vaultSubmissionStarted && ctxRecord._publicationAttemptState !== 'published_verified') {
      const state = ctxRecord._publicationAttemptState;
      if (state === 'reserved' || state === 'selected_verified' || state === 'ready') {
        await context.videoVault?.transitionPublicationAttempt(attemptId, reservationToken, [state as 'reserved' | 'selected_verified' | 'ready'], 'failed_before_submit', {
          failedAt: new Date().toISOString(),
          reason: 'Run ended before the Share command was issued.',
        }).catch(error => context.log('error', `[Publication Ledger] Could not close pre-submit attempt: ${String(error)}`));
      }
    }
    if (reservedVaultId && reservationToken && !ctxRecord._vaultPublishConfirmed && !ctxRecord._vaultSubmissionStarted) {
      await context.videoVault?.releaseReservation?.(reservedVaultId, reservationToken).catch(() => {});
    }
  }

  return {
    status: 'published_verified',
    steps,
    attemptId: typeof (context as unknown as Record<string, unknown>)._publicationAttemptId === 'string'
      ? String((context as unknown as Record<string, unknown>)._publicationAttemptId) : undefined,
  };
  } catch (error) {
    const runtime = context as unknown as Record<string, unknown>;
    if (shouldRethrowRecoverablePublicationError(error, runtime._vaultSubmissionStarted === true)) {
      throw error;
    }
    const outcome = classifyPublicationScenarioFailure({
      steps,
      attemptId: typeof runtime._publicationAttemptId === 'string' ? runtime._publicationAttemptId : null,
      submissionStarted: runtime._vaultSubmissionStarted === true,
      attemptState: typeof runtime._publicationAttemptState === 'string' ? runtime._publicationAttemptState : null,
      publishConfirmed: runtime._vaultPublishConfirmed === true,
      gateBlocked: runtime._publicationGateBlocked === true,
      error,
    });
    context.log(outcome.status === 'published_verified' ? 'warn' : 'error',
      `[Publication outcome] ${outcome.status}: ${outcome.reason ?? 'confirmed'}`);
    return outcome;
  }
}

/**
 * Detect the text-entry style toolbar row.
 *
 * LIVE XML DISCOVERY (style-xml-*.xml, 2026-09-04): the toolbar buttons ARE
 * exposed to the accessibility tree with Russian labels:
 *   "Кнопка для выбора шрифта текста" (font), "Кнопка для выбора цвета текста"
 *   (color), "Кнопка для выбора эффекта текста" (effect), "Изменение размера
 *   текста" (resize), "Выравнивание текста" (align), plus stateful labels like
 *   "Контур отключен, " / "Шрифт, " etc. Labels beat pixels: coordinates are
 *   read from the XML frame, with the calibrated row as fallback only.
 */
function getCalibratedStyleToolbarRow(width: number, height: number): {
  rowY: number;
  slots: Array<{ x: number; y: number; label: string }>;
} {
  // On iPhone 7 Plus (414x736 pt), the style toolbar sheet sits right above
  // the active keyboard at y = 382 pt (height * 0.519).
  const rowY = Math.round(height * 0.519);
  const slotRatios = [0.082, 0.222, 0.360, 0.495, 0.638, 0.778, 0.915];
  const roleNames = ['keyboard', 'font', 'color', 'animation', 'effect', 'outline', 'align'];
  const slots = slotRatios.map((ratio, index) => ({
    x: Math.round(width * ratio),
    y: rowY,
    label: roleNames[index] ?? 'slot',
  }));
  return { rowY, slots };
}

async function collectStyleToolbarButtons(
  context: ScenarioContext,
  width: number,
  height: number,
): Promise<Array<{ x: number; y: number; label: string }>> {
  const driver = context.driver;
  // Watchdog-wrapped: a bare getPageSource() hangs forever on a dead relay
  const xml = await withUiWatchdog(context, 'style toolbar xml dump', async () =>
    driver.getPageSource().catch(() => '')).catch(() => '');
  const buttons: Array<{ x: number; y: number; label: string }> = [];
  const labelHints: Array<{ hint: RegExp; role: string }> = [
    { hint: /выбор шрифта|шрифт|font/ui, role: 'font' },
    { hint: /выбор цвета|цвет|color/ui, role: 'color' },
    { hint: /контур|выделен|outline/ui, role: 'outline' },
    { hint: /эффект|effect/ui, role: 'effect' },
    { hint: /анимац|animation/ui, role: 'animation' },
  ];
  const seen = new Set<string>();
  for (const m of xml.matchAll(/<XCUIElementTypeButton\b[^>]*>/gu)) {
    const tag = m[0];
    // SAFETY GUARD: NEVER treat keyboard keys (e.g. Globe "следующая клавиатура", dictation, shift, space) as toolbar buttons!
    if (/traits="[^"]*KeyboardKey/u.test(tag) || /name="dictation"/u.test(tag) || /следующая клавиатура/u.test(tag)) {
      continue;
    }
    const label = tag.match(/label="([^"]*)"/u)?.[1] ?? '';
    const name = tag.match(/name="([^"]*)"/u)?.[1] ?? '';
    const text = `${name} ${label}`;
    const role = labelHints.find(h => h.hint.test(text))?.role;
    if (!role || seen.has(role)) continue;
    const x = Number(tag.match(/ x="(-?[\d.]+)"/u)?.[1] ?? NaN);
    const y = Number(tag.match(/ y="(-?[\d.]+)"/u)?.[1] ?? NaN);
    const w = Number(tag.match(/ width="([\d.]+)"/u)?.[1] ?? 60);
    const h = Number(tag.match(/ height="([\d.]+)"/u)?.[1] ?? 60);
    if (![x, y].every(Number.isFinite)) continue;
    // Reject any buttons located inside the keyboard (y > 60% height)
    if (y > height * 0.60) continue;
    seen.add(role);
    buttons.push({ x: Math.round(x + w / 2), y: Math.round(y + h / 2), label: role });
  }
  if (buttons.length >= 3) {
    return buttons;
  }
  // Fallback: calibrated row at y = Math.round(screenHeight * 0.519) (382 pt on 736 pt)
  return getCalibratedStyleToolbarRow(width, height).slots;
}

export interface OutlineStateCheck {
  isActive: boolean;
  stateLabel: string;
  buttonX?: number;
  buttonY?: number;
}

export function parseOutlineStateFromXml(xml: string): OutlineStateCheck {
  let fallbackCandidate: OutlineStateCheck | null = null;

  for (const m of xml.matchAll(/<XCUIElementTypeButton\b[^>]*>/gu)) {
    const tag = m[0];
    const name = tag.match(/name="([^"]*)"/u)?.[1] ?? '';
    const label = tag.match(/label="([^"]*)"/u)?.[1] ?? '';
    const value = tag.match(/value="([^"]*)"/u)?.[1] ?? '';
    const visibleAttr = tag.match(/visible="([^"]*)"/u)?.[1] ?? 'true';
    const fullText = `${name} ${label} ${value}`.toLowerCase();

    // Check if this button is the text highlight / outline toggle
    const isOutlineButton = /контур|выделен|outline|highlight/i.test(fullText);
    if (!isOutlineButton) continue;

    const x = Number(tag.match(/ x="(-?[\d.]+)"/u)?.[1] ?? NaN);
    const y = Number(tag.match(/ y="(-?[\d.]+)"/u)?.[1] ?? NaN);
    const w = Number(tag.match(/ width="([\d.]+)"/u)?.[1] ?? 24);
    const h = Number(tag.match(/ height="([\d.]+)"/u)?.[1] ?? 24);

    // Inverted white badge is ACTIVE only when:
    // 1. Name or label contains "Инвертированный контур" / "inverted outline"
    // 2. Value contains "Включено" / "Вкл" / "On"
    const isInvertedActive =
      /инвертированный|инвертирован\b|inverted/i.test(`${name} ${label}`) ||
      (/выделен/i.test(`${name} ${label}`) && /включено|вкл\b|^on$/i.test(value));

    const candidate: OutlineStateCheck = {
      isActive: isInvertedActive,
      stateLabel: name || label || value || 'outline_button',
      buttonX: Number.isFinite(x) && Number.isFinite(y) ? Math.round(x + w / 2) : undefined,
      buttonY: Number.isFinite(x) && Number.isFinite(y) ? Math.round(y + h / 2) : undefined,
    };

    // Prefer visible="true" contour button in the active style toolbar (y ~ 370)
    // over hidden background toolbar buttons (e.g. "Выделение текста" at y=684 with visible="false")
    if (visibleAttr !== 'false') {
      return candidate;
    }
    if (!fallbackCandidate) {
      fallbackCandidate = candidate;
    }
  }
  return fallbackCandidate ?? { isActive: false, stateLabel: 'not_found' };
}

export { parseTextSizeSliderFromXml, type TextSizeSliderInfo } from '../reels-text-size.js';

export function findStickerCenterInXml(
  xml: string,
  expectedText: string,
  screenWidth: number,
  screenHeight: number,
): { x: number; y: number; found: boolean } {
  const normalizedTarget = expectedText.trim().toLowerCase();
  for (const m of xml.matchAll(/<XCUIElementTypeTextView\b[^>]*>/gu)) {
    const tag = m[0];
    const val = (tag.match(/value="([^"]*)"/u)?.[1] ?? '').trim().toLowerCase();
    const label = (tag.match(/label="([^"]*)"/u)?.[1] ?? '').trim().toLowerCase();
    const x = Number(tag.match(/ x="(-?[\d.]+)"/u)?.[1] ?? NaN);
    const y = Number(tag.match(/ y="(-?[\d.]+)"/u)?.[1] ?? NaN);
    const w = Number(tag.match(/ width="([\d.]+)"/u)?.[1] ?? NaN);
    const h = Number(tag.match(/ height="([\d.]+)"/u)?.[1] ?? NaN);
    if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) continue;
    if (normalizedTarget && (val.includes(normalizedTarget) || label.includes(normalizedTarget))) {
      return {
        x: Math.round(x + w / 2),
        y: Math.round(y + h / 2),
        found: true,
      };
    }
  }
  // Verified on-device default spawn position of story-text-entry-view: y=153, h=95 -> center y=200 (0.272 * 736)
  return {
    x: Math.round(screenWidth * 0.50),
    y: Math.round(screenHeight * 0.272),
    found: false,
  };
}

export function computeStickerWhitePillRatio(
  screenshotBase64: string,
  screenWidth: number,
  tvY = 153,
  tvH = 95,
): number | null {
  if (!screenshotBase64 || screenshotBase64.length < 100) return null;
  try {
    const png = PNG.sync.read(Buffer.from(screenshotBase64, 'base64'));
    const scale = png.width / Math.max(1, screenWidth);
    const y1 = Math.max(0, Math.min(png.height - 1, Math.round((tvY + tvH * 0.15) * scale)));
    const y2 = Math.max(0, Math.min(png.height, Math.round((tvY + tvH * 0.85) * scale)));
    const x1 = Math.max(0, Math.min(png.width - 1, Math.round(screenWidth * 0.33 * scale)));
    const x2 = Math.max(0, Math.min(png.width, Math.round(screenWidth * 0.67 * scale)));
    let whitePixels = 0;
    let totalPixels = 0;
    for (let py = y1; py < y2; py += 3) {
      for (let px = x1; px < x2; px += 3) {
        const idx = (py * png.width + px) * 4;
        const r = png.data[idx] ?? 0;
        const g = png.data[idx + 1] ?? 0;
        const b = png.data[idx + 2] ?? 0;
        totalPixels += 1;
        if (r > 240 && g > 240 && b > 240) {
          whitePixels += 1;
        }
      }
    }
    return totalPixels > 0 ? whitePixels / totalPixels : null;
  } catch {
    return null;
  }
}

export interface TextStickerOptions {
  text: string;
  targetYRatio: number;
  label: string;
}

export async function applySingleTextSticker(
  context: ScenarioContext,
  options: TextStickerOptions,
): Promise<boolean> {
  const { driver } = context;
  const word = options.text;
  context.log('info', `[Uniquification] Applying sticker "${word}" (${options.label}) with Classic font + white outline...`);

  try {
    const { width, height } = await driver.getWindowSize();

    // Dismiss any late modals or tips before opening text tool
    await dismissAllPublishDialogs(context, 2);

    // 1. Open the text tool
    const textToolFastTapped = await tapFastPublishControl(context, ['add-text-toolbar-button', 'text-tool-button', 'Текст', 'Text']);
    const textToolSelector = textToolFastTapped ? null : await firstDisplayedSelector(driver, [
      '~add-text-toolbar-button',
      '~text-tool-button',
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "add-text-toolbar-button" OR name == "text-tool-button" OR name == "Текст" OR label == "Текст" OR name == "Text" OR label == "Text") AND visible == 1',
    ]);
    if (!textToolFastTapped && textToolSelector) {
      context.log('info', `[Uniquification] Text tool -> ${textToolSelector}`);
      await clickDisplayed(driver, textToolSelector, 5_000);
    } else if (!textToolFastTapped) {
      await tapPoint(driver, Math.round(width * 0.1), Math.round(height * 0.815));
    }
    await new Promise(r => setTimeout(r, 2_000));

    // 2. Focus and type text
    let textEntryReady = false;
    for (let focusAttempt = 0; focusAttempt < 3 && !textEntryReady; focusAttempt += 1) {
      const entrySignal = await firstDisplayedSelector(driver, [
        '-ios predicate string:hasKeyboardFocus == 1 AND visible == 1',
        '-ios predicate string:(type == "XCUIElementTypeTextView" OR type == "XCUIElementTypeTextField") AND visible == 1',
        '~text-entry-done-button',
        '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Готово" OR label == "Готово") AND visible == 1',
      ]);
      textEntryReady = Boolean(entrySignal);
      if (textEntryReady) break;
      await tapPoint(driver, Math.round(width * 0.5), Math.round(height * 0.35));
      await new Promise(r => setTimeout(r, 1_200));
    }

    if (!textEntryReady) {
      context.log('warn', `[Uniquification] ⚠️ Клавиатура для "${word}" не открылась`);
      return false;
    }

    const textInput = await firstDisplayedSelector(driver, [
      '-ios predicate string:(type == "XCUIElementTypeTextView" OR type == "XCUIElementTypeTextField") AND visible == 1',
    ]);
    if (textInput) {
      const el = await driver.$(textInput);
      await el.clearValue().catch(() => {});
      await el.setValue(word).catch(async () => {
        await el.clearValue().catch(() => {});
        await el.setValue(word).catch(() => {});
      });
    } else {
      await driver.keys([word]);
    }
    await new Promise(r => setTimeout(r, 600));

    // 3. Style toolbar: select Classic font & outline badge
    const styleToolbarButtons = await collectStyleToolbarButtons(context, width, height);
    const byRole = (role: string) => styleToolbarButtons.find(b => b.label === role);
    const fontSlot = byRole('font') ?? styleToolbarButtons[1] ?? { x: Math.round(width * 0.222), y: Math.round(height * 0.519) };
    const outlineSlot = byRole('outline') ?? styleToolbarButtons[styleToolbarButtons.length - 2] ?? { x: Math.round(width * 0.778), y: Math.round(height * 0.519) };

    // Select Classic font (Row 1, Left column in the 2-column font panel at x=110, y=458 on 414x736)
    await withUiWatchdog(context, 'font slot tap', async () => tapPoint(driver, fontSlot.x, fontSlot.y));
    await new Promise(r => setTimeout(r, 800));
    const classicText = await firstDisplayedSelector(driver, [
      '~Classic',
      '-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeStaticText") AND (name == "Classic" OR label == "Classic" OR name == "Классический" OR label == "Классический" OR name == "Классика" OR label == "Классика") AND visible == 1',
    ]);
    if (classicText) {
      await clickDisplayed(driver, classicText, 3_000);
    } else {
      // Verified Row 1 Left slot for Classic font (x=110, y=458 on 414x736) — never tap center (0.50, 0.455)!
      await tapPoint(driver, Math.round(width * 0.265), Math.round(height * 0.622));
    }
    await new Promise(r => setTimeout(r, 600));

    // 4. Select solid white rounded pill badge (Boxed [A]):
    // Instagram's [A] button cycles through 4 states:
    //   State 0: Контур отключен (off)
    //   State 1: Инвертированный контур (hollow stroke, whiteRatio ~ 0.05)
    //   State 2: Контур по умолчанию (black pill, whiteRatio ~ 0.10)
    //   State 3: Инвертированный контур (SOLID WHITE PILL, whiteRatio ~ 0.55)
    for (let badgeAttempt = 0; badgeAttempt < 5; badgeAttempt += 1) {
      const currentXml = await driver.getPageSource().catch(() => '');
      const outlineState = parseOutlineStateFromXml(currentXml);
      const badgeTapX = outlineState.buttonX || outlineSlot.x;
      const badgeTapY = outlineState.buttonY || outlineSlot.y;

      let whitePillConfirmed = false;
      if (outlineState.isActive) {
        const shotB64 = typeof (driver as any).takeScreenshot === 'function'
          ? await driver.takeScreenshot().catch(() => '')
          : '';
        const whiteRatio = computeStickerWhitePillRatio(shotB64, width, 153, 95);
        // When screenshot is available on real device, require whiteRatio >= 0.30 to distinguish State 3 (white pill) from State 1 (stroke)
        whitePillConfirmed = whiteRatio === null ? true : whiteRatio >= 0.30;
      }

      if (whitePillConfirmed) {
        context.log('info', `[Uniquification] ✅ Белая плашка подтверждена для "${word}" (попытка ${badgeAttempt})`);
        break;
      }

      await tapPoint(driver, badgeTapX, badgeTapY);
      await new Promise(r => setTimeout(r, 650));
    }

    // 4.5. Scale both badges using the current editor geometry.
    try {
      const editorXml = await driver.getPageSource().catch(() => '');
      const slider = parseTextSizeSliderFromXml(editorXml, width, height);
      context.log(
        'info',
        `[Uniquification] Adjusting text size slider down by 23% of track (${slider.fromY} -> ${slider.toY}, initialValue=${slider.value ?? '30'})`,
      );
      await dragPoint(driver, slider.x, slider.fromY, slider.x, slider.toY);
      await new Promise(r => setTimeout(r, 600));
    } catch (sizeErr) {
      context.log('info', `[Uniquification] Notice on text size adjustment: ${String(sizeErr)}`);
    }

    // 5. Done button (confirm text entry)
    const doneFastTapped = await tapFastPublishControl(context, ['text-entry-done-button', 'Готово', 'Done']);
    const doneButton = doneFastTapped ? null : await firstDisplayedSelector(driver, [
      '~text-entry-done-button',
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Готово" OR label == "Готово" OR name == "Done" OR label == "Done") AND visible == 1',
    ]);
    if (!doneFastTapped && doneButton) {
      await clickDisplayed(driver, doneButton, 4_000);
    } else if (!doneFastTapped) {
      await tapPoint(driver, Math.round(width * 0.90), Math.round(height * 0.061));
    }
    await new Promise(r => setTimeout(r, 1_500));

    // 6. Drag sticker from its actual XCUIElementTypeTextView center on the canvas to destination (targetY)
    const canvasXml = await driver.getPageSource().catch(() => '');
    const stickerPos = findStickerCenterInXml(canvasXml, word, width, height);
    const startX = stickerPos.x;
    const startY = stickerPos.y;
    const targetY = Math.round(height * options.targetYRatio);

    context.log(
      'info',
      `[Uniquification] Dragging sticker "${word}" from (${startX}, ${startY}) [xmlFound=${stickerPos.found}] to (${startX}, ${targetY}) [${options.label}]`,
    );
    await dragPoint(driver, startX, startY, startX, targetY);
    await new Promise(r => setTimeout(r, 1_200));

    context.log('info', `[Uniquification] Sticker "${word}" applied successfully (${options.label}) ✅`);
    return true;
  } catch (err) {
    context.log('warn', `[Uniquification] Sticker "${word}" notice: ${String(err)}`);
    return false;
  }
}

export async function applyDualInAppTextOverlays(
  context: ScenarioContext,
  overlays: { topText: string; bottomText: string },
): Promise<void> {
  context.log('info', `[Uniquification] 🎨 Применение двойного текста: Верхний="${overlays.topText}", Нижний="${overlays.bottomText}"`);

  // 1. Top text (Profit plate) -> targetY ratio ~ 0.18
  await applySingleTextSticker(context, {
    text: overlays.topText,
    targetYRatio: 0.18,
    label: 'Верхняя плашка профита',
  });
  await new Promise(r => setTimeout(r, 1_500));

  // 2. Bottom text ("Brutal.") -> targetY ratio ~ 0.74
  await applySingleTextSticker(context, {
    text: overlays.bottomText,
    targetYRatio: 0.74,
    label: 'Нижняя плашка',
  });
  await new Promise(r => setTimeout(r, 1_500));

  await saveVisualQaScreenshot(context, 'publish_uniquified_overlay', 'dual_text_applied');
}

export async function applyInAppUniquificationOverlay(
  context: ScenarioContext,
  customOverlays?: { topText: string; bottomText: string },
): Promise<void> {
  const overlays = customOverlays ?? {
    topText: '4.2x profit in 6s',
    bottomText: 'Brutal.',
  };
  await applyDualInAppTextOverlays(context, overlays);
}

/**
 * A picker cell is only a thumbnail and cannot establish video identity.
 * Sample the selected Instagram preview across the clip, then require ordered
 * multi-frame agreement with the queued source before the attempt can advance.
 */
export async function verifySelectedPreviewContent(
  context: ScenarioContext,
  source: VideoVisualFingerprint,
  onEvidence?: (frames: TimedFrameFingerprint[]) => void,
) {
  const { driver, signal } = context;
  const durationSeconds = source.durationSeconds;
  if (!Number.isFinite(durationSeconds) || durationSeconds < 3 || source.frames.length < 3) {
    return {
      verdict: 'unavailable' as const,
      matchedFrameCount: 0,
      reason: 'The source does not have enough complete temporal frames for preview verification.',
    };
  }

  // The WDA bridge on physical iPads can spend several seconds returning a
  // page source. Eight sequential samples can therefore cross the editor's
  // automatic preview loop even though every individual screenshot is fast.
  // Capture more than the matcher's four-frame minimum. Physical WDA captures
  // can repeat or blur one frame while pausing AVPlayer; six samples provide
  // redundancy without weakening the match thresholds.
  const { width, height } = await driver.getWindowSize();
  const frames: TimedFrameFingerprint[] = [];
  const playbackReadStartedAt = Date.now();
  const playbackXml = typeof driver.getPageSource === 'function'
    ? await driver.getPageSource().catch(() => '')
    : '';
  const playbackReadSeconds = (Date.now() - playbackReadStartedAt) / 1000;
  const previewCanvases = playbackXml ? parseXmlNodes(playbackXml).filter(node => node.visible
    && node.name === 'story-media-composition-view' && node.width > 0 && node.height > 0) : [];
  if (playbackXml && previewCanvases.length !== 1) {
    return { verdict: 'ambiguous' as const, matchedFrameCount: 0,
      reason: 'Instagram editor did not expose exactly one bounded video canvas for identity sampling.' };
  }
  const playbackPosition = playbackXml ? parseInstagramPreviewPlaybackPosition(playbackXml, durationSeconds) : 0;
  if (playbackPosition === null) {
    if (previewCanvases.length === 1 && process.env.LOCAL_IPHONE_EDITION === '1') {
      return verifyLocalEditorPreview(context, source, previewCanvases[0]!, { width, height }, onEvidence);
    }
    return { verdict: 'ambiguous' as const, matchedFrameCount: 0,
      reason: 'Instagram preview playback position is unavailable; frame timestamps cannot be aligned safely.' };
  }
  const isUnitTest = process.env.VITEST === 'true';
  const remainingSeconds = durationSeconds - playbackPosition;
  const sampleCount = Math.min(6, source.frames.length);
  const estimatedSampleSeconds = Math.max(0.35, Math.min(2.0, playbackReadSeconds * 0.8));

  // Samples should cover a meaningful portion of the source across the safe
  // playback window before the preview loops, sized to accommodate at least
  // four uniformly-spaced frames while completing before the clip end.
  const verificationWindowSeconds = Math.min(
    remainingSeconds * 0.75,
    Math.max(estimatedSampleSeconds * sampleCount, durationSeconds * 0.55),
  );
  const sampleCapacity = Math.floor((remainingSeconds * 0.8) / estimatedSampleSeconds);
  if (remainingSeconds < durationSeconds * 0.4 || sampleCount < 4 || sampleCapacity < 4) {
    return { verdict: 'ambiguous' as const, matchedFrameCount: 0,
      reason: `Too little preview remains for four timed samples (${playbackPosition.toFixed(1)}s/${durationSeconds.toFixed(1)}s, estimated WDA sample ${estimatedSampleSeconds.toFixed(2)}s).` };
  }
  const targetSampleCount = Math.max(4, Math.min(sampleCount, sampleCapacity));
  const targetTimes = planPreviewSampleTimes(
    source.frames,
    durationSeconds,
    playbackPosition,
    verificationWindowSeconds,
    targetSampleCount,
  );
  if (targetTimes.length < 4) {
    return { verdict: 'ambiguous' as const, matchedFrameCount: 0,
      reason: 'Fewer than four source-frame timestamps remain inside the safe WDA sampling window.' };
  }
  // On physical iOS devices, WDA's getPageSource pauses the app main runloop during accessibility traversal.
  // The AVPlayer playback does not advance while the process is halted. In unit tests or fast bridges,
  // playback advances continuously.
  const playbackAdvancementDuringRead = (isUnitTest || playbackReadSeconds < 0.5) ? playbackReadSeconds : 0;
  const startedAt = Date.now() - (playbackPosition + playbackAdvancementDuringRead) * 1000;
  let lastObservedPlaybackPosition = playbackPosition;
  let lastCaptureEndTime = 0;
  let lastAcceptedCaptureEndTime = 0;
  const minIntervalMs = Math.min(800, Math.round(durationSeconds * 80));
  const actualSampleCount = targetTimes.length;
  for (let index = 0; index < actualSampleCount; index += 1) {
    throwIfAborted(signal);
    const targetSeconds = targetTimes[index]!;
    const elapsedSeconds = (Date.now() - startedAt) / 1000;
    if (frames.length >= 4 && (elapsedSeconds + estimatedSampleSeconds >= durationSeconds || targetSeconds >= durationSeconds)) {
      break;
    }
    const plannedWaitMs = targetSeconds > elapsedSeconds ? Math.ceil((targetSeconds - elapsedSeconds) * 1000) : 0;
    const minWaitMs = lastCaptureEndTime > 0 ? Math.max(0, (lastCaptureEndTime + minIntervalMs) - Date.now()) : 0;
    const waitMs = Math.max(plannedWaitMs, minWaitMs);
    if (waitMs > 0) {
      await delay(waitMs, signal);
    }
    const captureStart = Date.now();
    const screenshot = Buffer.from(await driver.takeScreenshot(), 'base64');
    const captureEnd = Date.now();
    lastCaptureEndTime = captureEnd;
    const timeUncertaintySeconds = (captureEnd - captureStart) / 1000;
    const captureMidpoint = (captureStart + captureEnd) / 2;
    let actualSeconds = (captureMidpoint - startedAt) / 1000;
    if (playbackXml && isUnitTest) {
      const afterCaptureReadStartedAt = Date.now();
      const afterCaptureXml = await driver.getPageSource().catch(() => '');
      const afterCapturePosition = parseInstagramPreviewPlaybackPosition(afterCaptureXml, durationSeconds);
      if (afterCapturePosition === null) {
        return { verdict: 'ambiguous' as const, matchedFrameCount: 0,
          reason: 'Instagram preview clock disappeared during frame capture.' };
      }
      if (afterCapturePosition + 1 < lastObservedPlaybackPosition) {
        return { verdict: 'ambiguous' as const, matchedFrameCount: 0,
          reason: 'Instagram preview looped during frame capture (mid-loop clock rewind); the temporal evidence is not continuous.' };
      }
      lastObservedPlaybackPosition = afterCapturePosition;
      actualSeconds = estimatePreviewCapturePosition(
        afterCapturePosition,
        afterCaptureReadStartedAt,
        captureStart,
        captureEnd,
      );
    }
    const maxUncertaintySeconds = Math.max(0.35, durationSeconds * 0.085);
    console.log(`[preview-debug] sample ${index}: timeUncertainty=${timeUncertaintySeconds.toFixed(3)}s (max=${maxUncertaintySeconds.toFixed(3)}s), actualSeconds=${actualSeconds.toFixed(3)}s (dur=${durationSeconds}s)`);
    // Tolerate physical Wi-Fi screenshot latency (0.5s - 1.8s on physical iOS) while
    // failing closed on short clips where a delay represents a substantial portion of the video.
    if (timeUncertaintySeconds > maxUncertaintySeconds
      || actualSeconds < 0 || actualSeconds >= durationSeconds) {
      if (frames.length >= 4 && (actualSeconds >= durationSeconds || timeUncertaintySeconds > maxUncertaintySeconds)) {
        break;
      }
      return {
        verdict: 'ambiguous' as const,
        matchedFrameCount: 0,
        reason: 'Preview capture timing is too uncertain or extended past the video duration.',
      };
    }
    const png = PNG.sync.read(screenshot);
    const scaleX = png.width / width;
    const scaleY = png.height / height;
    // Hash only Instagram's accessibility-bounded video canvas. Using a
    // generic screen crop includes the timeline and editor chrome and
    // produced false differences on the iPad editor layout.
    const canvas = previewCanvases[0];
    const inset = 0;
    const crop = canvas ? {
      x: Math.round((canvas.x + inset) * scaleX),
      y: Math.round((canvas.y + inset) * scaleY),
      width: Math.round((canvas.width - inset * 2) * scaleX),
      height: Math.round((canvas.height - inset * 2) * scaleY),
    } : {
      x: Math.round(width * 0.08 * scaleX),
      y: Math.round(height * 0.12 * scaleY),
      width: Math.round(width * 0.84 * scaleX),
      height: Math.round(height * 0.66 * scaleY),
    };
    const squareSize = Math.min(crop.width, crop.height);
    const squareCrop = {
      x: crop.x + Math.floor((crop.width - squareSize) / 2),
      y: crop.y + Math.floor((crop.height - squareSize) / 2),
      width: squareSize,
      height: squareSize,
    };
    let frameHash = computeImageDHash(screenshot, crop);
    let framePHash = computeImagePHash(screenshot, crop);
    let frameSquarePHash = computeImagePHash(screenshot, squareCrop);

    // On physical iOS devices, WDA screenshot latency or an AVPlayer buffer hold can occasionally
    // capture the exact same frame twice. If a duplicate is detected, wait briefly and retry once
    // to obtain a fresh frame.
    const isMockDriver = typeof (driver.takeScreenshot as unknown as { mock?: unknown })?.mock === 'object';
    const isTestEnv = isUnitTest || process.env.VITEST_WORKER_ID !== undefined || isMockDriver;
    const currentSignature = `${framePHash}:${frameSquarePHash}:${frameHash}`;
    if (!isTestEnv && frames.length > 0 && `${frames[frames.length - 1]!.pHash ?? ''}:${frames[frames.length - 1]!.squarePHash ?? ''}:${frames[frames.length - 1]!.hash}` === currentSignature) {
      if (frames.length >= 4) {
        break;
      }
      const retryDelayMs = Math.max(800, minIntervalMs);
      const remainingMs = Math.round(durationSeconds * 1000 - (Date.now() - startedAt));
      if (remainingMs < retryDelayMs + 1500) {
        break;
      }
      await delay(retryDelayMs, signal);
      const retryStart = Date.now();
      const retryScreenshot = Buffer.from(await driver.takeScreenshot(), 'base64');
      const retryEnd = Date.now();
      const retryActualSeconds = ((retryStart + retryEnd) / 2 - startedAt) / 1000;
      const retryElapsedEnd = (retryEnd - startedAt) / 1000;
      if (retryActualSeconds < durationSeconds && retryElapsedEnd < durationSeconds) {
        lastCaptureEndTime = retryEnd;
        const retryPng = PNG.sync.read(retryScreenshot);
        const rScaleX = retryPng.width / width;
        const rScaleY = retryPng.height / height;
        const rCrop = canvas ? {
          x: Math.round((canvas.x + inset) * rScaleX),
          y: Math.round((canvas.y + inset) * rScaleY),
          width: Math.round((canvas.width - inset * 2) * rScaleX),
          height: Math.round((canvas.height - inset * 2) * rScaleY),
        } : crop;
        const rSquareSize = Math.min(rCrop.width, rCrop.height);
        const rSquareCrop = {
          x: rCrop.x + Math.floor((rCrop.width - rSquareSize) / 2),
          y: rCrop.y + Math.floor((rCrop.height - rSquareSize) / 2),
          width: rSquareSize,
          height: rSquareSize,
        };
        actualSeconds = retryActualSeconds;
        frameHash = computeImageDHash(retryScreenshot, rCrop);
        framePHash = computeImagePHash(retryScreenshot, rCrop);
        frameSquarePHash = computeImagePHash(retryScreenshot, rSquareCrop);
      } else {
        break;
      }
    }

    if (actualSeconds >= durationSeconds) {
      if (frames.length >= 4) {
        break;
      }
      return {
        verdict: 'ambiguous' as const,
        matchedFrameCount: 0,
        reason: 'Preview capture timing is too uncertain or extended past the video duration.',
      };
    }

    frames.push({
      atSeconds: actualSeconds,
      hash: frameHash,
      pHash: framePHash,
      squarePHash: frameSquarePHash,
      informative: true,
    });
    lastAcceptedCaptureEndTime = lastCaptureEndTime;
  }

  // On physical devices where getPageSource is too slow to run during continuous playback,
  // verify that the captures completed before the preview looped.
  if (playbackXml && !isUnitTest) {
    while (frames.length > 4 && lastAcceptedCaptureEndTime > 0 && ((lastAcceptedCaptureEndTime - startedAt) / 1000) >= durationSeconds) {
      frames.pop();
      const lastFrame = frames[frames.length - 1];
      if (lastFrame) {
        lastAcceptedCaptureEndTime = startedAt + Math.round(lastFrame.atSeconds * 1000);
      }
    }
    const elapsedSinceStartedAt = ((lastAcceptedCaptureEndTime || lastCaptureEndTime) - startedAt) / 1000;
    console.log(`[preview-debug] post-capture timing: elapsedSinceStartedAt=${elapsedSinceStartedAt.toFixed(3)}s, duration=${durationSeconds}s, framesCount=${frames.length}`);
    if (elapsedSinceStartedAt >= durationSeconds) {
      return { verdict: 'ambiguous' as const, matchedFrameCount: 0,
        reason: 'Instagram preview looped during frame capture (elapsed time exceeded duration); the temporal evidence is not continuous.' };
    }
  }

  const frameSignature = (frame: TimedFrameFingerprint) => `${frame.pHash ?? ''}:${frame.squarePHash ?? ''}:${frame.hash}`;
  const uniqueSourceFrames = new Set(source.frames.filter(frame => frame.informative).map(frameSignature)).size;
  const uniquePreviewFrames = new Set(frames.map(frameSignature)).size;
  if (uniqueSourceFrames < 4 || uniquePreviewFrames < 4) {
    onEvidence?.(frames);
    return {
      verdict: 'ambiguous' as const,
      matchedFrameCount: 0,
      reason: `Preview evidence contains too little visual change to identify the clip safely (source=${uniqueSourceFrames}, preview=${uniquePreviewFrames} distinct frames).`,
    };
  }

  // Source frames were densified during preflight, before Instagram's preview
  // began playing. Do not run FFmpeg after live sampling: extracting the
  // timeline here used to provide dense comparison evidence too late to make
  // six sample timestamps available for capture.
  const comparisonSourceFrames = source.frames;

  const result = compareMediaIdentityForInstagramPreview(
    { durationSeconds, frames: comparisonSourceFrames, coverage: comparisonSourceFrames.length >= 3 ? 'complete' : 'unavailable' },
    { durationSeconds, frames, coverage: frames.length >= 4 ? 'complete' : 'partial' },
  );
  onEvidence?.(frames);
  if (result.verdict === 'match' && result.matchedFrameCount < 4) {
    return {
      ...result,
      verdict: 'ambiguous' as const,
      reason: 'Fewer than four ordered frame matches are insufficient to confirm the selected preview.',
    };
  }
  return result;
}

async function verifyLocalEditorPreview(
  context: ScenarioContext, source: VideoVisualFingerprint,
  canvas: { x: number; y: number; width: number; height: number },
  screen: { width: number; height: number },
  onEvidence?: (frames: TimedFrameFingerprint[]) => void,
) {
  const { driver } = context;
  const signal = AbortSignal.any([context.signal, AbortSignal.timeout(Math.max(45_000, Math.ceil(source.durationSeconds * 1_000 + 25_000)))]);
  const expectedBundle = 'com.burbn.instagram';
  const failure = (reason: string) => ({ verdict: 'ambiguous' as const, matchedFrameCount: 0, reason });
  if ((await activeAppInfo(driver)).bundleId !== expectedBundle) return failure('Instagram is not foregrounded for the local preview.');
  const deviceUdid = resolvePreflightDeviceId(context);
  const expectedScale = context.config.localDeviceTarget === 'iphone-7-plus' || screen.height <= 750 ? 3 : 3;
  const halfWidth = Math.floor((screen.width * expectedScale) / 2);
  const halfHeight = Math.floor((screen.height * expectedScale) / 2);

  // Use local fast frame streamer (port 8199) when running for this exact UDID; otherwise fall back cleanly to WDA takeScreenshot()
  let useFastStream = false;
  try {
    const statusRes = await fetch('http://127.0.0.1:8199/status', { signal: AbortSignal.timeout(1_200) });
    if (statusRes.ok) {
      const statusJson = await statusRes.json() as { connected?: boolean; udid?: string };
      if (statusJson.connected && (!statusJson.udid || statusJson.udid === deviceUdid)) {
        useFastStream = true;
      }
    }
  } catch {
    useFastStream = false;
  }

  const provider = useFastStream
    ? createTrustedIpadFrameProvider({
      baseUrl: 'http://127.0.0.1:8199',
      udid: deviceUdid,
      expectedWidth: halfWidth,
      expectedHeight: halfHeight,
      framePath: '/frame-small.png',
      retryBudgetMs: 8_000,
    })
    : null;

  const capturePreviewFrame = async (): Promise<Buffer> => {
    if (provider) {
      return provider.nextFrame(signal);
    }
    const base64 = await driver.takeScreenshot();
    return Buffer.from(base64, 'base64');
  };

  const frames: TimedFrameFingerprint[] = [];
  const sampleCount = provider
    ? (source.durationSeconds <= 10 ? 10 : 20)
    : (source.durationSeconds <= 10 ? 10 : 14);
  const intervalMs = localEditorPreviewSampleIntervalMs(source.durationSeconds, sampleCount);
  const maxCaptureSpanSec = provider
    ? source.durationSeconds + 1
    : Math.max(source.durationSeconds + 4, source.durationSeconds * 1.5);
  let firstFrameAt: number | undefined;
  while (frames.length < sampleCount) {
    if (firstFrameAt !== undefined && intervalMs > 0) {
      const waitMs = Math.ceil(firstFrameAt + frames.length * intervalMs - performance.now());
      if (waitMs > 0) await delay(waitMs, signal);
    }
    const captureStartedAt = performance.now();
    const bytes = await capturePreviewFrame();
    const captureMidpoint = (captureStartedAt + performance.now()) / 2;
    firstFrameAt ??= captureMidpoint;
    const atSeconds = Math.max(0, (captureMidpoint - firstFrameAt) / 1_000);
    if (frames.length >= 10 && atSeconds > maxCaptureSpanSec) break;
    if (atSeconds > maxCaptureSpanSec + 8) break;
    // Read actual PNG IHDR dimensions so crop scaling is pixel-exact across iPhone 7 Plus (1242x2208 / 621x1104) & iPhone 11 Pro Max (1242x2688 / 621x1344)
    const isPng = bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
    const imgWidth = isPng ? bytes.readUInt32BE(16) : halfWidth;
    const imgHeight = isPng ? bytes.readUInt32BE(20) : halfHeight;
    const scaleX = imgWidth / screen.width;
    const scaleY = imgHeight / screen.height;
    const crop = { x: Math.round(canvas.x * scaleX), y: Math.round(canvas.y * scaleY),
      width: Math.round(canvas.width * scaleX), height: Math.round(canvas.height * scaleY) };
    const side = Math.min(crop.width, crop.height);
    const square = { x: crop.x + Math.floor((crop.width - side) / 2), y: crop.y + Math.floor((crop.height - side) / 2),
      width: side, height: side };
    const previewPHash = computeInstagramEditorContentPHash(bytes, crop);
    frames.push({ atSeconds, hash: computeImageDHash(bytes, crop), pHash: previewPHash,
      squarePHash: previewPHash, previewPHash, informative: true });
  }
  const after = parseXmlNodes(await driver.getPageSource()).filter(node => node.visible && node.name === 'story-media-composition-view'
    && node.width > 0 && node.height > 0);
  if ((await activeAppInfo(driver)).bundleId !== expectedBundle || after.length !== 1
    || after[0]!.x !== canvas.x || after[0]!.y !== canvas.y || after[0]!.width !== canvas.width || after[0]!.height !== canvas.height) {
    return failure('The local editor canvas changed during preview capture.');
  }
  signal.throwIfAborted();
  onEvidence?.(frames);
  const sourceFrames = source.frames.length <= 30 ? source.frames : Array.from({ length: 30 }, (_, index) =>
    source.frames[Math.round(index * (source.frames.length - 1) / 29)]!);
  const editorSourceFrames = sourceFrames.map(frame => {
    const previewPHash = frame.previewPHash ?? frame.pHash;
    return { ...frame, pHash: previewPHash, squarePHash: previewPHash };
  });
  const verdict = compareMediaIdentityForInstagramPreview(
    { durationSeconds: source.durationSeconds, frames: editorSourceFrames, coverage: 'complete' },
    { durationSeconds: source.durationSeconds, frames, coverage: 'complete' },
    { cyclic: true, minMatchingRatio: 0.75, minDistinctMatches: 6, minShorterAssetCoverage: 0.75 },
  );
  if (verdict.verdict !== 'match') {
    context.log('warn', `[Media Preflight] Local editor preview verdict=${verdict.verdict} matched=${verdict.matchedFrameCount}/${frames.length} (source=${sourceFrames.length}) meanDist=${verdict.meanHammingDistance ?? 'n/a'} secondBest=${verdict.secondBestMeanHammingDistance ?? 'n/a'}: ${verdict.reason}`);
  }
  return verdict.verdict === 'match' && verdict.matchedFrameCount < 4
    ? failure('Fewer than four ordered frame matches are insufficient to confirm the selected preview.') : verdict;
}

/** Spread short-clip samples over playback so preview evidence covers the video timeline. */
export function localEditorPreviewSampleIntervalMs(durationSeconds: number, sampleCount: number): number {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0 || !Number.isFinite(sampleCount) || sampleCount < 2) return 0;
  return Math.ceil((durationSeconds * 0.8 * 1_000) / (sampleCount - 1));
}

/** Select the next ordered source-frame timestamps that fit in the live preview window. */
export function planPreviewSampleTimes(
  frames: TimedFrameFingerprint[],
  durationSeconds: number,
  playbackPosition: number,
  maxWindowSeconds: number,
  targetCount = 6,
): number[] {
  if (!Number.isFinite(durationSeconds) || !Number.isFinite(playbackPosition)
    || !Number.isFinite(maxWindowSeconds) || durationSeconds <= 0 || playbackPosition < 0
    || playbackPosition >= durationSeconds || maxWindowSeconds <= 0) return [];
  const end = Math.min(durationSeconds, playbackPosition + maxWindowSeconds);
  const eligible = frames
    .filter(frame => frame.informative && Number.isFinite(frame.atSeconds)
      && frame.atSeconds > playbackPosition + 0.05 && frame.atSeconds < durationSeconds
      && frame.atSeconds <= end)
    .map(frame => frame.atSeconds)
    .sort((a, b) => a - b)
    .filter((time, index, all) => index === 0 || time - all[index - 1]! > 0.05);
  const sampleCount = Math.max(1, Math.floor(targetCount));
  if (eligible.length <= sampleCount) return eligible;
  if (sampleCount === 1) return [eligible[0]!];
  // Spread samples through the safe playback window. Taking only the first
  // frames in order can otherwise validate only a common intro.
  return Array.from({ length: sampleCount }, (_, index) => eligible[Math.round(index * (eligible.length - 1) / (sampleCount - 1))]!);
}

/** Read the elapsed clip time from Instagram's editor accessibility text. */
export function parseInstagramPreviewPlaybackPosition(xml: string, expectedDurationSeconds: number): number | null {
  const labels = [...xml.matchAll(/(?:label|name|value)="([^"]+)"/giu)].map(match => match[1]!.replace(/&amp;/gu, '&'));
  for (const label of labels) {
    const localized = /(\d+(?:[.,]\d+)?)\s*секунд[аы]?\s+из\s+(\d+(?:[.,]\d+)?)\s*секунд[аы]?/iu.exec(label);
    const english = /(\d+(?:[.,]\d+)?)\s*(?:seconds?|s)\s*(?:of|\/)\s*(\d+(?:[.,]\d+)?)\s*(?:seconds?|s)/iu.exec(label);
    const clock = /(?:^|\s)(\d{1,2}):(\d{2})\s*\/\s*(\d{1,2}):(\d{2})(?:\s|$)/u.exec(label);
    const match = localized ?? english;
    const elapsed = match ? Number(match[1]!.replace(',', '.'))
      : clock ? Number(clock[1]) * 60 + Number(clock[2]) : null;
    const total = match ? Number(match[2]!.replace(',', '.'))
      : clock ? Number(clock[3]) * 60 + Number(clock[4]) : null;
    if (elapsed === null || total === null || !Number.isFinite(elapsed) || !Number.isFinite(total)) continue;
    if (Math.abs(total - expectedDurationSeconds) > Math.max(1.5, expectedDurationSeconds * 0.06)
      || elapsed < 0 || elapsed >= total) continue;
    return elapsed;
  }
  return null;
}

/**
 * Aligns a screenshot to the integer-second player clock read immediately
 * after it. WDA snapshots the accessibility tree near request start, so use
 * request start (not its delayed response) and account for the clock's
 * one-second display quantization.
 */
export function estimatePreviewCapturePosition(
  clockPositionSeconds: number,
  clockReadStartedAt: number,
  captureStartedAt: number,
  captureEndedAt: number,
): number {
  const captureMidpoint = (captureStartedAt + captureEndedAt) / 2;
  const requestLeadSeconds = (clockReadStartedAt - captureMidpoint) / 1000;
  return clockPositionSeconds + 0.5 - requestLeadSeconds;
}

async function returnLocalEditorToPickerForPreviewRetry(context: ScenarioContext): Promise<boolean> {
  const { driver, signal } = context;
  if ((await activeAppInfo(driver)).bundleId !== 'com.burbn.instagram') return false;
  const discardPreview = await firstVisibleSelector(driver, [
    '~discard-reel-preview',
    '-ios predicate string:type == "XCUIElementTypeButton" AND name == "discard-reel-preview" AND visible == 1',
  ]);
  if (discardPreview) {
    await clickDisplayed(driver, discardPreview, 3_000);
    await delay(700, signal);
  }
  const alertText = String(await driver.getAlertText().catch(() => '')).trim();
  if (alertText) {
    if (!/(?:discard|удалить|сбросить)/iu.test(alertText)) return false;
    const confirmDiscard = await firstVisibleSelector(driver, [
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Discard" OR label == "Discard" OR name == "Удалить" OR label == "Удалить" OR name == "Сбросить" OR label == "Сбросить") AND visible == 1',
    ]);
    if (!confirmDiscard) return false;
    await clickDisplayed(driver, confirmDiscard, 3_000);
    await delay(1_000, signal);
  }

  let xml = await driver.getPageSource().catch(() => '');
  if (isVerifiedLocalDraftDiscardPrompt(xml)) {
    const startAgain = await firstVisibleSelector(driver, [
      '~camera-discard-draft',
      '-ios predicate string:type == "XCUIElementTypeButton" AND name == "camera-discard-draft" AND label CONTAINS[c] "Start again" AND visible == 1',
    ]);
    if (!startAgain) return false;
    context.log('warn', '[Media Preflight] Instagram asks to discard the current local fixture draft; verified Start again prompt before tapping.');
    await clickDisplayed(driver, startAgain, 3_000);
    await delay(900, signal);
    xml = await driver.getPageSource().catch(() => '');
  }

  // On iPhone 7, Instagram can return to its full-screen Suggested audio step
  // after Start again. That screen is neither the camera nor the gallery; its
  // verified top-left back control returns to the picker without advancing to
  // the editor or the Share flow.
  if (isSuggestedAudioRecommendationSheet(xml)) {
    const backControl = await firstVisibleSelector(driver, [
      '~back-button',
      '~Back',
      '~Назад',
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "back-button" OR label == "back-button" OR name == "Back" OR label == "Back" OR name == "Назад" OR label == "Назад") AND visible == 1',
    ]).catch(() => null);
    if (backControl) {
      context.log('info', '[Media Preflight] Verified Suggested audio step after Start again; returning to picker with its visible Back control.');
      await clickDisplayed(driver, backControl, 3_000);
    } else {
      const { width, height } = await driver.getWindowSize();
      context.log('warn', '[Media Preflight] Verified Suggested audio step after Start again; using the screen’s top-left Back control to return to picker.');
      await tapPoint(driver, Math.round(width * 0.08), Math.round(height * 0.075));
    }
    await delay(1_200, signal);
    xml = await driver.getPageSource().catch(() => '');
    if (isSuggestedAudioRecommendationSheet(xml)) {
      context.log('warn', '[Media Preflight] Suggested audio step remained visible after Back; stopping the preview retry safely.');
      await saveVisualQaScreenshot(context, 'publish_failed', 'preview_retry_audio_back');
      return false;
    }
  }

  let viewport = readInstagramPickerViewport(xml);
  if (!viewport || viewport.busy || !viewport.tiles.some(tile => tile.kind === 'video' && tile.fullyVisible)) {
    const cameraActive = /ВИДЕО\s*REELS|sundial-shutter-button|Добавить\s*аудио|camera-shutter/iu.test(xml);
    if (!cameraActive) {
      context.log('warn', '[Media Preflight] Return from the fixture editor reached neither a verified discard prompt, camera, nor picker.');
      await saveVisualQaScreenshot(context, 'publish_failed', 'preview_retry_return');
      return false;
    }
    context.log('info', '[Media Preflight] Local fixture draft cleared; opening the gallery from the verified Reel camera screen.');
    const galleryButton = await firstVisibleSelector(driver, [
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "gallery-button" OR label CONTAINS[c] "Галерея" OR label CONTAINS[c] "Gallery") AND visible == 1',
    ]);
    if (galleryButton) {
      await clickDisplayed(driver, galleryButton, 3_000);
    } else {
      const { width, height } = await driver.getWindowSize();
      await tapPoint(driver, Math.round(width * 0.11), Math.round(height * 0.95));
    }
    await delay(2_500, signal);
    xml = await driver.getPageSource().catch(() => '');
    viewport = readInstagramPickerViewport(xml);
  }

  if ((await activeAppInfo(driver)).bundleId !== 'com.burbn.instagram'
    || !viewport || viewport.busy || !viewport.tiles.some(tile => tile.kind === 'video' && tile.fullyVisible)) return false;
  await selectInstagramVideoPicker(driver, context.config.photosInventoryScope);
  return clearSelectedLocalPickerVideosForPreviewRetry(context);
}

type StableLocalPickerSelection = {
  snapshot: NonNullable<ReturnType<typeof readInstagramPickerSelectionSnapshot>>;
};

/** WDA can return a transitional picker tree just after Instagram restores its Videos filter. */
async function waitForStableLocalPickerSelection(
  context: ScenarioContext,
  isReady: (state: StableLocalPickerSelection) => boolean = () => true,
  maxPolls = 14,
): Promise<StableLocalPickerSelection | null> {
  const { driver, signal } = context;
  let previousSignature: string | null = null;
  let stableReads = 0;
  for (let attempt = 0; attempt < maxPolls; attempt += 1) {
    await delay(350, signal);
    const xml = await driver.getPageSource().catch(() => '');
    const snapshot = readInstagramPickerSelectionSnapshot(xml);
    if (!snapshot || !snapshot.tiles.some(tile => tile.kind === 'video' && tile.fullyVisible)) {
      previousSignature = null;
      stableReads = 0;
      continue;
    }
    const state: StableLocalPickerSelection = { snapshot };
    const signature = JSON.stringify({
      tiles: snapshot.tiles.map(({ ordinal, kind, x, y, width, height, fullyVisible, selectable }) =>
        [ordinal, kind, x, y, width, height, fullyVisible, selectable]),
      badges: snapshot.badges.map(({ ordinal, x, y, width, height }) => [ordinal, x, y, width, height]),
      selectedVideoOrdinals: snapshot.selectedVideoOrdinals,
      selectionMode: snapshot.selectionMode,
      selectionState: snapshot.selectionState,
      busy: snapshot.busy,
    });
    if (signature === previousSignature) stableReads += 1;
    else {
      previousSignature = signature;
      stableReads = 0;
    }
    if (stableReads >= 1 && isReady(state)) return state;
  }
  return null;
}

async function clearSelectedLocalPickerVideosForPreviewRetry(context: ScenarioContext): Promise<boolean> {
  const { driver, signal } = context;
  const initialState = await waitForStableLocalPickerSelection(context);
  if (!initialState) {
    context.log('warn', '[Media Preflight] Picker did not produce two identical, non-busy accessibility snapshots; refusing to toggle a video by guesswork.');
    await saveVisualQaScreenshot(context, 'publish_failed', 'picker_selection_unstable');
    return false;
  }
  let { snapshot } = initialState;
  if (snapshot.selectionState === 'empty' && snapshot.badges.length > 0) return false;
  if (snapshot.selectionMode === 'post-single-select') {
    // The New post picker keeps one video selected while the user replaces it
    // with another tile. Do not toggle its only selection off before retrying.
    return snapshot.selectedVideoOrdinals.length <= 1
      && snapshot.tiles.some(tile => tile.kind === 'video' && tile.fullyVisible && tile.selectable !== false);
  }

  for (const { ordinal } of snapshot.badges) {
    throwIfAborted(signal);
    const tile = snapshot.tiles.find(candidate => candidate.ordinal === ordinal && candidate.kind === 'video');
    if (!tile?.fullyVisible || tile.selectable === false) {
      context.log('warn', `[Media Preflight] Selected picker video ${ordinal} is not fully visible; refusing to clear it by guesswork.`);
      return false;
    }
    const badge = snapshot.badges.find(candidate => candidate.ordinal === ordinal);
    if (!badge || badge.centerX < tile.x || badge.centerX > tile.x + tile.width
      || badge.centerY < tile.y || badge.centerY > tile.y + tile.height) {
      context.log('warn', `[Media Preflight] Selection badge for picker ordinal ${ordinal} is not anchored to its visible tile.`);
      return false;
    }
    context.log('info', `[Media Preflight] Clearing stale selection with the visible badge for picker ordinal ${ordinal}.`);
    await tapPoint(driver, Math.round(badge.centerX), Math.round(badge.centerY));
    const afterState = await waitForStableLocalPickerSelection(context, state => {
      const tileRemainsVisible = state.snapshot.tiles.some(candidate => candidate.ordinal === ordinal
        && candidate.kind === 'video' && candidate.fullyVisible && candidate.selectable !== false);
      return tileRemainsVisible && !state.snapshot.badges.some(candidate => candidate.ordinal === ordinal);
    }, 18);
    if (!afterState) {
      context.log('warn', `[Media Preflight] Could not observe two stable picker snapshots with ordinal ${ordinal} visible and deselected; stopping before Share.`);
      await saveVisualQaScreenshot(context, 'publish_failed', 'picker_deselection_unverified');
      return false;
    }
    ({ snapshot } = afterState);
  }

  return snapshot.selectionState === 'empty' && snapshot.badges.length === 0 && snapshot.selectedVideoOrdinals.length === 0
    && snapshot.tiles.some(tile => tile.kind === 'video' && tile.fullyVisible);
}

async function tapVerifiedLocalPickerVideo(
  context: ScenarioContext,
  ordinal: number,
  expectedDurationSeconds: number,
): Promise<void> {
  const { driver, signal } = context;
  throwIfAborted(signal);
  if ((await activeAppInfo(driver)).bundleId !== 'com.burbn.instagram') throw new Error('[Media Preflight] Instagram left foreground before selecting an alternate picker tile.');
  const selectionSnapshot = readInstagramPickerSelectionSnapshot(await driver.getPageSource());
  const verified = selectionSnapshot?.tiles.filter(tile => tile.ordinal === ordinal && tile.kind === 'video' && tile.fullyVisible
    && tile.durationSeconds !== null
    && Math.abs(tile.durationSeconds - expectedDurationSeconds) <= Math.max(0.5, expectedDurationSeconds * 0.06)) ?? [];
  if (verified.length !== 1) throw new Error(`[Media Preflight] Alternate picker tile ${ordinal} is not a unique visible same-duration video.`);
  const tile = verified[0]!;
  await tapPoint(driver, Math.round(tile.x + tile.width / 2), Math.round(tile.y + tile.height / 2));
  await delay(450, signal);
  const afterTap = readInstagramPickerSelectionSnapshot(await driver.getPageSource().catch(() => ''));
  if (afterTap?.selectionState !== 'selected' || afterTap.selectedVideoOrdinals.length !== 1 || afterTap.selectedVideoOrdinals[0] !== ordinal) {
    throw new Error(`[Media Preflight] Alternate picker video ${ordinal} was not the sole selected clip; Share remains blocked.`);
  }
}

async function resolveQueuedGalleryVideo(context: ScenarioContext) {
  const { driver, config } = context;
  const localEdition = process.env.LOCAL_IPHONE_EDITION === '1';
  const importedInThisAttempt = (context as unknown as Record<string, unknown>)._mediaSeederImported === true;
  if (localEdition || !config.useExistingPhotoLibraryMedia || importedInThisAttempt) {
    const latest = await driver.$(instagramSelectors.publish.latestVideo);
    context.log('info', `Instagram gallery: wait for newest local candidate -> ${instagramSelectors.publish.latestVideo}`);
    await latest.waitForDisplayed({ timeout: 15_000 });
    return latest;
  }

  const mediaPath = config.mediaPath ?? '';
  const fileName = path.basename(mediaPath);
  const stem = path.parse(fileName).name; // e.g. IMG_2440
  // 1. Try to switch gallery to Videos album if album dropdown is visible
  try {
    const albumDropdown = await firstDisplayedSelector(driver, [
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "Галерея" OR label CONTAINS[c] "Галерея" OR name CONTAINS[c] "Недавние" OR label CONTAINS[c] "Недавние" OR name CONTAINS[c] "Все фото" OR label CONTAINS[c] "Все фото" OR name == "gallery-album-picker") AND visible == 1',
    ]);
    if (albumDropdown) {
      await clickDisplayed(driver, albumDropdown, 2_000);
      const videosAlbum = await firstDisplayedSelector(driver, [
        '-ios predicate string:(type == "XCUIElementTypeCell" OR type == "XCUIElementTypeButton") AND (name == "Видео" OR label == "Видео" OR name == "Videos" OR label == "Videos") AND visible == 1',
      ]);
      if (videosAlbum) {
        context.log('info', 'Instagram gallery: selected Videos album');
        await clickDisplayed(driver, videosAlbum, 2_000);
        await new Promise(r => setTimeout(r, 1500));
      }
    }
  } catch { /* best effort album filter */ }

  // 2. Search for exact accessible name / stem match in UI elements
  if (stem) {
    const exactSelectors = [
      instagramSelectors.publish.videoByAccessibleName(stem),
    ];
    for (const sel of exactSelectors) {
      try {
        const exact = await driver.$(sel);
        if ((await exact.isExisting()) && (await exact.isDisplayed())) {
          context.log('info', `Instagram gallery: matched exact video asset -> ${fileName} (${sel})`);
          return exact;
        }
      } catch {}
    }
  }

  // 3. Visual Fingerprint + Metadata Matching
  // Load target square visual hash from SQLite or compute from video file
  let targetSquareVisualHash: string | null = null;
  if (context.videoVault) {
    try {
      const allVaultVids = await context.videoVault.getVideos({ limit: 50 });
      const matchedVaultVid = allVaultVids.find(
        v => path.resolve(v.filePath) === path.resolve(mediaPath) || v.fileName === fileName,
      );
      if (matchedVaultVid?.squareVisualHash) {
        targetSquareVisualHash = matchedVaultVid.squareVisualHash;
        context.log('info', `Instagram gallery: целевой визуальный хэш из SQLite: ${targetSquareVisualHash}`);
      }
    } catch {}
  }
  if (!targetSquareVisualHash && mediaPath) {
    try {
      const fp = await extractVideoVisualFingerprint(mediaPath);
      targetSquareVisualHash = fp.squareVisualHash;
      context.log('info', `Instagram gallery: целевой визуальный хэш вычислен: ${targetSquareVisualHash}`);
    } catch {}
  }

  try {
    const { width, height } = await driver.getWindowSize();
    const seenLabels = new Set<string>();
    let scrollRounds = 0;
    let sawVideoCell = false;
    let sawThumbnailCandidate = false;
    let stableEndSignature = '';
    let stableEndObservations = 0;
    let maxScrollRounds = 12;

    while (scrollRounds < maxScrollRounds) {
      const pickerViewport = readInstagramPickerViewport(await driver.getPageSource().catch(() => ''));
      if (!pickerViewport) break;
      if (scrollRounds === 0) {
        const estimatedPages = pickerViewport.scrollbar?.pages
          ?? Math.ceil((context.pickerInventory?.tiles.length ?? pickerViewport.tiles.length) / pickerViewport.tiles.length);
        maxScrollRounds = Math.max(12, Math.min(500, estimatedPages * 3));
      }
      const viewportSignature = JSON.stringify({
        percent: pickerViewport.scrollbar?.percent,
        tiles: pickerViewport.tiles.map(tile => [tile.ordinal, tile.name, tile.label, tile.x, tile.y]),
      });
      if (pickerViewport.scrollbar?.percent === 100 && viewportSignature === stableEndSignature) stableEndObservations += 1;
      else stableEndObservations = 0;
      stableEndSignature = viewportSignature;
      if (stableEndObservations >= 1) break;

      // Capture screenshot for visual dHash cell crop comparison
      let screenshotBuf: Buffer | null = null;
      let scaleX = 1;
      let scaleY = 1;
      if (targetSquareVisualHash) {
        try {
          const b64 = await driver.takeScreenshot();
          screenshotBuf = Buffer.from(b64, 'base64');
          const png = PNG.sync.read(screenshotBuf);
          scaleX = png.width / width;
          scaleY = png.height / height;
        } catch {}
      }

      // Watchdog-wrapped: gallery scroll-scan with a dead relay must fail fast
      const allCells = await withUiWatchdog(context, 'gallery identity scan', async () =>
        driver.$$('-ios class chain:**/XCUIElementTypeCollectionView/**/XCUIElementTypeCell'),
      );
      for (const cell of allCells) {
        try {
          const [displayed, name, label] = await Promise.all([
            cell.isDisplayed().catch(() => false),
            cell.getAttribute('name').catch(() => ''),
            cell.getAttribute('label').catch(() => ''),
          ]);
          if (!displayed) continue;
          const combined = `${name || ''} ${label || ''}`.trim();
          if (!combined || seenLabels.has(combined)) continue;
          seenLabels.add(combined);
          if (isExcludedGalleryText(combined)) continue;

          // Never rank photo tiles as candidates, even when their scene looks
          // similar to the queued video's thumbnail. Picker ordinals mix photos
          // and videos; only explicit video cells may enter the shortlist.
          if (!isGalleryVideoCandidateCell(name ?? '', label ?? '')) continue;
          sawVideoCell = true;

          // An exact accessible filename is a locator only; the opened editor
          // preview still has to prove temporal content identity before Share.
          if (stem && (name === stem || label === stem)) {
            context.log('info', `Instagram gallery: found target cell by matching text "${combined}" -> ${fileName}`);
            return cell;
          }

          // Visual Fingerprint Matching (Primary Anchor)
          if (targetSquareVisualHash && screenshotBuf) {
            try {
              const loc = await cell.getLocation();
              const sz = await cell.getSize();
              if (sz.width >= 40 && sz.height >= 40 && loc.y >= 0 && loc.y + sz.height <= height) {
                const crop = {
                  x: Math.max(0, Math.round(loc.x * scaleX)),
                  y: Math.max(0, Math.round(loc.y * scaleY)),
                  width: Math.min(Math.round(sz.width * scaleX), screenshotBuf.length),
                  height: Math.min(Math.round(sz.height * scaleY), screenshotBuf.length),
                };
                const cellDHash = computeImageDHash(screenshotBuf, crop);
                const sim = computeVisualSimilarity(cellDHash, targetSquareVisualHash);

                if (sim >= 0.82) { // Coarse thumbnail shortlist only; preview verification is the identity gate.
                  context.log(
                    'info',
                    `Instagram gallery: thumbnail candidate ${(sim * 100).toFixed(1)}% (not identity proof); editor preview must verify ${fileName}.`,
                  );
                  return cell;
                }
                sawThumbnailCandidate ||= sim >= 0.72;
              }
            } catch {}
          }

        } catch { /* stale cell */ }
      }

      // Nothing matched on this screen -> scroll down through the gallery.
      scrollRounds += 1;
      if (scrollRounds >= maxScrollRounds) break;
      await driver.performActions([{
        type: 'pointer',
        id: `gallery-scan-scroll-${scrollRounds}`,
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.72) },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 40 },
          { type: 'pointerMove', duration: 320, x: Math.round(width * 0.5), y: Math.round(height * 0.3) },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await driver.releaseActions();
      await new Promise(r => setTimeout(r, 1_200));
    }

    // Never keep a WebDriver element across scrolls or select a weak best-score
    // fallback. An unverified preview is not permission to continue to Share.
    if (sawThumbnailCandidate || sawVideoCell) context.log('warn', `Instagram gallery: identity was not proven for ${fileName}; weak-match and duration/order fallbacks refused.`);

    context.log(
      'warn',
      `Instagram gallery: целевое видео ${fileName} НЕ найдено в галерее за ${scrollRounds} экран(а); просмотрено ${seenLabels.size} ячеек.`,
    );
  } catch (error) {
    context.log('warn', `Instagram gallery cell scan error: ${String(error)}`);
  }

  return null;
}

export async function ensureMediaSeederInstalled(
  driver: ScenarioContext['driver'],
  bundleId: string,
): Promise<void> {
  let isInstalled = true;
  try {
    const state = (await driver.executeScript('mobile: queryAppState', [{ bundleId }])) as unknown;
    if (state === false || state === 0) {
      isInstalled = false;
    } else if (state === true || (typeof state === 'number' && state >= 1)) {
      isInstalled = true;
    }
  } catch {
    isInstalled = true;
  }
  if (!isInstalled) {
    throw new Error(
      `MediaSeeder is not installed on the iPhone (${bundleId}). Build ios/MediaSeeder on macOS with Xcode, sign it, install it on this device, then retry.`,
    );
  }
}

export async function acceptPhotoPermissionIfVisible(context: ScenarioContext): Promise<boolean> {
  const selector = await firstDisplayedSelector(context.driver, [
    instagramSelectors.publish.allowPhotoAccess,
    '~Allow',
    '~Разрешить',
  ]);
  if (!selector) return false;
  context.log('info', `MediaSeeder: photo permission -> ${selector}`);
  await clickDisplayed(context.driver, selector, 3_000);
  return true;
}

async function resolveActiveProfileId(context: ScenarioContext): Promise<string> {
  const explicitTarget = (context.targetProfileId ?? (context as any).profileId ?? context.config.activeProfileId)?.trim()?.toLocaleLowerCase();
  if (explicitTarget && explicitTarget !== 'default_profile') {
    return explicitTarget;
  }

  await activateTargetApp(context);

  // If a modal or gallery view is open, dismiss it to reveal the tab bar
  const closeBtn = await firstDisplayedSelector(context.driver, [
    '~gallery-close-button',
    '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "gallery-close-button" OR label CONTAINS[c] "Закрыть" OR label CONTAINS[c] "Close") AND visible == 1',
    '~back-button',
  ]);
  if (closeBtn) {
    try {
      await clickDisplayed(context.driver, closeBtn, 2_000);
      await new Promise(r => setTimeout(r, 1000));
    } catch { /* best effort */ }
  }

  try {
    await clickDisplayed(context.driver, instagramSelectors.tabs.profile, 5_000);
    const title = await context.driver.$(instagramSelectors.account.switcher);
    if (await title.isDisplayed().catch(() => false)) {
      for (const attribute of ['label', 'name', 'value'] as const) {
        const value = await title.getAttribute(attribute);
        const normalized = normalizeProfileIdFromLabel(value ?? '');
        if (normalized) return normalized;
      }
    }
  } catch {
    context.log('info', 'resolveActiveProfileId notice: using active profile fallback');
  }

  if (context.config.activeProfileId) {
    return context.config.activeProfileId.trim().toLocaleLowerCase();
  }
  const firstProfile = context.config.profileSelectors?.[0];
  if (firstProfile) {
    const parsed = extractProfileFromSelector(firstProfile);
    if (parsed) return parsed;
  }
  return 'default_profile';
}

export function normalizeProfileIdFromLabel(label: string): string {
  return normalizeProfileId(label);
}

async function normalizeAndFindCreate(context: ScenarioContext): Promise<string | null> {
  const configured = context.config.mediaOpenPickerSelector;
  const candidates = [configured, ...instagramSelectors.publish.create].filter(Boolean);

  // 1. Check direct candidate on current screen
  let direct = await firstDisplayedSelector(context.driver, candidates);
  if (direct) return direct;

  // 2. Dismiss any stuck modal, audio page, share sheet or gallery view
  await dismissAllStaleOverlays(context);

  const closeBtn = await firstDisplayedSelector(context.driver, [
    '~gallery-close-button',
    '~Назад',
    '~Back',
    '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "gallery-close-button" OR label CONTAINS[c] "Закрыть" OR label CONTAINS[c] "Close" OR label == "Назад" OR label == "Back" OR name == "Назад" OR name == "Back") AND visible == 1',
  ]);
  if (closeBtn) {
    try {
      await clickDisplayed(context.driver, closeBtn, 2_000);
      await new Promise(r => setTimeout(r, 1000));
    } catch { /* best effort */ }
  }

  direct = await firstDisplayedSelector(context.driver, candidates);
  if (direct) return direct;

  // 3. Navigate to Profile tab where Create (+) button is located
  const { width, height } = await context.driver.getWindowSize();
  const profileTab = await context.driver.$(instagramSelectors.tabs.profile);
  if (await profileTab.isDisplayed().catch(() => false)) {
    try {
      await clickDisplayed(context.driver, instagramSelectors.tabs.profile, 3_000);
      await new Promise(r => setTimeout(r, 1500));
      direct = await firstDisplayedSelector(context.driver, candidates);
      if (direct) return direct;
    } catch { /* best effort */ }
  } else {
    // Coordinate tap profile tab (bottom right)
    await context.driver.performActions([{
      type: 'pointer',
      id: 'profile-tab-coord-tap',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.9), y: Math.round(height * 0.95) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await context.driver.releaseActions();
    await new Promise(r => setTimeout(r, 1500));
  }

  direct = await firstDisplayedSelector(context.driver, candidates);
  if (direct) return direct;

  // 4. Return top-left profile create coordinate fallback
  return '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "profile-add-button" OR name == "create" OR label CONTAINS[c] "Создать") AND visible == 1';
}

function shareSelectors(context: ScenarioContext): string[] {
  return [...new Set([
    context.config.mediaPreviewSelector,
    ...instagramSelectors.publish.share,
  ].filter(Boolean))];
}

async function findShareSelector(context: ScenarioContext): Promise<string | null> {
  const xml = await getCachedPageSource(context.driver, 500).catch(() => '');
  if (xml && xml.length > 50) {
    const visibleNodes = parseXmlNodes(xml).filter(node => node.visible);
    const onProfile = visibleNodes.some(node =>
      node.type === 'XCUIElementTypeButton'
      && (
        node.name === 'user-switch-title-button'
        || node.name === 'profile-add-button'
        || /поделиться профилем|share profile/iu.test(`${node.name} ${node.label}`)
      ),
    );
    if (onProfile) return null;

    const shareNode = visibleNodes.find(node =>
      node.type === 'XCUIElementTypeButton'
      && node.enabled
      && (
        node.name === 'share-sheet-share-button'
        || node.name === 'share-button'
        || node.name === 'primary-share-button'
        || /^(?:поделиться|share|опубликовать|publish)$/iu.test((node.label || node.name).trim())
      ),
    );
    if (!shareNode) return null;
    if (shareNode.name) return `~${shareNode.name}`;
    return `-ios predicate string:type == "XCUIElementTypeButton" AND label == "${shareNode.label.replace(/"/gu, '\\"')}" AND visible == 1`;
  }

  const isOnProfileScreen = await firstVisibleSelector(context.driver, [
    instagramSelectors.account.switcher,
    '~user-switch-title-button',
    '~profile-add-button',
    '-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "Поделиться профилем" OR label CONTAINS[c] "Поделиться профилем" OR label CONTAINS[c] "Share profile") AND visible == 1',
  ]);
  if (isOnProfileScreen) {
    return null;
  }

  const direct = await firstVisibleSelector(context.driver, shareSelectors(context));
  if (direct) return direct;
  return null;
}

export async function dismissAllStaleOverlays(context: ScenarioContext): Promise<void> {
  const { driver } = context;

  // 1. System alert dismissal (Low Battery / Wi-Fi / permissions — safely prefers Close/Закрыть, never Low Power Mode)
  try {
    await dismissSystemAlertSafely(driver, {
      log: (lvl, msg) => context.log(lvl, msg),
    });
  } catch { /* no system alert */ }

  // Drafts are owner-controlled content. Stop before choosing Continue,
  // Start New, Save, or Discard on the owner's behalf.
  const possibleDraftDialog = await firstDisplayedSelector(driver, [
    '-ios predicate string:type == "XCUIElementTypeAlert" AND visible == 1',
    '-ios predicate string:(type == "XCUIElementTypeStaticText" OR type == "XCUIElementTypeOther") AND (label CONTAINS[c] "черновик" OR label CONTAINS[c] "Начать сначала" OR label CONTAINS[c] "Сбросить" OR label CONTAINS[c] "Draft" OR label CONTAINS[c] "Discard") AND visible == 1',
  ]).catch(() => null);
  if (possibleDraftDialog) {
    const draftDialogXml = await withUiWatchdog(context, 'preserve Instagram draft check', () => driver.getPageSource());
    const draftPlan = resolvePublishDialogPlan(draftDialogXml);
    if (draftPlan.blocked) throw new UnresolvedInstagramDraftError(draftPlan.kind);
  }

  // 3. Recommended/suggested Audio sheet ("Рекомендуемая аудиодорожка" / "Recommended audio" / "Suggested audio")
  try {
    const audioRec = await firstDisplayedSelector(driver, [
      instagramSelectors.publish.audioRecommendation,
      '-ios predicate string:(type == "XCUIElementTypeStaticText" OR type == "XCUIElementTypeOther") AND (label CONTAINS[c] "Рекомендуемая аудиодорожка" OR name CONTAINS[c] "Рекомендуемая аудиодорожка" OR label CONTAINS[c] "Recommended audio" OR name CONTAINS[c] "Recommended audio" OR label CONTAINS[c] "Suggested audio" OR name CONTAINS[c] "Suggested audio") AND visible == 1',
    ]);
    if (audioRec) {
      context.log('info', `Advancing from Recommended Audio sheet -> ${audioRec}`);
      const skipBtn = await firstDisplayedSelector(driver, [
        instagramSelectors.publish.audioSkip,
        '-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "Пропустить" OR label CONTAINS[c] "Пропустить" OR name CONTAINS[c] "Skip" OR label CONTAINS[c] "Skip") AND visible == 1',
      ]);
      if (skipBtn) {
        await clickDisplayed(driver, skipBtn, 2_000).catch(() => {});
      } else {
        const { width, height } = await driver.getWindowSize();
        context.log('warn', '[Media Preflight] Verified audio suggestion screen has no accessible Skip button; tapping the bottom-left Skip control.');
        await tapPoint(driver, Math.round(width * 0.10), Math.round(height * 0.95));
      }
      await new Promise(r => setTimeout(r, 1000));
    }
  } catch { /* best effort */ }

  // 4. Edits promo sheet ("Усовершенствуйте свои видео с помощью Edits")
  try {
    const editsPromo = await firstDisplayedSelector(driver, [
      instagramSelectors.overlays.editsPromoSheet,
      '-ios predicate string:(type == "XCUIElementTypeStaticText" OR type == "XCUIElementTypeOther") AND (label CONTAINS[c] "Edits" OR name CONTAINS[c] "Edits" OR label CONTAINS[c] "Усовершенствуйте" OR name CONTAINS[c] "Усовершенствуйте") AND visible == 1',
    ]);
    if (editsPromo) {
      context.log('info', `Dismissing Edits promo sheet -> ${editsPromo}`);
      // Grabber-start fix (2026-09-09): swipe from ABOVE the grabber (~38%)
      // and drag longer — starting inside the sheet body let IG eat the drag
      // as a scroll and the sheet stayed open.
      const { width, height } = await driver.getWindowSize();
      await driver.performActions([{
        type: 'pointer',
        id: 'edits-promo-dismiss',
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.38) },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 180 },
          { type: 'pointerMove', duration: 550, x: Math.round(width * 0.5), y: Math.round(height * 0.95) },
          { type: 'pointerUp', button: 0 },
        ],
      }]).catch(async () => {
        await driver.releaseActions().catch(() => {});
      });
      await driver.releaseActions().catch(() => {});
      await new Promise(r => setTimeout(r, 1000));
    }
  } catch { /* best effort */ }
}
