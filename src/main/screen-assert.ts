import type { ScenarioContext } from './scenarios/context.js';
import { withUiWatchdog } from './ui-watchdog.js';
import { classifyInstagramScreen, healNavigationToReels, type ScreenClassification, type HealResult } from './screen-classifier.js';
import { hasSavedCollectionSheet, hasVisibleStoriesViewer, parseXmlNodes } from './dom/fast-xml-index.js';

export { classifyInstagramScreen, healNavigationToReels };
export type { ScreenClassification, HealResult };

/**
 * SCREEN ASSERT LAYER (methodology rework, operator directive 2026-09-10).
 *
 * Root cause of the misclick epidemic: the automation executed an action,
 * ASSUMED it landed, and marked the step done. When a tap opened the wrong
 * screen (a foreign profile, a settings sheet, a promo dialog), the counter
 * happily counted phantom progress.
 *
 * This module adds an assert-verify-recover cycle around every critical
 * screen transition. Text verification is powered by the official
 * `@wdio/ocr-service` (github.com/webdriverio/webdriverio — OCR commands on
 * the driver: ocrGetText / ocrWaitForTextDisplayed) backed by Tesseract 5.4,
 * plus a cheap accessibility-tree (XML) check first — OCR runs only when the
 * XML is inconclusive.
 *
 * Usage:
 *   const ok = await assertScreen(context, 'reels-player');
 *   if (!ok) await recoverToScreen(context, 'reels-player');
 */

export type KnownScreen =
  | 'reels-player'
  | 'reels-feed-scrolled'
  | 'profile-grid'
  | 'gallery-picker'
  | 'share-screen'
  | 'reels-editor'
  | 'text-editor'
  | 'search-results'
  | 'explore-screen'
  | 'account-drawer'
  | 'instagram-home'
  | 'home-feed'
  | 'stories-viewer'
  | 'post-detail'
  | 'notifications'
  | 'cyberghost-main';

export interface ScreenProbe {
  /** Positive signals — at least one MUST be visible. */
  anyOf: string[];
  /** Negative signals — NONE of these may be visible. */
  noneOf?: string[];
}

const XML_PROBES: Record<KnownScreen, ScreenProbe> = {
  'reels-player': {
    anyOf: [
      '-ios predicate string:type == "XCUIElementTypeCell" AND name == "sundial-viewer-video-cell" AND visible == 1',
      '-ios predicate string:(type == "XCUIElementTypeOther" OR type == "XCUIElementTypeCollectionView") AND (name == "reels-viewer" OR name == "sundial-viewer-video-collection-view") AND visible == 1',
    ],
    noneOf: [
      '-ios predicate string:type == "XCUIElementTypeOther" AND name == "ig-partial-modal-sheet-view-controller-content" AND visible == 1',
    ],
  },
  'reels-feed-scrolled': {
    // The player cell is the anchor; feed scrolling cannot be proven from one
    // frame — callers pair this with fingerprint changes.
    anyOf: [
      '-ios predicate string:type == "XCUIElementTypeCell" AND name == "sundial-viewer-video-cell" AND visible == 1',
    ],
  },
  'profile-grid': {
    anyOf: [
      '-ios predicate string:type == "XCUIElementTypeButton" AND name == "profile-tab" AND visible == 1',
      '-ios predicate string:type == "XCUIElementTypeCollectionView" AND visible == 1',
    ],
  },
  'gallery-picker': {
    anyOf: [
      '-ios predicate string:type == "XCUIElementTypeCollectionView" AND visible == 1',
      '-ios predicate string:(type == "XCUIElementTypeNavigationBar" OR type == "XCUIElementTypeStaticText") AND (name CONTAINS[c] "Новая публикация" OR name CONTAINS[c] "New post" OR name == "Выбрать" OR label == "Выбрать") AND visible == 1',
    ],
  },
  'share-screen': {
    anyOf: [
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Поделиться" OR label == "Поделиться" OR name == "Share" OR label == "Share") AND visible == 1',
      '-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeStaticText") AND name CONTAINS[c] "share" AND visible == 1',
    ],
  },
  'reels-editor': {
    anyOf: [
      '~discard-reel-preview',
      '~reels-gallery-selection-next',
      '~sundial-right-chevron-далее-button',
      '~add-text-toolbar-button',
      '~text-tool-button',
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "add-text-toolbar-button" OR name == "text-tool-button" OR name == "Текст" OR label == "Текст" OR name == "Text" OR label == "Text") AND visible == 1',
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Аудио" OR label == "Аудио" OR name == "Audio" OR label == "Audio") AND visible == 1',
    ],
  },
  'text-editor': {
    anyOf: [
      '-ios predicate string:type == "XCUIElementTypeTextView" AND visible == 1',
      '-ios predicate string:type == "XCUIElementTypeKeyboard" AND visible == 1',
    ],
  },
  'search-results': {
    anyOf: [
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "reels" OR label CONTAINS[c] "Reels") AND visible == 1',
      '-ios class chain:**/XCUIElementTypeCell[`name CONTAINS[c] "video" OR name CONTAINS[c] "sundial" OR name CONTAINS[c] "reel"`][1]',
    ],
  },
  'explore-screen': {
    anyOf: [
      '-ios predicate string:type == "XCUIElementTypeButton" AND name == "explore-tab" AND (value == "1" OR selected == "true") AND visible == 1',
      '-ios predicate string:type == "XCUIElementTypeSearchField" AND visible == 1',
      '-ios predicate string:type == "XCUIElementTypeCell" AND name == "media-discovery-cell" AND visible == 1',
      '-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeOther") AND (name CONTAINS[c] "explore" OR name CONTAINS[c] "post") AND visible == 1',
    ],
    noneOf: [
      '-ios predicate string:type == "XCUIElementTypeButton" AND name == "mainfeed-tab" AND (value == "1" OR selected == "true") AND visible == 1',
      '-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeOther") AND (name == "bottom_sheet_background" OR name == "ig-partial-modal-sheet-view-controller-content") AND visible == 1',
    ],
  },
  'account-drawer': {
    anyOf: [
      '-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeCell") AND (name CONTAINS[c] "Профиль" OR label CONTAINS[c] "Профиль" OR name CONTAINS[c] "INSTAGRAM" OR label CONTAINS[c] "INSTAGRAM") AND visible == 1',
    ],
  },
  'instagram-home': {
    anyOf: [
      '~mainfeed-tab',
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "profile-tab" OR name == "explore-tab") AND visible == 1',
    ],
  },
  'home-feed': {
    anyOf: [
      '-ios predicate string:type == "XCUIElementTypeButton" AND name == "mainfeed-tab" AND (value == "1" OR selected == "true") AND visible == 1',
      '~feed-item-header-user-button',
      '~mainfeed-tab',
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "mainfeed-tab" OR name == "Главная" OR label == "Главная" OR name == "Home" OR label == "Home" OR label == "Main feed") AND visible == 1',
    ],
    noneOf: [
      '-ios predicate string:type == "XCUIElementTypeButton" AND name == "explore-tab" AND (value == "1" OR selected == "true") AND visible == 1',
      '-ios predicate string:type == "XCUIElementTypeButton" AND name == "reels-tab" AND (value == "1" OR selected == "true") AND visible == 1',
      '-ios predicate string:type == "XCUIElementTypeButton" AND name == "profile-tab" AND (value == "1" OR selected == "true") AND visible == 1',
      '-ios predicate string:type == "XCUIElementTypeCell" AND name == "media-discovery-cell" AND visible == 1',
      '-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeOther") AND (name == "bottom_sheet_background" OR name == "ig-partial-modal-sheet-view-controller-content") AND visible == 1',
    ],
  },
  'stories-viewer': {
    anyOf: [
      '-ios predicate string:(type == "XCUIElementTypeCell" OR type == "XCUIElementTypeOther") AND (name CONTAINS[c] "story" OR name CONTAINS[c] "reel_viewer") AND visible == 1',
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "story-close" OR label CONTAINS[c] "Закрыть историю" OR name == "close-button" OR label == "Закрыть") AND visible == 1',
    ],
  },
  'post-detail': {
    anyOf: [
      '-ios predicate string:(type == "XCUIElementTypeNavigationBar" OR type == "XCUIElementTypeStaticText") AND (name CONTAINS[c] "Публикаци" OR label CONTAINS[c] "Публикаци" OR name CONTAINS[c] "Posts" OR label CONTAINS[c] "Posts") AND visible == 1',
    ],
  },
  'notifications': {
    anyOf: [
      '~activity-feed',
      '-ios predicate string:(type == "XCUIElementTypeCollectionView" OR type == "XCUIElementTypeCell") AND (name == "activity-feed" OR name == "activity-story-item") AND visible == 1',
      '-ios predicate string:(type == "XCUIElementTypeNavigationBar" OR type == "XCUIElementTypeStaticText") AND (name CONTAINS[c] "Действия" OR label CONTAINS[c] "Действия" OR name CONTAINS[c] "Уведомления" OR label CONTAINS[c] "Notifications") AND visible == 1',
    ],
  },
  'cyberghost-main': {
    anyOf: [
      '-ios predicate string:type == "XCUIElementTypeStaticText" AND (label CONTAINS[c] "Защищено" OR label CONTAINS[c] "Подключено" OR label CONTAINS[c] "Connected" OR label CONTAINS[c] "Отключено") AND visible == 1',
    ],
  },
};

/** OCR text anchors per screen (checked when XML is inconclusive). */
const OCR_ANCHORS: Partial<Record<KnownScreen, string[]>> = {
  'share-screen': ['Поделиться', 'Share'],
  'reels-editor': ['Далее', 'Next'],
  'gallery-picker': ['Новая публикация', 'New post', 'Галерея', 'Recents'],
  'search-results': ['Поиск', 'Search'],
};

export interface ScreenCheckResult {
  screen: KnownScreen;
  passed: boolean;
  /** Which layer decided: 'xml-positive' | 'xml-negative' | 'ocr' | 'error'. */
  via: 'xml-positive' | 'xml-negative' | 'ocr' | 'error';
  detail: string;
}

/**
 * Assert the device currently shows the expected screen.
 * Layer 1 (cheap): accessibility XML positive/negative probes.
 * Layer 2 (expensive): OCR text anchors via @wdio/ocr-service.
 */
export function evaluateScreenFromXml(xml: string, expected: KnownScreen): ScreenCheckResult | null {
  if (!xml || xml.length < 80) return null;
  const nodes = parseXmlNodes(xml);
  if (nodes.length === 0) return null;

  const isVisible = (n: (typeof nodes)[number]) => n.visible !== false;
  const isTabSelected = (tabName: string) => nodes.some(
    n => n.type === 'XCUIElementTypeButton'
      && n.name === tabName
      && isVisible(n)
      && (n.value === '1' || n.value === 'true'),
  );
  const hasBlockingSheet = hasSavedCollectionSheet(nodes) || nodes.some(
    n => isVisible(n) && (n.name === 'bottom_sheet_background' || n.name === 'ig-partial-modal-sheet-view-controller-content'
      || n.name === 'sheet_dismiss_button' || n.type === 'XCUIElementTypeSheet'),
  );

  switch (expected) {
    case 'home-feed': {
      if (hasVisibleStoriesViewer(nodes) || nodes.some(n => isVisible(n) && n.type === 'XCUIElementTypeKeyboard')) {
        return { screen: expected, passed: false, via: 'xml-negative', detail: 'story viewer or keyboard visible' };
      }
      if (hasBlockingSheet) return { screen: expected, passed: false, via: 'xml-negative', detail: 'blocking modal sheet visible' };
      if (isTabSelected('explore-tab') || isTabSelected('reels-tab') || isTabSelected('profile-tab')) {
        return { screen: expected, passed: false, via: 'xml-negative', detail: 'non-home tab selected' };
      }
      if (nodes.some(n => isVisible(n) && (n.name === 'media-discovery-cell' || n.name === 'sundial-viewer-video-cell'))) {
        return { screen: expected, passed: false, via: 'xml-negative', detail: 'explore/reels cell visible' };
      }
      const homePositive = isTabSelected('mainfeed-tab')
        || nodes.some(n => isVisible(n) && (n.name === 'feed-item-header-user-button' || n.name === 'mainfeed-tab'));
      return homePositive
        ? { screen: expected, passed: true, via: 'xml-positive', detail: 'fast-xml home-feed' }
        : { screen: expected, passed: false, via: 'xml-negative', detail: 'no home-feed signal in xml' };
    }
    case 'reels-player': {
      if (hasVisibleStoriesViewer(nodes) || nodes.some(n => isVisible(n) && n.type === 'XCUIElementTypeKeyboard')) {
        return { screen: expected, passed: false, via: 'xml-negative', detail: 'story viewer or keyboard visible' };
      }
      if (hasBlockingSheet) return { screen: expected, passed: false, via: 'xml-negative', detail: 'blocking modal sheet visible' };
      const hasCell = nodes.some(
        n => isVisible(n) && (
          n.name === 'sundial-viewer-video-cell'
          || n.name === 'reels-viewer'
          || n.name === 'sundial-viewer-video-collection-view'
          || n.name === 'reels_viewer'
          || n.name === 'reels_video_cell'
        ),
      );
      if (hasCell) return { screen: expected, passed: true, via: 'xml-positive', detail: 'fast-xml reels-player' };
      const hasPlayerControls = nodes.some(n => isVisible(n) && (n.name === 'like-button' || n.name === 'ufi-like-button'))
        && nodes.some(n => isVisible(n) && (n.name === 'comment-button' || n.name === 'ufi-comment-button'))
        && !isTabSelected('mainfeed-tab')
        && !nodes.some(n => isVisible(n) && n.type === 'XCUIElementTypeSearchField');
      return hasPlayerControls
        ? { screen: expected, passed: true, via: 'xml-positive', detail: 'fast-xml fullscreen video controls' }
        : { screen: expected, passed: false, via: 'xml-negative', detail: 'no reels-player signal in xml' };
    }
    case 'explore-screen': {
      if (hasBlockingSheet) return { screen: expected, passed: false, via: 'xml-negative', detail: 'blocking modal sheet visible' };
      if (isTabSelected('mainfeed-tab') || isTabSelected('reels-tab')) {
        return { screen: expected, passed: false, via: 'xml-negative', detail: 'mainfeed/reels tab selected' };
      }
      const hasExplore = isTabSelected('explore-tab')
        || nodes.some(n => isVisible(n) && (n.type === 'XCUIElementTypeSearchField' || n.name === 'media-discovery-cell'));
      return hasExplore
        ? { screen: expected, passed: true, via: 'xml-positive', detail: 'fast-xml explore-screen' }
        : { screen: expected, passed: false, via: 'xml-negative', detail: 'no explore signal in xml' };
    }
    case 'search-results': {
      const hasResultsTab = nodes.some(n => {
        if (!isVisible(n)) return false;
        const fields = [n.name, n.label].map(s => (s || '').trim()).filter(Boolean);
        return fields.some(text =>
          /^(?:For you|Для вас|Accounts|Аккаунты|Not personalised|Not personalized|Не персонализировано|Audio|Аудио|Tags|Метки|Places|Места|Reels|Рилс|Top|Лучшее)$/iu.test(text),
        );
      });
      const hasGridMedia = nodes.some(
        n => isVisible(n) && n.type === 'XCUIElementTypeCell'
          && /media-discovery|sundial|video|reel|explore/iu.test(`${n.name} ${n.label}`),
      );
      return (hasResultsTab || hasGridMedia)
        ? { screen: expected, passed: true, via: 'xml-positive', detail: hasResultsTab ? 'fast-xml search-results tab' : 'fast-xml search-results grid' }
        : { screen: expected, passed: false, via: 'xml-negative', detail: 'no search-results signal in xml' };
    }
    case 'notifications': {
      const hasNotif = nodes.some(
        n => isVisible(n) && (
          n.name === 'activity-feed'
          || n.name === 'activity-story-item'
          || /(?:Уведомления|Действия|Notifications|Activity)/iu.test(`${n.name} ${n.label}`)
        ),
      );
      return hasNotif
        ? { screen: expected, passed: true, via: 'xml-positive', detail: 'fast-xml notifications' }
        : { screen: expected, passed: false, via: 'xml-negative', detail: 'no notifications signal in xml' };
    }
    case 'stories-viewer': {
      const hasStory = hasVisibleStoriesViewer(nodes);
      return hasStory
        ? { screen: expected, passed: true, via: 'xml-positive', detail: 'fast-xml stories-viewer' }
        : { screen: expected, passed: false, via: 'xml-negative', detail: 'no stories-viewer signal in xml' };
    }
    case 'profile-grid': {
      const hasProfile = isTabSelected('profile-tab')
        || nodes.some(n => isVisible(n) && (n.name === 'profile-tab' || n.name === 'reels-video-thumbnail'));
      return hasProfile
        ? { screen: expected, passed: true, via: 'xml-positive', detail: 'fast-xml profile-grid' }
        : { screen: expected, passed: false, via: 'xml-negative', detail: 'no profile-grid signal in xml' };
    }
    default:
      return null;
  }
}

export async function assertScreen(
  context: ScenarioContext,
  expected: KnownScreen,
): Promise<ScreenCheckResult> {
  const probe = XML_PROBES[expected];
  if (!probe) return { screen: expected, passed: false, via: 'error', detail: 'no probe defined' };

  // Fast single-XML path for common navigation screens (avoids 5-9 slow WDA round-trips)
  if (
    expected === 'home-feed'
    || expected === 'reels-player'
    || expected === 'explore-screen'
    || expected === 'search-results'
    || expected === 'notifications'
    || expected === 'stories-viewer'
    || expected === 'profile-grid'
  ) {
    try {
      const xml = await withUiWatchdog(context, `fast screen assert ${expected}`, async () =>
        context.driver.getPageSource().catch(() => ''));
      const fastVerdict = evaluateScreenFromXml(xml, expected);
      if (fastVerdict) {
        return fastVerdict;
      }
    } catch { /* fall through to element probes */ }
  }

  // Evaluate explicit negative probes (blocking modals or wrong selected tab) before positive probes.
  if (probe.noneOf?.length) {
    try {
      const negative = await withUiWatchdog(context, `screen assert ${expected} (modal)`, async () =>
        firstVisible(context, probe.noneOf!));
      if (negative) return { screen: expected, passed: false, via: 'xml-negative', detail: `foreign screen element: ${negative}` };
    } catch (error) {
      return { screen: expected, passed: false, via: 'error', detail: error instanceof Error ? error.message : String(error) };
    }
  }

  // Layer 1: XML positive probe.
  try {
    const positive = await withUiWatchdog(context, `screen assert ${expected} (xml+)`, async () =>
      firstVisible(context, probe.anyOf));
    if (positive) {
      return { screen: expected, passed: true, via: 'xml-positive', detail: positive };
    }
  } catch (error) {
    return { screen: expected, passed: false, via: 'error', detail: error instanceof Error ? error.message : String(error) };
  }

  // XML negative probes refine verdicts for screens without a unique anchor.
  if (probe.noneOf?.length) {
    try {
      const negative = await withUiWatchdog(context, `screen assert ${expected} (xml-)`, async () =>
        firstVisible(context, probe.noneOf!));
      if (negative) {
        return { screen: expected, passed: false, via: 'xml-negative', detail: `foreign screen element: ${negative}` };
      }
    } catch { /* inconclusive */ }
  }

  // Layer 2: OCR anchors via the official @wdio/ocr-service driver commands.
  const anchors = OCR_ANCHORS[expected];
  if (anchors?.length) {
    try {
      const xml = await withUiWatchdog(context, `screen assert ${expected} (xml dump)`, async () =>
        context.driver.getPageSource().catch(() => ''));
      for (const anchor of anchors) {
        if (xml.includes(anchor)) {
          return { screen: expected, passed: true, via: 'ocr', detail: `xml-text anchor "${anchor}"` };
        }
      }
      // True OCR on the screenshot (Tesseract via @wdio/ocr-service).
      const driver = context.driver as unknown as {
        ocrGetText?: (options?: Record<string, unknown>) => Promise<string>;
      };
      if (typeof driver.ocrGetText === 'function') {
        const screenText = await withUiWatchdog(context, `screen assert ${expected} (ocr)`, async () =>
          driver.ocrGetText!({}).catch(() => ''));
        for (const anchor of anchors) {
          if (screenText.toLowerCase().includes(anchor.toLowerCase())) {
            return { screen: expected, passed: true, via: 'ocr', detail: `ocr anchor "${anchor}"` };
          }
        }
        return { screen: expected, passed: false, via: 'ocr', detail: `ocr text did not contain ${JSON.stringify(anchors)}` };
      }
    } catch (error) {
      return { screen: expected, passed: false, via: 'error', detail: error instanceof Error ? error.message : String(error) };
    }
  }

  return { screen: expected, passed: false, via: 'xml-negative', detail: 'no positive signal found' };
}

/**
 * Wait until the expected screen appears (bounded). Used right after a
 * navigation action: tap «Далее» then assertShareScreen within 12s, etc.
 */
export async function waitForScreen(
  context: ScenarioContext,
  expected: KnownScreen,
  timeoutMs = 12_000,
): Promise<ScreenCheckResult> {
  const deadline = Date.now() + timeoutMs;
  let last: ScreenCheckResult | null = null;
  while (Date.now() < deadline) {
    last = await assertScreen(context, expected);
    if (last.passed) return last;
    await new Promise(resolve => setTimeout(resolve, 1_500));
  }
  return last ?? { screen: expected, passed: false, via: 'error', detail: 'no probe executed' };
}

/**
 * Periodic checker (the operator's 30-second idea): call this between
 * steps of a long phase. When the screen no longer matches the expected
 * one, the caller gets `false` and can recover BEFORE the counter marks
 * phantom progress.
 */
export async function verifyStillOnScreen(
  context: ScenarioContext,
  expected: KnownScreen,
): Promise<boolean> {
  const result = await assertScreen(context, expected);
  if (!result.passed) {
    context.log(
      'warn',
      `[ScreenAssert] Экран перестал соответствовать ожидаемому «${expected}» (${result.via}: ${result.detail})`,
    );
  }
  return result.passed;
}

async function firstVisible(
  context: ScenarioContext,
  selectors: string[],
): Promise<string | null> {
  for (const selector of selectors) {
    try {
      const element = await context.driver.$(selector);
      if (await element.isDisplayed().catch(() => false)) return selector;
    } catch { /* transient hierarchy rebuild */ }
  }
  return null;
}

/**
 * Intelligent self-healing to a target screen.
 * For 'reels-player', activates the tiered ASHS recovery ladder.
 */
export async function autoHealToScreen(
  context: ScenarioContext,
  expected: KnownScreen = 'reels-player',
): Promise<boolean> {
  if (expected === 'reels-player') {
    const healResult = await healNavigationToReels(context);
    return healResult.recovered;
  }
  const check = await assertScreen(context, expected);
  return check.passed;
}
