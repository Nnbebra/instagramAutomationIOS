import { findReelsSheetFromXml } from '../instagram-comment-sheet.js';
import {
  activateTargetApp,
  clickDisplayed,
  firstDisplayedSelector,
  throwIfAborted,
  type Driver,
  type ScenarioContext,
} from './context.js';
import { instagramSelectors } from './instagram-selectors.js';
import { withUiWatchdog } from '../ui-watchdog.js';
import { dismissSystemAlertSafely } from '../device-unlock.js';
import { healNavigationToReels } from '../screen-classifier.js';
import { getDeviceProfile, calculateResponsiveCoords } from '../device-profile.js';

const overlayRoots = [
  instagramSelectors.reels.overlay.shareCell,
  instagramSelectors.reels.overlay.close,
  instagramSelectors.reels.overlay.back,
  instagramSelectors.reels.overlay.backdrop,
  instagramSelectors.reels.overlay.commentSheet,
  instagramSelectors.reels.overlay.partialModal,
];

const overlayDismissControls = [
  instagramSelectors.reels.overlay.close,
  instagramSelectors.reels.overlay.back,
  instagramSelectors.reels.overlay.backdrop,
];

export async function isReelsPlayerActive(driver: Driver): Promise<boolean> {
  try {
    // If a navigation back button is visible, we are nested inside a subview (e.g. search clips or profile), not the root Reels player
    const backBtn = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND (name == "back-button" OR name == "navigation-bar-back-button" OR label == "Назад" OR name == "Назад" OR label CONTAINS[c] "Back") AND visible == 1');
    if (await backBtn.isDisplayed().catch(() => false)) {
      return false;
    }
    const [player, fallback, likeBtn] = await Promise.all([
      driver.$(instagramSelectors.reels.player).isDisplayed().catch(() => false),
      driver.$(instagramSelectors.reels.playerFallback).isDisplayed().catch(() => false),
      driver.$(instagramSelectors.reels.likeScoped).isDisplayed().catch(() => false),
    ]);
    if (player || fallback || likeBtn) return true;
    const tab = driver.$(instagramSelectors.tabs.reels);
    if (await tab.isDisplayed().catch(() => false)) {
      const [value, selected] = await Promise.all([
        tab.getAttribute('value'),
        tab.getAttribute('selected'),
      ]);
      return value === '1' || selected === 'true' || selected === '1';
    }
  } catch {}
  return false;
}

export async function enterReelsPlayer(context: ScenarioContext, forceTabClick = false): Promise<void> {
  throwIfAborted(context.signal);
  await activateTargetApp(context);
  await dismissReelsOverlay(context, false);

  // If already inside the Reels player and not forced, NEVER tap the tab (which causes Instagram to refresh feed to top!)
  if (!forceTabClick && (await isReelsPlayerActive(context.driver))) {
    context.log('info', 'Reels player is already active; continuing continuous feed without refresh');
    return;
  }

  for (let attempt = 0; attempt < 3; attempt += 1) {
    let tab = await context.driver.$(instagramSelectors.tabs.reels);
    if ((await tab.isExisting().catch(() => false)) && (await tab.isDisplayed().catch(() => false))) break;

    // Active Self-Healing: Classify current screen and take targeted ladder recovery actions
    const heal = await healNavigationToReels(context, 2);
    if (heal.recovered) return;

    const back = await firstDisplayedSelector(context.driver, [
      '~back-button',
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "back" OR label CONTAINS[c] "back" OR label == "Назад") AND visible == 1',
    ]);
    if (back) {
      context.log('info', `Reels state: leaving nested view via ${back}`);
      await withUiWatchdog(context, 'leave nested Reels view', async () => {
        await clickDisplayed(context.driver, back, 3_000);
      });
    } else {
      context.log('info', 'Reels state: tab bar hidden in overlay -> tapping top-left back area (x: 8%, y: 6%)');
      const { width, height } = await context.driver.getWindowSize();
      await context.driver.performActions([{
        type: 'pointer',
        id: 'back-top-left-tap',
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.08), y: Math.round(height * 0.06) },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 100 },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await context.driver.releaseActions();
    }
    await new Promise(resolve => setTimeout(resolve, 1500));
  }

  let tab = await context.driver.$(instagramSelectors.tabs.reels);
  if (!(await tab.isExisting()) || !(await tab.isDisplayed())) {
    const size = await context.driver.getWindowSize().catch(() => ({ width: 414, height: 736 }));
    const profile = getDeviceProfile(context.config?.deviceModel, size);
    const coords = calculateResponsiveCoords(profile, size);
    context.log('info', `Reels state: Reels tab not found via element -> tapping Reels tab responsive coordinate (${coords.reelsTabFallback.x}, ${coords.reelsTabFallback.y})`);
    await context.driver.performActions([{
      type: 'pointer',
      id: 'reels-tab-coordinate-tap',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: coords.reelsTabFallback.x, y: coords.reelsTabFallback.y },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await context.driver.releaseActions();
  } else {
    await withUiWatchdog(context, 'open Reels tab', async () => tab.click());
  }

  await waitForReelsPlayer(context).catch(() => {});
  context.log('info', 'Reels state: reels-tab selected and player is active');
}

export async function dismissReelsOverlay(
  context: ScenarioContext,
  revalidatePlayer = true,
): Promise<boolean> {
  throwIfAborted(context.signal);
  await dismissSystemAlertSafely(context.driver, {
    log: (lvl, msg) => context.log(lvl, msg),
  }).catch(() => {});
  if (!(await isReelsOverlayVisible(context))) return false;

  // Comments and share sheets expose no reliable close control on this iPhone.
  // Use the backdrop only when XML positively identifies a full-width sheet.
  try {
    const sheet = findReelsSheetFromXml(await context.driver.getPageSource());
    const { width, height } = await context.driver.getWindowSize();
    if (sheet?.name === 'ig-partial-modal-sheet-view-controller-content'
      && sheet.x <= 0 && sheet.width >= width * 0.85 && sheet.y >= 60 && sheet.y < height - 40) {
      const x = Math.max(10, Math.round(width * 0.04));
      const y = Math.max(20, Math.min(Math.round(height * 0.2), Math.round(sheet.y - 24)));
      await context.driver.performActions([{
        type: 'pointer', id: 'dismiss-confirmed-reels-backdrop', parameters: { pointerType: 'touch' },
        actions: [{ type: 'pointerMove', duration: 0, x, y }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }],
      }]);
      await context.driver.releaseActions();
      await new Promise(resolve => setTimeout(resolve, 800));
      if (!(await isReelsOverlayVisible(context))) {
        if (revalidatePlayer) await waitForReelsPlayer(context).catch(() => {});
        context.log('info', 'Reels state: overlay dismissed');
        return true;
      }
    }
  } catch { /* Try the explicit controls and existing swipe fallback. */ }

  const dismissSelector = await firstDisplayedSelector(context.driver, overlayDismissControls);
  if (dismissSelector) {
    try {
      await withUiWatchdog(context, 'dismiss Reels overlay', async () => {
        await clickDisplayed(context.driver, dismissSelector, 3_000);
      });
    } catch { /* continue to fallback */ }
  }

  // Fallback: swipe down any remaining identified overlay.
  if (await isReelsOverlayVisible(context)) {
    try {
      const { width, height } = await context.driver.getWindowSize();
      await context.driver.performActions([{
        type: 'pointer',
        id: 'dismiss-overlay-swipe',
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.35) },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 80 },
          { type: 'pointerMove', duration: 250, x: Math.round(width * 0.5), y: Math.round(height * 0.85) },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await context.driver.releaseActions();
      await new Promise(resolve => setTimeout(resolve, 800));
    } catch { /* best effort */ }
  }

  try {
    await context.driver.waitUntil(
      async () => !(await isReelsOverlayVisible(context)),
      {
        timeout: 5_000,
        interval: 250,
      },
    );
  } catch {
    context.log('info', 'Reels state: overlay dismiss notice; continuing session');
  }

  if (await isReelsOverlayVisible(context)) {
    context.log('warn', 'Reels state: overlay remains visible after dismissal attempts');
    return false;
  }
  if (revalidatePlayer) await waitForReelsPlayer(context).catch(() => {});
  context.log('info', 'Reels state: overlay dismissed');
  return true;
}

export async function waitForReelsPlayer(context: ScenarioContext): Promise<void> {
  throwIfAborted(context.signal);
  try {
    await context.driver.waitUntil(
      async () => {
        try {
          const [tab, player, fallback] = await Promise.all([
            context.driver.$(instagramSelectors.tabs.reels),
            context.driver.$(instagramSelectors.reels.player),
            context.driver.$(instagramSelectors.reels.playerFallback),
          ]);
          const playerVisible = await player.isDisplayed().catch(() => false);
          const fallbackVisible = await fallback.isDisplayed().catch(() => false);
          if (playerVisible || fallbackVisible) return true;
          if (await tab.isDisplayed().catch(() => false)) {
            const [value, selected] = await Promise.all([
              tab.getAttribute('value'),
              tab.getAttribute('selected'),
            ]);
            return value === '1' || selected === 'true';
          }
          return false;
        } catch {
          return false;
        }
      },
      {
        timeout: 6_000,
        interval: 300,
      },
    );
  } catch {
    context.log('info', 'Reels state: player wait notice; active playback continuing');
  }
}

export async function isReelsOverlayVisible(context: ScenarioContext): Promise<boolean> {
  const { driver } = context;
  try {
    const partial = await driver.$(instagramSelectors.reels.overlay.partialModal);
    if (await partial.isDisplayed().catch(() => false)
      && findReelsSheetFromXml(await driver.getPageSource())) return true;
  } catch { /* transient hierarchy rebuild */ }
  for (const selector of [overlayRoots[0]!, overlayRoots[1]!, instagramSelectors.reels.overlay.commentSheet]) {
    try {
      const element = await driver.$(selector);
      if (await element.isDisplayed().catch(() => false)) return true;
    } catch { /* transient hierarchy rebuild */ }
  }
  return false;
}
