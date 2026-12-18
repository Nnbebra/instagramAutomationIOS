import type { Episode, EpisodeContext, EpisodeResult } from '../episode-types.js';
import { goTo } from '../surface-navigator.js';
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

export class NotificationsEpisode implements Episode {
  readonly kind = 'notifications' as const;

  async execute(ctx: EpisodeContext): Promise<EpisodeResult> {
    const { scenarioContext, persona, rng, sliceDeadlineMs } = ctx;
    const startTime = Date.now();
    let steps = 0;
    const actionsPerformed: Array<{ action: string; target?: string }> = [];

    // Navigate to notifications
    scenarioContext.log?.('info', '[NotificationsEpisode] Checking notifications/activity tab');
    scenarioContext.setCurrentAction?.('Проверка уведомлений', 15);
    const nav = await goTo(scenarioContext, 'notifications');
    if (!nav.success) {
      scenarioContext.log?.('warn', '[NotificationsEpisode] Could not open notifications -> skipping');
      // Ensure we did not leave Instagram half-navigated onto the notifications screen
      const backBtn = await firstDisplayedSelector(scenarioContext.driver, [
        ...instagramSelectors.notifications.backButton,
        ...instagramSelectors.search.backButton,
      ]).catch(() => null);
      if (backBtn) {
        await clickDisplayed(scenarioContext.driver, backBtn, 2_000).catch(() => {});
        await delay(800, scenarioContext.signal);
      }
      return {
        kind: 'notifications',
        steps,
        elapsedSec: 0,
        videosWatchedCount: 0,
        actionsPerformed,
        exitReason: 'degraded_surface',
        newSurface: 'unknown',
        isFailure: true,
      };
    }
    steps++;

    const windowSize = await getValidatedWindowSize(scenarioContext.driver);
    if (!windowSize) {
      scenarioContext.log?.('warn', '[NotificationsEpisode] Screen geometry unavailable; skipping coordinate gestures.');
      return { kind: 'notifications', steps, elapsedSec: 0, videosWatchedCount: 0, actionsPerformed, exitReason: 'degraded_surface', newSurface: 'unknown', isFailure: true, failureReason: 'invalid_screen_geometry' };
    }
    const { width, height } = windowSize;

    // Dwell reading notifications: 8 - 18s
    const dwellSec = lognormalSample(12 * persona.attention, 0.25, rng, 6, 22);
    await waitForWarmupDwell(scenarioContext, dwellSec * 1_000, sliceDeadlineMs);

    // Scroll notifications list slightly
    await scenarioContext.driver.performActions([{
      type: 'pointer',
      id: 'notif-scroll',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.65) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 60 },
        { type: 'pointerMove', duration: 280, x: Math.round(width * 0.5), y: Math.round(height * 0.40) },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await scenarioContext.driver.releaseActions();
    await delay(2_000, scenarioContext.signal);
    steps++;

    // Return back to Home (tap back button)
    const backBtn = await firstDisplayedSelector(scenarioContext.driver, [
      ...instagramSelectors.notifications.backButton,
      ...instagramSelectors.search.backButton,
    ]);

    if (backBtn) {
      await clickDisplayed(scenarioContext.driver, backBtn, 3_000);
    } else {
      await tapPoint(scenarioContext.driver, Math.round(width * 0.08), Math.round(height * 0.065));
    }
    await delay(1_500, scenarioContext.signal);
    steps++;

    registerAction(ctx.directorState, 'notifications_peek', {
      episode: 'notifications',
      target: 'activity_tab',
      log: scenarioContext.log,
    });
    actionsPerformed.push({ action: 'check_notifications' });
    await recordScenarioAction(scenarioContext, 'NOTIF_CHECK', 'notifications');

    const elapsedSec = Math.round((Date.now() - startTime) / 1000);
    return {
      kind: 'notifications',
      steps,
      elapsedSec,
      videosWatchedCount: 0,
      actionsPerformed,
      exitReason: 'completed',
      newSurface: 'home',
    };
  }
}
