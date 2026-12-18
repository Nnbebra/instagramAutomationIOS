import { calculateResponsiveCoords, getDeviceProfile } from './device-profile.js';
import { hasSavedCollectionSheet, hasVisibleStoriesViewer, parseXmlNodes } from './dom/fast-xml-index.js';
import { findCommentSheetFromXml } from './instagram-comment-sheet.js';
import type { ScenarioContext } from './scenarios/context.js';
import { clickDisplayed, delay, firstDisplayedSelector, firstVisibleSelector, getCachedPageSource, invalidatePageSourceCache, tapPoint, throwIfAborted, type Driver } from './scenarios/context.js';
import { instagramSelectors } from './scenarios/instagram-selectors.js';
import { isRecoverableAutomationError } from './network-recovery.js';
import { withUiWatchdog } from './ui-watchdog.js';
import { dismissSystemAlertSafely } from './device-unlock.js';
import { restartInstagramApp } from './instagram-recovery.js';

export type InstagramScreenKind =
  | 'reels-player'
  | 'creator-profile'
  | 'audio-page'
  | 'camera-story'
  | 'direct-inbox'
  | 'in-app-browser'
  | 'overlay-sheet'
  | 'system-dialog'
  | 'explore-grid'
  | 'home-feed'
  | 'stories-viewer'
  | 'post-detail'
  | 'notifications'
  | 'springboard'
  | 'unknown';

export interface ScreenClassification {
  screen: InstagramScreenKind;
  confidence: number; // 0.0 - 1.0
  detail: string;
  matchedSelector?: string;
}

export interface HealResult {
  recovered: boolean;
  fromScreen: InstagramScreenKind;
  attempts: number;
  durationMs: number;
  methodUsed: string;
}

/**
 * Tracks recent navigation transitions to detect deadlocks, ping-pong loops,
 * and multi-level stack depth.
 */
export class BackstackTracker {
  private history: InstagramScreenKind[] = [];
  private readonly maxHistoryLength = 10;

  record(screen: InstagramScreenKind): void {
    this.history.push(screen);
    if (this.history.length > this.maxHistoryLength) {
      this.history.shift();
    }
  }

  isLooping(screen: InstagramScreenKind, streakThreshold = 2): boolean {
    if (this.history.length < streakThreshold) return false;
    const lastScreens = this.history.slice(-streakThreshold);
    return lastScreens.every(s => s === screen);
  }

  getDepth(): number {
    let depth = 0;
    for (let i = this.history.length - 1; i >= 0; i--) {
      if (this.history[i] === 'reels-player') break;
      depth++;
    }
    return depth;
  }

  getHistory(): readonly InstagramScreenKind[] {
    return [...this.history];
  }

  clear(): void {
    this.history = [];
  }
}

export const globalBackstackTracker = new BackstackTracker();

/**
 * High-performance DOM Snapshot classifier.
 * Evaluates the entire XML page hierarchy in memory (< 5ms) instead of
 * executing 8-10 sequential WDA round-trips (saving 2-4 seconds).
 */
export function classifyInstagramScreenFromXml(xml: string): ScreenClassification {
  if (!xml || typeof xml !== 'string' || xml.length < 30) {
    return { screen: 'unknown', confidence: 0.0, detail: 'Пустой или некорректный XML снимок' };
  }

  // 1. Springboard
  if (xml.includes('name="SpringBoard"') || xml.includes('label="SpringBoard"')) {
    return {
      screen: 'springboard',
      confidence: 0.99,
      detail: 'Рабочий стол SpringBoard (DOM)',
    };
  }

  // 2. System / App Dialog Popups
  if (
    xml.includes('<XCUIElementTypeAlert') ||
    (/<XCUIElementTypeButton[^>]*(name|label)="(Не сейчас|Not Now|Разрешить|Allow|Позже|Later|Remind me later|Напомнить позже)"/i.test(xml) &&
     !xml.includes('sundial-viewer-video-cell') && !xml.includes('reels_video_cell'))
  ) {
    return {
      screen: 'system-dialog',
      confidence: 0.96,
      detail: 'Системный диалог или запрос разрешений (DOM)',
    };
  }

  if (/story[-_]viewer|reel[-_]viewer|reel-item-decoration|story-close-button|Close story|Закрыть историю/iu.test(xml)
    && hasVisibleStoriesViewer(parseXmlNodes(xml))) {
    return { screen: 'stories-viewer', confidence: 0.95, detail: 'Просмотр историй Stories (DOM)' };
  }

  // 3. Overlay Sheet (Comments, Share Sheet, Supershare, Mutuals/Followers partial modal)
  if (
    findCommentSheetFromXml(xml) !== null ||
    (/collection|подборк/iu.test(xml) && hasSavedCollectionSheet(parseXmlNodes(xml))) ||
    xml.includes('ig-partial-modal-sheet-view-controller-content') ||
    xml.includes('bottom_sheet_background') ||
    xml.includes('share_sheet') ||
    xml.includes('sheet_dismiss_button') ||
    (/<XCUIElementTypeSheet\b(?![^>]*\bvisible="false")[^>]*>/iu.test(xml) && !xml.includes('<XCUIElementTypeAlert')) ||
    (/<XCUIElementTypeButton[^>]*(name|label)="(dismiss_button|Закрыть)"/i.test(xml) &&
     (xml.includes('Комментар') || xml.includes('Поделиться') || xml.includes('share')))
  ) {
    return {
      screen: 'overlay-sheet',
      confidence: 0.92,
      detail: 'Всплывающая шторка / модальное окно (DOM)',
    };
  }

  // 4. Camera / Story / Creator Screen
  if (
    xml.includes('camera-close-button') ||
    xml.includes('camera-flash-button') ||
    xml.includes('quick-camera-flip-button') ||
    xml.includes('capture-button') ||
    /<XCUIElementTypeNavigationBar[^>]*(name|label)="(камера|camera|истори|story)"/i.test(xml)
  ) {
    return {
      screen: 'camera-story',
      confidence: 0.95,
      detail: 'Камера / создание публикации или истории (DOM)',
    };
  }

  // 5. In-App Browser (WebView with Done/Safari)
  if (
    (xml.includes('Open in Safari') || xml.includes('Safari') || xml.includes('browser_bar')) &&
    (/<XCUIElementTypeButton[^>]*(name|label)="(Done|Готово)"/i.test(xml) || xml.includes('http'))
  ) {
    return {
      screen: 'in-app-browser',
      confidence: 0.94,
      detail: 'Встроенный браузер webview (DOM)',
    };
  }

  // 6. Audio / Music Track Page
  if (
    xml.includes('audio_page') ||
    (/<XCUIElementTypeStaticText[^>]*(name|label)="(Аудиодорожка|Original audio|Оригинальная аудиодорожка|Использовать аудио)"/i.test(xml)) ||
    (/<XCUIElementTypeNavigationBar[^>]*(name|label)="(Аудио|Audio)"/i.test(xml))
  ) {
    return {
      screen: 'audio-page',
      confidence: 0.91,
      detail: 'Страница аудиодорожки (DOM)',
    };
  }

  // 7. Creator Profile Page (tapped avatar / author name)
  if (
    (xml.includes('user-profile-header') || xml.includes('profile-header-user-avatar') ||
     (/<XCUIElementTypeButton[^>]*(name|label)="(Сообщение|Message|Подписаться|Following|Подписки)"/i.test(xml) &&
      (xml.includes('публикац') || xml.includes('подписчик') || xml.includes('followers')))) &&
    !xml.includes('sundial-viewer-video-cell') &&
    !xml.includes('reels_video_cell')
  ) {
    return {
      screen: 'creator-profile',
      confidence: 0.90,
      detail: 'Профиль автора / пользователя (DOM)',
    };
  }

  // 8. Direct Messages / Inbox
  if (
    xml.includes('new-message-button') ||
    (/<XCUIElementTypeNavigationBar[^>]*(name|label)="(Сообщения|Direct|Чаты)"/i.test(xml))
  ) {
    return {
      screen: 'direct-inbox',
      confidence: 0.92,
      detail: 'Экран личных сообщений Direct (DOM)',
    };
  }

  // 9. Explore / Search Screen (including scrolled Explore grid where SearchField is off-screen)
  if (
    xml.includes('<XCUIElementTypeSearchField') ||
    (/<XCUIElementTypeNavigationBar[^>]*(name|label)="(explore|Интересное)"/i.test(xml)) ||
    /<XCUIElementTypeButton\b(?=[^>]*\b(?:name|label)="(?:explore-tab|Explore|Поиск|Интересное)")(?=[^>]*\b(?:value="1"|selected="true"))[^>]*>/i.test(xml) ||
    (xml.includes('media-discovery-cell') && !xml.includes('sundial-viewer-video-cell') && !xml.includes('reels_video_cell'))
  ) {
    return {
      screen: 'explore-grid',
      confidence: 0.90,
      detail: 'Экран поиска / Интересное (DOM)',
    };
  }

  // 10. TARGET REELS PLAYER
  if (
    xml.includes('sundial-viewer-video-cell') ||
    xml.includes('sundial-viewer-video-collection-view') ||
    xml.includes('reels_video_cell') ||
    xml.includes('reels_viewer') ||
    xml.includes('reels-viewer') ||
    (xml.includes('like-button') && xml.includes('comment-button')) ||
    /<XCUIElementTypeButton\b(?=[^>]*\b(?:name|label)="reels-tab")(?=[^>]*\b(?:value="1"|selected="true"))[^>]*>/i.test(xml)
  ) {
    return {
      screen: 'reels-player',
      confidence: 0.98,
      detail: 'Полноэкранный Reels-плеер активен (DOM)',
    };
  }

  // 12. Notifications / Activity Tab
  if (
    xml.includes('activity-feed') ||
    xml.includes('activity-story-item') ||
    xml.includes('notifications-list') ||
    /<XCUIElementTypeNavigationBar[^>]*(name|label)="(Действия|Уведомления|Activity|Notifications)"/i.test(xml)
  ) {
    return {
      screen: 'notifications',
      confidence: 0.92,
      detail: 'Экран уведомлений / Действия (DOM)',
    };
  }

  // 13. Post Detail View
  if (
    (xml.includes('post_detail') || xml.includes('media_detail') || /<XCUIElementTypeNavigationBar[^>]*(name|label)="(Публикации|Posts|Публикация|Post)"/i.test(xml)) &&
    !xml.includes('sundial-viewer-video-cell') &&
    !xml.includes('reels_video_cell')
  ) {
    return {
      screen: 'post-detail',
      confidence: 0.90,
      detail: 'Детальный просмотр публикации (DOM)',
    };
  }

  // 14. Home Feed (require selected mainfeed-tab or actual feed content — bottom tab bar alone is present on every tab!)
  if (
    xml.includes('feed-tray') ||
    xml.includes('stories-tray') ||
    xml.includes('stories_tray') ||
    xml.includes('feed_post') ||
    xml.includes('feed_cell') ||
    xml.includes('feed_timeline') ||
    xml.includes('feed-item-header-user-button') ||
    xml.includes('feed-item-header-profile-picture') ||
    (xml.includes('media-cell') && xml.includes('mainfeed-tab')) ||
    /<XCUIElementTypeButton\b(?=[^>]*\b(?:name|label)="(?:mainfeed-tab|Главная|Home|Main feed)")(?=[^>]*\b(?:value="1"|selected="true"))[^>]*>/i.test(xml)
  ) {
    return {
      screen: 'home-feed',
      confidence: 0.90,
      detail: 'Главная лента новостей (DOM)',
    };
  }

  return {
    screen: 'unknown',
    confidence: 0.35,
    detail: 'Не удалось однозначно определить экран по DOM-снимку',
  };
}

/**
 * Rapidly classifies the active on-screen Instagram state.
 * Uses sub-350ms DOM snapshot classification as fast-path, with seamless
 * fallback to sequential predicate queries if snapshot is unavailable.
 */
export async function classifyInstagramScreen(
  driver: Driver,
): Promise<ScreenClassification> {
  // FAST PATH: Single cached getPageSource() call parsed in Node memory (< 5ms)
  if (typeof driver?.getPageSource === 'function') {
    try {
      const pageSource = await getCachedPageSource(driver, 500);
      if (typeof pageSource === 'string' && pageSource.length > 50) {
        const snapshot = classifyInstagramScreenFromXml(pageSource);
        if (snapshot.screen !== 'unknown') {
          return snapshot;
        }
        // When we already have a full real Appium XML hierarchy (> 200 chars), skip the 15-30s
        // sequential WDA query crawl that re-checks the same selectors we just parsed in memory.
        if (pageSource.length > 200 && pageSource.includes('<XCUIElementTypeApplication')) {
          return snapshot;
        }
      }
    } catch (error) {
      if (isRecoverableAutomationError(error)) throw error;
    }
  }

  try {
    // FALLBACK PATH: Sequential WDA queries
    // 1. Check if we're on SpringBoard / LockScreen
    const springBoardIndicator = await driver.$(
      '-ios predicate string:type == "XCUIElementTypeApplication" AND name == "SpringBoard" AND visible == 1',
    ).isDisplayed().catch(() => false);
    if (springBoardIndicator) {
      return {
        screen: 'springboard',
        confidence: 0.99,
        detail: 'Устройство находится на рабочем столе SpringBoard',
      };
    }

    // 2. Check for System / App Dialog Popups ("Включить уведомления", "Не сейчас", "Разрешить", "Оцените")
    const systemDialog = await firstVisibleSelector(driver, [
      '-ios predicate string:(type == "XCUIElementTypeAlert" OR type == "XCUIElementTypeSheet") AND visible == 1',
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Не сейчас" OR label == "Не сейчас" OR name == "Not Now" OR label == "Not Now" OR label CONTAINS[c] "Позже") AND visible == 1',
    ]);
    if (systemDialog) {
      return {
        screen: 'system-dialog',
        confidence: 0.95,
        detail: `Системный диалог или запрос разрешений: ${systemDialog}`,
        matchedSelector: systemDialog,
      };
    }

    // 3. Check for Overlay Sheet (Comments, Share Sheet, Supershare)
    const overlayIndicator = await firstVisibleSelector(driver, [
      instagramSelectors.reels.overlay.shareCell,
      instagramSelectors.reels.overlay.close,
      instagramSelectors.reels.overlay.commentSheet,
      instagramSelectors.reels.overlay.backdrop,
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "dismiss_button" OR label == "Закрыть" OR name == "sheet_dismiss_button") AND visible == 1',
    ]);
    if (overlayIndicator) {
      return {
        screen: 'overlay-sheet',
        confidence: 0.88,
        detail: `Всплывающая шторка / модальное окно: ${overlayIndicator}`,
        matchedSelector: overlayIndicator,
      };
    }

    // 4. FAST PATH: Check for TARGET REELS PLAYER
    const [playerCell, likeButton, commentButton] = await Promise.all([
      driver.$(instagramSelectors.reels.player).isDisplayed().catch(() => false),
      driver.$(instagramSelectors.reels.likeScoped).isDisplayed().catch(() => false),
      driver.$(instagramSelectors.reels.commentsScoped).isDisplayed().catch(() => false),
    ]);
    if (playerCell || (likeButton && commentButton)) {
      return {
        screen: 'reels-player',
        confidence: 0.98,
        detail: 'Полноэкранный Reels-плеер активен',
      };
    }

    // 5. Check for Creator Profile Page (accidentally tapped avatar or author name)
    const profileIndicator = await firstVisibleSelector(driver, [
      '-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeStaticText") AND (label == "Сообщение" OR label == "Message" OR label CONTAINS[c] "публикац" OR label CONTAINS[c] "подписчик" OR label CONTAINS[c] "followers") AND visible == 1',
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "user-profile-header" OR name == "profile-header-user-avatar" OR name CONTAINS[c] "profile_header") AND visible == 1',
    ]);
    const ownProfileTab = await driver.$(instagramSelectors.tabs.profile);
    const isOwnProfileTabActive = await ownProfileTab.getAttribute('value').catch(() => null) === '1'
      || await ownProfileTab.getAttribute('selected').catch(() => null) === 'true';

    if (profileIndicator && !isOwnProfileTabActive) {
      return {
        screen: 'creator-profile',
        confidence: 0.90,
        detail: `Профиль автора/пользователя: ${profileIndicator}`,
        matchedSelector: profileIndicator,
      };
    }

    // 6. Check for Camera / Story / Reels Creator Screen
    const cameraIndicator = await firstVisibleSelector(driver, [
      '~camera-close-button',
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "close-button" OR label == "Закрыть" OR name == "camera-flash-button" OR name == "capture-button" OR label CONTAINS[c] "Запись" OR name == "quick-camera-flip-button") AND visible == 1',
      '-ios predicate string:type == "XCUIElementTypeNavigationBar" AND (name CONTAINS[c] "истори" OR name CONTAINS[c] "story" OR name CONTAINS[c] "камера" OR name CONTAINS[c] "camera") AND visible == 1',
    ]);
    if (cameraIndicator) {
      return {
        screen: 'camera-story',
        confidence: 0.95,
        detail: `Камера / создание публикации или истории: ${cameraIndicator}`,
        matchedSelector: cameraIndicator,
      };
    }

    // 7. Check for Audio / Music Track Page
    const audioIndicator = await firstVisibleSelector(driver, [
      '-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeStaticText") AND (label CONTAINS[c] "Аудиодорожка" OR label CONTAINS[c] "Оригинальная аудиодорожка" OR label CONTAINS[c] "Original audio" OR name CONTAINS[c] "audio_page" OR label CONTAINS[c] "Использовать аудио" OR label CONTAINS[c] "Use audio") AND visible == 1',
      '-ios predicate string:type == "XCUIElementTypeNavigationBar" AND (name CONTAINS[c] "Аудио" OR label CONTAINS[c] "Аудио" OR name CONTAINS[c] "Audio") AND visible == 1',
    ]);
    if (audioIndicator) {
      return {
        screen: 'audio-page',
        confidence: 0.90,
        detail: `Страница аудиодорожки: ${audioIndicator}`,
        matchedSelector: audioIndicator,
      };
    }

    // 8. Check for In-App Browser (external links from bio or ads)
    const browserIndicator = await firstVisibleSelector(driver, [
      '-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeStaticText") AND (name == "Done" OR label == "Done" OR name == "Готово" OR label == "Готово" OR name == "Open in Safari" OR label CONTAINS[c] "Safari") AND visible == 1',
      '-ios predicate string:type == "XCUIElementTypeNavigationBar" AND (name CONTAINS[c] "http" OR label CONTAINS[c] "http" OR name CONTAINS[c] "www." OR label CONTAINS[c] "www.") AND visible == 1',
    ]);
    if (browserIndicator) {
      return {
        screen: 'in-app-browser',
        confidence: 0.92,
        detail: `Встроенный браузер (in-app webview): ${browserIndicator}`,
        matchedSelector: browserIndicator,
      };
    }

    // 9. Check for Direct Messages / Inbox
    const directIndicator = await firstVisibleSelector(driver, [
      '-ios predicate string:(type == "XCUIElementTypeNavigationBar" OR type == "XCUIElementTypeStaticText") AND (name == "Сообщения" OR label == "Сообщения" OR name == "Direct" OR label == "Direct" OR name CONTAINS[c] "Чаты" OR label CONTAINS[c] "Чаты") AND visible == 1',
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "new-message-button" OR label CONTAINS[c] "новое сообщение") AND visible == 1',
    ]);
    if (directIndicator) {
      return {
        screen: 'direct-inbox',
        confidence: 0.92,
        detail: `Экран личных сообщений (Direct): ${directIndicator}`,
        matchedSelector: directIndicator,
      };
    }

    // 10. Check for Explore / Search Screen
    const exploreIndicator = await firstVisibleSelector(driver, [
      '-ios predicate string:type == "XCUIElementTypeSearchField" AND visible == 1',
      '-ios predicate string:(type == "XCUIElementTypeNavigationBar" OR type == "XCUIElementTypeStaticText") AND (name CONTAINS[c] "explore" OR label CONTAINS[c] "Интересное") AND visible == 1',
    ]);
    if (exploreIndicator) {
      return {
        screen: 'explore-grid',
        confidence: 0.85,
        detail: `Экран поиска / Интересное: ${exploreIndicator}`,
        matchedSelector: exploreIndicator,
      };
    }

    // 11. Check if Reels tab is selected on tabbar
    const reelsTab = driver.$(instagramSelectors.tabs.reels);
    if (await reelsTab.isDisplayed().catch(() => false)) {
      const isSelected = await reelsTab.getAttribute('value').catch(() => null) === '1'
        || await reelsTab.getAttribute('selected').catch(() => null) === 'true';
      if (isSelected) {
        return {
          screen: 'reels-player',
          confidence: 0.80,
          detail: 'Вкладка Reels выбрана в TabBar',
        };
      }
    }

    return {
      screen: 'unknown',
      confidence: 0.30,
      detail: 'Не удалось однозначно определить экран по известным сигнатурам',
    };
  } catch (err) {
    return {
      screen: 'unknown',
      confidence: 0.0,
      detail: `Ошибка классификации: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * Smartly dismisses Instagram iOS partial/full-height modal sheets
 * (e.g. "Saved / Collect the posts you love", "Likes and views", Comments, Share).
 * Works cleanly on both iPhone 7 Plus (414x736) and iPhone 11 Pro Max (414x896):
 * - Half-height sheets (topY >= 120): tap the dimmed backdrop above the sheet first, then drag from handle.
 * - Full-height sheets (topY < 120): drag down from the sheet's actual top handle (topY + 18 -> 90%h),
 *   and if it settles into a half-sheet, immediately finish with a backdrop tap.
 */
export async function dismissPartialModalSheet(
  driver: Driver,
  width: number,
  height: number,
  signal?: AbortSignal,
): Promise<boolean> {
  const safeW = Number.isFinite(width) && width > 100 ? width : 414;
  const safeH = Number.isFinite(height) && height > 200 ? height : 736;

  const inspectSheet = async () => {
    const xml = typeof driver?.getPageSource === 'function'
      ? await driver.getPageSource().catch(error => {
          if (isRecoverableAutomationError(error)) throw error;
          return '';
        })
      : '';
    if (!xml || xml.length < 40) {
      return { xml: '', hasSheet: false, topY: null as number | null, xBtn: null as { x: number; y: number } | null };
    }
    const nodes = parseXmlNodes(xml);
    const sheetNode = nodes.find(
      n => n.visible !== false && n.name === 'ig-partial-modal-sheet-view-controller-content' && Number.isFinite(n.y),
    );
    const dismissHandle = nodes.find(
      n => n.visible !== false && n.type === 'XCUIElementTypeButton' && n.label === 'Dismiss' && Number.isFinite(n.y),
    );
    const closeX = nodes.find(
      n =>
        n.visible !== false &&
        n.type === 'XCUIElementTypeButton' &&
        (n.name === 'ig icon x pano outline 16' ||
          n.name === 'dismiss_button' ||
          n.name === 'sheet_dismiss_button' ||
          n.label === 'Close' ||
          n.label === 'Закрыть') &&
        Number.isFinite(n.x) &&
        Number.isFinite(n.y),
    );
    const hasSheet = Boolean(
      sheetNode ||
      dismissHandle ||
      nodes.some(n => n.visible && n.type === 'XCUIElementTypeSheet') ||
      hasSavedCollectionSheet(nodes) ||
      xml.includes('ig-partial-modal-sheet-view-controller-content') ||
      xml.includes('bottom_sheet_background') ||
      xml.includes('share_sheet') ||
      findCommentSheetFromXml(xml) !== null,
    );
    let topY: number | null = null;
    if (sheetNode && Number.isFinite(sheetNode.y)) {
      topY = Math.max(0, sheetNode.y);
    } else if (dismissHandle && Number.isFinite(dismissHandle.y)) {
      topY = Math.max(0, dismissHandle.y - 12);
    }
    const xBtn = closeX
      ? {
          x: Math.round(closeX.x + Math.max(8, (closeX.width || 16) / 2)),
          y: Math.round(closeX.y + Math.max(8, (closeX.height || 16) / 2)),
        }
      : null;
    return { xml, hasSheet, topY, xBtn };
  };

  const dragSheetDown = async (startY: number, endRatio = 0.90) => {
    const clampedStart = Math.max(24, Math.min(Math.round(safeH * 0.72), Math.round(startY)));
    const endY = Math.max(clampedStart + 180, Math.round(safeH * endRatio));
    await driver.performActions([{
      type: 'pointer',
      id: 'partial-sheet-dismiss-drag',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(safeW * 0.5), y: clampedStart },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 60 },
        { type: 'pointerMove', duration: 280, x: Math.round(safeW * 0.5), y: Math.min(safeH - 12, endY) },
        { type: 'pointerUp', button: 0 },
      ],
    }]).catch(() => {});
    await driver.releaseActions().catch(() => {});
    invalidatePageSourceCache(driver);
  };

  const verifiedClosed = async () => {
    const state = await inspectSheet();
    return Boolean(state.xml) && !state.hasSheet;
  };
  const initial = await inspectSheet();
  if (!initial.xml || !initial.hasSheet) return Boolean(initial.xml);

  // 1. If dimmed backdrop is exposed above a half-sheet (e.g. Likes and views y=220, half Saved y=340),
  // tapping the backdrop dismisses it cleanly without hitting any rows inside the sheet.
  if (initial.topY !== null && initial.topY >= 120) {
    const backdropY = Math.max(44, Math.min(initial.topY - 36, Math.round(initial.topY * 0.48)));
    await tapPoint(driver, Math.round(safeW * 0.5), backdropY).catch(() => {});
    invalidatePageSourceCache(driver);
    await delay(550, signal);
    const afterBackdrop = await inspectSheet();
    if (!afterBackdrop.xml || !afterBackdrop.hasSheet) return Boolean(afterBackdrop.xml);

    // Fallback: drag directly from the sheet's top drag handle (never inside the scrollable list!)
    const handleY = (afterBackdrop.topY ?? initial.topY) + 18;
    await dragSheetDown(handleY, 0.92);
    await delay(650, signal);
    return verifiedClosed();
  }

  // 2. Full-height sheet (topY < 120, e.g. "Saved / Collect the posts you love" y=20):
  // Drag down from its actual top handle (topY + 18 -> 92%h).
  const isFullHeightText = /Add to collection|Organise posts you save|Organize posts you save|Start a collection|Collect the posts you love|Добавить в подборку|Новая подборка/iu.test(initial.xml);
  const firstDragY = initial.topY !== null
    ? Math.max(28, initial.topY + 18)
    : isFullHeightText
      ? Math.round(safeH * 0.08)
      : Math.round(safeH * 0.32);

  await dragSheetDown(firstDragY, 0.92);
  await delay(650, signal);

  const afterFirstDrag = await inspectSheet();
  if (!afterFirstDrag.xml || !afterFirstDrag.hasSheet) return Boolean(afterFirstDrag.xml);

  // Full-height sheets on iOS 15.8.5 often step down from full-height (y=20) to half-height (y~340) on the first drag.
  // Finish dismissing by tapping the newly exposed backdrop above the half-sheet!
  if (afterFirstDrag.topY !== null && afterFirstDrag.topY >= 120) {
    const backdropY = Math.max(44, Math.min(afterFirstDrag.topY - 36, Math.round(afterFirstDrag.topY * 0.48)));
    await tapPoint(driver, Math.round(safeW * 0.5), backdropY).catch(() => {});
    invalidatePageSourceCache(driver);
    await delay(550, signal);
    const afterSecondStep = await inspectSheet();
    if (!afterSecondStep.xml || !afterSecondStep.hasSheet) return Boolean(afterSecondStep.xml);
    await dragSheetDown((afterSecondStep.topY ?? afterFirstDrag.topY) + 18, 0.92);
    await delay(600, signal);
    return verifiedClosed();
  }

  // Last resort: tap explicit close 'X' icon if present
  if (afterFirstDrag.xBtn) {
    await tapPoint(driver, afterFirstDrag.xBtn.x, afterFirstDrag.xBtn.y).catch(() => {});
    invalidatePageSourceCache(driver);
    await delay(550, signal);
  }
  return verifiedClosed();
}

/**
 * Intelligent Graceful Recovery Ladder (ASHS - Active Self-Healing System).
 * Recovers back to Reels player within 1-2.5 seconds depending on the current screen,
 * avoiding brutal app restarts in 95%+ of cases.
 */
export async function healNavigationToReels(
  context: ScenarioContext,
  maxLadderAttempts = 3,
): Promise<HealResult> {
  const startTime = Date.now();
  const { driver, signal } = context;
  const { width, height } = typeof driver?.getWindowSize === 'function'
    ? await driver.getWindowSize().catch(() => ({ width: 414, height: 736 }))
    : { width: 414, height: 736 };
  const responsiveCoords = calculateResponsiveCoords(getDeviceProfile(undefined, { width, height }), { width, height });

  let currentClassification = await classifyInstagramScreen(driver);
  const initialScreen = currentClassification.screen;
  globalBackstackTracker.record(initialScreen);

  const recordTelemetry = async (result: HealResult) => {
    try {
      const profileId = context.config?.activeProfileId;
      const store = (context as any).sessionStore;
      if (store && typeof store.recordHealingTelemetry === 'function' && profileId) {
        await store.recordHealingTelemetry(profileId, {
          screen: result.fromScreen,
          durationMs: result.durationMs,
          restarted: result.methodUsed === 'clean-app-restart',
        });
      }
    } catch {
      // Telemetry recording must never throw
    }
  };

  if (initialScreen === 'reels-player') {
    const res: HealResult = {
      recovered: true,
      fromScreen: 'reels-player',
      attempts: 0,
      durationMs: Date.now() - startTime,
      methodUsed: 'already-on-reels',
    };
    await recordTelemetry(res);
    return res;
  }

  context.log(
    'warn',
    `[Self-Healing] Обнаружен миссклик/нецелевой экран: [${currentClassification.screen.toUpperCase()}] (${currentClassification.detail}). Запуск ступенчатого восстановления...`,
  );

  for (let attempt = 1; attempt <= maxLadderAttempts; attempt += 1) {
    throwIfAborted(signal);
    currentClassification = await classifyInstagramScreen(driver);
    globalBackstackTracker.record(currentClassification.screen);

    if (currentClassification.screen === 'reels-player') {
      const durationMs = Date.now() - startTime;
      context.log(
        'info',
        `[Self-Healing] ✅ Успешно восстановлен Reels-плеер за ${durationMs}ms (попытка ${attempt})`,
      );
      const res: HealResult = {
        recovered: true,
        fromScreen: initialScreen,
        attempts: attempt,
        durationMs,
        methodUsed: `ladder-step-${attempt}`,
      };
      await recordTelemetry(res);
      return res;
    }

    // LOOP DETECTION: If screen remained identical across consecutive attempts, break the loop.
    // NEVER blind-tap bottom TabBar over an active overlay-sheet (that taps rows inside the sheet, e.g. Likes list!).
    if (attempt > 1 && globalBackstackTracker.isLooping(currentClassification.screen, 2)) {
      if (currentClassification.screen === 'overlay-sheet') {
        context.log(
          'warn',
          `[Self-Healing] 🔁 Повтор на экране [overlay-sheet] — повторное закрытие шторки через backdrop/handle...`,
        );
        await dismissPartialModalSheet(driver, width, height, signal);
        await delay(900, signal);
        continue;
      }
      context.log(
        'warn',
        `[Self-Healing] 🔁 Обнаружено зацикливание на экране [${currentClassification.screen}]. Принудительный клик на вкладку Reels...`,
      );
      const reelsTab = await firstDisplayedSelector(driver, [
        instagramSelectors.tabs.reels,
        '~reels-tab',
      ]);
      if (reelsTab) {
        await clickDisplayed(driver, reelsTab, 2_000);
      } else if (currentClassification.screen === 'creator-profile' || currentClassification.screen === 'audio-page') {
        // Pushed profile/audio without TabBar: tap top-left '<' Back button directly via W3C tapPoint
        const topBackY = height >= 812 ? Math.round(height * 0.072) : Math.round(height * 0.062);
        await tapPoint(driver, Math.round(width * 0.06), topBackY).catch(() => {});
        invalidatePageSourceCache(driver);
      } else {
        await tapPoint(driver, responsiveCoords.reelsTabFallback.x, responsiveCoords.reelsTabFallback.y);
      }
      await delay(1_200, signal);
      continue;
    }

    context.log(
      'info',
      `[Self-Healing] Лестница восстановления #${attempt}: целевое действие для экрана [${currentClassification.screen}]`,
    );

    // LADDER TIER 1: Specific Targeted Escape Actions based on Screen Type
    switch (currentClassification.screen) {
      case 'system-dialog': {
        // Safely dismiss native iOS alerts (e.g. Low Battery -> Close/Закрыть, never Low Power Mode)
        const alertRes = await dismissSystemAlertSafely(driver, {
          log: (lvl, msg) => context.log(lvl, msg),
        }).catch(() => ({ dismissed: false, alertText: '', buttonLabel: null }));
        if (!alertRes.dismissed) {
          const dismissBtn = await firstDisplayedSelector(driver, [
            '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Закрыть" OR label == "Закрыть" OR name == "Close" OR label == "Close" OR name == "Не сейчас" OR label == "Не сейчас" OR name == "Not Now" OR label == "Not Now" OR name == "Позже" OR label == "Позже" OR name == "Отмена" OR label == "Cancel" OR name == "Dismiss" OR label == "Dismiss") AND NOT (name CONTAINS[c] "энергосбереж" OR label CONTAINS[c] "энергосбереж" OR name CONTAINS[c] "Low Power" OR label CONTAINS[c] "Low Power") AND visible == 1',
            '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "OK" OR label == "OK" OR name == "Хорошо" OR label == "Хорошо") AND visible == 1',
          ]);
          if (dismissBtn) {
            await clickDisplayed(driver, dismissBtn, 2_000);
          } else {
            context.log('warn', '[Self-Healing] system-dialog: безопасная кнопка не найдена — пропускаю слепой тап в центр алерта');
          }
        }
        await delay(1_000, signal);
        break;
      }

      case 'in-app-browser': {
        // In-app webview: tap "Done" / "Готово" / Close "X" at top bar
        const doneBtn = await firstDisplayedSelector(driver, [
          '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Done" OR label == "Done" OR name == "Готово" OR label == "Готово" OR name == "Close" OR label == "Закрыть") AND visible == 1',
          '~Done',
          '~Готово',
        ]);
        if (doneBtn) {
          await clickDisplayed(driver, doneBtn, 2_500);
        } else {
          // Top-left or top-right close position
          await tapPoint(driver, Math.round(width * 0.08), Math.round(height * 0.06));
        }
        await delay(1_200, signal);
        break;
      }

      case 'camera-story': {
        // Camera or Story creator: Tap close 'X' at top-left
        const closeCameraBtn = await firstDisplayedSelector(driver, [
          '~camera-close-button',
          '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "close-button" OR label == "Закрыть" OR name == "Cancel" OR label == "Отмена") AND visible == 1',
        ]);
        if (closeCameraBtn) {
          await clickDisplayed(driver, closeCameraBtn, 2_000);
        } else {
          // Top-left standard 'X' coordinate for camera
          await tapPoint(driver, Math.round(width * 0.08), Math.round(height * 0.06));
        }
        await delay(1_200, signal);
        break;
      }

      case 'creator-profile':
      case 'audio-page': {
        // If bottom TabBar Reels tab is directly visible (e.g. own profile tab where there is NO Back button),
        // tap Reels tab directly instead of blindly tapping top-left (which hits '+' Create on own profile!).
        if (currentClassification.screen === 'creator-profile') {
          const directReelsTab = await firstDisplayedSelector(driver, [
            instagramSelectors.tabs.reels,
            '~reels-tab',
          ]);
          if (directReelsTab) {
            await clickDisplayed(driver, directReelsTab, 2_000).catch(() => {});
            await delay(800, signal);
            // iOS 15.8.5 sometimes swallows element.click() on bottom TabBar -> verify via quick W3C tapPoint fallback
            const stillProfile = (await classifyInstagramScreen(driver).catch(() => null))?.screen === 'creator-profile';
            if (stillProfile) {
              const size = await driver.getWindowSize().catch(() => ({ width: 414, height: 736 }));
              const barY = size.height >= 812 ? Math.round(size.height * 0.932) : Math.round(size.height * 0.96);
              await tapPoint(driver, Math.round(size.width * 0.30), barY).catch(() => {});
              await delay(900, signal);
            }
            break;
          }
        }
        // Back navigation: tap Navigation Back button or edge-swipe
        const backBtn = await firstVisibleSelector(driver, [
          '~back-button',
          '~navigation-bar-back-button',
          '~Back',
          '~Назад',
          '-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "back" OR label CONTAINS[c] "назад" OR label CONTAINS[c] "Back" OR name == "Назад") AND visible == 1',
          '-ios class chain:**/XCUIElementTypeNavigationBar/**/XCUIElementTypeButton[`visible == 1`][1]',
        ]);
        if (backBtn) {
          await clickDisplayed(driver, backBtn, 2_000);
          invalidatePageSourceCache(driver);
        } else {
          // Pushed profile/audio without TabBar: tap top-left '<' Back coordinate first, then edge-swipe
          const topBackY = height >= 812 ? Math.round(height * 0.072) : Math.round(height * 0.062);
          await tapPoint(driver, Math.round(width * 0.06), topBackY).catch(() => {});
          await delay(500, signal);
          invalidatePageSourceCache(driver);
          const stillStuck = (await classifyInstagramScreen(driver).catch(() => null))?.screen === currentClassification.screen;
          if (stillStuck) {
            await driver.performActions([{
              type: 'pointer',
              id: 'edge-back-swipe',
              parameters: { pointerType: 'touch' },
              actions: [
                { type: 'pointerMove', duration: 0, x: 4, y: Math.round(height * 0.45) },
                { type: 'pointerDown', button: 0 },
                { type: 'pause', duration: 60 },
                { type: 'pointerMove', duration: 280, x: Math.round(width * 0.72), y: Math.round(height * 0.45) },
                { type: 'pointerUp', button: 0 },
              ],
            }]).catch(() => {});
            await driver.releaseActions().catch(() => {});
            invalidatePageSourceCache(driver);
          }
        }
        await delay(900, signal);
        break;
      }

      case 'overlay-sheet': {
        // Prefer clicking the explicit dimmed backdrop or drag-handle close button if exposed (e.g. Account Switcher sheet)
        const sheetBackdrop = await firstDisplayedSelector(driver, [
          '~bottom_sheet_background',
          '~feed-controls-menu-drag-handle',
          '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "dismiss_button" OR name == "sheet_dismiss_button" OR label == "Закрыть") AND visible == 1',
        ]);
        if (sheetBackdrop) {
          await clickDisplayed(driver, sheetBackdrop, 2_000).catch(() => {});
          invalidatePageSourceCache(driver);
        } else {
          await dismissPartialModalSheet(driver, width, height, signal);
        }
        await delay(800, signal);
        break;
      }

      case 'stories-viewer': {
        // Dismiss story viewer via swipe down before tapping Reels tab
        await driver.performActions([{
          type: 'pointer',
          id: 'story-heal-swipe-down',
          parameters: { pointerType: 'touch' },
          actions: [
            { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.25) },
            { type: 'pointerDown', button: 0 },
            { type: 'pause', duration: 80 },
            { type: 'pointerMove', duration: 280, x: Math.round(width * 0.5), y: Math.round(height * 0.78) },
            { type: 'pointerUp', button: 0 },
          ],
        }]).catch(() => {});
        await driver.releaseActions().catch(() => {});
        await delay(900, signal);
        const reelsTabAfterStory = await firstDisplayedSelector(driver, [
          instagramSelectors.tabs.reels,
          '~reels-tab',
        ]);
        if (reelsTabAfterStory) {
          await clickDisplayed(driver, reelsTabAfterStory, 2_000);
          await delay(900, signal);
        }
        break;
      }

      case 'home-feed':
      case 'notifications':
      case 'post-detail':
      case 'direct-inbox':
      case 'explore-grid': {
        // Tap Reels tab in bottom navigation bar (2nd of 5 tabs = 30% width via responsiveCoords)
        const reelsTab = await firstDisplayedSelector(driver, [
          instagramSelectors.tabs.reels,
          '~reels-tab',
          '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "reels-tab" OR label CONTAINS[c] "Reels") AND visible == 1',
        ]);
        if (reelsTab) {
          await clickDisplayed(driver, reelsTab, 2_500);
        } else if (currentClassification.screen === 'notifications' || currentClassification.screen === 'post-detail') {
          const backBtn = await firstVisibleSelector(driver, [
            '~navigation-bar-back-button',
            '~Back',
            '~Назад',
          ]);
          if (backBtn) {
            await clickDisplayed(driver, backBtn, 2_000);
          } else {
            await tapPoint(driver, responsiveCoords.reelsTabFallback.x, responsiveCoords.reelsTabFallback.y);
          }
        } else {
          await tapPoint(driver, responsiveCoords.reelsTabFallback.x, responsiveCoords.reelsTabFallback.y);
        }
        await delay(1_200, signal);
        break;
      }

      case 'springboard': {
        // Bring Instagram back to foreground
        const bundleId = context.config.bundleId || 'com.burbn.instagram';
        await driver.executeScript('mobile: activateApp', [{ bundleId }]);
        await delay(2_000, signal);
        break;
      }

      default: {
        // Unknown screen: Attempt standard top-left back, then Reels tab
        const genericBack = await firstDisplayedSelector(driver, [
          '~navigation-bar-back-button',
          '~Back',
          '~Назад',
          '-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "back" OR label CONTAINS[c] "назад" OR label CONTAINS[c] "close" OR label CONTAINS[c] "закрыть") AND visible == 1',
        ]);
        if (genericBack) {
          await clickDisplayed(driver, genericBack, 2_000);
        } else {
          // Tap top-left
          await tapPoint(driver, Math.round(width * 0.08), Math.round(height * 0.06));
        }
        await delay(1_000, signal);
        // Then attempt Reels tab tap
        const tab = await firstDisplayedSelector(driver, [instagramSelectors.tabs.reels]);
        if (tab) {
          await clickDisplayed(driver, tab, 2_000);
        }
        await delay(1_000, signal);
        break;
      }
    }
  }

  // LADDER TIER 2: If graceful steps failed, verify one last time before hard restart
  currentClassification = await classifyInstagramScreen(driver);
  if (currentClassification.screen === 'reels-player') {
    const res: HealResult = {
      recovered: true,
      fromScreen: initialScreen,
      attempts: maxLadderAttempts,
      durationMs: Date.now() - startTime,
      methodUsed: 'late-ladder-settle',
    };
    await recordTelemetry(res);
    return res;
  }

  // LADDER TIER 3: Clean application restart (final failsafe)
  context.log(
    'warn',
    `[Self-Healing] Ступенчатые действия не смогли вернуть Reels-плеер (текущий экран: ${currentClassification.screen}) -> выполнение мягкого перезапуска Instagram`,
  );
  await restartInstagramApp(context, `Self-healing fallback from ${currentClassification.screen}`);
  await delay(1_500, signal);
  const postRestartReelsTab = await firstDisplayedSelector(driver, [
    instagramSelectors.tabs.reels,
    '~reels-tab',
    '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "reels-tab" OR label CONTAINS[c] "Reels") AND visible == 1',
  ]);
  if (postRestartReelsTab) {
    await clickDisplayed(driver, postRestartReelsTab, 2_500).catch(() => {});
  } else {
    await tapPoint(driver, responsiveCoords.reelsTabFallback.x, responsiveCoords.reelsTabFallback.y).catch(() => {});
  }
  await delay(1_500, signal);

  const postRestartCheck = await classifyInstagramScreen(driver);
  const restartResult: HealResult = {
    recovered: postRestartCheck.screen === 'reels-player',
    fromScreen: initialScreen,
    attempts: maxLadderAttempts + 1,
    durationMs: Date.now() - startTime,
    methodUsed: 'clean-app-restart',
  };
  await recordTelemetry(restartResult);
  return restartResult;
}
