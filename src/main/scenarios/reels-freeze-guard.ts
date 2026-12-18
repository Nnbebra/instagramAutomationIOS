import type { ScenarioContext } from './context.js';
import { clickDisplayed, delay, firstDisplayedSelector, tapPoint, throwIfAborted, type Driver } from './context.js';
import { instagramSelectors } from './instagram-selectors.js';
import { clampToSafeZone } from '../safe-touch-zone.js';

export interface FeedFreezeState {
  lastFingerprint: string | null;
  identicalFingerprintCount: number;
  unstickAttempts: number;
}

export function createInitialFreezeState(): FeedFreezeState {
  return {
    lastFingerprint: null,
    identicalFingerprintCount: 0,
    unstickAttempts: 0,
  };
}

/**
 * Computes a lightweight content fingerprint from the active Reels screen.
 * Uses author text, caption preview, or element accessibility identifier.
 */
export async function computeReelsFingerprint(driver: Driver): Promise<string> {
  try {
    // Attempt to read caption or author text
    const textElement = driver.$(
      '-ios predicate string:type == "XCUIElementTypeStaticText" AND visible == 1',
    );
    const isVisible = await textElement.isDisplayed().catch(() => false);
    if (isVisible) {
      const label = await textElement.getAttribute('label').catch(() => null);
      const name = await textElement.getAttribute('name').catch(() => null);
      if (label || name) {
        return `${name || ''}::${label || ''}`.slice(0, 80);
      }
    }

    // Fallback: check video player rect/attribute
    const player = driver.$(instagramSelectors.reels.player);
    const playerVisible = await player.isDisplayed().catch(() => false);
    if (playerVisible && typeof player.getLocation === 'function') {
      const loc = await player.getLocation().catch(() => ({ x: 0, y: 0 }));
      return `player_${loc.x}_${loc.y}`;
    }

    return `reels_${Date.now()}`;
  } catch {
    return 'fingerprint_unavailable';
  }
}

/**
 * Checks whether the feed is stuck on the exact same reel after a swipe action.
 */
export function checkFeedFreeze(
  state: FeedFreezeState,
  newFingerprint: string,
): { isStuck: boolean; streak: number } {
  if (!newFingerprint || newFingerprint === 'fingerprint_unavailable') {
    return { isStuck: false, streak: 0 };
  }

  if (state.lastFingerprint && state.lastFingerprint === newFingerprint) {
    state.identicalFingerprintCount += 1;
  } else {
    state.lastFingerprint = newFingerprint;
    state.identicalFingerprintCount = 0;
    state.unstickAttempts = 0;
  }

  return {
    isStuck: state.identicalFingerprintCount >= 2,
    streak: state.identicalFingerprintCount,
  };
}

/**
 * Executes a tiered non-destructive unstick sequence to release frozen reels feeds
 * without restarting Instagram.
 *
 * Tier 1: Center tap (pause/play toggle) to clear transparent overlays.
 * Tier 2: Micro pull-down to reset collection view gesture recognizer.
 * Tier 3: Rapid Tab Cycle (Search -> Reels) to re-instantiate player hierarchy.
 */
export async function executeUnstickSequence(
  context: ScenarioContext,
  state: FeedFreezeState,
): Promise<boolean> {
  const { driver, signal } = context;
  throwIfAborted(signal);

  const { width, height } = typeof driver?.getWindowSize === 'function'
    ? await driver.getWindowSize().catch(() => ({ width: 414, height: 736 }))
    : { width: 414, height: 736 };

  state.unstickAttempts += 1;
  const currentTier = Math.min(state.unstickAttempts, 3);

  context.log(
    'warn',
    `[FeedFreezeGuard] ❄️ Обнаружено залипание ленты Reels (повторов: ${state.identicalFingerprintCount}). Разблокировка Tier #${currentTier}...`,
  );

  switch (currentTier) {
    case 1: {
      // Tier 1: Safe center tap to toggle play/pause and clear dead touch traps
      const safeCenter = clampToSafeZone(
        { x: Math.round(width * 0.5), y: Math.round(height * 0.45) },
        width,
        height,
      );
      await tapPoint(driver, safeCenter.x, safeCenter.y);
      await delay(400, signal);
      break;
    }

    case 2: {
      // Tier 2: Micro downward pull to nudge collection view
      await driver.performActions([{
        type: 'pointer',
        id: 'unstick-pull-down',
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.40) },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 60 },
          { type: 'pointerMove', duration: 250, x: Math.round(width * 0.5), y: Math.round(height * 0.58) },
          { type: 'pointerUp', button: 0 },
        ],
      }]).catch(() => {});
      await driver.releaseActions().catch(() => {});
      await delay(600, signal);
      break;
    }

    case 3:
    default: {
      // Tier 3: Fast Tab Reload (Tap Explore/Search -> Tap Reels)
      const exploreTab = await firstDisplayedSelector(driver, [
        instagramSelectors.tabs.search,
        '~explore-tab',
      ]);
      if (exploreTab) {
        await clickDisplayed(driver, exploreTab, 1_500);
        await delay(500, signal);
      }

      const reelsTab = await firstDisplayedSelector(driver, [
        instagramSelectors.tabs.reels,
        '~reels-tab',
      ]);
      if (reelsTab) {
        await clickDisplayed(driver, reelsTab, 1_500);
      } else {
        await tapPoint(driver, Math.round(width * 0.70), Math.round(height * 0.96));
      }
      await delay(1_000, signal);
      // Reset counter after full tab reload
      state.identicalFingerprintCount = 0;
      break;
    }
  }

  context.log('info', `[FeedFreezeGuard] Разблокировка Tier #${currentTier} завершена`);
  return true;
}
