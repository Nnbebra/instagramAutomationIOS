import type { ScenarioContext } from '../scenarios/context.js';
import {
  clickDisplayed,
  delay,
  firstDisplayedSelector,
  invalidatePageSourceCache,
  getCachedPageSource,
  setCachedPageSource,
  tapPoint,
  throwIfAborted,
} from '../scenarios/context.js';
import { instagramSelectors } from '../scenarios/instagram-selectors.js';
import { calculateResponsiveCoords, getDeviceProfile } from '../device-profile.js';
import { assertScreen, evaluateScreenFromXml, type KnownScreen } from '../screen-assert.js';
import { hasSavedCollectionSheet, hasVisibleStoriesViewer, parseXmlNodes } from '../dom/fast-xml-index.js';
import {
  classifyInstagramScreen,
  dismissPartialModalSheet,
  healNavigationToReels,
  type InstagramScreenKind,
} from '../screen-classifier.js';
import { dismissAnyActiveOverlay } from '../scenarios/publish-dialog-handler.js';
import { dismissReelsOverlay, enterReelsPlayer } from '../scenarios/reels-state-machine.js';
import { withUiWatchdog } from '../ui-watchdog.js';
import { isRecoverableAutomationError } from '../network-recovery.js';

export type Surface =
  | 'home'
  | 'reels'
  | 'explore'
  | 'search-results'
  | 'profile-self'
  | 'profile-other'
  | 'notifications'
  | 'stories-viewer'
  | 'post-detail';

export interface NavResult {
  success: boolean;
  fromSurface: Surface | 'unknown';
  targetSurface: Surface;
  durationMs: number;
  methodUsed: string;
  error?: string;
}

/**
 * Maps an InstagramScreenKind (from screen-classifier) to the corresponding Surface enum.
 */
export function screenKindToSurface(
  screen: InstagramScreenKind,
  isOwnProfile = false,
): Surface | 'unknown' {
  switch (screen) {
    case 'reels-player':
      return 'reels';
    case 'home-feed':
      return 'home';
    case 'stories-viewer':
      return 'stories-viewer';
    case 'explore-grid':
      return 'explore';
    case 'creator-profile':
      return isOwnProfile ? 'profile-self' : 'profile-other';
    case 'notifications':
      return 'notifications';
    case 'post-detail':
      return 'post-detail';
    default:
      return 'unknown';
  }
}

/**
 * Determines current on-screen surface via fast DOM snapshot classification.
 */
export async function getCurrentSurface(
  context: ScenarioContext,
): Promise<Surface | 'unknown'> {
  try {
    const classification = await withUiWatchdog(
      context,
      'surface detection',
      async () => classifyInstagramScreen(context.driver),
    );

    // Profile disambiguation: check if own profile tab is selected
    if (classification.screen === 'creator-profile') {
      const profileTab = await context.driver.$(instagramSelectors.tabs.profile);
      const isSelected =
        (await profileTab.getAttribute('value').catch(() => null)) === '1' ||
        (await profileTab.getAttribute('selected').catch(() => null)) === 'true';
      return screenKindToSurface(classification.screen, isSelected);
    }

    // Secondary check if DOM snapshot was inconclusive: check home tab
    if (classification.screen === 'unknown') {
      const xml = await getCachedPageSource(context.driver, 500);
      for (const [screen, surface] of [
        ['home-feed', 'home'], ['reels-player', 'reels'], ['explore-screen', 'explore'],
      ] as const) {
        const verdict = evaluateScreenFromXml(xml, screen);
        if (verdict ? verdict.passed : (await assertScreen(context, screen)).passed) return surface;
      }
    }

    return screenKindToSurface(classification.screen);
  } catch (err) {
    throwIfAborted(context.signal);
    if (isRecoverableAutomationError(err)) throw err;
    context.log?.('warn', `[SurfaceNavigator] getCurrentSurface error: ${err instanceof Error ? err.message : String(err)}`);
    return 'unknown';
  }
}

/**
 * Recover the app to a stable known surface (Reels or Home) if disoriented.
 */
export async function recoverToKnown(
  context: ScenarioContext,
): Promise<Surface | 'unknown'> {
  context.log?.('info', '[SurfaceNavigator] Initiating recovery to stable known surface');
  try {
    // 1. Dismiss any blocking sheets / alerts / keyboard
    await dismissAnyActiveOverlay(context, 1).catch(() => {});
    await dismissReelsOverlay(context).catch(() => {});

    // 2. Check current surface after overlay dismiss
    const surface = await getCurrentSurface(context);
    if (surface === 'reels' || surface === 'home' || surface === 'explore') {
      return surface;
    }

    // 3. Fallback to active reels healing
    const heal = await healNavigationToReels(context);
    if (heal.recovered) {
      return 'reels';
    }

    // 4. If reels recovery didn't land, tap home tab coordinate
    const size = await context.driver.getWindowSize().catch(() => null);
    if (!isValidWindowSize(size)) {
      context.log?.('warn', '[SurfaceNavigator] Recovery пропущен: размер экрана отсутствует или некорректен.');
      return 'unknown';
    }
    const profile = getDeviceProfile(undefined, size);
    const coords = calculateResponsiveCoords(profile, size);
    await tapPoint(context.driver, coords.homeTabFallback.x, coords.homeTabFallback.y);
    await delay(1_500, context.signal);

    const postHome = await getCurrentSurface(context);
    return postHome;
  } catch (err) {
    if (isRecoverableAutomationError(err)) {
      throw err;
    }
    context.log?.('error', `[SurfaceNavigator] recoverToKnown failed: ${err instanceof Error ? err.message : String(err)}`);
    return 'unknown';
  }
}

/**
 * High-reliability surface navigator with selector-first and responsive coordinate fallback.
 */
export async function goTo(
  context: ScenarioContext,
  target: Surface,
  knownFromSurface?: Surface | 'unknown',
): Promise<NavResult> {
  const result = await goToInner(context, target, knownFromSurface);
  if (!result.success) {
    context.log?.(
      'warn',
      `[SurfaceNavigator][Diag] Failed to land on ${result.targetSurface} from ${result.fromSurface} in ${result.durationMs}ms (method=${result.methodUsed}${result.error ? `, error=${result.error}` : ''})`,
    );
  } else if (result.durationMs >= 8_000) {
    context.log?.(
      'info',
      `[SurfaceNavigator][Diag] Slow transition ${result.fromSurface} -> ${result.targetSurface} took ${result.durationMs}ms (method=${result.methodUsed})`,
    );
  }
  return result;
}

async function goToInner(
  context: ScenarioContext,
  target: Surface,
  knownFromSurface?: Surface | 'unknown',
): Promise<NavResult> {
  const start = Date.now();
  throwIfAborted(context.signal);

  const fromSurface = knownFromSurface !== undefined ? knownFromSurface : await getCurrentSurface(context);
  if (fromSurface === target) {
    return {
      success: true,
      fromSurface,
      targetSurface: target,
      durationMs: Date.now() - start,
      methodUsed: 'already_on_surface',
    };
  }

  context.log?.('info', `[SurfaceNavigator] Transitioning: ${fromSurface} -> ${target}`);
  const size = await context.driver.getWindowSize().catch(error => {
    if (isRecoverableAutomationError(error)) throw error;
    return null;
  });
  if (!isValidWindowSize(size)) {
    return {
      success: false,
      fromSurface,
      targetSurface: target,
      durationMs: Date.now() - start,
      methodUsed: 'invalid_geometry',
      error: 'Размер экрана недоступен или некорректен; координатное действие запрещено.',
    };
  }
  const profile = getDeviceProfile(undefined, size);
  const coords = calculateResponsiveCoords(profile, size);

  try {
    // Before tapping a root TabBar tab (home / explore / profile-self), unwind pushed views (creator profile, Discover people, post detail, stories, mutual sheets) whenever TabBar is absent.
    if (fromSurface === 'stories-viewer' && !await exitStoriesViewer(context, size)) {
      return {
        success: false, fromSurface, targetSurface: target, durationMs: Date.now() - start,
        methodUsed: 'stories_exit_unverified',
      };
    }
    if (target === 'home' || target === 'explore' || target === 'profile-self' || target === 'reels') {
      // Single-XML fast check: if bottom TabBar is already visible with no blocking modal sheet,
      // skip the slow multi-selector unwind loop (saves ~8-15s per transition on iPhone 7 Plus).
      let needsUnwind = true;
      try {
        const quickXml = await withUiWatchdog(context, 'navigation snapshot', () => getCachedPageSource(context.driver, 450));
        if (quickXml.length > 80) {
          const quickNodes = parseXmlNodes(quickXml);
          const tabBarReady = quickNodes.some(
            n => n.visible !== false && (n.name === 'mainfeed-tab' || n.name === 'reels-tab' || n.name === 'profile-tab' || n.name === 'explore-tab'),
          );
          const modalBlocking = quickNodes.some(
            n => n.visible !== false && (n.name === 'bottom_sheet_background' || n.name === 'ig-partial-modal-sheet-view-controller-content' || n.name === 'feed-controls-menu-drag-handle' || n.name === 'sheet_dismiss_button'),
          );
          const obstructed = modalBlocking || hasSavedCollectionSheet(quickNodes) || hasVisibleStoriesViewer(quickNodes)
            || quickNodes.some(n => n.visible && /^(?:XCUIElementTypeAlert|XCUIElementTypeSheet|XCUIElementTypeKeyboard)$/u.test(n.type));
          if (tabBarReady && !obstructed) {
            // Use the actual visible tab from this hierarchy. Never reuse its coordinates after a gesture.
            const name = target === 'home' ? 'mainfeed-tab' : target === 'explore' ? 'explore-tab' : target === 'reels' ? 'reels-tab' : '';
            const tabs = quickNodes.filter(n => name !== '' && n.name === name && n.visible && n.enabled
              && n.width >= 16 && n.height >= 16 && n.width <= size.width * 0.3
              && n.centerY > size.height * 0.86 && n.centerY < size.height
              && n.centerX > 0 && n.centerX < size.width);
            const tab = tabs[0];
            if (tabs.length === 1 && tab && typeof context.driver.performActions === 'function') {
              throwIfAborted(context.signal);
              await tapPoint(context.driver, tab.centerX, tab.centerY);
              await delay(300, context.signal);
              const expected = target === 'home' ? 'home-feed' : target === 'reels' ? 'reels-player' : 'explore-screen';
              const frame = await withUiWatchdog(context, 'verify tab', () => context.driver.getPageSource());
              const check = evaluateScreenFromXml(frame, expected);
              if (check?.passed) setCachedPageSource(context.driver, frame);
              if (check?.passed) return { success: true, fromSurface, targetSurface: target,
                durationMs: Date.now() - start, methodUsed: 'verified_xml_tab' };
              if (check?.detail === 'blocking modal sheet visible' || check?.detail === 'story viewer or keyboard visible') {
                return { success: false, fromSurface, targetSurface: target,
                  durationMs: Date.now() - start, methodUsed: 'tab_obstructed' };
              }
              // The screen changed. Re-evaluate overlays before any fallback.
              needsUnwind = true;
            } else {
              needsUnwind = false;
            }
          }
        }
      } catch (error) {
        throwIfAborted(context.signal);
        if (isRecoverableAutomationError(error)) throw error;
      }

      if (needsUnwind && target !== 'reels') {
        for (let pop = 0; pop < 3; pop += 1) {
          await dismissAnyActiveOverlay(context, 1).catch(() => {});
          const modalSheet = await firstDisplayedSelector(context.driver, [
            '~bottom_sheet_background',
            '~feed-controls-menu-drag-handle',
            '~ig-partial-modal-sheet-view-controller-content',
          ]);
          if (modalSheet) {
            if (modalSheet === '~bottom_sheet_background' || modalSheet === '~feed-controls-menu-drag-handle') {
              await clickDisplayed(context.driver, modalSheet, 2_000).catch(() => {});
            } else {
              await dismissPartialModalSheet(context.driver, size.width, size.height, context.signal).catch(() => {});
            }
            await delay(700, context.signal);
            continue;
          }
          const hasTabBar = await firstDisplayedSelector(context.driver, [
            instagramSelectors.tabs.home,
            instagramSelectors.tabs.reels,
            instagramSelectors.tabs.profile,
          ]);
          if (hasTabBar) break;
          const backBtn = await firstDisplayedSelector(context.driver, [
            ...instagramSelectors.search.backButton,
            '~Back',
            '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Back" OR label == "Back" OR name == "Назад" OR label == "Назад") AND visible == 1',
            '~close-button',
            '~dismiss_button',
          ]);
          if (backBtn) {
            await clickDisplayed(context.driver, backBtn, 2_500).catch(() => {});
            await delay(900, context.signal);
          } else {
            break;
          }
        }
      }
    }

    switch (target) {
      case 'reels': {
        await dismissAnyActiveOverlay(context, 1).catch(() => {});
        await enterReelsPlayer(context);
        const check = await assertScreen(context, 'reels-player');
        return {
          success: check.passed,
          fromSurface,
          targetSurface: target,
          durationMs: Date.now() - start,
          methodUsed: 'enterReelsPlayer',
        };
      }

      case 'home': {
        await dismissAnyActiveOverlay(context, 1).catch(() => {});
        const homeTab = await firstDisplayedSelector(context.driver, [
          instagramSelectors.tabs.home,
          '~mainfeed-tab',
          '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Главная" OR label == "Главная" OR name == "Home" OR label == "Home" OR name == "mainfeed-tab") AND visible == 1',
        ]);
        if (homeTab) {
          await clickDisplayed(context.driver, homeTab, 3_000);
        } else {
          const anyTabVisible = await firstDisplayedSelector(context.driver, [
            instagramSelectors.tabs.reels,
            instagramSelectors.tabs.profile,
          ]);
          if (!anyTabVisible) {
            return {
              success: false,
              fromSurface,
              targetSurface: target,
              durationMs: Date.now() - start,
              methodUsed: 'tab_bar_missing',
              error: 'Нижняя панель навигации отсутствует при переходе в Home.',
            };
          }
          await tapPoint(context.driver, coords.homeTabFallback.x, coords.homeTabFallback.y);
        }
        let usedCoordinateFallback = !homeTab;
        await delay(650, context.signal);
        let homeAssert = await assertScreen(context, 'home-feed');
        if (!homeAssert.passed && homeTab) {
          // iOS 15.8.5 Reels fullscreen sometimes swallows element.click() on bottom tabs -> direct W3C tapPoint fallback
          await tapPoint(context.driver, coords.homeTabFallback.x, coords.homeTabFallback.y);
          usedCoordinateFallback = true;
          await delay(800, context.signal);
          homeAssert = await assertScreen(context, 'home-feed');
        }
        if (!homeAssert.passed) {
          await delay(750, context.signal);
          homeAssert = await assertScreen(context, 'home-feed');
        }
        return {
          success: homeAssert.passed,
          fromSurface,
          targetSurface: target,
          durationMs: Date.now() - start,
          methodUsed: usedCoordinateFallback ? 'coordinate_fallback' : 'selector_click',
        };
      }

      case 'explore': {
        await dismissAnyActiveOverlay(context, 1).catch(() => {});
        const exploreTab = await firstDisplayedSelector(context.driver, [
          instagramSelectors.tabs.search,
          '~explore-tab',
          '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "explore-tab" OR label CONTAINS[c] "Поиск" OR label CONTAINS[c] "Search" OR label CONTAINS[c] "Интересное") AND visible == 1',
        ]);
        if (exploreTab) {
          await clickDisplayed(context.driver, exploreTab, 3_000);
        } else {
          const anyTabVisible = await firstDisplayedSelector(context.driver, [
            instagramSelectors.tabs.home,
            instagramSelectors.tabs.reels,
            instagramSelectors.tabs.profile,
          ]);
          if (!anyTabVisible) {
            return {
              success: false,
              fromSurface,
              targetSurface: target,
              durationMs: Date.now() - start,
              methodUsed: 'tab_bar_missing',
              error: 'Нижняя панель навигации отсутствует при переходе в Explore.',
            };
          }
          await tapPoint(context.driver, coords.exploreTabFallback.x, coords.exploreTabFallback.y);
        }
        let usedExploreFallback = !exploreTab;
        await delay(650, context.signal);
        let exploreAssert = await assertScreen(context, 'explore-screen');
        if (!exploreAssert.passed && exploreTab) {
          await tapPoint(context.driver, coords.exploreTabFallback.x, coords.exploreTabFallback.y);
          usedExploreFallback = true;
          await delay(800, context.signal);
          exploreAssert = await assertScreen(context, 'explore-screen');
        }
        if (!exploreAssert.passed) {
          await delay(750, context.signal);
          exploreAssert = await assertScreen(context, 'explore-screen');
        }
        return {
          success: exploreAssert.passed,
          fromSurface,
          targetSurface: target,
          durationMs: Date.now() - start,
          methodUsed: usedExploreFallback ? 'coordinate_fallback' : 'selector_click',
        };
      }

      case 'profile-self': {
        await dismissAnyActiveOverlay(context, 1).catch(() => {});
        const profileTab = await firstDisplayedSelector(context.driver, [
          instagramSelectors.tabs.profile,
          '~profile-tab',
          '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "profile-tab" OR label CONTAINS[c] "Профиль" OR label CONTAINS[c] "Profile") AND visible == 1',
        ]);
        if (profileTab) {
          await clickDisplayed(context.driver, profileTab, 3_000);
        } else {
          await tapPoint(context.driver, coords.profileTabFallback.x, coords.profileTabFallback.y);
        }
        await delay(1_500, context.signal);
        const profileAssert = await assertScreen(context, 'profile-grid');
        return {
          success: profileAssert.passed,
          fromSurface,
          targetSurface: target,
          durationMs: Date.now() - start,
          methodUsed: profileTab ? 'selector_click' : 'coordinate_fallback',
        };
      }

      case 'notifications': {
        // Must be on home surface to access top-bar activity/notifications
        if (fromSurface !== 'home') {
          const homeNav = await goTo(context, 'home', fromSurface);
          if (!homeNav.success) {
            return {
              success: false,
              fromSurface,
              targetSurface: target,
              durationMs: Date.now() - start,
              methodUsed: 'home_prerequisite_failed',
              error: 'Не удалось перейти на главную перед открытием уведомлений.',
            };
          }
        }
        const notifSelectors = [
          instagramSelectors.tabs.notifications,
          '-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "activity" OR label CONTAINS[c] "Действия" OR label CONTAINS[c] "Уведомления" OR label CONTAINS[c] "Notifications") AND visible == 1',
          '~activity-feed-tab',
        ];
        let notifSelector = await firstDisplayedSelector(context.driver, notifSelectors);
        // When Home feed is scrolled down, Instagram auto-hides the top nav bar (including the ♡ Notifications icon).
        // 1) Re-tap Home tab via selector (or W3C fallback) to scroll to top.
        if (!notifSelector) {
          const homeTab = await firstDisplayedSelector(context.driver, [
            instagramSelectors.tabs.home,
            '~mainfeed-tab',
          ]);
          if (homeTab) {
            await clickDisplayed(context.driver, homeTab, 2_500).catch(() => {});
          } else {
            await tapPoint(context.driver, coords.homeTabFallback.x, coords.homeTabFallback.y);
          }
          await delay(1_100, context.signal);
          notifSelector = await firstDisplayedSelector(context.driver, notifSelectors);
        }
        // 2) If top nav bar is still collapsed after re-tap, a gentle downward pull on the Home feed
        // immediately slides the top navigation bar (and ♡ Notifications icon) back into view on iOS.
        if (!notifSelector) {
          await context.driver.performActions([{
            type: 'pointer',
            id: 'home-reveal-topbar-pull',
            parameters: { pointerType: 'touch' },
            actions: [
              { type: 'pointerMove', duration: 0, x: Math.round(size.width * 0.5), y: Math.round(size.height * 0.34) },
              { type: 'pointerDown', button: 0 },
              { type: 'pause', duration: 50 },
              { type: 'pointerMove', duration: 260, x: Math.round(size.width * 0.5), y: Math.round(size.height * 0.66) },
              { type: 'pointerUp', button: 0 },
            ],
          }]).catch(() => {});
          await context.driver.releaseActions().catch(() => {});
          await delay(700, context.signal);
          notifSelector = await firstDisplayedSelector(context.driver, notifSelectors);
        }
        if (notifSelector) {
          await clickDisplayed(context.driver, notifSelector, 3_000);
        } else {
          await tapPoint(context.driver, coords.notificationsFallback.x, coords.notificationsFallback.y);
        }
        await delay(1_500, context.signal);
        const notifAssert = await assertScreen(context, 'notifications');
        return {
          success: notifAssert.passed,
          fromSurface,
          targetSurface: target,
          durationMs: Date.now() - start,
          methodUsed: notifSelector ? 'selector_click' : 'coordinate_fallback',
        };
      }

      case 'stories-viewer': {
        if (fromSurface !== 'home') {
          const homeNav = await goTo(context, 'home', fromSurface);
          if (!homeNav.success) {
            return {
              success: false,
              fromSurface,
              targetSurface: target,
              durationMs: Date.now() - start,
              methodUsed: 'home_prerequisite_failed',
              error: 'Не удалось перейти на главную перед открытием Stories.',
            };
          }
        }
        const storyItem = await firstDisplayedSelector(context.driver, [
          instagramSelectors.home.storiesTray,
          instagramSelectors.home.storyAvatarSlot2,
        ]);
        if (storyItem) {
          await clickDisplayed(context.driver, storyItem, 3_000);
        } else {
          // Slot 2 avatar coordinate fallback: (0.32w, 0.13h)
          await tapPoint(context.driver, Math.round(size.width * 0.32), Math.round(size.height * 0.13));
        }
        await delay(1_500, context.signal);
        const storiesAssert = await assertScreen(context, 'stories-viewer');
        return {
          success: storiesAssert.passed,
          fromSurface,
          targetSurface: target,
          durationMs: Date.now() - start,
          methodUsed: storyItem ? 'selector_click' : 'coordinate_fallback',
        };
      }

      default:
        return {
          success: false,
          fromSurface,
          targetSurface: target,
          durationMs: Date.now() - start,
          methodUsed: 'unsupported_surface',
          error: `Surface ${target} has no direct goTo route; open via parent flow`,
        };
    }
  } catch (err) {
    if (isRecoverableAutomationError(err)) {
      throw err;
    }
    context.log?.('warn', `[SurfaceNavigator] goTo ${target} failed: ${err instanceof Error ? err.message : String(err)}`);
    return {
      success: false,
      fromSurface,
      targetSurface: target,
      durationMs: Date.now() - start,
      methodUsed: 'error',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function exitStoriesViewer(
  context: ScenarioContext,
  size: { width: number; height: number },
): Promise<boolean> {
  const snapshot = async () => {
    throwIfAborted(context.signal);
    invalidatePageSourceCache(context.driver);
    const frame = await withUiWatchdog(context, 'story exit snapshot', () => context.driver.getPageSource());
    setCachedPageSource(context.driver, frame);
    return frame;
  };
  const storyVisible = (xml: string) => evaluateScreenFromXml(xml, 'stories-viewer')?.passed === true;
  const exited = (xml: string) => {
    const verdict = evaluateScreenFromXml(xml, 'stories-viewer');
    return verdict !== null && !verdict.passed
      && !parseXmlNodes(xml).some(n => n.visible && n.type === 'XCUIElementTypeKeyboard');
  };

  let xml = await snapshot();
  if (!storyVisible(xml)) return exited(xml);

  // The keyboard can intercept a downward gesture. Close the viewer using its header when available.
  const close = parseXmlNodes(xml).find(n => n.visible && n.enabled
    && n.type === 'XCUIElementTypeButton'
    && [n.name, n.label].some(label => /^(?:story-close-button|close-button|close|close story|закрыть|закрыть историю)$/iu.test(label))
    && n.centerY > 0 && n.centerY < size.height * 0.23
    && n.centerX > 0 && n.centerX < size.width);
  if (close) {
    await tapPoint(context.driver, Math.round(close.centerX), Math.round(close.centerY));
    await delay(800, context.signal);
    xml = await snapshot();
    if (!storyVisible(xml)) return exited(xml);
  }

  // If the reply keyboard is in front, keep the first gesture above its top edge.
  for (let attempt = 0; attempt < 2; attempt++) {
    const keyboard = parseXmlNodes(xml).find(n => n.visible && n.type === 'XCUIElementTypeKeyboard');
    const startY = Math.round(size.height * 0.25);
    const endY = Math.min(Math.round(size.height * 0.78), keyboard && keyboard.y > 0 ? keyboard.y - 20 : Infinity);
    if (endY - startY < size.height * 0.18) return false;
    await context.driver.performActions([{
      type: 'pointer',
      id: 'nav-story-swipe-down',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(size.width * 0.5), y: startY },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerMove', duration: 280, x: Math.round(size.width * 0.5), y: endY },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await context.driver.releaseActions();
    await delay(900, context.signal);
    xml = await snapshot();
    if (!storyVisible(xml)) return exited(xml);
    if (!keyboard || parseXmlNodes(xml).some(n => n.visible && n.type === 'XCUIElementTypeKeyboard')) break;
  }
  return false;
}

function isValidWindowSize(size: unknown): size is { width: number; height: number } {
  if (!size || typeof size !== 'object') return false;
  const { width, height } = size as { width?: unknown; height?: unknown };
  return Number.isFinite(width) && Number.isFinite(height) &&
    (width as number) >= 300 && (height as number) >= 300 &&
    (width as number) <= 3000 && (height as number) <= 3000;
}

/**
 * Ensures the target surface is displayed. If not, attempts navigation.
 */
export async function ensureSurface(
  context: ScenarioContext,
  expected: Surface,
): Promise<boolean> {
  const current = await getCurrentSurface(context);
  if (current === expected) return true;
  const nav = await goTo(context, expected, current);
  return nav.success;
}
