import type { Episode, EpisodeContext, EpisodeResult } from '../episode-types.js';
import { ensureSurface } from '../surface-navigator.js';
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
import { dismissAnyActiveOverlay } from '../../scenarios/publish-dialog-handler.js';
import { dismissReelsOverlay } from '../../scenarios/reels-state-machine.js';
import { lognormalSample } from '../humanize.js';
import { NicheClassifierV2 } from '../../niche/classifier.js';
import { evaluateScreenFromXml } from '../../screen-assert.js';
import { classifyInstagramScreenFromXml } from '../../screen-classifier.js';
import { withUiWatchdog } from '../../ui-watchdog.js';
import { registerAction } from '../engagement-model.js';

export interface ExploreEpisodeOptions {
  itemsToOpen?: number;
}

export class ExploreEpisode implements Episode {
  readonly kind = 'explore' as const;

  constructor(private readonly options: ExploreEpisodeOptions = {}) {}

  async execute(ctx: EpisodeContext): Promise<EpisodeResult> {
    const { scenarioContext, persona, mood, rng, sliceDeadlineMs, directorState } = ctx;
    const startTime = Date.now();
    let steps = 0;
    let itemsInspected = 0;
    const actionsPerformed: Array<{ action: string; target?: string }> = [];

    // 1. Ensure on Explore
    const onExplore = await ensureSurface(scenarioContext, 'explore');
    if (!onExplore) {
      scenarioContext.log?.('warn', '[ExploreEpisode] Failed to land on explore surface -> aborting');
      return {
        kind: 'explore',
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
      scenarioContext.log?.('warn', '[ExploreEpisode] Screen geometry unavailable; skipping coordinate gestures.');
      return { kind: 'explore', steps, elapsedSec: 0, videosWatchedCount: 0, actionsPerformed, exitReason: 'degraded_surface', newSurface: 'unknown', isFailure: true, failureReason: 'invalid_screen_geometry' };
    }
    const { width, height } = windowSize;
    const classifier = new NicheClassifierV2(scenarioContext.config.testKeywords);
    const targetItems = this.options.itemsToOpen ?? Math.max(1, Math.round(2 * persona.explorerTrait * mood.patience));

    for (let itemIdx = 0; itemIdx < targetItems; itemIdx++) {
      throwIfAborted(scenarioContext.signal);
      if (Date.now() >= sliceDeadlineMs) break;

      // Gentle grid scroll (1-2 screens)
      if (itemIdx > 0 || rng() < 0.5) {
        scenarioContext.log?.('info', '[ExploreEpisode] Scrolling explore grid');
        await scenarioContext.driver.performActions([{
          type: 'pointer',
          id: 'explore-grid-scroll',
          parameters: { pointerType: 'touch' },
          actions: [
            { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.70) },
            { type: 'pointerDown', button: 0 },
            { type: 'pause', duration: 60 },
            { type: 'pointerMove', duration: 320, x: Math.round(width * 0.5), y: Math.round(height * 0.35) },
            { type: 'pointerUp', button: 0 },
          ],
        }]);
        await scenarioContext.driver.releaseActions();
        await delay(1_500, scenarioContext.signal);
        steps++;
      }

      // Find first visible tile or coordinate tap on grid cell
      const tile = await firstDisplayedSelector(scenarioContext.driver, [
        instagramSelectors.explore.firstTile,
        instagramSelectors.explore.gridCell,
      ]);

      if (tile) {
        scenarioContext.log?.('info', `[ExploreEpisode] Tapping explore grid tile #${itemIdx + 1}`);
        await clickDisplayed(scenarioContext.driver, tile, 3_000);
      } else {
        // Tap cell at grid center (0.50w, 0.40h)
        await tapPoint(scenarioContext.driver, Math.round(width * 0.50), Math.round(height * 0.40));
      }
      await delay(2_000, scenarioContext.signal);
      steps++;

      // View opened item
      const itemDwell = lognormalSample(6 * persona.attention, 0.35, rng, 3, 15);
      scenarioContext.setCurrentAction?.(`Просмотр элемента Интересное #${itemIdx + 1}`, itemDwell);
      scenarioContext.log?.('info', `[ExploreEpisode] Inspecting opened explore item for ${itemDwell}s`);

      // Classify opened content if possible
      const itemSource = await withUiWatchdog(scenarioContext, 'explore item source', async () =>
        scenarioContext.driver.getPageSource().catch(() => ''),
      );
      if (itemSource) {
        const verdict = classifier.classify(itemSource);
        const feedHealth = (directorState as any).feedHealthEstimator;
        if (feedHealth && typeof feedHealth.recordVerdict === 'function') {
          // Record with lower weight or as observation
          feedHealth.recordVerdict(verdict);
        }
      }

      const reelOpened = evaluateScreenFromXml(itemSource, 'reels-player')?.passed === true;
      if (!reelOpened && classifyInstagramScreenFromXml(itemSource).screen !== 'post-detail') break;
      if (!await waitForWarmupDwell(scenarioContext, itemDwell * 1_000, sliceDeadlineMs, reelOpened)) break;
      itemsInspected++;
      registerAction(directorState, 'explore_item_view', {
        episode: 'explore',
        target: `item_${itemIdx + 1}`,
        log: scenarioContext.log,
      });
      actionsPerformed.push({ action: 'explore_item_view' });
      await recordScenarioAction(scenarioContext, 'EXPLORE_BROWSE', 'explore');

      // Return back to Explore grid (tap back button or swipe right)
      const backBtn = await firstDisplayedSelector(scenarioContext.driver, [
        ...instagramSelectors.search.backButton,
      ]);

      if (backBtn) {
        await clickDisplayed(scenarioContext.driver, backBtn, 3_000);
      } else {
        // Swipe from left edge to go back
        await scenarioContext.driver.performActions([{
          type: 'pointer',
          id: 'explore-back-swipe',
          parameters: { pointerType: 'touch' },
          actions: [
            { type: 'pointerMove', duration: 0, x: Math.round(width * 0.05), y: Math.round(height * 0.50) },
            { type: 'pointerDown', button: 0 },
            { type: 'pause', duration: 60 },
            { type: 'pointerMove', duration: 250, x: Math.round(width * 0.65), y: Math.round(height * 0.50) },
            { type: 'pointerUp', button: 0 },
          ],
        }]);
        await scenarioContext.driver.releaseActions();
      }
      await delay(1_500, scenarioContext.signal);
      await dismissAnyActiveOverlay(scenarioContext, 1).catch(() => {});
      steps++;
    }

    const elapsedSec = Math.round((Date.now() - startTime) / 1000);
    return {
      kind: 'explore',
      steps,
      elapsedSec,
      videosWatchedCount: itemsInspected,
      actionsPerformed,
      exitReason: 'completed',
      newSurface: 'explore',
    };
  }
}
