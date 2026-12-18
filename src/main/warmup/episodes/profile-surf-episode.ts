import type { Episode, EpisodeContext, EpisodeResult, SurfaceKind } from '../episode-types.js';
import { getCurrentSurface, goTo, type Surface } from '../surface-navigator.js';

function toSurfaceKind(surface: Surface | 'unknown'): SurfaceKind {
  if (surface === 'profile-self' || surface === 'profile-other') return 'profile';
  if (surface === 'post-detail') return 'unknown';
  return surface;
}
import { classifyInstagramScreen } from '../../screen-classifier.js';
import { instagramSelectors } from '../../scenarios/instagram-selectors.js';
import {
  clickDisplayed,
  delay,
  firstDisplayedSelector,
  getValidatedWindowSize,
  recordScenarioAction,
  tapPoint,
  throwIfAborted,
  waitForWarmupDwell,
} from '../../scenarios/context.js';
import { lognormalSample } from '../humanize.js';
import { registerAction } from '../engagement-model.js';

export class ProfileSurfEpisode implements Episode {
  readonly kind = 'profile-surf' as const;

  async execute(ctx: EpisodeContext): Promise<EpisodeResult> {
    const { scenarioContext, persona, rng, directorState } = ctx;
    const startTime = Date.now();
    let steps = 0;
    const actionsPerformed: Array<{ action: string; target?: string }> = [];

    const windowSize = await getValidatedWindowSize(scenarioContext.driver);
    if (!windowSize) {
      scenarioContext.log?.('warn', '[ProfileSurfEpisode] Screen geometry unavailable; skipping coordinate gestures.');
      return { kind: 'profile-surf', steps, elapsedSec: 0, videosWatchedCount: 0, actionsPerformed, exitReason: 'degraded_surface', newSurface: 'unknown', isFailure: true, failureReason: 'invalid_screen_geometry' };
    }
    const { width, height } = windowSize;

    // 0. Ensure we actually open a creator profile before interacting with profile elements
    let screenCheck = await classifyInstagramScreen(scenarioContext.driver);
    if (screenCheck.screen !== 'creator-profile') {
      const authorBtn = await firstDisplayedSelector(scenarioContext.driver, [
        instagramSelectors.reels.authorName,
        '~feed-item-header-user-button',
        instagramSelectors.home.authorButton,
        '-ios predicate string:type == "XCUIElementTypeButton" AND (name BEGINSWITH "Post by " OR label BEGINSWITH "Post by " OR name BEGINSWITH "Reel by " OR label BEGINSWITH "Публикация от " OR name CONTAINS[c] "author" OR label CONTAINS[c] "Профиль автора") AND visible == 1',
      ]);
      if (authorBtn) {
        await clickDisplayed(scenarioContext.driver, authorBtn, 3_000).catch(() => {});
        await delay(1_500, scenarioContext.signal);
        screenCheck = await classifyInstagramScreen(scenarioContext.driver);
      }
    }

    if (screenCheck.screen !== 'creator-profile') {
      scenarioContext.log?.('info', '[ProfileSurfEpisode] No creator profile reachable from current surface -> skipping cleanly');
      const currentSurface = await getCurrentSurface(scenarioContext);
      return {
        kind: 'profile-surf',
        steps,
        elapsedSec: 0,
        videosWatchedCount: 0,
        actionsPerformed,
        exitReason: 'degraded_surface',
        newSurface: toSurfaceKind(currentSurface),
        isFailure: true,
        failureReason: 'no_creator_profile_available',
      };
    }

    scenarioContext.log?.('info', '[ProfileSurfEpisode] Browsing creator profile');
    scenarioContext.setCurrentAction?.('Просмотр профиля автора', 15);

    // 1. Dwell on profile header and stats (bio, follower count)
    const headerDwell = lognormalSample(4.5 * persona.attention, 0.3, rng, 2, 8);
    await waitForWarmupDwell(scenarioContext, headerDwell * 1_000, ctx.sliceDeadlineMs);
    steps++;

    // 2. Scroll profile grid slightly
    await scenarioContext.driver.performActions([{
      type: 'pointer',
      id: 'profile-grid-scroll',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.70) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 60 },
        { type: 'pointerMove', duration: 300, x: Math.round(width * 0.5), y: Math.round(height * 0.40) },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await scenarioContext.driver.releaseActions();
    await delay(1_500, scenarioContext.signal);
    steps++;

    // 3. 40% chance to tap Reels tab in profile
    if (rng() < 0.40) {
      const reelsTab = await firstDisplayedSelector(scenarioContext.driver, [
        instagramSelectors.profile.reelsTab,
        '-ios predicate string:type == "XCUIElementTypeButton" AND name != "reels-tab" AND (name CONTAINS[c] "clips" OR label CONTAINS[c] "Reels") AND visible == 1',
      ]);
      if (reelsTab) {
        scenarioContext.log?.('info', '[ProfileSurfEpisode] Tapping creator Reels tab');
        await clickDisplayed(scenarioContext.driver, reelsTab, 3_000);
        await delay(1_500, scenarioContext.signal);
        steps++;
      }
    }

    // 4. Open first actual post / reel thumbnail on profile (never tap mutuals/header rows)
    const firstItem = await firstDisplayedSelector(scenarioContext.driver, [
      instagramSelectors.profile.firstReel,
      '-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeCell") AND (name == "media-thumbnail-cell" OR label CONTAINS[c] "Video by" OR label CONTAINS[c] "Reel by" OR label CONTAINS[c] "Photo by" OR label CONTAINS[c] "Видео" OR label CONTAINS[c] "Публикац") AND visible == 1',
    ]);

    if (firstItem) {
      await clickDisplayed(scenarioContext.driver, firstItem, 3_000);
      await delay(2_000, scenarioContext.signal);
      const postDwell = lognormalSample(5 * persona.attention, 0.35, rng, 3, 10);
      scenarioContext.setCurrentAction?.('Просмотр публикации профиля', postDwell);
      const opened = await classifyInstagramScreen(scenarioContext.driver);
      if (opened.screen === 'reels-player' || opened.screen === 'post-detail') {
        await waitForWarmupDwell(scenarioContext, postDwell * 1_000, ctx.sliceDeadlineMs, opened.screen === 'reels-player');
      }

      // Return back to creator profile
      const backBtn = await firstDisplayedSelector(scenarioContext.driver, [
        ...instagramSelectors.search.backButton,
      ]);
      if (backBtn) {
        await clickDisplayed(scenarioContext.driver, backBtn, 3_000);
      } else {
        await tapPoint(scenarioContext.driver, Math.round(width * 0.08), Math.round(height * 0.06));
      }
      await delay(1_500, scenarioContext.signal);
      steps += 2;
    }

    // Return cleanly from creator profile or any opened mutual/followers sheet to a main tab surface
    for (let popAttempt = 0; popAttempt < 3; popAttempt += 1) {
      const screen = (await classifyInstagramScreen(scenarioContext.driver)).screen;
      if (screen !== 'creator-profile' && screen !== 'overlay-sheet') break;
      if (screen === 'overlay-sheet') {
        await scenarioContext.driver.performActions([{
          type: 'pointer',
          id: 'profile-surf-sheet-dismiss',
          parameters: { pointerType: 'touch' },
          actions: [
            { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.45) },
            { type: 'pointerDown', button: 0 },
            { type: 'pause', duration: 100 },
            { type: 'pointerMove', duration: 300, x: Math.round(width * 0.5), y: Math.round(height * 0.90) },
            { type: 'pointerUp', button: 0 },
          ],
        }]).catch(() => {});
        await scenarioContext.driver.releaseActions().catch(() => {});
        await delay(900, scenarioContext.signal);
        continue;
      }
      const backBtn = await firstDisplayedSelector(scenarioContext.driver, [
        ...instagramSelectors.search.backButton,
        '~Back',
        '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Back" OR label == "Back" OR name == "Назад" OR label == "Назад") AND visible == 1',
      ]);
      if (backBtn) {
        await clickDisplayed(scenarioContext.driver, backBtn, 3_000).catch(() => {});
      } else {
        await tapPoint(scenarioContext.driver, Math.round(width * 0.08), Math.round(height * 0.06)).catch(() => {});
      }
      await delay(1_200, scenarioContext.signal);
    }

    let currentSurface = await getCurrentSurface(scenarioContext);
    if (currentSurface === 'profile-other' || currentSurface === 'unknown') {
      const nav = await goTo(scenarioContext, 'reels');
      if (nav.success) currentSurface = 'reels';
    }

    directorState.profilesInspectedCount = (directorState.profilesInspectedCount ?? 0) + 1;
    registerAction(directorState, 'profile_view', {
      episode: 'profile-surf',
      target: 'creator_profile',
      log: scenarioContext.log,
    });
    actionsPerformed.push({ action: 'profile_surf' });
    await recordScenarioAction(scenarioContext, 'CREATOR_INSPECT', 'profile-surf');

    const elapsedSec = Math.round((Date.now() - startTime) / 1000);
    return {
      kind: 'profile-surf',
      steps,
      elapsedSec,
      videosWatchedCount: 1,
      actionsPerformed,
      exitReason: 'completed',
      newSurface: toSurfaceKind(currentSurface),
    };
  }
}
