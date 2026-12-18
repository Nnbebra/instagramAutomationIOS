import type { Episode, EpisodeContext, EpisodeResult } from '../episode-types.js';
import { ensureSurface, goTo } from '../surface-navigator.js';
import { instagramSelectors } from '../../scenarios/instagram-selectors.js';
import {
  clickDisplayed,
  delay,
  firstDisplayedSelector,
  getValidatedWindowSize,
  getCachedPageSource,
  invalidatePageSourceCache,
  recordScenarioAction,
  tapPoint,
  throwIfAborted,
  waitForWarmupDwell,
} from '../../scenarios/context.js';
import { dismissAnyActiveOverlay } from '../../scenarios/publish-dialog-handler.js';
import { dismissReelsOverlay } from '../../scenarios/reels-state-machine.js';
import { humanTapCoordinates, lognormalSample } from '../humanize.js';
import { registerAction } from '../engagement-model.js';
import { withUiWatchdog } from '../../ui-watchdog.js';
import { evaluateScreenFromXml } from '../../screen-assert.js';
import { verifyLikeAction } from '../../action-verifier.js';

export interface HomeFeedEpisodeOptions {
  maxPosts?: number;
  maxDurationSec?: number;
}

export class HomeFeedEpisode implements Episode {
  readonly kind = 'home-feed' as const;

  constructor(private readonly options: HomeFeedEpisodeOptions = {}) {}

  async execute(ctx: EpisodeContext): Promise<EpisodeResult> {
    const { scenarioContext, persona, mood, rng, sliceDeadlineMs, directorState } = ctx;
    const startTime = Date.now();
    let steps = 0;
    let postsViewed = 0;
    const actionsPerformed: Array<{ action: string; target?: string }> = [];

    // 1. Transition to Home
    const onHome = await ensureSurface(scenarioContext, 'home');
    if (!onHome) {
      scenarioContext.log?.('warn', '[HomeFeedEpisode] Failed to land on home surface -> aborting episode');
      return {
        kind: 'home-feed',
        steps,
        elapsedSec: 0,
        videosWatchedCount: 0,
        actionsPerformed,
        exitReason: 'degraded_surface',
        newSurface: 'unknown',
        isFailure: true,
        failureReason: 'could_not_navigate_to_home',
      };
    }

    const maxPosts = this.options.maxPosts ?? Math.max(2, Math.min(8, Math.round(persona.homebodyTrait * (2 + 3 * (rng() + rng())))));
    const maxDurationSec = this.options.maxDurationSec ?? Math.round(45 * persona.attention * mood.patience);
    // Anchor episode budget AFTER navigation completes so slow surface transitions never starve the loop to 0 items
    const deadlineMs = Math.min(sliceDeadlineMs, Date.now() + maxDurationSec * 1_000);

    const windowSize = await getValidatedWindowSize(scenarioContext.driver);
    if (!windowSize) {
      scenarioContext.log?.('warn', '[HomeFeedEpisode] Screen geometry unavailable; skipping coordinate gestures.');
      return { kind: 'home-feed', steps, elapsedSec: 0, videosWatchedCount: 0, actionsPerformed, exitReason: 'degraded_surface', newSurface: 'unknown', isFailure: true, failureReason: 'invalid_screen_geometry' };
    }
    const { width, height } = windowSize;

    for (let postIdx = 0; postIdx < maxPosts; postIdx++) {
      throwIfAborted(scenarioContext.signal);
      if (Date.now() >= deadlineMs) break;

      const dismissed = await dismissAnyActiveOverlay(scenarioContext, 1).catch(() => 0);
      if (dismissed) invalidatePageSourceCache(scenarioContext.driver);

      // 2. Read page source to identify content type (photo/carousel/video/ad)
      const pageSource = await withUiWatchdog(scenarioContext, 'home feed pageSource', async () =>
        getCachedPageSource(scenarioContext.driver, 450),
      );

      const confirmedAt = Date.now();
      // Detect "You're all caught up" or empty state
      if (pageSource.includes('Вы просмотрели все новые публикации') || pageSource.includes("You're all caught up")) {
        scenarioContext.log?.('info', "[HomeFeedEpisode] Reached 'All caught up' mark -> concluding home feed");
        break;
      }

      if (evaluateScreenFromXml(pageSource, 'home-feed')?.passed !== true
        || !/feed-item-header-|feed-item-media|feed-media|feed-post/iu.test(pageSource)) break;

      // Ad detection in home feed (match explicit visible ad labels, never internal Explore cell identifiers)
      const isAd = /(?:name|label)="(?:Реклама|Sponsored)"/u.test(pageSource);
      if (isAd) {
        scenarioContext.log?.('info', `[HomeFeedEpisode] Ad detected on post #${postIdx + 1} -> skipping without click`);
        await recordScenarioAction(scenarioContext, 'AD_SKIPPED', 'home');
      } else {
        // Organic post dwell: 3-10 seconds
        const dwellSec = lognormalSample(5 * persona.attention, 0.35, rng, 2, 14);
        scenarioContext.setCurrentAction?.(`Просмотр публикации #${postIdx + 1} в ленте`, dwellSec);
        scenarioContext.log?.('info', `[HomeFeedEpisode] Viewing post #${postIdx + 1} for ${dwellSec}s`);
        if (!await waitForWarmupDwell(scenarioContext, dwellSec * 1_000, deadlineMs, false, confirmedAt)) break;
        postsViewed++;
        if (Date.now() >= deadlineMs) break;

        const isQuietPostSwap = scenarioContext.config.enableLiveInteractions === false
          || scenarioContext.enduranceConfig?.interactionMode === 'validate-only' || Boolean(directorState.postSwapQuietUntilMs && Date.now() < directorState.postSwapQuietUntilMs);

        // Carousel interaction (swipe horizontal if indicator visible)
        const isCarousel = pageSource.includes('carousel-indicator') || pageSource.includes('carousel') || pageSource.includes('Слайд');
        if (isCarousel && rng() < 0.45) {
          scenarioContext.log?.('info', '[HomeFeedEpisode] Swiping carousel slide horizontally');
          await scenarioContext.driver.performActions([{
            type: 'pointer',
            id: 'carousel-swipe',
            parameters: { pointerType: 'touch' },
            actions: [
              { type: 'pointerMove', duration: 0, x: Math.round(width * 0.80), y: Math.round(height * 0.45) },
              { type: 'pointerDown', button: 0 },
              { type: 'pause', duration: 60 },
              { type: 'pointerMove', duration: 250, x: Math.round(width * 0.20), y: Math.round(height * 0.45) },
              { type: 'pointerUp', button: 0 },
            ],
          }]);
          await scenarioContext.driver.releaseActions();
          registerAction(directorState, 'carousel_swipe', {
            episode: 'home-feed',
            target: `post_${postIdx + 1}`,
            log: scenarioContext.log,
          });
          actionsPerformed.push({ action: 'carousel_swipe' });
          await recordScenarioAction(scenarioContext, 'CAROUSEL_SWIPE', 'home-feed');
          steps++;
          await delay(2_000, scenarioContext.signal);
        }

        // Like probability (conservative in home: 12-25%, suppressed during post-swap quiet ritual)
        const likeProb = isQuietPostSwap ? 0 : (0.18 * persona.likeiness * mood.energy);
        const likeRoll = rng();
        if (likeProb > 0 && likeRoll < likeProb) {
          const likeBtn = await firstDisplayedSelector(scenarioContext.driver, [
            instagramSelectors.home.likeButton,
            '~like-button',
          ]);
          if (likeBtn) {
            await clickDisplayed(scenarioContext.driver, likeBtn, 3_000);
            registerAction(directorState, 'post_like', {
              episode: 'home-feed',
              target: `post_${postIdx + 1}`,
              prob: likeProb,
              roll: likeRoll,
              log: scenarioContext.log,
            });
            actionsPerformed.push({ action: 'post_like' });
            await recordScenarioAction(scenarioContext, 'POST_LIKE', 'home-feed');
            steps++;
            await delay(1_000, scenarioContext.signal);
          }
        }

        // Comment sheet peek (rare in home: 8-15%, suppressed during post-swap quiet ritual)
        const commentProb = isQuietPostSwap ? 0 : (0.10 * persona.commenterTrait);
        const commentRoll = rng();
        if (commentProb > 0 && commentRoll < commentProb) {
          const commentBtn = await firstDisplayedSelector(scenarioContext.driver, [
            instagramSelectors.home.commentButton,
            '~comment-button',
          ]);
          if (commentBtn) {
            await clickDisplayed(scenarioContext.driver, commentBtn, 3_000);
            await delay(2_000, scenarioContext.signal);
            await dismissAnyActiveOverlay(scenarioContext, 1);
            await dismissReelsOverlay(scenarioContext);
            registerAction(directorState, 'post_comments_peek', {
              episode: 'home-feed',
              target: `post_${postIdx + 1}`,
              prob: commentProb,
              roll: commentRoll,
              log: scenarioContext.log,
            });
            actionsPerformed.push({ action: 'post_comments_peek' });
            await recordScenarioAction(scenarioContext, 'COMMENTS_OPENED', 'home-feed');
            steps++;
          }
        }
      }

      if (postIdx + 1 >= maxPosts || Date.now() >= deadlineMs) break;
      invalidatePageSourceCache(scenarioContext.driver);
      // 3. Scroll down feed to next post with human curve
      const scrollAmp = 0.40 + rng() * 0.25;
      const startY = Math.round(height * 0.72);
      const endY = Math.round(startY - height * scrollAmp);
      const startX = Math.round(width * (0.48 + (rng() - 0.5) * 0.1));

      await scenarioContext.driver.performActions([{
        type: 'pointer',
        id: 'home-scroll',
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: startX, y: startY },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 70 },
          { type: 'pointerMove', duration: 320, x: startX + Math.round((rng() - 0.5) * 15), y: endY },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await scenarioContext.driver.releaseActions();
      await recordScenarioAction(scenarioContext, 'HOME_SCROLL', 'home-feed');
      steps++;
      await delay(Math.min(400, Math.max(0, deadlineMs - Date.now())), scenarioContext.signal);
    }

    const elapsedSec = Math.round((Date.now() - startTime) / 1000);
    return {
      kind: 'home-feed',
      steps,
      elapsedSec,
      videosWatchedCount: postsViewed,
      actionsPerformed,
      exitReason: 'completed',
      newSurface: 'home',
    };
  }
}
