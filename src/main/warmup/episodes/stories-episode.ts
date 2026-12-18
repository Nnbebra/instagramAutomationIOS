import type { Episode, EpisodeContext, EpisodeResult } from '../episode-types.js';
import { ensureSurface, exitStoriesViewer } from '../surface-navigator.js';
import { instagramSelectors } from '../../scenarios/instagram-selectors.js';
import { calculateResponsiveCoords, getDeviceProfile } from '../../device-profile.js';
import { parseXmlNodes } from '../../dom/fast-xml-index.js';
import { classifyInstagramScreen } from '../../screen-classifier.js';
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
import { lognormalSample } from '../humanize.js';
import { registerAction } from '../engagement-model.js';

export interface StoriesEpisodeOptions {
  maxStories?: number;
}

/**
 * Finds a visible non-self Story avatar in the top Home stories tray (y < 28%h, x >= 18%w).
 * Prevents tapping feed posts/Reels when Home is scrolled down and the tray is off-screen.
 */
export function findForeignStoryTapPointFromXml(
  xml: string,
  width: number,
  height: number,
  random: () => number = () => 0,
): { x: number; y: number } | null {
  if (!xml || xml.length < 40) return null;
  const nodes = parseXmlNodes(xml);
  const maxTrayY = Math.round(height * 0.28);
  const minForeignX = Math.round(width * 0.18);

  const candidates = nodes.filter(n => {
    if (!n.visible || !n.enabled) return false;
    if (!Number.isFinite(n.x) || !Number.isFinite(n.y) || !Number.isFinite(n.width) || !Number.isFinite(n.height)) {
      return false;
    }
    if (n.width < 36 || n.width > 140 || n.height < 36 || n.height > 150) return false;
    const cx = n.x + n.width / 2;
    const cy = n.y + n.height / 2;
    if (cy < 45 || cy > maxTrayY) return false;
    if (cx < minForeignX || cx > width - 20) return false;
    const text = `${n.name ?? ''} ${n.label ?? ''}`.toLowerCase();
    if (/your story|ваша история|add to story|добавить историю/i.test(text)) return false;
    return /story|истори|tray|reel-tray|story-ring/i.test(text);
  });

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.x - b.x);
  const distinct = candidates.filter((n, i) => !candidates.slice(0, i).some(other => Math.abs(n.centerX - other.centerX) < 20));
  const target = distinct[Math.floor(random() ** 2 * Math.min(4, distinct.length))] ?? distinct[0];
  if (!target) return null;
  return {
    x: Math.round(target.x + target.width / 2),
    y: Math.round(target.y + target.height / 2),
  };
}

export class StoriesEpisode implements Episode {
  readonly kind = 'stories' as const;

  constructor(private readonly options: StoriesEpisodeOptions = {}) {}

  async execute(ctx: EpisodeContext): Promise<EpisodeResult> {
    const { scenarioContext, persona, mood, rng, sliceDeadlineMs } = ctx;
    const startTime = Date.now();
    let steps = 0;
    let storiesWatched = 0;
    const actionsPerformed: Array<{ action: string; target?: string }> = [];

    // 1. Ensure on Home
    const onHome = await ensureSurface(scenarioContext, 'home');
    if (!onHome) {
      scenarioContext.log?.('warn', '[StoriesEpisode] Failed to land on home -> skipping stories');
      return {
        kind: 'stories',
        steps,
        elapsedSec: 0,
        videosWatchedCount: 0,
        actionsPerformed,
        exitReason: 'degraded_surface',
        newSurface: 'unknown',
        isFailure: true,
      };
    }

    const windowSize = await getValidatedWindowSize(scenarioContext.driver);
    if (!windowSize) {
      scenarioContext.log?.('warn', '[StoriesEpisode] Screen geometry unavailable; skipping coordinate gestures.');
      return { kind: 'stories', steps, elapsedSec: 0, videosWatchedCount: 0, actionsPerformed, exitReason: 'degraded_surface', newSurface: 'unknown', isFailure: true, failureReason: 'invalid_screen_geometry' };
    }
    const { width, height } = windowSize;
    const responsiveCoords = calculateResponsiveCoords(getDeviceProfile(undefined, windowSize), windowSize);

    // 2. Ensure Home is scrolled to the top so the Stories tray is actually visible
    // (otherwise tapping slot-2 coordinates hits a scrolled Home post/Reel and opens Likes/Profile!).
    let homeXml = await getCachedPageSource(scenarioContext.driver, 450);
    let storyTapPoint = findForeignStoryTapPointFromXml(homeXml, width, height, rng);
    if (!storyTapPoint) {
      const homeTab = await firstDisplayedSelector(scenarioContext.driver, [
        instagramSelectors.tabs.home,
        '~mainfeed-tab',
      ]);
      if (homeTab) {
        await clickDisplayed(scenarioContext.driver, homeTab, 2_500).catch(() => {});
      } else {
        await tapPoint(scenarioContext.driver, responsiveCoords.homeTabFallback.x, responsiveCoords.homeTabFallback.y);
      }
      invalidatePageSourceCache(scenarioContext.driver);
      await delay(1_000, scenarioContext.signal);
      homeXml = await scenarioContext.driver.getPageSource().catch(() => '');
      storyTapPoint = findForeignStoryTapPointFromXml(homeXml, width, height, rng);
    }

    if (!storyTapPoint) {
      scenarioContext.log?.('info', '[StoriesEpisode] Stories tray not visible at top of Home -> skipping cleanly without blind tap');
      return {
        kind: 'stories',
        steps,
        elapsedSec: Math.round((Date.now() - startTime) / 1000),
        videosWatchedCount: 0,
        actionsPerformed,
        exitReason: 'completed',
        newSurface: 'home',
      };
    }

    await tapPoint(scenarioContext.driver, storyTapPoint.x, storyTapPoint.y);
    invalidatePageSourceCache(scenarioContext.driver);
    await delay(420, scenarioContext.signal);
    steps++;

    // Verify we actually entered Stories viewer (never blindly tap 0.88w/0.50h on a Reel/Post where Likes button sits!).
    let postTapScreen = await classifyInstagramScreen(scenarioContext.driver).catch(() => ({ screen: 'unknown' as const }));
    if (postTapScreen.screen !== 'stories-viewer' && Date.now() + 550 < sliceDeadlineMs) {
      await delay(550, scenarioContext.signal);
      invalidatePageSourceCache(scenarioContext.driver);
      postTapScreen = await classifyInstagramScreen(scenarioContext.driver);
    }
    if (postTapScreen.screen !== 'stories-viewer') {
      scenarioContext.log?.(
        'info',
        `[StoriesEpisode] Tap landed on [${postTapScreen.screen}] instead of stories-viewer -> returning cleanly to Home`,
      );
      const homeConfirmed = postTapScreen.screen === 'home-feed' || await ensureSurface(scenarioContext, 'home');
      return {
        kind: 'stories',
        steps,
        elapsedSec: Math.round((Date.now() - startTime) / 1000),
        videosWatchedCount: 0,
        actionsPerformed,
        exitReason: homeConfirmed ? 'completed' : 'degraded_surface',
        newSurface: homeConfirmed ? 'home' : 'unknown',
        isFailure: !homeConfirmed,
      };
    }

    // How many stories to watch: 2-5
    const targetStories = this.options.maxStories ?? Math.max(1, Math.min(6, Math.round((1.5 + rng() * 3) * persona.attention * mood.patience)));

    for (let s = 0; s < targetStories; s++) {
      throwIfAborted(scenarioContext.signal);
      if (Date.now() >= sliceDeadlineMs) break;

      if (s > 0) {
        const currentCheck = await classifyInstagramScreen(scenarioContext.driver).catch(() => null);
        if (currentCheck?.screen !== 'stories-viewer') {
          scenarioContext.log?.('info', `[StoriesEpisode] Stories viewer exited naturally (now on ${currentCheck?.screen ?? 'unverified'})`);
          break;
        }
      }

      // Organic dwell per story: 2.5 - 6.5s
      const dwellSec = lognormalSample(3.8 * persona.attention, 0.35, rng, 2, 8);
      scenarioContext.setCurrentAction?.(`Просмотр Истории ${s + 1}/${targetStories}`, dwellSec);
      scenarioContext.log?.('info', `[StoriesEpisode] Watching story #${s + 1} for ${dwellSec}s`);

      // 8% chance to long-press (pause to read)
      if (sliceDeadlineMs - Date.now() > 2_500 && rng() < 0.08) {
        scenarioContext.log?.('info', '[StoriesEpisode] Natural touch: long-press to pause story');
        await scenarioContext.driver.performActions([{
          type: 'pointer',
          id: 'story-pause',
          parameters: { pointerType: 'touch' },
          actions: [
            { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.5) },
            { type: 'pointerDown', button: 0 },
            { type: 'pause', duration: 900 + Math.round(rng() * 1_400) },
            { type: 'pointerUp', button: 0 },
          ],
        }]);
        await scenarioContext.driver.releaseActions();
        registerAction(ctx.directorState, 'story_pause', {
          episode: 'stories',
          target: `story_${s + 1}`,
          log: scenarioContext.log,
        });
      }

      if (!await waitForWarmupDwell(scenarioContext, dwellSec * 1_000, sliceDeadlineMs)) break;
      storiesWatched++;
      registerAction(ctx.directorState, 'story_view', {
        episode: 'stories',
        target: `story_${s + 1}`,
        log: scenarioContext.log,
      });
      actionsPerformed.push({ action: 'story_view' });
      await recordScenarioAction(scenarioContext, 'STORY_VIEW', 'home-stories');

      if (s + 1 >= targetStories || Date.now() >= sliceDeadlineMs) break;
      invalidatePageSourceCache(scenarioContext.driver);
      if ((await classifyInstagramScreen(scenarioContext.driver)).screen !== 'stories-viewer') break;

      // 5% chance tap left side to go back to previous story
      if (s > 0 && rng() < 0.05) {
        scenarioContext.log?.('info', '[StoriesEpisode] Natural touch: tapping left side to rewatch previous story');
        await tapPoint(scenarioContext.driver, Math.round(width * 0.12), Math.round(height * 0.50));
        await delay(420, scenarioContext.signal);
      } else {
        // Tap right side to advance to next story
        await tapPoint(scenarioContext.driver, Math.round(width * 0.88), Math.round(height * 0.50));
        await delay(320, scenarioContext.signal);
      }
      steps++;
    }

    const storyExited = await exitStoriesViewer(scenarioContext, windowSize);
    const homeConfirmed = storyExited && await ensureSurface(scenarioContext, 'home');
    if (!homeConfirmed) scenarioContext.log('warn', '[StoriesEpisode] Could not verify return to Home after Stories');

    ctx.directorState.storiesWatchedCount = (ctx.directorState.storiesWatchedCount ?? 0) + storiesWatched;

    const elapsedSec = Math.round((Date.now() - startTime) / 1000);
    return {
      kind: 'stories',
      steps,
      elapsedSec,
      videosWatchedCount: storiesWatched,
      actionsPerformed,
      exitReason: homeConfirmed ? 'completed' : 'degraded_surface',
      newSurface: homeConfirmed ? 'home' : 'unknown',
      isFailure: !homeConfirmed,
      failureReason: homeConfirmed ? undefined : 'story_exit_unverified',
    };
  }
}
