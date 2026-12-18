import { verifyLocalMediaSeeder } from './local-mediaseeder-usb.js';
import { createDailySchedule, getPublishCooldownRemainingMs, isPublicationDue, isPublishOnCooldownForMode, isWarmupStale, localDateKey } from './daily-schedule.js';
import { ensureDeviceUnlocked } from './device-unlock.js';
import { detectActiveInstagramProfile, dismissInstagramAccountPopover, ensureActiveProfile } from './scenarios/account-switcher.js';
import type { ScenarioContext } from './scenarios/context.js';
import { clickDisplayed, delay, firstDisplayedSelector, throwIfAborted } from './scenarios/context.js';
import { runInstagramFeedScenario } from './scenarios/instagram-feed.js';
import { runMediaPublishScenario, type PublicationScenarioResult } from './scenarios/media-publish.js';
import { WarmupDirector, createInitialDirectorState } from './warmup/warmup-director.js';
import type { MediaPreflightStatus, SessionState } from '../shared/types.js';
import { analyzeStuckScreenWithDeepSeek, applyDeepSeekRecommendation } from './deepseek-service.js';
import { emptyDailyCounters } from './session-state.js';
import { isDeadSessionError, isRecoverableAutomationError } from './network-recovery.js';
import { ensureWdaHealthyBeforePhase, reviveWda, probeWdaReady } from './wda-guard.js';
import { checkDeviceBattery } from './health-check.js';
import { withHardTimeout } from './hard-timeout.js';
import { extractProfileFromSelector, selectorsToProfiles } from '../shared/profile-utils.js';
import path from 'node:path';
import { resolveMediaQueueDirectory } from './media-queue.js';
import { reconcileLocalPublicationAttempt } from './local-publication-proof.js';
import { activeLocalWarmupBreak, assertLocalWarmupUsbConfigured, createLocalWarmupBreak, isLocalPublicationDue, isLocalWarmupPhoneConnected, localPublishThresholdSeconds, localWarmupSchedule, localWarmupSliceSeconds, localWarmupStreak } from './local-warmup-schedule.js';
import { calculateAccountKpd, getAdaptiveWarmupPlan, checkPublicationReadiness } from './adaptive-warmup.js';
import { restartInstagramApp, PublishEnvironmentError } from './instagram-recovery.js';
import { WallClockTracker, calculatePlannedPcTime, getCurrentPcTime } from './wall-clock-timer.js';
import { assessResume } from './session-checkpoint.js';
import { overnightFlightRecorder } from './overnight-flight-recorder.js';
import { getAccountCooldownManager } from './account-cooldown-manager.js';
import { performSelfBoostOnPublishedReel, performOrganicCrossPromoDuringWarmup } from './cross-promotion.js';
import {
  detectInAppRestrictions,
  isAccountQuarantined,
  analyzeShadowbanReachRisk,
} from './anti-shadowban-shield.js';
import {
  enableIosDeviceEcoMode,
  sleepAndLockIosDevice,
} from './ios-device-eco-service.js';
import { VisitScheduler } from './scheduling/visit-scheduler.js';
import { sampleVisitLength } from './scheduling/visit-length.js';
import { requirePhotoLibraryScope, resolveMediaSeederPeerAddress, scanPhotoLibraryInventory } from './device-media-inventory.js';
import { discoverInstalledMediaSeederBundleId, persistDeviceMediaSeederBundleId } from './local-iphone-config.js';
import { normalizeLocalDeviceKey } from '../shared/local-iphone-profiles.js';
import { cacheRecoveredPhotoFingerprints, recoverPhotoResourceFingerprints } from './photo-resource-recovery.js';
import { runPublicationWithDeadline } from './publication-deadline.js';
import { collectAndSaveInstagramProfileInventory, requireCompleteInstagramProfileInventory } from './instagram-profile-inventory.js';
import { createInstagramWdaInventoryAdapter, isScrolledOwnProfileSurface } from './instagram-wda-inventory.js';
import { withProjectIpadFrameProvider } from './ipad-fast-frame-scope.js';
import { collectInstagramPickerInventory, collectVerifiedNewestPickerPrefix, hasUnresolvedInstagramDraftPrompt, readInstagramPickerViewport, requireCompleteVideoPicker, selectInstagramVideoPicker } from './instagram-picker-inventory.js';
import { activeAppInfo, waitForInstagramForeground } from './target-app-activator.js';
import { parseXmlNodes } from './dom/fast-xml-index.js';
import type { InstagramContentObservation, VideoVault } from './video-vault.js';
import { resolvePreflightDeviceId } from './preflight-device-id.js';
import { classifyPreflightCacheReuse, startPreflightPerformanceMeasurement, summarizeFingerprintEvidence } from './preflight-performance.js';
import {
  auditStartupPublicationQueueForProfile,
  auditStartupQueueBeforeWarmup,
  collectStartupPublicationQueue,
  runWarmupPublishStartupPreflight,
  type StartupPublicationQueueSnapshot,
} from './publication-queue-preflight.js';

class PublicationOutcomeError extends Error {
  constructor(readonly outcome: PublicationScenarioResult) {
    super(outcome.reason ?? `Publication ended with status ${outcome.status}.`);
    this.name = 'PublicationOutcomeError';
  }
}

export function isPickerFailureAfterImport(reason: string): boolean {
  return /local publication candidate is not proven|picker candidate moved|newest video duration differs|fixture tile is not the sole selected|New post picker has a different video/iu.test(reason);
}

export function canRetryPublicationOutcome(
  status: PublicationScenarioResult['status'],
  hasUnresolvedAttempt = false,
  reason = '',
): boolean {
  // The Photos transaction can have committed before scope confirmation
  // failed. Repeating the import can create another device asset.
  return !hasUnresolvedAttempt && status === 'failed_before_submit' && !isPickerFailureAfterImport(reason)
    && !/selected-scope-membership-unconfirmed|import-outcome-unresolved-asset/iu.test(reason);
}

/**
 * Resolve an uncertain Share only from fresh observations collected on the
 * same device and explicitly verified account. A non-match keeps the durable
 * attempt unresolved; this helper never releases the reservation or retries.
 */
export async function reconcileUnresolvedPublicationAttempt(input: {
  vault: Pick<VideoVault, 'getUnresolvedPublicationAttempt' | 'reconcileUnknownAttemptFromObservation'>;
  profileId: string;
  observations: InstagramContentObservation[];
  checkCancelled?: () => void;
}): Promise<{ attempted: boolean; confirmed: boolean; attemptId?: string }> {
  const attempt = await input.vault.getUnresolvedPublicationAttempt(input.profileId);
  if (!attempt || (attempt.state !== 'submitting' && attempt.state !== 'submitted_unknown')) {
    return { attempted: false, confirmed: false };
  }
  for (const observation of input.observations) {
    input.checkCancelled?.();
    const result = await input.vault.reconcileUnknownAttemptFromObservation({
      attemptId: attempt.attemptId,
      ownerToken: attempt.reservationOwnerToken,
      observationId: observation.observationId,
    });
    if (result.confirmed) return { attempted: true, confirmed: true, attemptId: attempt.attemptId };
  }
  return { attempted: true, confirmed: false, attemptId: attempt.attemptId };
}

/** Run a fail-closed refresh of the exact profile immediately before publish. */
export async function refreshInstagramHistoryBeforePublication(
  profileId: string,
  auditProfile: (profileKey: string, profileId: string) => Promise<void>,
  checkCancelled?: () => void,
): Promise<{ allowed: true } | { allowed: false; reason: string }> {
  try {
    await auditProfile(profileId, profileId);
    checkCancelled?.();
    return { allowed: true };
  } catch (error) {
    checkCancelled?.();
    return { allowed: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

export async function runPhotosInventoryPreflight(context: ScenarioContext, inventoryDeviceId: string, deviceModel: NonNullable<ScenarioContext['config']['deviceModel']>): Promise<void> {
    context.setCurrentAction?.('Инвентаризация видео в медиатеке устройства');
    const transferPeerAddress = await inventoryTransferPeerAddress(
      context.config.deviceModel, context.config.ipadWdaUrl, context.config.iphoneWdaUrl,
    );
    let lastLoggedPercent = -1;
    const emitPhotosProgress = (
      photosCoverage: MediaPreflightStatus['photosCoverage'],
      photosProcessed: number,
      photosTotal: number | null,
      reason: string | null = null,
    ): void => {
      const state: MediaPreflightStatus = {
        deviceId: inventoryDeviceId,
        deviceModel,
        profileId: null,
        stage: photosCoverage === 'failed' ? 'failed' : 'photos-inventory',
        photosCoverage,
        photosProcessed,
        photosTotal,
        photosScope: context.photosInventory?.scope,
        availableAlbums: context.photosInventory?.availableAlbums,
        instagramCoverage: 'not-started',
        instagramProcessed: 0,
        instagramTotal: null,
        duplicateVerdict: photosCoverage === 'failed' ? 'blocked' : 'pending',
        reason,
        updatedAt: new Date().toISOString(),
      };
      context.onMediaPreflightProgress?.(state);
      const totalText = photosTotal === null ? 'сбор каталога' : `${photosProcessed}/${photosTotal} видео`;
      context.setCurrentAction?.(`Каталог → сверка Photos: ${totalText}`);
      if (photosTotal && photosTotal > 0) {
        const percentStep = Math.floor((photosProcessed / photosTotal) * 10);
        if (percentStep > lastLoggedPercent || photosProcessed === photosTotal) {
          lastLoggedPercent = percentStep;
          context.log('info', `[Media Preflight][${deviceModel}] Photos: ${photosProcessed}/${photosTotal} видео обработано.`);
        }
      }
    };
    const finishMeasurement = startPreflightPerformanceMeasurement('photos-inventory');
    try {
      const runScan = () => scanPhotoLibraryInventory(
        context.driver,
        context.config.mediaSeederBundleId,
        context.signal,
        progress => emitPhotosProgress(
          progress.state === 'scanning' ? 'in-progress' : progress.state,
          progress.completed,
          progress.total,
        ),
        transferPeerAddress,
        context.config.photosInventoryScope,
      );
      let scannedInventory;
      try {
        scannedInventory = await runScan();
      } catch (scanErr) {
        const scanMsg = scanErr instanceof Error ? scanErr.message : String(scanErr);
        const isNotFound = /FBSOpenApplicationErrorDomain|returned nil for|NotFound/iu.test(scanMsg);
        if (process.env.LOCAL_IPHONE_EDITION === '1' && isNotFound && process.env.PYTHON_PATH && context.config.deviceUdid) {
          const discovered = await discoverInstalledMediaSeederBundleId(process.env.PYTHON_PATH, context.config.deviceUdid);
          if (discovered && discovered !== context.config.mediaSeederBundleId) {
            context.log('info', `[Media Preflight] Автообнаружен установленный MediaSeeder на устройстве: ${discovered} (вместо ${context.config.mediaSeederBundleId})`);
            context.config.mediaSeederBundleId = discovered;
            const localRoot = process.env.LOCALAPPDATA
              ? path.join(process.env.LOCALAPPDATA, 'Instagram Flow iPhone 11')
              : '';
            if (localRoot) {
              await persistDeviceMediaSeederBundleId(
                localRoot,
                normalizeLocalDeviceKey(context.config.localDeviceTarget),
                discovered,
              ).catch(() => {});
            }
            scannedInventory = await runScan();
          } else if (!discovered) {
            throw new Error(
              `На устройстве не установлено приложение MediaSeeder (искали ${context.config.mediaSeederBundleId}; требуется для импорта и публикации роликов).`,
            );
          } else {
            throw scanErr;
          }
        } else {
          throw scanErr;
        }
      }
      let inventory = await recoverPhotoResourceFingerprints(
        context.driver, context.config.mediaSeederBundleId, scannedInventory, context.signal,
        (completed, total) => context.setCurrentAction?.(`Проверка недоступных видео Photos: ${completed}/${total}`),
        transferPeerAddress,
      );
      try {
        const cacheCommit = await cacheRecoveredPhotoFingerprints(context.driver, context.config.mediaSeederBundleId, scannedInventory, inventory, context.signal, transferPeerAddress);
        inventory = cacheCommit.inventory;
      } catch (error) {
        throwIfAborted(context.signal);
        context.log('warn', `[Media Preflight] Кэш Photos не подтверждён: ${error instanceof Error ? error.message : String(error)}`);
        inventory = { ...inventory, coverage: 'partial', libraryStable: false, enumerationEvidence: undefined };
      }
      const fingerprintSummary = summarizeFingerprintEvidence(inventory.assets);
      inventory = { ...inventory, performance: finishMeasurement({
        videoCount: inventory.assets.length,
        frameCount: fingerprintSummary.frameCount,
        evidenceBytes: fingerprintSummary.evidenceBytes,
        cacheClassification: classifyPreflightCacheReuse(scannedInventory.observedCount, scannedInventory.cacheReusedCount),
      }) };
      context.photosInventory = inventory;
      requirePhotoLibraryScope(inventory, context.config.photosInventoryScope);
      if (!context.videoVault) throw new Error('Persistent media catalog is not configured');
      await context.videoVault.saveDeviceMediaInventory(inventoryDeviceId, inventory);
      emitPhotosProgress(
        inventory.coverage,
        inventory.observedCount,
        inventory.expectedCount,
        inventory.coverage === 'complete' ? null : `Photos coverage partial: ${inventory.observedCount}/${inventory.expectedCount}; libraryStable=${inventory.libraryStable}; fingerprintsComplete=${inventory.fingerprintsComplete}.`,
      );
      context.log(
        inventory.coverage === 'complete' ? 'info' : 'warn',
        `[Media Preflight] Photos inventory ${inventory.coverage}: ${inventory.observedCount} видео; fingerprints получены для ${inventory.assets.filter(asset => asset.fingerprintStatus === 'collected').length}.`,
      );
      context.log('info', `[Media Preflight][metrics] Photos ${JSON.stringify(inventory.performance)}.`);
    } catch (error) {
      const metrics = finishMeasurement({ videoCount: 0, cacheClassification: 'unknown' });
      if (context.signal.aborted) throw error;
      context.photosInventory = undefined;
      context.photosInventoryError = error instanceof Error ? error.message : String(error);
      emitPhotosProgress('failed', 0, null, context.photosInventoryError);
      context.log('error', `[Media Preflight] Каталог Photos не подтверждён: ${context.photosInventoryError}. Публикация должна быть заблокирована; прогрев продолжится.`);
      context.log('warn', `[Media Preflight][metrics] Photos ${JSON.stringify(metrics)}.`);
    }
  }

export async function runPickerInventoryPreflight(context: ScenarioContext, inventoryDeviceId: string): Promise<void> {
    context.setCurrentAction?.('Полный обход Instagram picker');
    const finishMeasurement = startPreflightPerformanceMeasurement('instagram-picker');
    try {
      context.pickerInventory = await auditInitialInstagramPicker(context);
      const previews = context.pickerInventory.tiles.flatMap(tile => tile.identityOutcome.verdict === 'match' ? [tile.identityOutcome.previewFrames] : []);
      const evidenceSummary = summarizeFingerprintEvidence(previews.map(frames => ({ frameFingerprints: frames })));
      context.pickerInventory = { ...context.pickerInventory, performance: finishMeasurement({
        videoCount: context.pickerInventory.tiles.filter(tile => tile.kind === 'video').length,
        frameCount: evidenceSummary.frameCount,
        evidenceBytes: evidenceSummary.evidenceBytes,
        cacheClassification: 'not-applicable',
      }) };
      if (!context.videoVault) throw new Error('Persistent media catalog is unavailable for Instagram picker evidence.');
      context.pickerInventoryEvidence = await context.videoVault.saveInstagramPickerInventory({
        deviceId: inventoryDeviceId,
        profileId: context.config.activeProfileId,
        accountVerified: true,
        inventory: context.pickerInventory,
      });
      context.log(context.pickerInventory.coverage === 'complete' ? 'info' : 'warn',
        `[Media Preflight] Instagram picker ${context.pickerInventory.coverage}: ${context.pickerInventory.tiles.length} элементов; generation=${context.pickerInventoryEvidence.generationSha256.slice(0, 12)}; ${context.pickerInventory.reason}`);
      context.log('info', `[Media Preflight][metrics] Instagram picker ${JSON.stringify(context.pickerInventory.performance)}.`);
    } catch (error) {
      const metrics = finishMeasurement({ cacheClassification: 'not-applicable' });
      if (context.signal.aborted) throw error;
      context.pickerInventory = { coverage: 'partial', tiles: [], reason: error instanceof Error ? error.message : String(error) };
      context.log('warn', `[Media Preflight] Instagram picker недоступен: ${context.pickerInventory.reason}`);
      context.log('warn', `[Media Preflight][metrics] Instagram picker ${JSON.stringify(metrics)}.`);
    }
  }

export function isNonQuarantineSwitchUiError(errorMessage: string): boolean {
  return !/AccountCheckpointError|Action\s*Block|not found in drawer|отсутствует в списке переключения|карантин/iu.test(errorMessage);
}

export function shouldAbortDueToSwitchUiErrors(params: {
  switchUiFailedProfileIds: ReadonlySet<string>;
  incompleteProfileIds: readonly string[];
}): boolean {
  if (params.switchUiFailedProfileIds.size === 0) return false;
  return params.incompleteProfileIds.some(id => params.switchUiFailedProfileIds.has(id));
}

export function shouldDeferPublicationForAdaptiveReadiness(localScheduleEnabled: boolean): boolean {
  return !localScheduleEnabled;
}

export function shouldRunPostWarmupPublication(input: {
  localScheduleEnabled: boolean;
  publicationDue: boolean;
  warmupSecondsAccumulated: number;
  warmupTargetSeconds: number;
  visitTargetReached?: boolean;
}): boolean {
  if (input.localScheduleEnabled) return input.publicationDue || input.visitTargetReached !== false;
  return input.publicationDue || input.warmupSecondsAccumulated >= input.warmupTargetSeconds;
}

export async function runDailyQaCycle(context: ScenarioContext): Promise<number> {
  if (!context.sessionStateStore) throw new Error('Session state store is not configured');
  const store = context.sessionStateStore;
  const runDateKey = localDateKey();
  const localEdition = process.env.LOCAL_IPHONE_EDITION === '1';
  const localScheduleEnabled = localEdition && !(context.config.validationSessionSeconds > 0);
  const allowCrossPromotion = !localEdition || (
    context.config.enableLiveInteractions !== false && context.enduranceConfig?.interactionMode !== 'validate-only'
  );
  const scheduleFor = (id: string, day: string) => localScheduleEnabled
    ? localWarmupSchedule(context.config.operationMode, day, store.get(id))
    : createDailySchedule(context.config.operationMode, context.random);
  const publicationDue = (state: SessionState) => localScheduleEnabled
    ? isLocalPublicationDue(state, context.config.operationMode)
    : isPublicationDue(state, context.config.operationMode);
  const clearStaleLocalBreaks = async () => {
    if (!localScheduleEnabled) return;
    for (const st of store.list?.() ?? []) {
      if (st.localWarmupBreak) {
        await store.update(st.profileId, { localWarmupBreak: undefined });
      }
    }
  };
  await clearStaleLocalBreaks();
  const runContext = context as unknown as Record<string, unknown>;
  runContext._freshInstagramInventoryRuns = Object.create(null) as Record<string, { runId: string; inventoryRunId: string }>;
  const inventoryGenerationStartedAt = new Date().toISOString();
  const isIpad = context.config.deviceModel?.toLowerCase().includes('ipad') === true;
  const deviceLabel = isIpad ? 'iPad' : 'iPhone';
  context.setCurrentAction?.(`Разблокировка ${deviceLabel} и подготовка очереди`);
  await ensureDeviceUnlocked(context.driver, {
    passcode: context.config.devicePasscode,
    deviceLabel,
    wdaUrl: isIpad ? context.config.ipadWdaUrl : context.config.iphoneWdaUrl,
    log: (level, msg) => context.log(level, msg),
  });

  const inventoryDeviceId = context.config.operationMode === 'warmup-publish'
    ? resolvePreflightDeviceId(context) : `unresolved-${context.config.deviceModel}`;
  const deviceModel = context.config.deviceModel ?? 'iphone-7-plus';
  let startupQueueSnapshot: StartupPublicationQueueSnapshot | null = null;
  let startupQueuePreflightError: string | null = null;
  let initialActiveHandle: string | null = null;
  if (context.config.operationMode === 'warmup-publish') {
    if (localEdition) {
      context.setCurrentAction?.('Проверка доступа к MediaSeeder по USB');
      try {
        await verifyLocalMediaSeeder(context);
      } catch (error) {
        throwIfAborted(context.signal);
        const reason = `Публикация недоступна на ${context.config.localDeviceTarget}: ${error instanceof Error ? error.message : String(error)}`;
        context.onMediaPreflightProgress?.({
          deviceId: inventoryDeviceId, deviceModel, profileId: null, stage: 'blocked',
          photosCoverage: 'failed', photosProcessed: 0, photosTotal: null,
          instagramCoverage: 'not-started', instagramProcessed: 0, instagramTotal: null,
          duplicateVerdict: 'blocked', reason, updatedAt: new Date().toISOString(),
        });
        context.setCurrentAction?.(reason);
        throw new Error(reason);
      }
    }
    const startupPreflight = await runWarmupPublishStartupPreflight({
      catalogQueue: async () => {
        if (!context.videoVault) throw new Error('Persistent VideoVault is not configured.');
        return collectStartupPublicationQueue(context.videoVault, {
          directory: resolveMediaQueueDirectory(),
          runId: context.runId,
          deviceId: inventoryDeviceId,
        });
      },
      scanPhotos: localEdition
        ? async () => {
          context.log('info', '[Media Preflight] Локальный USB-режим: видео импортируются напрямую с ПК через MediaSeeder перед публикацией; стартовый скан Photos телефона пропущен.');
        }
        : () => runPhotosInventoryPreflight(context, inventoryDeviceId, deviceModel),
      detectActiveProfile: async () => {
        context.setCurrentAction?.('Определение активного профиля в Instagram');
        return detectActiveInstagramProfile(context);
      },
      scanPicker: localEdition
        ? async () => {
          context.log('info', '[Media Preflight] Локальный USB-режим: стартовый обход галереи пропущен; ролик будет выбран сразу после USB-импорта MediaSeeder (ordinal 0).');
        }
        : () => runPickerInventoryPreflight(context, inventoryDeviceId),
      onQueueError: reason => context.log('error', `[Media Preflight] Очередь видео не синхронизирована; публикация этого запуска заблокирована, прогрев продолжится: ${reason}`),
    });
    startupQueueSnapshot = startupPreflight.queue;
    startupQueuePreflightError = startupPreflight.queueError;
    initialActiveHandle = startupPreflight.initialActiveProfile;
    if (localScheduleEnabled && /unresolved Reel draft prompt/iu.test(context.pickerInventory?.reason ?? '')) {
      throw new Error('Instagram спрашивает, продолжить ли редактирование несохранённого черновика. Прогон остановлен на этом экране.');
    }
    const usableQueueSources = startupQueueSnapshot?.items.filter(item => item.sourceStatus === 'ready-for-identity-check').length ?? 0;
    const blockedQueueSources = startupQueueSnapshot?.items.length !== undefined
      ? startupQueueSnapshot.items.length - usableQueueSources : 0;
    context.onMediaPreflightProgress?.({
      deviceId: inventoryDeviceId,
      deviceModel,
      profileId: null,
      stage: startupQueuePreflightError ? 'blocked' : 'catalog',
      photosCoverage: context.photosInventory?.coverage ?? (context.photosInventoryError ? 'failed' : 'not-started'),
      photosProcessed: context.photosInventory?.observedCount ?? 0,
      photosTotal: context.photosInventory?.expectedCount ?? null,
      photosScope: context.photosInventory?.scope,
      availableAlbums: context.photosInventory?.availableAlbums,
      instagramCoverage: 'not-started',
      instagramProcessed: 0,
      instagramTotal: null,
      duplicateVerdict: startupQueuePreflightError ? 'blocked' : 'pending',
      reason: startupQueuePreflightError ?? `${startupQueueSnapshot?.items.length ?? 0} queue videos inventoried; ${usableQueueSources} have source evidence, ${blockedQueueSources} are blocked. Photos/picker/profile content links remain pending until their per-run audits.`,
      updatedAt: new Date().toISOString(),
    });
    if (startupQueueSnapshot) {
      context.log('info', `[Media Preflight] Queue snapshot ${startupQueueSnapshot.generationSha256.slice(0, 12)}: ${startupQueueSnapshot.items.length} queued videos; ${usableQueueSources} sources ready for identity checks, ${blockedQueueSources} blocked.`);
      for (const item of startupQueueSnapshot.items.filter(candidate => candidate.sourceStatus === 'blocked')) {
        context.log('warn', `[Media Preflight] ⛔ Queue candidate ${item.video.fileName}: ${item.reason}`);
      }
    }
  } else {
    context.setCurrentAction?.('Определение активного профиля в Instagram');
    initialActiveHandle = await detectActiveInstagramProfile(context);
  }
  if (initialActiveHandle) {
    context.log('info', `[Инициализация] Текущий активный аккаунт на ${deviceLabel}: @${initialActiveHandle}`);
  }

  // Step 0.5: iOS Hardware Eco-Saver (Drop brightness to 0% to prevent heat and save battery)
  if (context.config.enableIosDeviceEcoMode !== false) {
    await enableIosDeviceEcoMode(context.driver, {
      deviceModel: context.config.deviceModel,
      log: (level, msg) => context.log(level, msg),
    });
    if (localEdition) {
      await waitForInstagramForeground(context.driver).catch(async () => {
        await context.driver.executeScript('mobile: activateApp', [{ bundleId: context.config.bundleId || 'com.burbn.instagram' }]).catch(() => {});
      });
    }
  }
  let confirmedActiveHandle: string | null = initialActiveHandle
    ? initialActiveHandle.replace(/^@+/u, '').trim().toLowerCase()
    : null;

  const baseProfileIds = configuredProfileIds(context);
  let profileIds = context.config.profileMode === 'rotate-all' && baseProfileIds.length > 1
    ? context.sessionStateStore.getPrioritizedProfileIds(
        baseProfileIds,
        runDateKey,
        context.config.operationMode,
      )
    : baseProfileIds;

  // Reorder queue so that currently active physical profile is processed first!
  if (initialActiveHandle) {
    const cleanInitial = initialActiveHandle.toLowerCase();
    const foundIdx = profileIds.findIndex(p => p.replace(/^@+/u, '').toLowerCase() === cleanInitial);
    if (foundIdx > 0) {
      const activeItem = profileIds[foundIdx]!;
      profileIds = [activeItem, ...profileIds.slice(0, foundIdx), ...profileIds.slice(foundIdx + 1)];
      context.log('info', `[Очередь] Аккаунт @${cleanInitial} уже открыт на устройстве -> поставлен первым в очередь: [${profileIds.join(', ')}]`);
    } else if (foundIdx === 0) {
      context.log('info', `[Очередь] Аккаунт @${cleanInitial} уже открыт на устройстве и стоит первым в очереди.`);
    } else {
      context.log('warn', `[Очередь] Аккаунт @${cleanInitial} открыт на устройстве, но не найден среди настроенных [${profileIds.join(', ')}]. Начнём с первого по плану: @${profileIds[0]}.`);
    }
  }

  if (profileIds.length === 0) {
    throw new Error('[Daily QA] Очередь аккаунтов пуста. Добавьте хотя бы один аккаунт.');
  }

  if (context.config.operationMode === 'warmup-publish') {
    if (localEdition) {
      const usableQueueCount = startupQueueSnapshot?.items.filter(item => item.sourceStatus === 'ready-for-identity-check').length ?? 0;
      const queueOk = !startupQueuePreflightError && usableQueueCount > 0;
      const localReady = queueOk;
      const blockedReason = startupQueuePreflightError
        ?? (usableQueueCount === 0 ? 'Папка video-queue на ПК пуста или ролики не готовы к импорту.' : null);
      context.onMediaPreflightProgress?.({
        deviceId: inventoryDeviceId,
        deviceModel,
        profileId: null,
        stage: localReady ? 'ready' : 'blocked',
        photosCoverage: localReady ? 'complete' : 'not-started',
        photosProcessed: usableQueueCount,
        photosTotal: startupQueueSnapshot?.items.length ?? 0,
        photosScope: context.photosInventory?.scope,
        availableAlbums: context.photosInventory?.availableAlbums,
        instagramCoverage: 'complete',
        instagramProcessed: 0,
        instagramTotal: null,
        duplicateVerdict: localReady ? 'clear' : 'blocked',
        reason: localReady
          ? `Очередь на ПК готова (${usableQueueCount} видео); ролик будет автоматически импортирован на iPhone по USB через MediaSeeder перед публикацией.`
          : blockedReason,
        updatedAt: new Date().toISOString(),
      });
    } else if (context.videoVault) {
      for (const profileId of profileIds) {
        await context.videoVault.setAccountInventoryCoverage({
          profileId,
          coverage: 'partial',
          inventoryRunId: `${context.runId}:instagram-preflight-pending:${profileId}`,
          observedItems: 0,
          startedAt: inventoryGenerationStartedAt,
          details: { reason: 'This run has not yet completed a full Instagram profile content inventory.' },
        });
        context.onMediaPreflightProgress?.({
          deviceId: inventoryDeviceId,
          deviceModel,
          profileId: profileId.replace(/^@+/u, '').toLowerCase(),
          stage: 'instagram-history',
          photosCoverage: context.photosInventory?.coverage ?? 'failed',
          photosProcessed: context.photosInventory?.observedCount ?? 0,
          photosTotal: context.photosInventory?.expectedCount ?? null,
          photosScope: context.photosInventory?.scope,
          availableAlbums: context.photosInventory?.availableAlbums,
          instagramCoverage: 'partial',
          instagramProcessed: 0,
          instagramTotal: null,
          duplicateVerdict: 'unknown',
          reason: 'Полный content-level обход истории Instagram для этого аккаунта ещё не завершён; публикация закрыта.',
          updatedAt: new Date().toISOString(),
        });
      }
      context.log('warn', `[Instagram Preflight] ${profileIds.length} профилей помечены partial до полного content-level обхода этой попытки.`);
    } else {
      context.log('error', '[Instagram Preflight] VideoVault недоступен; публикация в этом режиме должна быть заблокирована.');
    }
  }

  context.log(
    'info',
    `[Очередь] Аккаунтов в очереди: ${profileIds.length}. Порядок: [${profileIds.map(p => '@' + p.replace(/^@+/u, '')).join(', ')}]`,
  );

  if (context.config.profileMode === 'rotate-all' && profileIds.length > 1) {
    context.log(
      'info',
      `Smart Warmup Prioritization: dynamically selected queue order (least warmed-up first) -> [${profileIds.join(', ')}]`,
    );
  }
  let steps = 0;
  let successfulAccountsCount = 0;
  const successfulProfileIds = new Set<string>();
  const failedProfileIdsInThisRun = new Set<string>();
  const switchUiFailedProfileIds = new Set<string>();
  let abortedDueToSwitchErrors = false;
  const auditedInstagramProfiles = new Set<string>();
  const startupInstagramAuditFailures = new Map<string, { reason: string; identityConfirmed: boolean }>();
  const startupQueueAuditFailures = new Map<string, string>();
  const multiVisitEnabled =
    context.config.swapSchedule?.enabled !== false &&
    !(context.config.validationSessionSeconds > 0);
  const visitScheduler = new VisitScheduler({
    config: context.config.swapSchedule,
    operationMode: context.config.operationMode,
    dateKey: runDateKey,
  });
  const maxTurns =
    multiVisitEnabled && context.config.profileMode === 'rotate-all' && profileIds.length > 1
      ? profileIds.length * 4
      : profileIds.length;

  const auditInstagramProfile = async (profileKey: string, profileId: string): Promise<void> => {
    if (!context.videoVault) {
      throw new Error('[Instagram Preflight] VideoVault недоступен; публикация в этом режиме должна быть заблокирована.');
    }
    const cleanKey = profileKey.replace(/^@+/u, '').trim().toLowerCase();
    const auditProfile = profileId.replace(/^@+/u, '').trim().toLowerCase();
    if (!auditProfile) {
      throw new Error(`[Instagram Preflight] Не удалось достоверно определить активный профиль для ${profileKey}.`);
    }
    context.setCurrentAction?.(`Проверка истории Instagram @${auditProfile}`);
    try {
      const signal = AbortSignal.any([context.signal, AbortSignal.timeout(
        process.env.LOCAL_IPHONE_EDITION === '1' ? 5_400_000 : 1_200_000)]);
      const runAuditInventory = () => withProjectIpadFrameProvider(context.driver, signal, frameProvider => {
        const adapter = createInstagramWdaInventoryAdapter(context.driver, undefined, frameProvider);
        const monitored = process.env.LOCAL_IPHONE_EDITION === '1' ? {
          ...adapter,
          readPage: async (...args: Parameters<typeof adapter.readPage>) => {
            const page = await adapter.readPage(...args);
            context.log('info', `[Instagram Preflight] Проверена страница ${args[0]}: ${page.items.length} элементов.`);
            return page;
          },
        } : adapter;
        return collectAndSaveInstagramProfileInventory(context.videoVault!, monitored,
          { profileId: auditProfile, deviceId: inventoryDeviceId, signal });
      });
      let result = await runAuditInventory();
      let recoveredFromLock = false;
      for (let recoveryAttempt = 0; recoveryAttempt < 3
        && result.coverage !== 'complete'
        && (recoveredFromLock || /foreground changed to|requires Instagram foreground|Could not confirm foreground application/iu.test(result.reason));
        recoveryAttempt += 1) {
        throwIfAborted(context.signal);
        const unlockDeviceIfLocked = async (): Promise<boolean> => {
          const locked = await context.driver.executeScript('mobile: isLocked', []).catch(() => false);
          if (locked !== true) return false;
          context.log('warn', `[Instagram Preflight] Device locked (CoverSheet) during recovery; unlocking...`);
          await context.driver.executeScript('mobile: unlock', []);
          await context.driver.waitUntil(async () => (await context.driver.executeScript('mobile: isLocked', []).catch(() => false)) === false,
            { timeout: 3_000, timeoutMsg: 'Device remained locked during preflight recovery.' }).catch(() => {});
          return true;
        };
        if (await unlockDeviceIfLocked()) recoveredFromLock = true;
        const active = await activeAppInfo(context.driver);
        if (active.bundleId !== 'com.burbn.instagram' || recoveredFromLock) {
          recoveredFromLock = false;
          if (active.bundleId !== 'com.burbn.instagram') {
            context.log('warn', `[Instagram Preflight] Instagram покинул передний план (${active.bundleId ?? 'unknown'}) до Share; возврат и повторная сверка @${auditProfile}...`);
          }
          await context.driver.executeScript('mobile: activateApp', [{ bundleId: 'com.burbn.instagram' }]);
          await context.driver.waitUntil(async () => (await activeAppInfo(context.driver)).bundleId === 'com.burbn.instagram',
            { timeout: 8_000, timeoutMsg: 'Instagram did not return to foreground during preflight recovery.' });
          const restoredXml = process.env.LOCAL_IPHONE_EDITION === '1' ? await context.driver.getPageSource() : '';
          const scrolledProfile = isScrolledOwnProfileSurface(restoredXml, 'profile-video-grid')
            || isScrolledOwnProfileSurface(restoredXml, 'profile-reels-tab');
          const restoredHandle = scrolledProfile
            ? (await createInstagramWdaInventoryAdapter(context.driver).readProfile(signal)).handle
            : await detectActiveInstagramProfile(context, auditProfile);
          const recoveredHandle = restoredHandle?.replace(/^@+/u, '').trim().toLowerCase() ?? '';
          if (recoveredHandle !== auditProfile) {
            if (!recoveredHandle && await unlockDeviceIfLocked()) {
              recoveredFromLock = true;
              continue;
            }
            throw new Error(`[Instagram Preflight] Account changed during foreground recovery: expected @${auditProfile}, observed @${recoveredHandle || 'unknown'}.`);
          }
          result = await runAuditInventory();
        } else {
          break;
        }
      }
      requireCompleteInstagramProfileInventory(result);
      throwIfAborted(context.signal);
      // A process may have stopped after issuing Share. Reconcile that durable
      // attempt against this fresh, complete account crawl before allowing the
      // queue resolver to consider another candidate. A failed/ambiguous match
      // deliberately leaves the attempt unresolved and therefore blocks Share.
      const reconciliation = await reconcileUnresolvedPublicationAttempt({
        vault: context.videoVault,
        profileId: auditProfile,
        observations: result.observations,
        checkCancelled: () => throwIfAborted(context.signal),
      });
      if (reconciliation.attempted && reconciliation.attemptId) {
        context.log(reconciliation.confirmed ? 'info' : 'warn',
          reconciliation.confirmed
            ? `[Publication Reconciliation] @${auditProfile}: attempt ${reconciliation.attemptId} подтверждена по свежему содержимому Instagram.`
            : `[Publication Reconciliation] @${auditProfile}: attempt ${reconciliation.attemptId} не подтверждена свежим обходом; повторная отправка Share останется заблокированной.`);
      }
      const freshRuns = runContext._freshInstagramInventoryRuns as Record<string, { runId: string; inventoryRunId: string }>;
      freshRuns[cleanKey] = { runId: context.runId, inventoryRunId: result.inventoryRunId };
      freshRuns[auditProfile] = { runId: context.runId, inventoryRunId: result.inventoryRunId };
      context.onMediaPreflightProgress?.({
        deviceId: inventoryDeviceId,
        deviceModel,
        profileId: result.profileId,
        stage: 'instagram-history',
        photosCoverage: context.photosInventory?.coverage ?? 'failed',
        photosProcessed: context.photosInventory?.observedCount ?? 0,
        photosTotal: context.photosInventory?.expectedCount ?? null,
        photosScope: context.photosInventory?.scope,
        availableAlbums: context.photosInventory?.availableAlbums,
        instagramCoverage: result.coverage,
        instagramProcessed: result.observations.length,
        instagramTotal: result.expectedVideoCount,
        duplicateVerdict: 'unknown',
        reason: result.draftEntryVisible === true
          ? `${result.reason} Draft entry visible; draft content was not inspected.`
          : result.reason,
        updatedAt: new Date().toISOString(),
      });
      const draftStatus = result.draftEntryVisible === true
        ? 'draft entry visible; content not inspected'
        : result.draftEntryVisible === false ? 'no visible draft entry' : 'draft state unavailable';
      context.log('info', `[Instagram Preflight] @${result.profileId}: ${result.reason}; ${draftStatus}.`);
      auditedInstagramProfiles.add(cleanKey);
      auditedInstagramProfiles.add(auditProfile);
    } catch (error) {
      throwIfAborted(context.signal);
      const reason = error instanceof Error ? error.message : String(error);
      context.onMediaPreflightProgress?.({
        deviceId: inventoryDeviceId,
        deviceModel,
        profileId: auditProfile,
        stage: 'instagram-history',
        photosCoverage: context.photosInventory?.coverage ?? 'failed',
        photosProcessed: context.photosInventory?.observedCount ?? 0,
        photosTotal: context.photosInventory?.expectedCount ?? null,
        photosScope: context.photosInventory?.scope,
        availableAlbums: context.photosInventory?.availableAlbums,
        instagramCoverage: 'failed',
        instagramProcessed: 0,
        instagramTotal: null,
        duplicateVerdict: 'unknown',
        reason,
        updatedAt: new Date().toISOString(),
      });
      context.log('error', `[Instagram Preflight] @${auditProfile}: content-level инвентаризация не завершилась; публикация этого профиля заблокирована, прогрев продолжится: ${reason}`);
      throw new Error(`[Instagram Preflight] @${auditProfile}: content-level инвентаризация не завершилась: ${reason}`);
    }
  };

  // Media publication calls this again after resolving and verifying the
  // exact source/Photos asset, immediately before opening the Instagram
  // picker. The new inventory generation then governs both the candidate
  // duplicate check and the final pre-Share gate.
  context.refreshInstagramProfileInventory = async requestedProfileId => {
    const normalized = requestedProfileId.replace(/^@+/u, '').trim().toLowerCase();
    if (!normalized) throw new Error('[Instagram Preflight] A target profile is required for the final inventory refresh.');
    await auditInstagramProfile(normalized, normalized);
    const freshRuns = runContext._freshInstagramInventoryRuns as Record<string, { runId: string; inventoryRunId: string }>;
    const stamp = freshRuns[normalized];
    if (!stamp || stamp.runId !== context.runId || !stamp.inventoryRunId.trim()) {
      throw new Error(`[Instagram Preflight] The final inventory refresh for @${normalized} did not persist a current-run generation.`);
    }
    return { profileId: normalized, inventoryRunId: stamp.inventoryRunId };
  };

  // Inventory every target account before the first account can warm up. The
  // main loop reuses these completed audits instead of scanning each profile
  // a second time. This only switches Instagram accounts; VPN rotation remains
  // in its existing per-visit position below.
  if (context.config.operationMode === 'warmup-publish' && !localEdition) {
    confirmedActiveHandle = null;
    const startupAudits = await auditSelectedProfilesBeforeWarmup(profileIds, {
      resolveActiveProfile: async () => initialActiveHandle ?? await detectActiveInstagramProfile(context),
      isQuarantined: profileId => isAccountQuarantined(context.sessionStateStore?.get(profileId)).inQuarantine,
      switchToProfile: async profileId => { if (!await ensureActiveProfile(context, profileId, { skipSafeLanding: true })) throw new Error(`Cannot select @${profileId}.`); },
      readActiveProfile: async profileId => detectActiveInstagramProfile(context, profileId),
      auditProfile: auditInstagramProfile,
      checkCancelled: () => throwIfAborted(context.signal),
      onQuarantined: profileId => context.log(
        'warn',
        `[Instagram Preflight] @${profileId} исключён из очереди из-за карантина; аудит и прогрев аккаунта пропущены.`,
      ),
      onAuditFailure: (profileKey, profileId, reason, identityConfirmed) => {
        // An incomplete inventory blocks Share for this profile. A broken
        // transport instead needs a new session before inventory can be trusted.
        if (localEdition && /\[WDA USB\]|ECONNRESET|ECONNREFUSED|socket hang up|Could not proxy command|device disconnected|UND_ERR_CLOSED/iu.test(reason)) {
          throw new Error(`[WDA USB] Сбой связи при проверке @${profileId}: ${reason}`);
        }
        const failure = { reason, identityConfirmed };
        startupInstagramAuditFailures.set(profileId, failure);
        startupInstagramAuditFailures.set(profileKey, failure);
        context.log('error', `[Instagram Preflight] @${profileId} заблокирован для публикации до успешной сверки (${identityConfirmed ? 'профиль подтверждён' : 'личность профиля не подтверждена'}): ${reason}`);
      },
    });
    for (const auditedProfile of startupAudits.auditedProfileIds) auditedInstagramProfiles.add(auditedProfile);
    // In dual-device mode neither device may begin feed warmup until every
    // publication-capable peer has completed its own Photos, picker and
    // account-bound Instagram history inventory.
    const freshRuns = runContext._freshInstagramInventoryRuns as Record<string, { runId: string; inventoryRunId: string }>;
    const auditedProfiles = [...new Set([...startupAudits.auditedProfileIds])]
      .filter(profileId => profileId !== 'active-profile');
    await auditStartupQueueBeforeWarmup({
      profileIds: auditedProfiles,
      auditProfile: async profileId => {
        if (startupQueuePreflightError || !startupQueueSnapshot) return;
        const stamp = freshRuns[profileId];
        if (!stamp || stamp.runId !== context.runId) {
          startupQueueAuditFailures.set(profileId, 'Current-run Instagram inventory generation is unavailable.');
          return;
        }
        try {
          const outcomes = await auditStartupPublicationQueueForProfile({
            vault: context.videoVault!,
            snapshot: startupQueueSnapshot,
            profileId,
            instagramInventoryRunId: stamp.inventoryRunId,
            photosInventory: context.photosInventory,
            pickerInventory: context.pickerInventory,
            pickerInventoryRunId: context.pickerInventoryEvidence?.inventoryRunId,
            pickerGenerationSha256: context.pickerInventoryEvidence?.generationSha256,
            pickerProfileId: context.config.activeProfileId,
          });
          const counts = outcomes.reduce<Record<string, number>>((result, outcome) => {
            result[outcome.verdict] = (result[outcome.verdict] ?? 0) + 1;
            return result;
          }, {});
          context.log('info', `[Media Preflight] Queue ↔ Photos ↔ Instagram @${profileId}: ${JSON.stringify(counts)}; `
            + `Photos run=${context.photosInventory?.inventoryRunId ?? 'unavailable'}, `
            + `picker run=${context.pickerInventoryEvidence?.inventoryRunId ?? 'unavailable'} `
            + `(${context.pickerInventory?.coverage ?? 'unavailable'}; content links pending until preview selection).`);
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          startupQueueAuditFailures.set(profileId, reason);
          context.log('error', `[Media Preflight] Queue candidate audit for @${profileId} failed; Share blocked, warmup continues: ${reason}`);
        }
      },
      enterWarmupBarrier: context.preWarmupBarrier,
    });
  }

  let nextBatteryCheckAt = Date.now() + 5 * 60_000;
  let previousBatteryLevel: number | null = null;
  const firstTurn = localScheduleEnabled ? context.dailyQaVisitTurn ?? 0 : 0;
  for (let index = firstTurn; index < maxTurns; index += 1) {
    let profileId = profileIds[index % profileIds.length]!;
    let plannedVisitMinutes: number | null = null;
    let plannedHardCeilingSeconds: number | null = null;

    if (multiVisitEnabled && context.config.profileMode === 'rotate-all' && profileIds.length > 1) {
      const statesMap: Record<string, SessionState> = {};
      for (const pid of profileIds) {
        const cid = pid.replace(/^@+/u, '').trim().toLowerCase();
        statesMap[cid] = await context.sessionStateStore.ensure(
          cid,
          runDateKey,
          scheduleFor(cid, runDateKey),
        );
      }

      const plan = visitScheduler.selectNextVisit(
        profileIds,
        id => statesMap[id.replace(/^@+/u, '').trim().toLowerCase()],
        Date.now(),
        initialActiveHandle,
      );

      if (!plan) {
        context.log(
          'info',
          `[VisitScheduler] 🏁 Все аккаунты выполнили дневную норму прогрева и публикаций! Завершаем цикл.`,
        );
        break;
      }

      profileId = plan.profileId;
      plannedVisitMinutes = plan.plannedMinutes;
      plannedHardCeilingSeconds = plan.visitHardCeilingSeconds;
      context.log(
        'info',
        `[VisitScheduler] Ход #${index + 1}/${maxTurns}: выбран @${profileId} (${plan.reason}, p=${plan.selectionProbability})`,
      );
    }

    const cleanId = profileId.replace(/^@+/u, '').trim().toLowerCase();
    await clearStaleLocalBreaks();
    if (localScheduleEnabled) context.dailyQaVisitTurn = index + 1;
    if (index > 0) {
      context.log('info', `[Ротация] Переход к следующему визиту (${index + 1}/${maxTurns}): @${cleanId}`);
    }

    // Immediately sync active profile in store & UI telemetry
    context.sessionStateStore.setActiveProfileId(cleanId);
    const currentProfileState = context.sessionStateStore.get(cleanId);
    if (currentProfileState) {
      context.onSessionState?.(currentProfileState);
    }

    // Anti-Shadowban Quarantine pre-check: rest restricted accounts
    const quarantine = isAccountQuarantined(currentProfileState);
    if (quarantine.inQuarantine) {
      context.log(
        'warn',
        `[Anti-Shadowban Shield] ⛔ Аккаунт @${cleanId} находится в карантине (осталось ~${quarantine.remainingHours ?? 24}ч): ${quarantine.reason}. Пропускаем прогон для защиты аккаунта от пермабана.`,
      );
      continue;
    }

    overnightFlightRecorder.setActiveProfileId(cleanId);
    overnightFlightRecorder.recordAccountStart({
      profileId: cleanId,
      deviceId: context.config.deviceModel,
      runId: context.runId,
      order: index + 1,
      totalAccounts: profileIds.length,
      visit: multiVisitEnabled,
      targetSeconds: currentProfileState?.warmupTargetSeconds ?? 1800,
      publishDue: !currentProfileState?.publishDoneToday && context.config.operationMode === 'warmup-publish',
    });

    // Step Checkpoint preflight check
    const existingCheckpoint = context.checkpointStore?.get(cleanId);
    if (existingCheckpoint) {
      context.log(
        'info',
        `[Чекпоинт] Найден сохранённый чекпоинт сессии @${cleanId} (шаг: "${existingCheckpoint.step}", начат: ${existingCheckpoint.stepStartedAt})`,
      );
    }

    let publicationDeferredLogged = false;
    let localPublicationAttempted = false;
    throwIfAborted(context.signal);
    // PRE-FLIGHT (2026-09-07): each account phase must start with a healthy
    // WDA transport. A dead relay/agent here previously produced long hangs
    // during the VPN rotation and account switch.
    const wdaReadyForProfile = await ensureWdaHealthyBeforePhase(context, `подготовка @${cleanId}`);
    if (!wdaReadyForProfile) {
      context.log(
        'error',
        `[Daily QA] WDA не отвечает на iPhone перед фазой @${cleanId}. Проверьте WebDriverAgent на телефоне (не истёк ли 7-дневный профиль) и USB-кабель.`,
      );
      await persist(context, profileId, { sessionInterrupted: true });
      throw new Error(
        `WDA на iPhone не отвечает. Проверьте WebDriverAgent на телефоне (возможно, истёк 7-дневный профиль) и подключение USB.`,
      );
    }
    const phaseUnlocked = await ensureDeviceUnlocked(context.driver, {
      passcode: context.config.devicePasscode,
      deviceLabel,
      wdaUrl: isIpad ? context.config.ipadWdaUrl : context.config.iphoneWdaUrl,
      log: (level, msg) => context.log(level, msg),
    });
    const accountSlotStartedAtMs = Date.now();
    if (!phaseUnlocked) {
      throw new Error(`Не удалось разблокировать ${deviceLabel} перед фазой @${cleanId}.`);
    }
    if (context.config.validationSessionSeconds > 0 && context.validationEventState) {
      context.validationEventState.searchDone = false;
      context.validationEventState.commentsDone = false;
    }
    const alreadyConfirmedOnTarget = cleanId !== 'active-profile' && confirmedActiveHandle === cleanId;
    if (alreadyConfirmedOnTarget) {
      context.setCurrentAction?.(`[${index + 1}/${maxTurns}] Аккаунт @${cleanId} уже открыт · запуск прогрева`);
      context.log(
        'info',
        `[Daily QA] (${index + 1}/${maxTurns}) Аккаунт @${cleanId} уже активен на устройстве — пропускаем лишнее переключение и переходим сразу к прогреву.`,
      );
      await waitForInstagramForeground(context.driver).catch(async () => {
        await context.driver.executeScript('mobile: activateApp', [{ bundleId: context.config.bundleId || 'com.burbn.instagram' }]).catch(() => {});
      });
      steps += 1;
    } else {
      context.setStage?.('switching-profile');
      context.setActionPipeline?.(
        `[${index + 1}/${maxTurns}] Переключение на @${cleanId} в Instagram`,
        'Запуск прогрева ленты',
        [`Переключение на @${cleanId}`, 'Прогрев ленты Reels', 'Публикация ролика'],
      );

      context.setCurrentAction?.(`[${index + 1}/${maxTurns}] Переключение в Instagram на аккаунт @${cleanId}`);
      context.log('info', `[Daily QA] (${index + 1}/${maxTurns}) Переключение аккаунта в Instagram на @${cleanId} с проверкой профиля...`);

      if (cleanId !== 'active-profile') {
        let activeSwitchError: unknown = null;
        try {
          steps += await ensureActiveProfile(context, cleanId);
          confirmedActiveHandle = cleanId;
          switchUiFailedProfileIds.delete(cleanId);
        } catch (switchError) {
          throwIfAborted(context.signal);
          if (isRecoverableAutomationError(switchError)) {
            throw switchError;
          }
          const initialSwitchErrMsg = switchError instanceof Error ? switchError.message : String(switchError);
          if (isNonQuarantineSwitchUiError(initialSwitchErrMsg)) {
            context.log(
              'warn',
              `[Daily QA] Сбой переключения на @${cleanId} (${initialSwitchErrMsg}) — разблокируем экран, перезапускаем Instagram и повторяем попытку...`,
            );
            const retryUnlocked = await ensureDeviceUnlocked(context.driver, {
              passcode: context.config.devicePasscode,
              deviceLabel,
              wdaUrl: isIpad ? context.config.ipadWdaUrl : context.config.iphoneWdaUrl,
              log: (level, msg) => context.log(level, msg),
            }).catch(() => false);
            if (!retryUnlocked) {
              activeSwitchError = new Error(`Не удалось разблокировать ${deviceLabel} перед повтором @${cleanId}`);
            } else {
              await restartInstagramApp(context, `повтор переключения на @${cleanId}`);
              try {
                steps += await ensureActiveProfile(context, cleanId);
                confirmedActiveHandle = cleanId;
                switchUiFailedProfileIds.delete(cleanId);
              } catch (retryError) {
                throwIfAborted(context.signal);
                if (isRecoverableAutomationError(retryError)) {
                  throw retryError;
                }
                activeSwitchError = retryError;
              }
            }
          } else {
            activeSwitchError = switchError;
          }
        }

        if (activeSwitchError) {
          confirmedActiveHandle = null;
          const switchErrMsg = activeSwitchError instanceof Error ? activeSwitchError.message : String(activeSwitchError);
          // PER-ACCOUNT ISOLATION: an account missing from the switcher sheet or hitting a checkpoint
          // must not kill the whole turn — record failure in scheduler, skip and continue.
          context.log(
            'error',
            `[Daily QA] Не удалось переключиться на @${cleanId} (${switchErrMsg}) — аккаунт изолирован, очередь продолжается.`,
          );
          visitScheduler.recordVisitFailed(cleanId, switchErrMsg);
          failedProfileIdsInThisRun.add(cleanId);
          if (isNonQuarantineSwitchUiError(switchErrMsg)) {
            switchUiFailedProfileIds.add(cleanId);
          }
          await persist(context, profileId, { sessionInterrupted: true });

          if (multiVisitEnabled && context.config.profileMode === 'rotate-all' && profileIds.length > 1) {
            const anyRemaining = profileIds.some(pid => {
              const cid = pid.replace(/^@+/u, '').trim().toLowerCase();
              if (failedProfileIdsInThisRun.has(cid) || visitScheduler.isProfileExcluded(cid)) return false;
              const st = context.sessionStateStore?.get(cid);
              return !visitScheduler.isAccountCompleteForDay(st, Date.now());
            });
            if (!anyRemaining) {
              const incompleteProfileIds = profileIds
                .map(pid => pid.replace(/^@+/u, '').trim().toLowerCase())
                .filter(cid => {
                  const st = context.sessionStateStore?.get(cid);
                  return !st || !visitScheduler.isAccountCompleteForDay(st, Date.now());
                });
              if (shouldAbortDueToSwitchUiErrors({ switchUiFailedProfileIds, incompleteProfileIds })) {
                abortedDueToSwitchErrors = true;
              }
              context.log(
                'warn',
                `[Daily QA] ⚠️ Все доступные аккаунты очереди обработаны, завершены либо заблокированы. Завершаем цикл досрочно.`,
              );
              break;
            }
          }
          continue;
        }
      }
    }
    context.log('info', `[Daily QA] (${index + 1}/${maxTurns}) Аккаунт @${cleanId} активен и готов к прогреву / публикации.`);

    const unresolvedStartupIdentity = context.config.operationMode === 'warmup-publish'
      ? startupInstagramAuditFailures.get(cleanId)
      : undefined;
    if (unresolvedStartupIdentity?.identityConfirmed === false && cleanId !== 'active-profile') {
      const activeAfterQueueSwitch = (await detectActiveInstagramProfile(context, cleanId))?.replace(/^@+/u, '').trim().toLowerCase();
      if (activeAfterQueueSwitch === cleanId) {
        try {
          await auditInstagramProfile(cleanId, cleanId);
          startupInstagramAuditFailures.delete(cleanId);
          auditedInstagramProfiles.add(cleanId);
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          startupInstagramAuditFailures.set(cleanId, { reason, identityConfirmed: true });
        }
      }
    }

    if (context.config.operationMode === 'warmup-publish'
      && startupInstagramAuditFailures.get(cleanId)?.identityConfirmed === false) {
      context.log('error', `[Instagram Preflight] @${cleanId}: identity не подтверждена после переключения; UI-действия на этом профиле пропущены, очередь продолжит работу с другими профилями.`);
      context.setCurrentAction?.(`[Прогрев + Публикация] @${cleanId} не подтверждён · профиль пропущен`);
      failedProfileIdsInThisRun.add(cleanId);
      visitScheduler.recordVisitFailed(cleanId, 'selected Instagram profile was not confirmed');
      continue;
    }

    if (!localEdition && context.config.operationMode === 'warmup-publish' && !auditedInstagramProfiles.has(cleanId)
      && !startupInstagramAuditFailures.has(cleanId)) {
      const auditProfile = cleanId === 'active-profile' ? await detectActiveInstagramProfile(context) : cleanId;
      if (auditProfile) {
        await auditInstagramProfile(cleanId, auditProfile);
      } else {
        throw new Error('[Instagram Preflight] Не удалось достоверно определить активный профиль; обработка аккаунта прекращена.');
      }
    }

    // Stealth Shield: Organic Trust & Anti-Velocity Delay
    context.log('info', `[Stealth Shield] Органическая пауза доверия (3.5с) для аккаунта @${cleanId} перед началом прогрева...`);
    await delay(3_500, context.signal);

    const preEnsureState = context.sessionStateStore.get(cleanId);
    const dateKey = runDateKey;
    const wasStaleBeforeEnsure =
      preEnsureState && preEnsureState.date === dateKey
        ? isWarmupStale(preEnsureState)
        : false;

    let state = await context.sessionStateStore.ensure(
      cleanId,
      dateKey,
      scheduleFor(cleanId, dateKey),
    );
    if (localScheduleEnabled && state.localWarmupPlan) {
      const targetMin = Math.floor(state.warmupTargetSeconds / 60);
      const targetRemSec = state.warmupTargetSeconds % 60;
      const reasonText = state.localWarmupPlan.reason ? ` · ${state.localWarmupPlan.reason}` : '';
      context.log(
        'info',
        `[Адаптивный тайминг] @${cleanId}: цель прогрева ${targetMin}м ${String(targetRemSec).padStart(2, '0')}с${reasonText}`,
      );
    }
    // STALE WARMUP RESET (operator directive 2026-09-08): warmup progress
    // older than 10h by the PC clock (or from a previous date key) is
    // INVALID — the account must warm up again before publishing. This
    // kills the «100% прогрев ещё со вчера» plaque for good.
    if (wasStaleBeforeEnsure || isWarmupStale(state)) {
      context.log(
        'warn',
        `[Прогрев] Прогресс прогрева @${cleanId} просрочен (>10ч по времени ПК, дата ${state.date ?? '—'}) -> сброс ${state.warmupSecondsAccumulated}s. Требуется свежий прогрев.`,
      );
      state = await persist(context, profileId, {
        warmupSecondsAccumulated: 0,
        publishDoneToday: localScheduleEnabled && state.publishDoneToday,
        sessionInterrupted: true,
      });
    }
    if (context.config.validationSessionSeconds > 0) {
      const valSec = context.config.validationSessionSeconds;
      const plannedMin = Math.max(1, Math.round(valSec / 120));
      state = await persist(context, profileId, {
        warmupSecondsAccumulated: 0,
        warmupTargetSeconds: valSec,
        publishDoneToday: false,
        plannedPublishMinute: context.config.operationMode === 'warmup-publish' ? plannedMin : null,
        sessionInterrupted: true,
      });
      context.log('info', `UI validation session armed for ${valSec}s (planned publish at ~${plannedMin}m)`);
    }
    const kpd = calculateAccountKpd(state, {
      operationMode: context.config.operationMode,
      isMidSession: true,
    });
    state = await persist(context, profileId, {
      sessionInterrupted: isWarmupIncomplete(state),
    });
    const adaptivePlan = getAdaptiveWarmupPlan(kpd, state.warmupTargetSeconds, state.reachMetrics);
    context.adaptiveWarmupPlan = adaptivePlan;
    context.log(
      kpd.tier === 'degraded' ? 'warn' : 'info',
      `[КПД и Прогрев] @${cleanId}: КПД ${kpd.score}% (${kpd.tier.toUpperCase()}) | ${adaptivePlan.guidanceMessage}`,
    );

    if (context.config.operationMode === 'warmup-publish') {
      if (localScheduleEnabled && context.videoVault) {
        const reconciled = await reconcileLocalPublicationAttempt(context, cleanId);
        if (reconciled.attempted) {
          if (reconciled.confirmed) {
            const publishedDateKey = reconciled.publishedAt
              ? localDateKey(new Date(reconciled.publishedAt))
              : null;
            if (publishedDateKey === dateKey) {
              state = await persist(context, profileId, { publishDoneToday: true });
            } else {
              state = context.sessionStateStore.get(cleanId) ?? state;
            }
            context.log(
              'info',
              `[Publication Reconciliation] @${cleanId}: отложенная публикация ${reconciled.attemptId} подтверждена (${reconciled.postId}); повторный Share не требуется.`,
            );
          } else {
            context.log(
              'warn',
              `[Publication Reconciliation] @${cleanId}: попытка ${reconciled.attemptId ?? 'unknown'} остаётся неразрешённой (${reconciled.reason ?? 'unknown'}); бронь сохранена, повтор Share заблокирован.`,
            );
          }
        }
      }
      const cooldownStatus = getAccountCooldownManager().checkCooldown(cleanId);
      const cooldownRemainingMs = cooldownStatus.onCooldown
        ? cooldownStatus.remainingMs
        : getPublishCooldownRemainingMs(state);
      if (cooldownRemainingMs > 0 && !isPublishOnCooldownForMode(state, context.config.operationMode) && !cooldownStatus.onCooldown) {
        // Cooldown expired — nothing to report.
      } else if (cooldownRemainingMs > 0 || cooldownStatus.onCooldown) {
        const remainingHours = (cooldownRemainingMs / (3600 * 1000)).toFixed(1);
        const remainingMin = Math.ceil(cooldownRemainingMs / 60000);
        context.log(
          'warn',
          `[КД Публикации] Для @${cleanId} активен 14-часовой кулдаун (осталось ~${remainingHours}ч / ${remainingMin} мин). Публикация в этом прогоне будет пропущена.`,
        );
      } else if (state.publishDoneToday) {
        context.log('info', `[Публикация] Для @${cleanId} ролик уже опубликован сегодня (1/1).`);
      } else {
        const planMin = state.plannedPublishMinute ?? Math.max(1, Math.round(state.warmupTargetSeconds / 120));
        const plannedPcTime = calculatePlannedPcTime(Date.now(), planMin);
        context.log('info', `[Публикация] Для @${cleanId} запланирована публикация на ~${planMin}-й минуте прогрева (по часам ПК: ~${plannedPcTime.targetTimeString}).`);
      }
    }

    if (state.warmupSecondsAccumulated >= state.warmupTargetSeconds) {
      context.log('info', `Daily QA ${profileId}: target already completed; preserving 100% progress`);
    }

    context.log(
      'info',
      `Daily QA ${profileId}: resume ${state.warmupSecondsAccumulated}/${state.warmupTargetSeconds} sec`,
    );

    let publicationRetryAllowed = true;
    let pickerFailedBeforeShare = false;
    const performPublication = async (): Promise<boolean> => {
      publicationRetryAllowed = true;
      pickerFailedBeforeShare = false;
      if (startupQueuePreflightError) {
        publicationRetryAllowed = false;
        context.log('error', `[Публикация] Share заблокирован: стартовый аудит очереди не завершился (${startupQueuePreflightError}).`);
        return false;
      }
      const queueAuditError = startupQueueAuditFailures.get(cleanId);
      if (queueAuditError) {
        publicationRetryAllowed = false;
        context.log('error', `[Публикация] Share заблокирован: стартовая сверка очереди для @${cleanId} не завершилась (${queueAuditError}).`);
        return false;
      }
      const startupAuditFailure = startupInstagramAuditFailures.get(cleanId);
      if (startupAuditFailure) {
        publicationRetryAllowed = false;
        context.setCurrentAction?.(`[Прогрев + Публикация] Публикация заблокирована для @${cleanId} · сверка не пройдена`);
        context.log('error', `[Публикация] @${cleanId}: Share заблокирован до полного аудита Instagram: ${startupAuditFailure.reason}`);
        return false;
      }
      let mediaPath = context.config.mediaPath;
      if (localScheduleEnabled && startupQueueSnapshot) {
        const activeQueueDir = path.resolve(resolveMediaQueueDirectory());
        const fsPromises = await import('node:fs/promises');
        const dirScoped = startupQueueSnapshot.items.filter(({ video, sourceStatus }) => {
          if (sourceStatus !== 'ready-for-identity-check') return false;
          if (video.targetProfileId && !['any', cleanId].includes(video.targetProfileId.replace(/^@+/u, '').trim().toLowerCase())) {
            return false;
          }
          const resolvedVideoPath = path.resolve(video.filePath);
          const inActiveQueueDir = resolvedVideoPath.toLowerCase().startsWith(activeQueueDir.toLowerCase() + path.sep);
          return inActiveQueueDir;
        });
        const existingPool: typeof dirScoped = [];
        for (const item of dirScoped) {
          const exists = await fsPromises.stat(item.video.filePath).then(s => s.isFile()).catch(() => false);
          if (exists) existingPool.push(item);
        }
        const eligible = existingPool.filter(({ video }) =>
          !context.mediaHistory?.matchesLastPublished?.(cleanId, video.filePath, video.fileHashSha256));
        eligible.sort((a, b) => Number(path.resolve(b.video.filePath) === path.resolve(mediaPath))
          - Number(path.resolve(a.video.filePath) === path.resolve(mediaPath)));
        if (!context.videoVault) throw new Error('VideoVault is required to verify the last publication.');
        const lastMatches = new Set(await context.videoVault.findLastPublishedMatches(cleanId, eligible.map(item => item.video.videoId)));
        const chosen = eligible.find(candidate => !lastMatches.has(candidate.video.videoId));
        if (!chosen) {
          publicationRetryAllowed = false;
          context.log('warn', `[Публикация] Для @${cleanId} нет ролика в ${activeQueueDir}, отличного от последней публикации.`);
          return false;
        }
        mediaPath = chosen.video.filePath;
      } else if (!mediaPath || context.mediaHistory?.hasBeenPublished(profileId, mediaPath)) {
        const queueDir = resolveMediaQueueDirectory();
        try {
          const queueFiles = await import('node:fs/promises').then(fs => fs.readdir(queueDir));
          const candidates = queueFiles
            .filter(f => /\.(mp4|mov|m4v)$/i.test(f))
            .map(f => path.join(queueDir, f));
          if (context.mediaHistory && candidates.length > 0) {
            const chosen = context.mediaHistory.pickNextEligibleVideo(profileId, candidates);
            if (!chosen) {
              context.log(
                'warn',
                `[Публикация] ⚠️ Для @${cleanId} все ${candidates.length} видео из очереди уже опубликованы. Публикация отменена для исключения дубля.`,
              );
              return false;
            }
            mediaPath = chosen;
          } else if (candidates.length > 0) {
            mediaPath = candidates[0]!;
          } else {
            context.log('warn', `[Публикация] Очередь ${queueDir} пуста -> публикация @${cleanId} пропущена.`);
            return false;
          }
        } catch {
          context.log('warn', `[Публикация] Не удалось прочитать папку очереди -> публикация @${cleanId} пропущена.`);
          return false;
        }
      }
      context.setStage?.('publishing');
      context.setActionPipeline?.(
        `[Прогрев + Публикация] Публикация ролика ${path.basename(mediaPath)} с уникализацией...`,
        'Верификация публикации на сетке профиля и переход к догреву',
        ['Выбор медиа в галерее', 'Уникализация в редакторе', 'Ввод описания', 'Публикация и проверка сетки'],
      );
      if (context.checkpointStore) {
        await context.checkpointStore.save({
          profileId: cleanId,
          stage: 'publishing',
          workflow: 'publishing',
          step: 'start_publish',
          stepStartedAt: new Date().toISOString(),
          details: {
            mediaPath,
            lastVerifiedScreen: 'reels_feed',
          },
        });
      }
      context.log('warn', `Scheduled QA publication started for ${profileId} using asset: ${mediaPath}`);

      // ANTI-SHADOWBAN SHIELD: In-app restriction and Action Block pre-publish check
      const currentQuarantine = isAccountQuarantined(state);
      if (currentQuarantine.inQuarantine) {
        context.log('error', `[Anti-Shadowban Shield] ⛔ Публикация для @${cleanId} заблокирована: аккаунт в карантине (${currentQuarantine.reason})`);
        return false;
      }

      const screenRestriction = await detectInAppRestrictions(context.driver, (lvl, msg) => context.log(lvl, msg));
      if (screenRestriction.actionBlocked) {
        context.log('error', `[Anti-Shadowban Shield] ⛔ Обнаружен Action Block перед публикацией для @${cleanId}: ${screenRestriction.reason}. Публикация отменена, аккаунт отправлен в карантин на 24ч!`);
        if (context.sessionStateStore?.setQuarantine) {
          await context.sessionStateStore.setQuarantine(cleanId, true, screenRestriction.reason || 'Action Block detected before publish', 24);
        }
        return false;
      }

      // PRE-FLIGHT (2026-09-07): never enter the publish flow with a sick
      // transport — a mid-publish WDA death wastes a real upload attempt
      // (repeated uploads are a shadow-ban signal). Revive first, or skip
      // the attempt entirely.
      const wdaReady = await ensureWdaHealthyBeforePhase(context, `публикация @${cleanId}`);
      if (!wdaReady) {
        context.log('error', `[Публикация] WDA недоступен перед публикацией @${cleanId} — попытка отменена (аккаунт останется в очереди на следующий прогон).`);
        await persist(context, profileId, { sessionInterrupted: false });
        return false;
      }
      // SESSION LIVENESS: Verify the Appium -> WDA session actually responds
      // to a lightweight round-trip command (getWindowSize) before spending a real
      // upload attempt on it. Unlike 'mobile: deviceInfo' (which fails on Windows real
      // devices by attempting non-existent native usbmux lockdown), getWindowSize
      // is a pure W3C call that goes all the way through Appium to WDA on the phone.
      let sessionAlive = false;
      for (let probeAttempt = 1; probeAttempt <= 3; probeAttempt += 1) {
        sessionAlive = await withHardTimeout(
          () => context.driver.getWindowSize().then((sz) => Boolean(sz?.width && sz?.height)).catch(() => false),
          8_000,
          false,
        );
        if (sessionAlive) break;
        if (probeAttempt < 3) {
          context.log('warn', `[Публикация] Проверка сессии Appium перед публикацией @${cleanId} (попытка ${probeAttempt}/3) не ответила — пауза 2с...`);
          await delay(2_000, context.signal).catch(() => {});
        }
      }
      if (!sessionAlive) {
        context.log('error', `[Публикация] Сессия Appium не отвечает (WDA жив, сессия мертва) — попытка для @${cleanId} отменена; передаём управление engine для пересоздания драйвера.`);
        await persist(context, profileId, { sessionInterrupted: false });
        throw new Error(`[Публикация] Зомби-сессия Appium перед публикацией @${cleanId} — требуется пересоздание драйвера`);
      }
      const cooldownCheck = getAccountCooldownManager().checkCooldown(cleanId);
      if (cooldownCheck.onCooldown) {
        context.log('warn', `[Публикация] ⏳ Публикация для @${cleanId} пропущена: ${cooldownCheck.message}`);
        return false;
      }
      // Startup inventory can become stale during a long warmup. Refresh the
      // target account's full published-video history after all publish
      // eligibility checks and immediately before entering the publish flow.
      // Incomplete coverage or an account mismatch blocks this attempt.
      context.setCurrentAction?.(`Повторная сверка Instagram @${cleanId} перед публикацией`);
      const historyRefresh = localEdition ? { allowed: true as const } : await refreshInstagramHistoryBeforePublication(
        cleanId,
        auditInstagramProfile,
        () => throwIfAborted(context.signal),
      );
      if (!historyRefresh.allowed) {
        const reason = historyRefresh.reason;
        startupInstagramAuditFailures.set(cleanId, { reason, identityConfirmed: false });
        context.setCurrentAction?.(`[Прогрев + Публикация] @${cleanId}: история Instagram не обновлена · публикация заблокирована`);
        context.log('error', `[Instagram Preflight] @${cleanId}: повторный обход перед публикацией не завершён; Share заблокирован: ${reason}`);
        return false;
      }
      try {
        // Keep ownership of the device until the timed-out scenario settles;
        // a timeout must never leave an orphan issuing commands in parallel.
        // Local iPhone 7 Plus (USB 2.0 + full MediaSeeder + picker + audio + 2 overlays + Share verify)
        // can legitimately take 15-20 minutes; 25m prevents aborting right before the Share tap.
        const PUBLISH_HARD_CAP_MS = process.env.LOCAL_IPHONE_EDITION === '1' ? 25 * 60_000 : 15 * 60_000;
        await runPublicationWithDeadline(context.signal, PUBLISH_HARD_CAP_MS, async signal => {
          const publicationContext: ScenarioContext = {
            ...context,
            signal,
            profileId: cleanId,
            targetProfileId: cleanId,
            config: {
              ...context.config,
              activeProfileId: cleanId,
              mediaPath,
            },
          };
          const outcome = await runMediaPublishScenario(publicationContext);
          steps += outcome.steps;
          if (outcome.status !== 'published_verified') throw new PublicationOutcomeError(outcome);
        });
      } catch (publishError) {
        throwIfAborted(context.signal);
        // A timeout leaves the durable attempt unresolved. Never infer success
        // from an older JSON history row or resend Share automatically.
        // PER-ACCOUNT ISOLATION: a failed publication must never kill the
        // whole run. If Share may have been sent, the durable attempt will
        // block future sends until explicit reconciliation.
        const publicationOutcome = publishError instanceof PublicationOutcomeError ? publishError.outcome : null;
        const reason = publishError instanceof Error ? publishError.message : String(publishError);
        const unresolvedAttempt = await context.videoVault?.getUnresolvedPublicationAttempt(profileId).catch(() => null);
        pickerFailedBeforeShare = !unresolvedAttempt && publicationOutcome?.status === 'failed_before_submit'
          && isPickerFailureAfterImport(publicationOutcome.reason);
        if (pickerFailedBeforeShare) context.log('warn', '[Picker] Импорт уже выполнен. Повторный импорт в этом визите отменён.');
        publicationRetryAllowed = publicationOutcome
          ? canRetryPublicationOutcome(publicationOutcome.status, Boolean(unresolvedAttempt), publicationOutcome.reason)
          : !unresolvedAttempt;
        context.log(
          'error',
          unresolvedAttempt
            ? `[Публикация] ❌ @${cleanId}: результат попытки ${unresolvedAttempt.attemptId} (${unresolvedAttempt.state}) требует сверки; повтор Share заблокирован. Прогрев продолжается. Причина: ${reason}`
            : publicationOutcome
              ? `[Публикация] ${publicationOutcome.status} для @${cleanId}; следующий Share не выполняется. ${reason}`
              : `[Публикация] ❌ Публикация для @${cleanId} не удалась: ${reason}. Прогрев продолжается.`,
        );
        // DEADLOCK EXIT (operator directive 2026-09-07): a wrong-screen or
        // editor-deadlock failure must end with a clean Instagram state so
        // the NEXT attempt (this run or the next) starts from a sane screen
        // instead of inheriting the stuck UI.
        if (publishError instanceof PublishEnvironmentError) {
          await restartInstagramApp(context, `среда публикации сломана (@${cleanId})`);
        }
        context.setCurrentAction?.(`[Прогрев + Публикация] Публикация не удалась (@${cleanId}) · Продолжаем прогрев`);
        await persist(context, profileId, { sessionInterrupted: false });
        // ZOMBIE-SESSION GUARD (2026-09-07 final run): a hard-cap failure in
        // a dead session must NOT be retried here — the retry burned another
        // 15 min in attempt #2. Bubble transport/zombie failures up so the
        // engine re-creates the driver first.
        if (publicationOutcome) {
          if (publicationOutcome.status === 'failed_before_submit'
            && isRecoverableAutomationError(new Error(publicationOutcome.reason))) {
            throw new Error(publicationOutcome.reason);
          }
          return false;
        }
        if (
          isRecoverableAutomationError(publishError)
          || (publishError instanceof Error && publishError.message.includes('жёсткий лимит'))
          || (context.uiWatchdogTimeouts ?? 0) >= 2
        ) {
          throw publishError;
        }
        return false;
      }
      const nowIso = new Date().toISOString();
      state = await persist(context, profileId, {
        publishDoneToday: true,
        lastPublishedAt: nowIso,
        localPublishFailuresToday: 0,
      });
      if (context.checkpointStore) {
        await context.checkpointStore.clear(cleanId);
      }
      context.log('info', `Publication successfully completed and recorded for ${profileId} at ${nowIso}`);

      if (allowCrossPromotion) {
        try {
          await performSelfBoostOnPublishedReel(context, cleanId, mediaPath);
        } catch (selfBoostErr) {
          context.log('warn', `[Self-Boost] Заметка: ${selfBoostErr instanceof Error ? selfBoostErr.message : String(selfBoostErr)}`);
        }
      }

      return true;
    };

    const visitStartWarmupSec = state.warmupSecondsAccumulated;
    const hadPublishedBeforeVisit = state.publishDoneToday;
    const visitStartCounters = {
      likes: state.dailyCounters.likesCount ?? 0,
      follows: state.dailyCounters.followsCount ?? 0,
      reposts: state.dailyCounters.repostsCount ?? 0,
      comments: state.dailyCounters.commentsOpenedCount ?? 0,
      searches: state.dailyCounters.searchesDoneCount ?? 0,
      published: state.dailyCounters.videosPublishedCount ?? 0,
    };
    let memoryCommittedForSlot = false;
    const commitAccountSlotMemory = async (endedAtIso: string) => {
      if (memoryCommittedForSlot) return;
      memoryCommittedForSlot = true;
      const warmupDelta = Math.max(0, state.warmupSecondsAccumulated - visitStartWarmupSec);
      const wallClockSec = Math.max(warmupDelta, Math.round((Date.now() - accountSlotStartedAtMs) / 1000));
      const publishedDelta = Math.max(
        Math.max(0, (state.dailyCounters.videosPublishedCount ?? 0) - visitStartCounters.published),
        !hadPublishedBeforeVisit && state.publishDoneToday ? 1 : 0,
      );
      if (warmupDelta < 5 && wallClockSec < 15 && publishedDelta === 0) return;
      if (context.sessionStateStore?.recordAccountSessionMemory) {
        state = await context.sessionStateStore.recordAccountSessionMemory(cleanId, {
          endedAt: endedAtIso,
          deviceModel: context.config.localDeviceTarget || context.config.deviceModel,
          mode: context.config.operationMode,
          targetWarmupSeconds: state.warmupTargetSeconds,
          actualWarmupSeconds: warmupDelta,
          wallClockSeconds: wallClockSec,
          likes: Math.max(0, (state.dailyCounters.likesCount ?? 0) - visitStartCounters.likes),
          follows: Math.max(0, (state.dailyCounters.followsCount ?? 0) - visitStartCounters.follows),
          reposts: Math.max(0, (state.dailyCounters.repostsCount ?? 0) - visitStartCounters.reposts),
          commentsOpened: Math.max(0, (state.dailyCounters.commentsOpenedCount ?? 0) - visitStartCounters.comments),
          searches: Math.max(0, (state.dailyCounters.searchesDoneCount ?? 0) - visitStartCounters.searches),
          videosPublished: publishedDelta,
          p1Ratio: state.kpdMetrics?.p1Ratio ?? 0,
        });
        context.onSessionState?.(state);
        const mem = state.accountMemory;
        if (mem) {
          context.log(
            'info',
            `[Память @${cleanId}] Сеанс: прогрев ${Math.round(warmupDelta / 60)}м, всего ${Math.round(wallClockSec / 60)}м (лайки: ${Math.max(0, (state.dailyCounters.likesCount ?? 0) - visitStartCounters.likes)}, подписки: ${Math.max(0, (state.dailyCounters.followsCount ?? 0) - visitStartCounters.follows)}, видео: ${publishedDelta}) | За всё время: прогрев ${Math.round(mem.totalWarmupSeconds / 60)}м, видео: ${mem.totalVideosPublished}, всего: ${Math.round(mem.totalWallClockSeconds / 60)}м.`,
          );
        }
      }
    };

    try {
      let failures = 0;
      let transportFailures = 0;
      if (localScheduleEnabled) {
        Object.assign(context, localWarmupStreak(state.inspectedTiersHistory), { nicheSearchBlocked: false });
      }
      let videosSinceLastPriority1 = context.videosSinceLastPriority1 ?? 0;
      let organicCrossPromoDone = false;
      const clockTracker = new WallClockTracker();
      let uncreditedDwellMs = 0;
      const visitStartedAtIso = new Date().toISOString();

      // Multi-Visit Duration Sampling (11 to 30 min truncated lognormal, median ~17m)
      let visitTargetAccumulatedSeconds = state.warmupTargetSeconds;
      let effectivePlannedMinutes = Number((state.warmupTargetSeconds / 60).toFixed(1));
      if (multiVisitEnabled && plannedVisitMinutes !== null && plannedVisitMinutes !== undefined) {
        const sampledMin = plannedVisitMinutes;
        effectivePlannedMinutes = sampledMin;
        let visitBudgetSec = Math.round(sampledMin * 60);

        // Rule A4: Publication Window Guard — ensure at least 9 min budget if publish will fire in this visit
        if (
          context.config.operationMode === 'warmup-publish' &&
          !state.publishDoneToday &&
          !isPublishOnCooldownForMode(state, context.config.operationMode)
        ) {
          const planMin = state.plannedPublishMinute ?? Math.max(1, Math.round(state.warmupTargetSeconds / 120));
          const pubDueSec = planMin * 60;
          if (state.warmupSecondsAccumulated + visitBudgetSec >= pubDueSec && visitBudgetSec < 9 * 60) {
            visitBudgetSec = 11 * 60;
          }
        }

        visitTargetAccumulatedSeconds = Math.min(
          state.warmupTargetSeconds,
          state.warmupSecondsAccumulated + visitBudgetSec,
        );
        context.log(
          'info',
          `[VisitScheduler] 🎯 Визит #${(state.visits?.length ?? 0) + 1} для @${cleanId}: длительность визита ${sampledMin.toFixed(1)} мин (цель визита: ${visitTargetAccumulatedSeconds}/${state.warmupTargetSeconds}с дневной нормы)`,
        );
      }

      // HARD ACCOUNT SESSION TIMEOUT GUARD:
      const sessionTimeoutMin = context.config.sessionTimeoutMinutes && context.config.sessionTimeoutMinutes > 0
        ? context.config.sessionTimeoutMinutes
        : 35;
      const maxAccountDurationMs = plannedHardCeilingSeconds
        ? plannedHardCeilingSeconds * 1_000
        : Math.max(
            sessionTimeoutMin * 60_000,
            Math.round((visitTargetAccumulatedSeconds - state.warmupSecondsAccumulated) * 2.5 * 1_000),
            35 * 60_000,
          );
      const accountDeadlineMs = Date.now() + maxAccountDurationMs;

      const directorEnabled = context.config.warmupBehavior?.directorEnabled ?? true;
      const warmupDirector = new WarmupDirector();
      const postSwapQuietSec = multiVisitEnabled ? Math.round(45 + Math.random() * 105) : 0;
      const visitIndex = (state.visits?.length ?? 0) + 1;
      const crossPromoUnavailable = profileIds.length <= 1 || !allowCrossPromotion;

      const directorState = createInitialDirectorState(
        cleanId,
        Math.max(120, visitTargetAccumulatedSeconds - state.warmupSecondsAccumulated),
        {
          videosSinceLastPriority1,
          consecutiveP1Streak: context.consecutiveP1Streak ?? 0,
          nicheSearchBlocked: context.nicheSearchBlocked ?? false,
          postSwapQuietSec,
          accumulatedWarmupSec: state.warmupSecondsAccumulated,
          visitIndex,
          organicCrossPromoDone: crossPromoUnavailable,
        },
      );

      if (directorState.feedHealthEstimator && state.inspectedTiersHistory?.length) {
        directorState.feedHealthEstimator.seedFromHistory(state.inspectedTiersHistory);
      }

      // Warmup loop for current visit (with mid-session publication check)
      while (state.warmupSecondsAccumulated < visitTargetAccumulatedSeconds) {
        throwIfAborted(context.signal);
        if (localEdition && Date.now() >= nextBatteryCheckAt) {
          nextBatteryCheckAt = Date.now() + 5 * 60_000;
          const battery = await checkDeviceBattery(context.driver);
          if (battery.level !== null) {
            const draining = previousBatteryLevel !== null && battery.level < previousBatteryLevel;
            const warning = battery.level <= 20 || (draining && battery.charging === true);
            const charging = battery.charging === true ? 'USB сообщает зарядку' : 'зарядка не подтверждена';
            const trend = draining ? ', заряд падает' : '';
            context.log(warning ? 'warn' : 'info', `[iPhone] Батарея: ${battery.level}% (${charging}${trend})`);
            previousBatteryLevel = battery.level;
          }
        }
        throwIfAborted(context.signal);

        if (Date.now() >= accountDeadlineMs) {
          context.log(
            'warn',
            `[Daily QA] Достигнут предельный тайм-аут визита для @${cleanId} (${Math.round(maxAccountDurationMs / 60_000)} мин). Завершаем визит аккаунта и переходим к следующему.`,
          );
          break;
        }

        // Check if warmup reached the threshold for publication
        if (publicationDue(state) && !localPublicationAttempted) {
          const readiness = shouldDeferPublicationForAdaptiveReadiness(localScheduleEnabled)
            ? checkPublicationReadiness(
              adaptivePlan,
              state.warmupSecondsAccumulated,
              context.consecutiveP1Streak ?? 0,
            )
            : { allowed: true, reason: 'Local warmup-publish due event bypasses the adaptive KPD/recovery gate.' };
          if (!readiness.allowed) {
            if (!publicationDeferredLogged) {
              context.log('warn', `[Адаптивная защита залива] Для @${cleanId}: ${readiness.reason}`);
              publicationDeferredLogged = true;
            }
          } else {
            publicationDeferredLogged = false;
            localPublicationAttempted = localScheduleEnabled;
            try {
              const published = await performPublication();
              if (!published && publicationRetryAllowed) {
                context.log('warn', `[Публикация] Повторная попытка для @${cleanId} через 20 секунд...`);
                await delay(20_000, context.signal);
                const retried = await performPublication();
                if (!retried) {
                  context.log(
                    'error',
                    `[Публикация] Две попытки для @${cleanId} не удались сейчас. Флаг «опубликовано» НЕ ставится — следующая попытка возможна при следующем визите с учётом лимитов.`,
                  );
                  state = await persist(context, profileId, {
                    sessionInterrupted: false,
                    localPublishFailuresToday: (state.localPublishFailuresToday ?? 0) + 1,
                  });
                }
              } else if (!published) {
                context.log('warn', `[Публикация] Повтор отключён для @${cleanId}: результат заблокирован или требует сверки.`);
                state = await persist(context, profileId, {
                  sessionInterrupted: false,
                  localPublishFailuresToday: Math.max(pickerFailedBeforeShare ? 1 : 2, (state.localPublishFailuresToday ?? 0) + 1),
                });
              }
            } finally {
              if (localScheduleEnabled) clockTracker.heartbeat();
            }
          }
        }

        context.setStage?.('warmup');
        let currentWarmupAction = '';
        let plannedWarmupAction: string | null = null;
        const warmupPipelineQueue: string[] = [];

        if (context.config.operationMode === 'warmup-publish') {
          if (state.publishDoneToday) {
            currentWarmupAction = `[Прогрев + Публикация] Ролик опубликован (1/1) · Догрев ленты Reels @${cleanId}`;
            plannedWarmupAction = 'Завершение прогрева и фиксация дневного результата';
            warmupPipelineQueue.push('Догрев ленты Reels', 'Финализация аккаунта');
          } else if (isPublishOnCooldownForMode(state, context.config.operationMode)) {
            const remHours = (getPublishCooldownRemainingMs(state) / (3600 * 1000)).toFixed(1);
            currentWarmupAction = `[Прогрев + Публикация] КД публикации (~${remHours}ч) · Прогрев ленты Reels @${cleanId}`;
            plannedWarmupAction = `КД публикации (~${remHours}ч) · Публикация будет выполнена позже`;
            warmupPipelineQueue.push('Прогрев ленты Reels', 'Смена аккаунта');
          } else {
            const planMin = state.plannedPublishMinute ?? Math.max(1, Math.round(state.warmupTargetSeconds / 120));
            const dueSec = planMin * 60;
            const remainingToPub = Math.max(0, dueSec - state.warmupSecondsAccumulated);
            const plannedPcTime = calculatePlannedPcTime(Date.now(), Math.ceil(remainingToPub / 60));
            currentWarmupAction = `[Прогрев + Публикация] Прогрев ленты Reels @${cleanId} (до публикации: ~${Math.ceil(remainingToPub / 60)} мин)`;
            plannedWarmupAction = `Публикация ролика запланирована на ~${plannedPcTime.targetTimeString} (по часам ПК)`;
            warmupPipelineQueue.push(`Прогрев Reels (~${Math.ceil(remainingToPub / 60)} мин)`, 'Публикация ролика', 'Догрев ленты Reels');
          }
        } else {
          currentWarmupAction = `[Глухой прогрев] Прогрев ленты Reels @${cleanId}`;
          plannedWarmupAction = 'Завершение дневного прогрева';
          warmupPipelineQueue.push('Прогрев ленты Reels', 'Финализация аккаунта');
        }
        context.setActionPipeline?.(currentWarmupAction, plannedWarmupAction, warmupPipelineQueue);

        if (
          !directorEnabled &&
          !crossPromoUnavailable &&
          !organicCrossPromoDone &&
          state.warmupSecondsAccumulated >= 180 &&
          context.config.enableLiveInteractions !== false
        ) {
          try {
            const crossPromoExecuted = await performOrganicCrossPromoDuringWarmup(context, cleanId);
            if (crossPromoExecuted) {
              organicCrossPromoDone = true;
              steps += 3;
            }
          } catch (cpErr) {
            context.log('warn', `[Cross-Promo] Заметка: ${cpErr instanceof Error ? cpErr.message : String(cpErr)}`);
          }
        }

        try {
          const feedContext = {
            ...context,
            adaptiveWarmupPlan: adaptivePlan,
            videosSinceLastPriority1,
            consecutiveP1Streak: context.consecutiveP1Streak ?? 0,
            nicheSearchBlocked: context.nicheSearchBlocked ?? false,
            profileId,
            config: {
              ...context.config,
              searchTriggerAfterNonPriority1: adaptivePlan.searchTriggerAfterNonPriority1,
              cycles: context.config.validationSessionSeconds > 0 ? 1 : 6,
              clickProbability: context.config.clickProbability ?? 0.25,
              maxAllowlistClicks: context.config.maxAllowlistClicks ?? 1,
              enableLiveInteractions: context.config.enableLiveInteractions ?? true,
            },
            sessionDeadlineMs: accountDeadlineMs,
            onWarmupDwell: localScheduleEnabled ? async (durationMs: number): Promise<void> => {
              uncreditedDwellMs += durationMs;
              const wholeSeconds = Math.floor(uncreditedDwellMs / 1_000);
              if (wholeSeconds <= 0) return;
              uncreditedDwellMs %= 1_000;
              const phaseLimit = !localPublicationAttempted && !publicationDeferredLogged
                && context.config.operationMode === 'warmup-publish'
                && !state.publishDoneToday && (state.localPublishFailuresToday ?? 0) < 2
                && !isPublishOnCooldownForMode(state, context.config.operationMode)
                ? Math.min(visitTargetAccumulatedSeconds, localPublishThresholdSeconds(
                    state.warmupTargetSeconds, state.localWarmupPlan?.publishThresholdRatio,
                  ))
                : visitTargetAccumulatedSeconds;
              const nextSeconds = Math.min(phaseLimit, state.warmupSecondsAccumulated + wholeSeconds);
              if (nextSeconds > state.warmupSecondsAccumulated) {
                state = await persist(context, profileId, { warmupSecondsAccumulated: nextSeconds });
                directorState.accumulatedWarmupSec = state.warmupSecondsAccumulated;
              }
            } : undefined,
            onWarmupCycleProgress: async (cycleIndex: number, _totalCycles: number, active = true): Promise<boolean> => {
              if (Date.now() >= accountDeadlineMs) {
                context.log(
                  'warn',
                  `[Daily QA] Дедлайн визита для @${cleanId} достигнут во время прогрева Reels — завершение цикла.`,
                );
                return true;
              }
              const reachedPhase = () => state.warmupSecondsAccumulated >= visitTargetAccumulatedSeconds
                || Date.now() >= accountDeadlineMs
                || (localScheduleEnabled && publicationDue(state) && !localPublicationAttempted && !publicationDeferredLogged);
              overnightFlightRecorder.recordFeedCycleSummary({
                profileId: cleanId,
                deviceId: context.config.deviceModel,
                runId: context.runId,
                cycleIndex: steps + cycleIndex,
                accumulatedWarmupSeconds: state.warmupSecondsAccumulated,
                targetSeconds: state.warmupTargetSeconds,
              });
              if (localScheduleEnabled) {
                if (active && context.checkpointStore) {
                  await context.checkpointStore.save({
                    profileId: cleanId,
                    stage: 'warmup',
                    workflow: 'warmup',
                    step: 'reels_feed',
                    stepStartedAt: new Date().toISOString(),
                    details: { cycleIndex: steps + cycleIndex },
                  });
                }
                return reachedPhase();
              }
              const tick = clockTracker.tick();
              if (tick.isSuspensionDetected) {
                context.log(
                  'warn',
                  `[Таймер ПК] Зафиксирован сон/приостановка ПК (скачок +${tick.gapSeconds}с). Зачислено безопасное время +${tick.creditedActiveSeconds}с для предотвращения ложного пропуска прогрева.`,
                );
              }
              const elapsedSeconds = Math.max(0, tick.creditedActiveSeconds);
              if (elapsedSeconds > 0) {
                state = await persist(context, profileId, {
                  warmupSecondsAccumulated: Math.min(
                    state.warmupTargetSeconds,
                    state.warmupSecondsAccumulated + elapsedSeconds,
                  ),
                });
                if (context.checkpointStore) {
                  await context.checkpointStore.save({
                    profileId: cleanId,
                    stage: 'warmup',
                    workflow: 'warmup',
                    step: 'reels_feed',
                    stepStartedAt: new Date().toISOString(),
                    details: {
                      cycleIndex: steps + cycleIndex,
                      lastVerifiedScreen: 'reels_feed',
                    },
                  });
                }
              }
              return reachedPhase();
            },
          };
          if (directorEnabled) {
            const sliceSeconds = localScheduleEnabled
              ? Math.max(30, localWarmupSliceSeconds(state, visitTargetAccumulatedSeconds,
                context.config.operationMode === 'warmup-publish' && !localPublicationAttempted
                && (state.localPublishFailuresToday ?? 0) < 2 && !isPublishOnCooldownForMode(state, context.config.operationMode)))
              : 120;
            steps += await warmupDirector.runSlice(feedContext, directorState, sliceSeconds);
            videosSinceLastPriority1 = directorState.videosSinceLastPriority1 ?? 0;
            context.videosSinceLastPriority1 = videosSinceLastPriority1;
            context.consecutiveP1Streak = directorState.consecutiveP1Streak ?? 0;
            context.nicheSearchBlocked = directorState.nicheSearchBlocked ?? false;
          } else {
            steps += await runInstagramFeedScenario(feedContext);
            videosSinceLastPriority1 = feedContext.videosSinceLastPriority1 ?? 0;
            context.videosSinceLastPriority1 = videosSinceLastPriority1;
            context.consecutiveP1Streak = feedContext.consecutiveP1Streak ?? 0;
            context.nicheSearchBlocked = feedContext.nicheSearchBlocked ?? false;
          }
          failures = 0;
          if (localScheduleEnabled) {
            await delay(1_000, context.signal);
            continue;
          }
          const trailingTick = clockTracker.tick();
          if (trailingTick.isSuspensionDetected) {
            context.log(
              'warn',
              `[Таймер ПК] Зафиксирован сон/приостановка ПК (скачок +${trailingTick.gapSeconds}с). Зачислено безопасное время +${trailingTick.creditedActiveSeconds}с для предотвращения ложного пропуска прогрева.`,
            );
          }
          if (trailingTick.creditedActiveSeconds > 0) {
            state = await persist(context, profileId, {
              warmupSecondsAccumulated: Math.min(
                state.warmupTargetSeconds,
                state.warmupSecondsAccumulated + trailingTick.creditedActiveSeconds,
              ),
            });
          }
        } catch (error) {
          throwIfAborted(context.signal);
          if (isRecoverableAutomationError(error)) {
            // CRITICAL CHECK: If the Appium session is dead or terminated,
            // we CANNOT continue with the same context.driver!
            // Immediately bubble up to AutomationEngine so it can recreate the driver.
            if (localEdition || isDeadSessionError(error)) {
              context.log(
                'warn',
                `[Daily QA] Сбой сессии Appium/WDA (${error instanceof Error ? error.message : String(error)}) — передаём управление engine для пересоздания драйвера.`,
              );
              throw error;
            }

            transportFailures += 1;
            context.log(
              'warn',
              `WDA transport interruption in warmup (${transportFailures}/3): ${error instanceof Error ? error.message : String(error)}. Reviving WDA relay...`,
            );
            const isIpad = context.config?.deviceModel === 'ipad-5th-gen';
            const revived = await reviveWda((level, message) => context.log(level, message), {
              targetDevice: isIpad ? 'ipad' : 'iphone',
              targetUrl: isIpad ? (context.config?.ipadWdaUrl || 'http://127.0.0.1:8101') : undefined,
              passcode: context.config?.devicePasscode,
              allowSupremeResurrect: !isIpad,
              allowDeviceReboot: !isIpad,
            });
            if (!revived) {
              context.log('error', '[Daily QA] Ревив WDA не удался (агент и релей) — передаём управление engine для пересоздания драйвера.');
              throw error;
            }
            await delay(3_000, context.signal);
            if (transportFailures >= 3) {
              context.log(
                'error',
                '[Daily QA] Транспорт не восстанавливается (сессия Appium мертва) — передаём управление engine для пересоздания драйвера.',
              );
              throw error;
            }

            // Probe session-bound driver responsiveness before continuing with same driver
            try {
              const driverAny = context.driver as unknown as {
                getWindowRect?: () => Promise<unknown>;
                getWindowSize?: () => Promise<unknown>;
              };
              if (typeof driverAny.getWindowRect === 'function') {
                await driverAny.getWindowRect();
              } else if (typeof driverAny.getWindowSize === 'function') {
                await driverAny.getWindowSize();
              } else {
                await context.driver.status();
              }
            } catch (driverProbeErr) {
              context.log(
                'error',
                `[Daily QA] WDA перезапущен, но сессия драйвера не отвечает (${driverProbeErr instanceof Error ? driverProbeErr.message : String(driverProbeErr)}) — передаём управление engine для пересоздания драйвера.`,
              );
              throw error;
            }

            continue;
          }
          transportFailures = 0;
          failures += 1;
          context.log(
            'warn',
            `Read-only soak cycle failed (${failures}/3): ${error instanceof Error ? error.message : String(error)}`,
          );

          try {
            const aiRec = await analyzeStuckScreenWithDeepSeek(context, `Daily QA cycle failure (${failures}/3): ${error instanceof Error ? error.message : String(error)}`);
            if (aiRec) {
              await applyDeepSeekRecommendation(context, aiRec);
            }
          } catch { /* best effort AI fallback */ }

          if (failures >= 3) throw error;
          await delay(1_000, context.signal);
        }
      }

      const visitTargetReached = state.warmupSecondsAccumulated >= visitTargetAccumulatedSeconds;
      // Preserve the local end-of-visit publication rule for completed visits.
      let postWarmupPublishFailed = localPublicationAttempted && !state.publishDoneToday;
      if (
        context.config.operationMode === 'warmup-publish'
        && !state.publishDoneToday
        && !localPublicationAttempted
        && !isPublishOnCooldownForMode(state, context.config.operationMode)
        && shouldRunPostWarmupPublication({
          localScheduleEnabled,
          publicationDue: publicationDue(state),
          warmupSecondsAccumulated: state.warmupSecondsAccumulated,
          warmupTargetSeconds: state.warmupTargetSeconds,
          visitTargetReached,
        })
      ) {
        context.log('info', `[Post-Warmup] Запускаем обязательную публикацию для @${cleanId} в завершение визита (${Math.round(state.warmupSecondsAccumulated / 60)} мин прогрева)...`);
        const published = await performPublication();
        if (!published && publicationRetryAllowed) {
          context.log('warn', `[Post-Warmup] Повторная попытка публикации для @${cleanId}...`);
          const retried = await performPublication();
          if (!retried) {
            context.log('error', `[Post-Warmup] Публикация для @${cleanId} не удалась дважды сейчас; день остаётся открытым — следующий визит повторит публикацию.`);
            postWarmupPublishFailed = true;
            state = await persist(context, profileId, {
              sessionInterrupted: true,
              localPublishFailuresToday: (state.localPublishFailuresToday ?? 0) + 1,
            });
          }
        } else if (!published) {
          context.log('warn', `[Post-Warmup] Повтор отключён для @${cleanId}: результат заблокирован или требует сверки.`);
          postWarmupPublishFailed = true;
          state = await persist(context, profileId, {
            sessionInterrupted: false,
            localPublishFailuresToday: Math.max(pickerFailedBeforeShare ? 1 : 2, (state.localPublishFailuresToday ?? 0) + 1),
          });
        }
      }

      const visitEndedAtIso = new Date().toISOString();
      const visitDeltaSec = Math.max(0, state.warmupSecondsAccumulated - visitStartWarmupSec);
      const actualMinutes = Number((visitDeltaSec / 60).toFixed(2));
      const { nextEligibleAt } = visitScheduler.commitVisitCompleted(cleanId, actualMinutes);
      // Do not insert a 5-20 minute dead freeze between accounts in rotation:
      // switching to the next account already gives the previous account natural rest.
      if (context.sessionStateStore.recordVisit) {
        const endReason = !hadPublishedBeforeVisit && state.publishDoneToday
          ? 'publish-completed'
          : state.warmupSecondsAccumulated >= state.warmupTargetSeconds
            ? 'daily-target-completed'
            : visitTargetReached ? 'visit-budget-reached' : 'interrupted';
        state = await context.sessionStateStore.recordVisit(
          cleanId,
          {
            visitIndex: (state.visits?.length ?? 0) + 1,
            startedAt: visitStartedAtIso,
            endedAt: visitEndedAtIso,
            plannedMinutes: effectivePlannedMinutes,
            actualMinutes,
            warmupDeltaSeconds: visitDeltaSec,
            exitIp: null,
            vpnServer: null,
            endReason,
          },
          nextEligibleAt,
          undefined,
        );
        context.onSessionState?.(state);
      }
      await commitAccountSlotMemory(visitEndedAtIso).catch(() => {});

      const isDayComplete = !isWarmupIncomplete(state) && (!postWarmupPublishFailed || context.config.operationMode === 'pure-warmup');
      const shouldRemainInterrupted = !isDayComplete && !multiVisitEnabled;
      state = await persist(context, profileId, {
        sessionInterrupted: shouldRemainInterrupted,
      });
      if (context.checkpointStore && (!shouldRemainInterrupted || multiVisitEnabled)) {
        await context.checkpointStore.clear(cleanId);
      }
      overnightFlightRecorder.recordAccountFinish({
        profileId: cleanId,
        deviceId: context.config.deviceModel,
        runId: context.runId,
        warmupAchievedSeconds: state.warmupSecondsAccumulated,
        publishDone: state.publishDoneToday,
        counters: state.dailyCounters,
        targetSeconds: state.warmupTargetSeconds,
        completed: isDayComplete,
        interrupted: shouldRemainInterrupted,
      });
      successfulAccountsCount += 1;
      successfulProfileIds.add(cleanId);
      const visitNum = state.visits?.length ?? 1;
      const lastRec = state.visits?.at(-1);
      const visitMins = lastRec?.actualMinutes ?? Math.round(visitDeltaSec / 60);
      const ipStr = lastRec?.exitIp ? ` IP: ${lastRec.exitIp}` : '';
      context.log(
        'info',
        `Daily QA visit #${visitNum} completed for ${profileId} (${visitMins}m, accumulated: ${state.warmupSecondsAccumulated}/${state.warmupTargetSeconds}s${ipStr})`,
      );
    } catch (error) {
      throwIfAborted(context.signal);
      if (context.checkpointStore) {
        const cp = context.checkpointStore.get(cleanId);
        if (cp) {
          await context.checkpointStore.save({
            ...cp,
            interruptedAt: new Date().toISOString(),
          });
        }
      }
      await persist(context, profileId, { sessionInterrupted: true });
      await commitAccountSlotMemory(new Date().toISOString()).catch(() => {});
      overnightFlightRecorder.recordAccountFinish({
        profileId: cleanId,
        deviceId: context.config.deviceModel,
        runId: context.runId,
        warmupAchievedSeconds: state.warmupSecondsAccumulated,
        targetSeconds: state.warmupTargetSeconds,
        publishDone: state.publishDoneToday,
        counters: state.dailyCounters,
        interrupted: true,
      });

      if (isRecoverableAutomationError(error)) {
        // Transport/session error -> bubble to engine so driver is recreated
        context.log(
          'warn',
          `[Daily QA] Транспортная ошибка на аккаунте @${cleanId}: ${error instanceof Error ? error.message : String(error)}. Передаём управление engine для пересоздания драйвера.`,
        );
        throw error;
      }

      // Per-account isolation: UI errors, soak failures, publish failures must NOT kill the rest of the queue!
      const sessionErrMsg = error instanceof Error ? error.message : String(error);
      context.log(
        'error',
        `[Daily QA] ❌ Ошибка в сессии аккаунта @${cleanId}: ${sessionErrMsg}. Сессия аккаунта изолирована; переходим к следующему аккаунту в очереди.`,
      );
      visitScheduler.recordVisitFailed(cleanId, sessionErrMsg);
      failedProfileIdsInThisRun.add(cleanId);
      void overnightFlightRecorder.recordAnomaly(
        `ACCOUNT_SESSION_ERROR: ${error instanceof Error ? error.message : String(error)}`,
        context.driver,
        { profileId: cleanId, deviceId: context.config.deviceModel, runId: context.runId, stack: error instanceof Error ? error.stack : undefined },
      );
      try {
        confirmedActiveHandle = null;
        await restartInstagramApp(context, `сброс интерфейса после ошибки @${cleanId}`);
      } catch { /* best effort */ }
      continue;
    }
  }

  const distinctSuccessful = successfulProfileIds.size;
  const incompleteSwitchFailedIds = [...switchUiFailedProfileIds].filter(cid => {
    const st = context.sessionStateStore?.get(cid);
    return !st || !visitScheduler.isAccountCompleteForDay(st, Date.now());
  });
  if (abortedDueToSwitchErrors || incompleteSwitchFailedIds.length > 0) {
    const failedHandles = (incompleteSwitchFailedIds.length > 0
      ? incompleteSwitchFailedIds
      : [...switchUiFailedProfileIds]).map(id => `@${id}`).join(', ');
    throw new Error(
      `[Daily QA] Очередь прервана досрочно из-за сбоев переключения UI (${failedHandles}); прогрев не завершён, устройство не блокируется.`,
    );
  }
  if (distinctSuccessful === 0 && successfulAccountsCount === 0 && steps === 0 && profileIds.length > 0) {
    throw new Error(
      `[Daily QA] Ни один аккаунт из ${profileIds.length} не был успешно обработан (выполнено шагов: 0). Прогон прерван из-за сбоев.`,
    );
  }

  if (context.sessionStateStore.compactMemory) {
    const compacted = await context.sessionStateStore.compactMemory(runDateKey).catch(() => null);
    if (compacted && (compacted.prunedActionEntries > 0 || compacted.prunedEventIds > 0)) {
      context.log(
        'info',
        `[Память] Автооптимизация завершена: профилей ${compacted.compactedProfiles}, очищено старых записей действий: ${compacted.prunedActionEntries}, ID событий: ${compacted.prunedEventIds}.`,
      );
    }
  }

  context.log(
    'info',
    `[Daily QA] Завершён цикл очереди: успешно обработано аккаунтов: ${distinctSuccessful}/${profileIds.length} (визитов: ${successfulAccountsCount}, шагов: ${steps}).`,
  );

  context.setStage?.('complete');

  // iOS Hardware Eco-Saver: Restore brightness and sleep/lock device when queue finishes
  if (context.config.enableIosDeviceEcoMode !== false) {
    await sleepAndLockIosDevice(context.driver, {
      deviceModel: context.config.deviceModel,
      log: (level, msg) => context.log(level, msg),
    });
  }

  return steps;
}

export async function inventoryTransferPeerAddress(
  deviceModel: string | undefined, ipadWdaUrl: string | undefined, iphoneWdaUrl: string | undefined,
): Promise<string | undefined> {
  const wdaUrl = deviceModel === 'ipad-5th-gen' ? ipadWdaUrl : iphoneWdaUrl;
  return resolveMediaSeederPeerAddress(wdaUrl);
}

export function isWarmupIncomplete(
  state: Pick<SessionState, 'warmupSecondsAccumulated' | 'warmupTargetSeconds'>,
): boolean {
  return state.warmupSecondsAccumulated < state.warmupTargetSeconds;
}

async function persist(
  context: ScenarioContext,
  profileId: string,
  patch: Parameters<NonNullable<ScenarioContext['sessionStateStore']>['update']>[1],
) {
  const state = await context.sessionStateStore!.update(profileId, patch);
  context.onSessionState?.(state);
  return state;
}

/**
 * Remove the dedicated VPN swap account from a queue of profile ids.
 * The swap account exists only as the staging ground for IP rotation and
 * must never be warmed up or published to.
 */
export function excludeVpnSwapProfile(profileIds: string[], swapProfileId: string | undefined): string[] {
  const swap = swapProfileId?.replace(/^@+/u, '').trim().toLowerCase();
  if (!swap) return profileIds;
  return profileIds.filter(profileId => profileId.replace(/^@+/u, '').trim().toLowerCase() !== swap);
}

export function shouldRotateVpnForRun(validationSessionSeconds: number | undefined): boolean {
  return !(typeof validationSessionSeconds === 'number' && validationSessionSeconds > 0);
}

export function configuredProfileIds(context: Pick<ScenarioContext, 'config'>): string[] {
  const rawIds = selectorsToProfiles(context.config.profileSelectors);
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const raw of rawIds) {
    const clean = raw.replace(/^@+/u, '').trim().toLowerCase();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      ids.push(clean);
    }
  }
  const activeClean = (extractProfileFromSelector(context.config.activeProfileId)
    || context.config.activeProfileId?.replace(/^@+/u, '').trim().toLowerCase()) || '';
  if (context.config.profileMode === 'single') {
    return [activeClean || ids[0] || 'active-profile'];
  }
  return ids.length > 0
    ? ids
    : [activeClean || 'active-profile'];
}

export interface StartupInstagramPreflightDependencies {
  resolveActiveProfile(): Promise<string | null>;
  isQuarantined(profileId: string): boolean;
  switchToProfile(profileId: string): Promise<void>;
  readActiveProfile(profileId: string): Promise<string | null>;
  auditProfile(profileKey: string, profileId: string): Promise<void>;
  checkCancelled?(): void;
  onQuarantined?(profileId: string): void;
  onAuditFailure?(profileKey: string, profileId: string, reason: string, identityConfirmed: boolean): void;
}

export interface StartupInstagramPreflightResult {
  auditedProfileIds: Set<string>;
  failedProfiles: Map<string, { reason: string; identityConfirmed: boolean }>;
}

/** Verify every selected account before warmup; isolate failures to that profile. */
export async function auditSelectedProfilesBeforeWarmup(
  profileIds: string[],
  dependencies: StartupInstagramPreflightDependencies,
): Promise<StartupInstagramPreflightResult> {
  const audited = new Set<string>();
  const failedProfiles = new Map<string, { reason: string; identityConfirmed: boolean }>();
  const recordFailure = (profileKey: string, profileId: string, reason: string, identityConfirmed: boolean) => {
    const failure = { reason, identityConfirmed };
    failedProfiles.set(profileId, failure);
    failedProfiles.set(profileKey, failure);
    dependencies.onAuditFailure?.(profileKey, profileId, reason, identityConfirmed);
  };
  for (const rawProfileId of profileIds) {
    dependencies.checkCancelled?.();
    const profileKey = normalizePreflightProfileId(rawProfileId);
    let targetProfile = profileKey;
    if (profileKey === 'active-profile') {
      try {
        targetProfile = normalizePreflightProfileId(await dependencies.resolveActiveProfile() ?? '');
      } catch (error) {
        dependencies.checkCancelled?.();
        const reason = `Could not resolve active profile: ${error instanceof Error ? error.message : String(error)}`;
        recordFailure(profileKey, profileKey, reason, false);
        continue;
      }
    }
    if (!targetProfile || targetProfile === 'active-profile') {
      recordFailure(profileKey, profileKey, `Could not identify selected profile ${profileKey}.`, false);
      continue;
    }
    if (dependencies.isQuarantined(targetProfile)) {
      dependencies.onQuarantined?.(targetProfile);
      continue;
    }
    if (profileKey !== 'active-profile') {
      try {
        await dependencies.switchToProfile(targetProfile);
      } catch (error) {
        dependencies.checkCancelled?.();
        recordFailure(profileKey, targetProfile, `Could not switch to selected profile: ${error instanceof Error ? error.message : String(error)}`, false);
        continue;
      }
    }

    dependencies.checkCancelled?.();
    let confirmedProfile = '';
    try {
      confirmedProfile = normalizePreflightProfileId(await dependencies.readActiveProfile(targetProfile) ?? '');
    } catch (error) {
      dependencies.checkCancelled?.();
      recordFailure(profileKey, targetProfile, `Could not confirm active profile: ${error instanceof Error ? error.message : String(error)}`, false);
      continue;
    }
    if (confirmedProfile !== targetProfile) {
      recordFailure(profileKey, targetProfile, `Selected profile @${targetProfile} was not confirmed (observed @${confirmedProfile || 'unknown'}).`, false);
      continue;
    }

    try {
      await dependencies.auditProfile(profileKey, targetProfile);
    } catch (error) {
      dependencies.checkCancelled?.();
      recordFailure(profileKey, targetProfile, error instanceof Error ? error.message : String(error), true);
      continue;
    }
    audited.add(profileKey);
    audited.add(targetProfile);
  }
  return { auditedProfileIds: audited, failedProfiles };
}

function normalizePreflightProfileId(profileId: string): string {
  return profileId.replace(/^@+/u, '').trim().toLowerCase();
}

export function hasExactVisibleInstagramProfileHeader(xml: string, profileId: string): boolean {
  const expectedProfileId = normalizePreflightProfileId(profileId);
  if (!expectedProfileId) return false;
  return parseXmlNodes(xml).some(node =>
    node.name === 'user-switch-title-button'
    && node.visible
    && normalizePreflightProfileId(node.label) === expectedProfileId,
  );
}

async function auditInitialInstagramPicker(context: ScenarioContext) {
  const { driver } = context;
  const signal = AbortSignal.any([context.signal, AbortSignal.timeout(1_200_000)]);
  const requireInstagramForeground = async () => {
    signal.throwIfAborted();
    if (process.env.LOCAL_IPHONE_EDITION === '1') {
      await waitForInstagramForeground(driver);
      signal.throwIfAborted();
      return;
    }
    if ((await activeAppInfo(driver)).bundleId !== 'com.burbn.instagram') {
      throw new Error('Instagram picker audit stopped because Instagram is not foregrounded; no device gesture was sent.');
    }
  };
  const click = async (selector: string) => {
    await requireInstagramForeground();
    const element = await driver.$(selector);
    if (!await element.isDisplayed()) throw new Error(`Instagram picker control is not visible: ${selector}`);
    await requireInstagramForeground();
    await element.click();
  };
  await requireInstagramForeground();
  await dismissInstagramAccountPopover(context);
  const profileTab = await driver.$('~profile-tab');
  if (!await profileTab.isDisplayed().catch(() => false)) {
    throw new Error('Instagram profile tab is not visible; picker audit stopped before any gesture.');
  }
  await click('~profile-tab');
  if (process.env.LOCAL_IPHONE_EDITION === '1') {
    const expected = normalizePreflightProfileId(context.config.activeProfileId);
    const readActive = async () => normalizePreflightProfileId(await detectActiveInstagramProfile(context, expected) ?? '');
    let observed = await readActive();
    if (expected && observed && observed !== expected) {
      await ensureActiveProfile(context, expected, { skipSafeLanding: true });
      observed = await readActive();
    }
    await requireInstagramForeground();
    if (!expected || observed !== expected) {
      throw new Error(`Instagram active account did not confirm configured account @${expected}.`);
    }
  } else {
    await driver.waitUntil(async () => {
      await requireInstagramForeground();
      return hasExactVisibleInstagramProfileHeader(await driver.getPageSource(), context.config.activeProfileId);
    }, {
      timeout: 12_000,
      interval: 500,
      timeoutMsg: `Instagram profile header did not confirm configured account @${normalizePreflightProfileId(context.config.activeProfileId)}.`,
    });
  }
  context.log('info', `[Media Preflight] Active account exactly confirms @${normalizePreflightProfileId(context.config.activeProfileId)} before opening the Reel picker.`);
  await click('~profile-add-button');
  await click('~creation-reel');
  if (process.env.LOCAL_IPHONE_EDITION === '1') {
    const profileForDraftCheck = normalizePreflightProfileId(context.config.activeProfileId);
    const unresolved = profileForDraftCheck && context.videoVault
      ? await context.videoVault.getUnresolvedPublicationAttempt(profileForDraftCheck).catch(() => null)
      : null;
    const hasPostSubmitRisk = unresolved && (unresolved.state === 'submitting' || unresolved.state === 'submitted_unknown');
    if (!hasPostSubmitRisk) {
      await delay(1_200, signal);
      const startNewBtn = await firstDisplayedSelector(driver, [
        '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Start New Video" OR label == "Start New Video" OR name == "Начать новое видео" OR label == "Начать новое видео") AND visible == 1',
      ]);
      if (startNewBtn) {
        context.log('warn', '[Media Preflight] Сбрасываю незавершённый локальный черновик редактора (нет незакрытых Share-попыток) -> Start New Video.');
        await clickDisplayed(driver, startNewBtn, 4_000);
        await delay(1_500, signal);
      }
    }
  }
  try {
    await requireInstagramForeground();
    await selectInstagramVideoPicker(driver, context.config.photosInventoryScope);
    await driver.waitUntil(async () => !!readInstagramPickerViewport(await driver.getPageSource()), {
      timeout: 15_000, interval: 500, timeoutMsg: 'Instagram picker did not open.',
    });
    if (process.env.LOCAL_IPHONE_EDITION === '1') {
      const localPrefix = await collectVerifiedNewestPickerPrefix(driver, signal, context.config.photosInventoryScope);
      if (localPrefix.reason === 'Verified newest-media prefix (visible ordinal zero).') {
        return localPrefix;
      }
      context.log('warn', `[Media Preflight] Быстрая проверка начала picker: ${localPrefix.reason}`);
      return localPrefix;
    }
    const result = await collectInstagramPickerInventory(driver, signal, 500, progress => {
      if (progress.pages % 20 === 0) context.setCurrentAction?.(`Полный обход Instagram picker: ${progress.tiles} элементов, ${progress.percent ?? '—'}%`);
    }, context.config.photosInventoryScope);
    requireCompleteVideoPicker(result, context.photosInventory?.expectedCount ?? -1,
      context.config.photosInventoryScope, context.photosInventory?.sourceTotalCount);
    return result;
  } finally {
    if ((await activeAppInfo(driver)).bundleId === 'com.burbn.instagram') {
      const page = await driver.getPageSource().catch(() => '');
      if (hasUnresolvedInstagramDraftPrompt(page)) {
        context.log('warn', '[Media Preflight] Незавершённый Reel-черновик сохранён; cleanup не нажимает кнопки поверх диалога.');
      } else {
        const close = await driver.$('~gallery-close-button');
        if (await close.isDisplayed().catch(() => false)) {
          await requireInstagramForeground();
          await close.click();
        }
      }
    }
  }
}
