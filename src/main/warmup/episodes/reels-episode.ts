import type { Episode, EpisodeContext, EpisodeResult } from '../episode-types.js';
import { humanDwell, humanTapCoordinates } from '../humanize.js';
import { fingerprintReelsSource } from '../../reels-gesture.js';
import { getSeenVideoGuardForProfile, isCurrentReelLikedInXml } from '../seen-video-guard.js';
import { decideReelEngagement, registerAction } from '../engagement-model.js';
import { NicheClassifierV2 } from '../../niche/classifier.js';
import { inspectLocalReelPriority } from '../../local-reel-priority.js';
import { ContentKeywordFilter } from '../../content-keyword-filter.js';
import { detectReelsAd } from '../../reels-ad-detector.js';
import { assertScreen, evaluateScreenFromXml } from '../../screen-assert.js';
import { healNavigationToReels, classifyInstagramScreenFromXml, dismissPartialModalSheet } from '../../screen-classifier.js';
import { hasSavedCollectionSheet, parseXmlNodes, isReelLikedInXml } from '../../dom/fast-xml-index.js';
import { performVerifiedReelsSwipe } from '../../scenarios/reels-swipe.js';
import { dismissReelsOverlay, enterReelsPlayer } from '../../scenarios/reels-state-machine.js';
import { dismissAnyActiveOverlay } from '../../scenarios/publish-dialog-handler.js';
import { inspectCurrentReel } from '../../scenarios/reel-inspection.js';
import {
  clickDisplayed,
  delay,
  firstDisplayedSelector,
  getCachedPageSource,
  getValidatedWindowSize,
  recordScenarioAction,
  tapPoint,
  throwIfAborted,
  waitForWarmupDwell,
} from '../../scenarios/context.js';
import { instagramSelectors } from '../../scenarios/instagram-selectors.js';
import {
  verifyLikeAction, isLikeButtonExplicitlyInactive,
  verifyRepostAction,
  verifyCommentSheetAction,
  verifyFollowAction,
} from '../../action-verifier.js';
import { isReelAlreadyLiked } from '../../scenarios/endurance-interactions.js';
import { ensureSurface } from '../surface-navigator.js';
import { isRecoverableAutomationError } from '../../network-recovery.js';
import { withUiWatchdog } from '../../ui-watchdog.js';
import { traceLiveAction } from '../../visual-qa.js';

function isSaveConfirmed(xml: string): boolean {
  const postSaveNodes = parseXmlNodes(xml);
  return hasSavedCollectionSheet(postSaveNodes) || postSaveNodes.some(node => node.visible && (
    /^(?:unsave(?:-button)?|remove from saved|saved|удалить из сохраненных|сохранено)$/iu.test(node.label || node.name)
    || (node.name === 'save-button' && /^(?:1|true|selected)$/iu.test(node.value))
  ));
}

// Offset only the first clean response after a swipe. This time is never credited
// to the warmup counter. Keep a minimum confirmed viewing interval.
export function remainingReelViewMs(plannedMs: number, firstFrameWaitMs: number): number {
  if (firstFrameWaitMs <= 0 || firstFrameWaitMs > 5_000) return plannedMs;
  return Math.max(Math.min(plannedMs, 500), plannedMs - firstFrameWaitMs);
}

export interface ReelsEpisodeOptions {
  targetReels?: number;
}

export class ReelsEpisode implements Episode {
  readonly kind = 'reels' as const;

  constructor(private readonly options: ReelsEpisodeOptions = {}) {}

  async execute(ctx: EpisodeContext): Promise<EpisodeResult> {
    const { scenarioContext, persona, mood, directorState, rng, sliceDeadlineMs } = ctx;
    const startTime = Date.now();
    let steps = 0;
    let videosWatchedCount = 0;
    let playerLost = false;
    const actionsPerformed: Array<{ action: string; target?: string }> = [];
    const stepTimingsMs: Record<string, number> = {
      overlayDismissMs: 0,
      inspectMs: 0,
      dwellMs: 0,
      engagementMs: 0,
      swipeMs: 0,
    };

    // Ensure we are on the Reels surface
    const onReels = await ensureSurface(scenarioContext, 'reels');
    if (!onReels && !(await healNavigationToReels(scenarioContext)).recovered) {
      return {
        kind: 'reels', steps, elapsedSec: 0, videosWatchedCount, actionsPerformed,
        exitReason: 'degraded_surface', newSurface: 'unknown', isFailure: true, failureReason: 'reels_player_unverified',
      };
    }

    // Determine target reels for this episode: 3-9 reels modulated by persona
    const baseReels = this.options.targetReels ?? Math.max(2, Math.min(9, Math.round(persona.reelsAddiction * (2 + 3 * (rng() + rng())))));
    const keywordFilter = new ContentKeywordFilter(scenarioContext.config.testKeywords);
    const classifier = new NicheClassifierV2(scenarioContext.config.testKeywords);
    const seenGuard = getSeenVideoGuardForProfile(scenarioContext.profileId);
    let consecutiveSeenSkips = 0;
    let notInterestedUsedInEpisode = 0;
    const localEdition = process.env.LOCAL_IPHONE_EDITION === '1';

    let firstFrameWaitMs = 0;
    let currentXmlSource: string | undefined = undefined;

    for (let i = 0; i < baseReels; i++) {
      throwIfAborted(scenarioContext.signal);
      if (Date.now() >= sliceDeadlineMs) {
        scenarioContext.log?.('info', `[ReelsEpisode] Slice deadline reached after ${videosWatchedCount} reels`);
        break;
      }

      const tOverlay0 = Date.now();
      if (!currentXmlSource) {
        currentXmlSource = await withUiWatchdog(scenarioContext, 'episode frame', () => getCachedPageSource(scenarioContext.driver, 400));
      }
      const frameReceivedAt = Date.now();
      const screenVerdict = classifyInstagramScreenFromXml(currentXmlSource || '');

      // Only dismiss overlays if overlay markers actually exist in XML
      const hasOverlayMarkers = /XCUIElementTypeAlert|XCUIElementTypeSheet|Use the audio|Использовать аудио|Try it|Не сейчас|Not Now|Cancel|Отмена/iu.test(currentXmlSource || '');
      if (hasOverlayMarkers) {
        await dismissReelsOverlay(scenarioContext).catch(() => {});
        await dismissAnyActiveOverlay(scenarioContext, 1).catch(() => {});
        if (localEdition) currentXmlSource = undefined;
      }
      const overlayMs = Date.now() - tOverlay0;
      stepTimingsMs.overlayDismissMs = (stepTimingsMs.overlayDismissMs ?? 0) + overlayMs;

      // Fast in-memory pre-check: verify reels-player
      if (screenVerdict.screen !== 'reels-player') {
        const preCheck = await assertScreen(scenarioContext, 'reels-player');
        if (!preCheck.passed) {
          scenarioContext.log?.('warn', `[ReelsEpisode] Off reels-player (${preCheck.detail}) -> healing`);
          const heal = await healNavigationToReels(scenarioContext);
          if (!heal.recovered) {
            scenarioContext.log?.('error', '[ReelsEpisode] Self-healing failed -> ending episode');
            playerLost = true;
            break;
          }
          currentXmlSource = undefined;
        }
      }

      if (Date.now() >= sliceDeadlineMs) {
        scenarioContext.log?.('info', `[ReelsEpisode] Slice deadline reached before inspection on reel #${i + 1}`);
        break;
      }

      // 1. Inspect current reel (reusing currentXmlSource!)
      const tInspect0 = Date.now();
      const { source } = await inspectCurrentReel(scenarioContext, keywordFilter, { initialSource: currentXmlSource });
      const sameFrame = currentXmlSource === source;
      const confirmedAt = sameFrame ? frameReceivedAt : Date.now();
      currentXmlSource = source;
      const nodes = parseXmlNodes(source);
      if (!evaluateScreenFromXml(source, 'reels-player')?.passed) {
        playerLost = true;
        break;
      }
      const currentFingerprint = fingerprintReelsSource(source);

      // Seen-video guard: never re-watch or re-like an already watched/liked video
      if (
        (seenGuard.hasSeen(currentFingerprint) || isCurrentReelLikedInXml(source))
        && consecutiveSeenSkips < 3
      ) {
        consecutiveSeenSkips += 1;
        scenarioContext.log?.(
          'info',
          `[ReelsEpisode] ⏭️ Видео уже просмотрено или лайкнуто ранее (пропуск ${consecutiveSeenSkips}/3) -> мгновенный свайп вперёд`,
        );
        const skipTransition = await performVerifiedReelsSwipe(
          scenarioContext,
          `reel_seen_skip_${Date.now()}_${i + 1}`,
          2,
          source,
        );
        firstFrameWaitMs = skipTransition.firstFrameWaitMs ?? 0;
        currentXmlSource = skipTransition.afterSource;
        steps += skipTransition.attempts;
        if (skipTransition.playerAvailable === false) {
          playerLost = true;
          break;
        }
        if (localEdition && await scenarioContext.onWarmupCycleProgress?.(i + 1, baseReels, false)) break;
        continue;
      }
      consecutiveSeenSkips = 0;
      seenGuard.markSeen(currentFingerprint, false);

      const legacy = classifier.classify(source);
      const local = localEdition ? inspectLocalReelPriority(source) : null;
      const verdict = local ? {
        ...legacy,
        tier: local.tier,
        subType: local.tier === legacy.tier ? legacy.subType : undefined,
        confidence: local.language === 'unverified' ? 0.35 : 0.85,
        languageUnverified: local.language === 'unverified',
      } : legacy;
      const inspectMs = Date.now() - tInspect0;
      stepTimingsMs.inspectMs = (stepTimingsMs.inspectMs ?? 0) + inspectMs;

      // 2. Ad Detection
      const ad = detectReelsAd(source);
      if (ad.isAd) {
        scenarioContext.log?.('info', `[ReelsEpisode] Ad detected (${ad.markers.join(', ')}) -> instant skip`);
        await recordScenarioAction(scenarioContext, 'AD_SKIPPED', 'reels');
        const tSwipeAd0 = Date.now();
        const transition = await performVerifiedReelsSwipe(scenarioContext, `reel_ad_${Date.now()}`, 2, source);
        firstFrameWaitMs = transition.firstFrameWaitMs ?? 0;
        currentXmlSource = transition.afterSource;
        stepTimingsMs.swipeMs = (stepTimingsMs.swipeMs ?? 0) + (Date.now() - tSwipeAd0);
        steps += transition.attempts;
        if (transition.playerAvailable === false) {
          playerLost = true;
          break;
        }
        if (localEdition && await scenarioContext.onWarmupCycleProgress?.(i + 1, baseReels, false)) break;
        continue;
      }

      // Count all non-ad reels toward feed health & non-P1 streak so starved feeds
      // with short/uncaptioned non-target reels properly trigger CS2 niche searches.
      directorState.feedHealthEstimator?.recordVerdict(verdict);
      if (verdict.tier === 'english-cs2') {
        directorState.consecutiveP1Streak += 1;
        directorState.videosSinceLastPriority1 = 0;
      } else {
        directorState.consecutiveP1Streak = 0;
        directorState.videosSinceLastPriority1 += 1;
      }
      if ((!local || local.language !== 'unverified') && scenarioContext.sessionStateStore && scenarioContext.profileId) {
        await scenarioContext.sessionStateStore.recordContentTier?.(scenarioContext.profileId, verdict.tier);
      }

      // 3. Bound viewing time to the phase deadline in the local edition.
      const dwell = humanDwell(
        verdict.tier,
        persona.attention,
        mood.patience,
        scenarioContext.adaptiveWarmupPlan?.dwellMultiplierP1 ?? 1.0,
        rng,
        verdict.subType,
      );

      if (verdict.tier === 'english-general' && scenarioContext.adaptiveWarmupPlan?.dwellMultiplierP2) {
        dwell.viewDurationSec = Math.round(dwell.viewDurationSec * scenarioContext.adaptiveWarmupPlan.dwellMultiplierP2);
      }

      // Fast-rejection for non-target streaks: when feed is already serving 3+ non-target reels in a row,
      // keep dwell ultra-short (1-2s) so Instagram receives zero retention on irrelevant content.
      if (verdict.tier === 'non-target' && (directorState.videosSinceLastPriority1 ?? 0) >= 3) {
        dwell.viewDurationSec = Math.min(dwell.viewDurationSec, rng() < 0.65 ? 1 : 2);
      }

      const graceMs = localEdition ? 0 : 10_000;
      const maxRemainingSliceSec = Math.max(0, Math.floor((sliceDeadlineMs + graceMs - Date.now()) / 1_000));
      if (maxRemainingSliceSec === 0) break;
      const dwellSec = Math.min(dwell.viewDurationSec, maxRemainingSliceSec);
      const plannedMs = Math.round(dwellSec * 1000);
      const viewMs = localEdition && sameFrame && !hasOverlayMarkers
        ? remainingReelViewMs(plannedMs, firstFrameWaitMs) : plannedMs;
      scenarioContext.setCurrentAction?.(
        `Просмотр Reels [${verdict.tier}]${dwell.isRewatch ? ' (Loop rewatch)' : ''}`,
        Math.ceil(viewMs / 1000),
      );
      scenarioContext.log?.(
        'info',
        `[ReelsEpisode] Reel #${i + 1}: tier=${verdict.tier} (subType=${verdict.subType ?? 'none'}, conf=${verdict.confidence.toFixed(2)}${local ? `, lang=${local.language}, reason=${local.reason}` : ''}) dwell=${dwellSec}s${dwell.isRewatch ? ' (rewatch loop)' : ''}`,
      );

      const tDwell0 = Date.now();
      if (!await waitForWarmupDwell(scenarioContext, viewMs, sliceDeadlineMs, true, localEdition ? confirmedAt : tDwell0)) break;
      const dwellMs = Date.now() - tDwell0;
      stepTimingsMs.dwellMs = (stepTimingsMs.dwellMs ?? 0) + dwellMs;
      videosWatchedCount++;

      // 4. Decide Engagement (skip engagement if slice deadline already exceeded or live interactions are disabled)
      const tEngage0 = Date.now();
      // KPD Booster A: Active negative-signal shaping ("Not Interested" / "Не интересует"
      // + selecting reason "Don't suggest posts from <author>" to close the follow-up modal cleanly)
      // on irrelevant reels during non-target streaks (capped at 2 per episode, never spammed).
      let hidViaNotInterested = false;
      let needsFreshSwipeBaseline = false;
      if (
        verdict.tier === 'non-target'
        && (directorState.videosSinceLastPriority1 ?? 0) >= 3
        && notInterestedUsedInEpisode < 2
        && Date.now() < sliceDeadlineMs - 6_000
        && scenarioContext.config.enableLiveInteractions !== false
        && scenarioContext.enduranceConfig?.interactionMode !== 'validate-only'
        && rng() < 0.22
      ) {
        try {
          const moreBtn = await firstDisplayedSelector(scenarioContext.driver, [
            '~more-options-button',
            '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "more-options-button" OR label == "Ещё" OR label == "More" OR label CONTAINS[c] "More options") AND visible == 1',
          ]);
          if (moreBtn) {
            needsFreshSwipeBaseline = true;
            await clickDisplayed(scenarioContext.driver, moreBtn, 2_500);
            await delay(900, scenarioContext.signal);
            const notInterestedBtn = await firstDisplayedSelector(scenarioContext.driver, [
              '-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeCell" OR type == "XCUIElementTypeStaticText") AND (label == "Not interested" OR name == "Not interested" OR label == "Не интересует" OR name == "Не интересует" OR label CONTAINS[c] "Not interested" OR label CONTAINS[c] "Не интересует") AND visible == 1',
            ]);
            if (notInterestedBtn) {
              await clickDisplayed(scenarioContext.driver, notInterestedBtn, 2_500);
              await delay(1_100, scenarioContext.signal);

              // Instagram immediately opens the "Post hidden" follow-up sheet asking WHY.
              // Select "Don't suggest posts from <author>" (name="dislike_author") via W3C tapPoint
              // which both strengthens the negative signal and cleanly closes the modal!
              const reasonXml = await scenarioContext.driver.getPageSource().catch(() => '');
              const reasonNodes = parseXmlNodes(reasonXml);
              const reasonTarget = reasonNodes.find(
                n => n.visible !== false
                  && (
                    n.name === 'dislike_author'
                    || /Don't suggest posts from|Не предлагать публикации от|Не рекомендовать публикации от/iu.test(`${n.name} ${n.label}`)
                  )
                  && n.width > 10 && n.height > 10,
              ) ?? reasonNodes.find(
                n => n.visible !== false
                  && (
                    n.name === 'uncomfortable'
                    || /made me uncomfortable|вызвала дискомфорт|неприятн/iu.test(`${n.name} ${n.label}`)
                  )
                  && n.width > 10 && n.height > 10,
              );

              if (reasonTarget) {
                await tapPoint(
                  scenarioContext.driver,
                  Math.round(reasonTarget.x + reasonTarget.width / 2),
                  Math.round(reasonTarget.y + reasonTarget.height / 2),
                );
                await delay(1_000, scenarioContext.signal);
              }

              // Safety check: if the "Post hidden" sheet is still open, tap darkened backdrop at top (50% w, 20% h)
              const postReasonXml = await scenarioContext.driver.getPageSource().catch(() => '');
              if (/ig-partial-modal-sheet-view-controller-content|Post hidden|Публикация скрыта/iu.test(postReasonXml)) {
                const { width, height } = await scenarioContext.driver.getWindowSize();
                await tapPoint(scenarioContext.driver, Math.round(width * 0.5), Math.round(height * 0.20));
                await delay(800, scenarioContext.signal);
              }

              notInterestedUsedInEpisode += 1;
              hidViaNotInterested = true;
              currentXmlSource = undefined; // force fresh XML read since Instagram hid/advanced the reel
              actionsPerformed.push({ action: 'not_interested', target: reasonTarget?.name || 'non-target' });
              scenarioContext.log?.(
                'info',
                `[ReelsEpisode] 🚫 Отправлен сигнал «Не интересует»${reasonTarget ? ` + причина (${reasonTarget.name || 'dislike_author'})` : ''} и закрыта шторка`,
              );
              steps += 1;
            } else {
              await dismissReelsOverlay(scenarioContext).catch(() => {});
            }
          }
        } catch {
          await dismissReelsOverlay(scenarioContext).catch(() => {});
        }
      }

      // KPD Booster B: Organic caption expand ("more" / "ещё") on P1 CS2 reels
      if (
        verdict.tier === 'english-cs2'
        && Date.now() < sliceDeadlineMs - 4_000
        && scenarioContext.config.enableLiveInteractions !== false
        && scenarioContext.enduranceConfig?.interactionMode !== 'validate-only'
        && rng() < 0.28
      ) {
        try {
          const viewport = await getValidatedWindowSize(scenarioContext.driver);
          const captionExpandNode = viewport && nodes.find(
            n => n.visible !== false
              && n.centerY > viewport.height * 0.47
              && n.centerY < viewport.height * 0.88
              && (n.name === 'caption-expand-button' || /\b(?:more|ещё)\b/iu.test(`${n.label}`))
              && !/more-options/iu.test(n.name),
          );
          if (captionExpandNode && captionExpandNode.width > 10 && captionExpandNode.height > 10) {
            needsFreshSwipeBaseline = true;
            await tapPoint(
              scenarioContext.driver,
              Math.round(captionExpandNode.x + captionExpandNode.width / 2),
              Math.round(captionExpandNode.y + captionExpandNode.height / 2),
            );
            await delay(1_400 + Math.round(rng() * 1_100), scenarioContext.signal);
            actionsPerformed.push({ action: 'caption_expand', target: 'english-cs2' });
            steps += 1;
          }
        } catch {}
      }

      if (
        !hidViaNotInterested && Date.now() < sliceDeadlineMs + (localEdition ? 0 : 8_000)
        && scenarioContext.config.enableLiveInteractions !== false
        && scenarioContext.enduranceConfig?.interactionMode !== 'validate-only'
      ) {
        const decision = decideReelEngagement({
          tier: verdict.tier,
          persona,
          mood,
          directorState,
          random: rng,
          isSearchProbe: false,
          languageUnverified: verdict.languageUnverified,
          subType: verdict.subType,
          isRewatch: dwell.isRewatch,
          maxFollowsPerRun: scenarioContext.config.maxFollowsPerRun ?? 2,
          currentFollowsCount: (scenarioContext.validationEventState as any)?.followsCount ?? 0,
          maxRepostsPerRun: scenarioContext.config.maxRepostsPerRun ?? 2,
          currentRepostsCount: scenarioContext.validationEventState?.repostsCount ?? 0,
          adaptivePlan: scenarioContext.adaptiveWarmupPlan,
        });

        // 5. Execute Engagement in Randomized Order
        for (const actionType of decision.actionOrder) {
          throwIfAborted(scenarioContext.signal);
          if (Date.now() >= sliceDeadlineMs + (localEdition ? 0 : 12_000)) break;
          needsFreshSwipeBaseline = true;
          try {
            if (actionType === 'like' && decision.shouldLike) {
              // Fast path: if the already-parsed Reel XML explicitly exposes a visible like-button,
              // trust the XML verdict in <1ms instead of running a 2.5s WDA likeActive miss query.
              const hasVisibleLikeInXml = nodes.some(
                n => n.visible && n.type === 'XCUIElementTypeButton' && (n.name === 'like-button' || n.name === 'unlike-button'),
              );
              const alreadyLiked = isReelLikedInXml(nodes, source) || (!hasVisibleLikeInXml && await withUiWatchdog(scenarioContext, 'like check', async () =>
                isReelAlreadyLiked(scenarioContext.driver),
              ));
              if (!alreadyLiked) {
                const { width, height } = await scenarioContext.driver.getWindowSize();
                const tap = humanTapCoordinates(Math.round(width * 0.5), Math.round(height * 0.45), persona.tapSloppinessPx ?? 4, rng);
                await scenarioContext.driver.performActions([{
                  type: 'pointer',
                  id: 'double-tap-like',
                  parameters: { pointerType: 'touch' },
                  actions: [
                    { type: 'pointerMove', duration: 0, x: tap.x, y: tap.y },
                    { type: 'pointerDown', button: 0 },
                    { type: 'pause', duration: 60 },
                    { type: 'pointerUp', button: 0 },
                    { type: 'pause', duration: 100 },
                    { type: 'pointerDown', button: 0 },
                    { type: 'pause', duration: 60 },
                    { type: 'pointerUp', button: 0 },
                  ],
                }]);
                await scenarioContext.driver.releaseActions();
                let verify = await verifyLikeAction(scenarioContext.driver, false, 1_500);
                if (!verify.verified) {
                  const likeSelector = await firstDisplayedSelector(scenarioContext.driver, [
                    instagramSelectors.reels.likeScoped,
                    instagramSelectors.reels.like,
                  ]);
                  if (likeSelector && (await isLikeButtonExplicitlyInactive(scenarioContext.driver, likeSelector))) {
                    await clickDisplayed(scenarioContext.driver, likeSelector, 2_000).catch(() => {});
                    await delay(600, scenarioContext.signal);
                    verify = await verifyLikeAction(scenarioContext.driver, false, 1_500);
                  }
                }
                if (verify.verified) {
                  registerAction(directorState, 'like', {
                    episode: 'reels',
                    target: verdict.tier,
                    log: scenarioContext.log,
                  });
                  actionsPerformed.push({ action: 'like', target: verdict.tier });
                  await recordScenarioAction(scenarioContext, 'LIKE', 'reels');
                  steps++;
                }
              }
            } else if (actionType === 'comment' && decision.shouldComment) {
              const commentBtn = await firstDisplayedSelector(scenarioContext.driver, [
                instagramSelectors.reels.commentsScoped,
                instagramSelectors.reels.comments,
              ]);
              if (commentBtn) {
                await clickDisplayed(scenarioContext.driver, commentBtn, 3_000);
                await delay(1_500, scenarioContext.signal);
                const { width, height } = await scenarioContext.driver.getWindowSize();
                // Scroll comments slightly
                await scenarioContext.driver.performActions([{
                  type: 'pointer',
                  id: 'comment-scroll',
                  parameters: { pointerType: 'touch' },
                  actions: [
                    { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.7) },
                    { type: 'pointerDown', button: 0 },
                    { type: 'pause', duration: 60 },
                    { type: 'pointerMove', duration: 300, x: Math.round(width * 0.5), y: Math.round(height * 0.45) },
                    { type: 'pointerUp', button: 0 },
                  ],
                }]);
                await scenarioContext.driver.releaseActions();
                await delay(1_200, scenarioContext.signal);
                await dismissReelsOverlay(scenarioContext);
                registerAction(directorState, 'comment', {
                  episode: 'reels',
                  target: verdict.tier,
                  log: scenarioContext.log,
                });
                actionsPerformed.push({ action: 'comments_browse', target: verdict.tier });
                await recordScenarioAction(scenarioContext, 'COMMENTS_OPENED', 'reels');
                steps++;
              }
            } else if (actionType === 'repost' && decision.shouldRepost) {
              const repostBtn = await firstDisplayedSelector(scenarioContext.driver, [
                instagramSelectors.reels.repostScoped,
                instagramSelectors.reels.repost,
              ]);
              if (repostBtn) {
                await clickDisplayed(scenarioContext.driver, repostBtn, 3_000);
                const verify = await verifyRepostAction(scenarioContext.driver, 1_500);
                if (verify.verified) {
                  registerAction(directorState, 'repost', {
                    episode: 'reels',
                    target: verdict.tier,
                    log: scenarioContext.log,
                  });
                  actionsPerformed.push({ action: 'repost', target: verdict.tier });
                  await recordScenarioAction(scenarioContext, 'REPOST', 'reels');
                  steps++;
                }
                await dismissReelsOverlay(scenarioContext);
              }
            } else if (actionType === 'follow' && decision.shouldFollow) {
              const followBtn = await firstDisplayedSelector(scenarioContext.driver, [
                instagramSelectors.reels.followScoped,
                instagramSelectors.reels.follow,
              ]);
              if (followBtn) {
                await clickDisplayed(scenarioContext.driver, followBtn, 3_000);
                const verify = await verifyFollowAction(scenarioContext.driver, 1_500);
                if (verify.verified) {
                  registerAction(directorState, 'follow', {
                    episode: 'reels',
                    target: verdict.tier,
                    log: scenarioContext.log,
                  });
                  actionsPerformed.push({ action: 'follow', target: verdict.tier });
                  await recordScenarioAction(scenarioContext, 'FOLLOW', 'reels');
                  steps++;
                }
              }
            } else if (actionType === 'save' && decision.shouldSave && !isSaveConfirmed(source)) {
              const saveBtn = await firstDisplayedSelector(scenarioContext.driver, [
                instagramSelectors.reels.saveScoped,
                instagramSelectors.reels.save,
              ]);
              if (saveBtn) {
                await clickDisplayed(scenarioContext.driver, saveBtn, 3_000);
                await delay(850, scenarioContext.signal);
                // Instagram iOS frequently pops up a full-height "Saved / Collect the posts you love / Add to collection"
                // bottom sheet right after tapping Save. Dismiss cleanly (handles full->half->backdrop tap on 7 Plus & 11 Pro Max).
                let postSaveXml = await scenarioContext.driver.getPageSource();
                const savedBeforeClosing = isSaveConfirmed(postSaveXml);
                const savedSheet = hasSavedCollectionSheet(parseXmlNodes(postSaveXml))
                  || evaluateScreenFromXml(postSaveXml, 'reels-player')?.detail === 'blocking modal sheet visible';
                if (savedSheet) {
                  const { width, height } = await scenarioContext.driver.getWindowSize();
                  const closed = await dismissPartialModalSheet(scenarioContext.driver, width, height, scenarioContext.signal);
                  if (closed) postSaveXml = await scenarioContext.driver.getPageSource();
                  playerLost = !closed;
                }
                currentXmlSource = postSaveXml;
                needsFreshSwipeBaseline = false;
                playerLost ||= evaluateScreenFromXml(postSaveXml, 'reels-player')?.passed !== true;
                if (!savedBeforeClosing && !isSaveConfirmed(postSaveXml)) {
                  scenarioContext.log('warn', '[ReelsEpisode] Instagram did not confirm the save action');
                  if (playerLost) break;
                  continue;
                }
                registerAction(directorState, 'save', {
                  episode: 'reels',
                  target: verdict.tier,
                  log: scenarioContext.log,
                });
                actionsPerformed.push({ action: 'save', target: verdict.tier });
                await recordScenarioAction(scenarioContext, 'SAVE', 'reels');
                steps++;
                if (playerLost) {
                  scenarioContext.log('warn', '[ReelsEpisode] After Save the player is still blocked; ending episode');
                  break;
                }
              }
            } else if (actionType === 'creator' && decision.shouldInspectCreator) {
              const authorBtn = await firstDisplayedSelector(scenarioContext.driver, [
                instagramSelectors.reels.authorName,
                '-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "author" OR label CONTAINS[c] "author" OR label CONTAINS[c] "Профиль") AND visible == 1',
              ]);
              if (authorBtn) {
                scenarioContext.log?.('info', `[ReelsEpisode] Inspecting creator profile for reel #${i + 1}`);
                await clickDisplayed(scenarioContext.driver, authorBtn, 3_000);
                await delay(2_000 + Math.floor(rng() * 2_000), scenarioContext.signal);
                directorState.profilesInspectedCount = (directorState.profilesInspectedCount ?? 0) + 1;
                registerAction(directorState, 'creator', {
                  episode: 'reels',
                  target: verdict.tier,
                  log: scenarioContext.log,
                });
                actionsPerformed.push({ action: 'creator_inspect', target: verdict.tier });
                await recordScenarioAction(scenarioContext, 'CREATOR_INSPECT', verdict.matchedKeywords?.[0] || 'p1_creator');
                steps++;

                // Return to Reels player
                const backBtn = await firstDisplayedSelector(scenarioContext.driver, [
                  '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "back-button" OR name == "navigation-bar-back-button" OR label == "Назад" OR name == "Назад" OR label CONTAINS[c] "Back") AND visible == 1',
                  '~back-button',
                  '~Back',
                ]);
                if (backBtn) {
                  await clickDisplayed(scenarioContext.driver, backBtn, 3_000).catch(() => {});
                } else {
                  await enterReelsPlayer(scenarioContext).catch(() => {});
                }
                await delay(1_000, scenarioContext.signal);
              }
            }
          } catch (actErr) {
            throwIfAborted(scenarioContext.signal);
            if (isRecoverableAutomationError(actErr)) throw actErr;
            if (actionType === 'save') playerLost = true;
            scenarioContext.log?.('warn', `[ReelsEpisode] Action ${actionType} notice: ${actErr instanceof Error ? actErr.message : String(actErr)}`);
            if (playerLost) break;
          }
        }
      }
      if (playerLost) break;
      const engageMs = Date.now() - tEngage0;
      stepTimingsMs.engagementMs = (stepTimingsMs.engagementMs ?? 0) + engageMs;

      // 6. Swipe to next reel (if not last in episode and within slice deadline)
      // Intentional backward swipes are disabled because swiping back to N-1
      // and then forward immediately lands back on the already-watched/liked reel N.
      let swipeMs = 0;
      if (i < baseReels - 1 && Date.now() < sliceDeadlineMs) {
        const tSwipe0 = Date.now();
        scenarioContext.setCurrentAction?.(`Свайп Reels ${i + 1}`);
        const cycleId = `reels_${Date.now()}_${i + 1}`;
        // If Not Interested + reason already replaced/hidden the reel, pass undefined baseline
        // so performVerifiedReelsSwipe captures the live post-dismiss screen instead of stale pre-hidden XML.
        const transition = await performVerifiedReelsSwipe(
          scenarioContext,
          cycleId,
          2,
          hidViaNotInterested || needsFreshSwipeBaseline ? undefined : currentXmlSource,
        );
        firstFrameWaitMs = transition.firstFrameWaitMs ?? 0;
        currentXmlSource = transition.afterSource;
        swipeMs = Date.now() - tSwipe0;
        stepTimingsMs.swipeMs = (stepTimingsMs.swipeMs ?? 0) + swipeMs;
        steps += transition.attempts;
        if (transition.playerAvailable === false) {
          playerLost = true;
          break;
        }
      }

      scenarioContext.log?.(
        'info',
        `[Timing] ep=reels reel=#${i + 1} overlay=${overlayMs}ms inspect=${inspectMs}ms planned=${plannedMs}ms offset=${plannedMs - viewMs}ms compute=${tDwell0 - confirmedAt}ms dwell=${dwellMs}ms engage=${engageMs}ms swipe=${swipeMs}ms`,
      );

      // Progress credit
      const phaseReached = await scenarioContext.onWarmupCycleProgress?.(i + 1, baseReels);
      if (localEdition && phaseReached) break;
    }

    const elapsedSec = Math.round((Date.now() - startTime) / 1000);
    return {
      kind: 'reels',
      steps,
      elapsedSec,
      videosWatchedCount,
      actionsPerformed,
      exitReason: playerLost ? 'degraded_surface' : 'completed',
      newSurface: playerLost ? 'unknown' : 'reels',
      isFailure: playerLost,
      failureReason: playerLost ? 'reels_player_unverified' : undefined,
      stepTimingsMs,
    };
  }
}
