import { randomInteger } from '../random.js';
import type { EnduranceEventPlan } from '../stochastic-events.js';
import { ContentKeywordFilter, type ContentPriorityTier } from '../content-keyword-filter.js';
import {
  activateTargetApp,
  clickDisplayed,
  delay,
  firstDisplayedSelector,
  firstVisibleSelector,
  recordScenarioAction,
  tapPoint,
  throwIfAborted,
  waitForWarmupDwell,
  type Driver,
  type ScenarioContext,
} from './context.js';
import { instagramSelectors } from './instagram-selectors.js';
import { fingerprintReelsSource } from '../reels-gesture.js';
import { detectReelsAd } from '../reels-ad-detector.js';
import { inspectLocalReelPriority } from '../local-reel-priority.js';
import { performVerifiedReelsSwipe } from './reels-swipe.js';
import { getSeenVideoGuardForProfile, isCurrentReelLikedInXml } from '../warmup/seen-video-guard.js';
import { dismissReelsOverlay, enterReelsPlayer } from './reels-state-machine.js';
import { saveLiveActionScreenshot, traceLiveAction } from '../visual-qa.js';
import { withUiWatchdog } from '../ui-watchdog.js';
import { inspectCurrentReel } from './reel-inspection.js';
import { assertScreen, evaluateScreenFromXml } from '../screen-assert.js';
import { classifyInstagramScreenFromXml } from '../screen-classifier.js';
import { parseXmlNodes } from '../dom/fast-xml-index.js';
import { calculateResponsiveCoords, getDeviceProfile } from '../device-profile.js';
import {
  verifyLikeAction, isLikeButtonExplicitlyInactive,
  verifyCommentSheetAction,
  verifyRepostAction,
  verifyFollowAction,
} from '../action-verifier.js';

export interface SearchProbeOptions {
  maxVideos?: number;
  deadlineMs?: number;
  onVideoViewed?: () => void;
}

/**
 * Fast single-XML check for Instagram search results screen (both EN and RU UI),
 * including the modern "For you | Accounts | Not personalised | Audio | Tags" layout
 * and classic "Reels / Top" layouts across iPhone 7 Plus and iPhone 11 Pro Max.
 */
export function isSearchResultsScreenXml(xml: string): boolean {
  if (!xml || xml.length < 80) return false;
  const nodes = parseXmlNodes(xml);
  if (nodes.length === 0) return false;

  const visible = nodes.filter(node => node.visible);
  if (visible.some(node => node.type === 'XCUIElementTypeKeyboard' || node.type === 'XCUIElementTypeAlert'
    || node.type === 'XCUIElementTypeSheet' || node.name === 'ig-partial-modal-sheet-view-controller-content')) return false;
  const resultTabLabels = /^(?:For you|Для вас|Accounts|Аккаунты|Not personalised|Not personalized|Не персонализировано|Audio|Аудио|Tags|Метки|Places|Места|Reels|Рилс|Top|Лучшее)$/iu;
  const tabs = new Set(visible.flatMap(node => [node.name.trim(), node.label.trim()]).filter(label => resultTabLabels.test(label)));
  if (visible.some(node => /^search-(?:for-you|user|audio|tag|place|non-profiled-user|reels)-serp$/iu.test(node.name))
    || tabs.size >= 2) return true;

  const hasMediaGridCell = nodes.some(
    n => n.visible !== false
      && n.type === 'XCUIElementTypeCell'
      && /media-discovery|sundial|video|reel|explore/iu.test(`${n.name} ${n.label}`),
  );
  const hasBackButton = nodes.some(
    n => n.visible !== false
      && n.type === 'XCUIElementTypeButton'
      && /^(?:back|назад|back-button|navigation-bar-back-button)$/iu.test(`${n.name || n.label}`.trim()),
  );
  return hasMediaGridCell && hasBackButton && visible.some(node =>
    node.type === 'XCUIElementTypeSearchField' || /^(?:search-bar|search-text-input)$/iu.test(node.name));
}

export function findVerifiedSearchVideoCards(xml: string, width: number, height: number) {
  if (!isSearchResultsScreenXml(xml)) return [];
  const nodes = parseXmlNodes(xml).filter(node => node.visible);
  const isVideo = (name: string, label: string) =>
    /(?:^|[-_ \s])(?:video|reel|reels|sundial|views|видео|рилс|просмотров)(?:$|[-_ \s])/iu.test(name + ' ' + label);
  const reelsFilterSelected = nodes.some(node => [node.name, node.label].some(label => /^(?:reels|рилс|search-reels-serp)$/iu.test(label))
    && /^(?:1|true|selected)$/iu.test(node.value));
  return nodes.filter(node =>
    (node.type === 'XCUIElementTypeCell' || node.type === 'XCUIElementTypeButton')
    && node.width >= width * 0.28 && node.width <= width * 0.65
    && node.height >= height * 0.14
    && node.centerX > 0 && node.centerX < width
    && node.y >= height * 0.16 && node.centerY <= height * 0.84
    && (isVideo(node.name, node.label) || (reelsFilterSelected && /media-discovery|search-collection-view-cell/iu.test(node.name))
      || nodes.some(marker => marker !== node && /^(?:XCUIElementTypeImage|XCUIElementTypeStaticText)$/u.test(marker.type)
        && /^(?:play video|video|reel|видео|рилс)$/iu.test(marker.name || marker.label)
        && marker.centerX >= node.x && marker.centerX <= node.x + node.width
        && marker.centerY >= node.y && marker.centerY <= node.y + node.height)))
    .sort((left, right) => left.y - right.y || left.x - right.x);
}

export async function runReadOnlySearchProbe(
  context: ScenarioContext,
  query: string,
  tag = 'search',
  options?: SearchProbeOptions,
): Promise<number> {
  let steps = 0;
  const effectiveDeadlineMs = Math.min(context.sessionDeadlineMs ?? Infinity, options?.deadlineMs ?? Infinity);
  if (Date.now() >= effectiveDeadlineMs) return 0;
  const artifactPrefix = `${(context.profileId ?? 'profile').replace(/[^a-z0-9_-]+/giu, '_')}_${tag}`;
  throwIfAborted(context.signal);
  context.setCurrentAction?.(`Поиск ${query}`);
  await activateTargetApp(context);

  const windowSize = await context.driver.getWindowSize();
  const deviceProfile = getDeviceProfile(undefined, windowSize);
  const responsiveCoords = calculateResponsiveCoords(deviceProfile, windowSize);

  const searchTabSelectors = [
    instagramSelectors.tabs.search,
    '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "explore-tab" OR label == "Поиск" OR label == "Search") AND visible == 1',
    '-ios class chain:**/XCUIElementTypeButton[`name == "explore-tab"`]',
  ];
  const searchTab = await firstDisplayedSelector(context.driver, searchTabSelectors);
  if (searchTab) {
    await traceLiveAction(context, `tap search tab ${searchTab}`);
    try { await clickDisplayed(context.driver, searchTab, 4_000); } catch { /* Best effort */ }
  } else {
    context.log('info', `Search tab not found via element -> tapping responsive explore tab (${responsiveCoords.exploreTabFallback.x}, ${responsiveCoords.exploreTabFallback.y})`);
    await tapPoint(context.driver, responsiveCoords.exploreTabFallback.x, responsiveCoords.exploreTabFallback.y);
  }
  await delay(1_200, context.signal);

  const fieldSelectors: string[] = Array.from(
    Array.isArray(instagramSelectors.search.field)
      ? instagramSelectors.search.field
      : [instagramSelectors.search.field],
  );

  // Verify we actually landed on the Explore screen; retry with W3C tapPoint if iOS 15.8.5 swallowed element.click()
  let exploreCheck = await assertScreen(context, 'explore-screen');
  if (!exploreCheck.passed) {
    await tapPoint(context.driver, responsiveCoords.exploreTabFallback.x, responsiveCoords.exploreTabFallback.y);
    await delay(1_200, context.signal);
    exploreCheck = await assertScreen(context, 'explore-screen');
  }
  const onExploreScreen = exploreCheck.passed || Boolean(await firstVisibleSelector(context.driver, [
    ...fieldSelectors,
    '-ios predicate string:type == "XCUIElementTypeSearchField" AND visible == 1',
  ]));
  if (!onExploreScreen) {
    context.log('warn', `Niche search probe (${query}): Explore screen did not open after tab tap; returning to Reels without searching`);
    context.setCurrentAction?.('Экран поиска не открылся — возврат в Reels', 2);
    await enterReelsPlayer(context, true);
    return 1;
  }

  // On this IG build the tab tap opens Explore with the search field already
  // visible; no separate entry button tap is needed (the old broad entry
  // predicate tapped invisible nodes and broke the whole probe).
  const entrySelectors: string[] = Array.from(
    Array.isArray(instagramSelectors.search.entry)
      ? instagramSelectors.search.entry
      : [instagramSelectors.search.entry],
  );
  let fieldSelector = await firstVisibleSelector(context.driver, fieldSelectors);

  // If Explore was previously scrolled down (e.g. by ExploreEpisode), Instagram collapses
  // the top Search bar off-screen. Tapping the active Search/Explore tab a second time
  // scrolls Explore straight to top and immediately exposes the Search bar!
  if (!fieldSelector) {
    context.log('info', 'Explore search bar collapsed (scrolled grid) -> tapping Search tab again to scroll to top and reveal search field');
    const reTapExplore = await firstDisplayedSelector(context.driver, searchTabSelectors);
    if (reTapExplore) {
      await clickDisplayed(context.driver, reTapExplore, 2_500).catch(() => {});
    } else {
      await tapPoint(context.driver, responsiveCoords.exploreTabFallback.x, responsiveCoords.exploreTabFallback.y);
    }
    await delay(1_100, context.signal);
    fieldSelector = await firstVisibleSelector(context.driver, fieldSelectors);
  }

  // Secondary reveal: gentle downward scroll on Explore to un-collapse the header bar
  if (!fieldSelector) {
    await context.driver.performActions([{
      type: 'pointer',
      id: 'explore-reveal-search-bar',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(windowSize.width * 0.5), y: Math.round(windowSize.height * 0.28) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 60 },
        { type: 'pointerMove', duration: 280, x: Math.round(windowSize.width * 0.5), y: Math.round(windowSize.height * 0.68) },
        { type: 'pointerUp', button: 0 },
      ],
    }]).catch(() => {});
    await context.driver.releaseActions().catch(() => {});
    await delay(1_000, context.signal);
    fieldSelector = await firstVisibleSelector(context.driver, fieldSelectors);
  }

  // Fallback: tap the search field by its responsive top bar coordinate (works on both 7 Plus & 11 Pro Max).
  if (!fieldSelector) {
    const topBarY = windowSize.height >= 812 ? Math.round(windowSize.height * 0.085) : 55;
    context.log('warn', `Search field not exposed via element -> executing fallback top search bar coordinate tap (x: 45%, y: ${topBarY}px)`);
    await tapPoint(context.driver, Math.round(windowSize.width * 0.45), topBarY);
    await delay(1_500, context.signal);
    fieldSelector = await firstVisibleSelector(context.driver, fieldSelectors);
  }
  if (!fieldSelector) {
    context.log('warn', `Niche search probe (${query}): search field is not exposed after entry tap; returning to Reels without typing`);
    await saveLiveActionScreenshot(context, `${artifactPrefix}_search_field_not_exposed_${Date.now()}.png`);
    await enterReelsPlayer(context);
    return 1;
  }

  try {
    const field = await context.driver.$(fieldSelector);
    await field.click().catch(() => {});
    await delay(950, context.signal);
    // Instagram replaces the Explore bar stub with an active SearchField after focus tap;
    // re-resolve the active field before setValue so elementClear does not fail on a stale handle.
    const activeSelector = await firstVisibleSelector(context.driver, fieldSelectors) ?? fieldSelector;
    const activeField = await context.driver.$(activeSelector);
    await traceLiveAction(context, `setValue ${activeSelector} text=${JSON.stringify(query)}`);
    await withUiWatchdog(context, `search setValue ${query}`, async () => activeField.setValue(`${query}\n`));
  } catch (err) {
    context.log('warn', `Search setValue notice: ${err instanceof Error ? err.message : String(err)}; attempting keys fallback`);
    try {
      await context.driver.keys(`${query}\n`);
    } catch {}
  }
  await saveLiveActionScreenshot(context, `${artifactPrefix}_search_query_${Date.now()}.png`);
  await recordScenarioAction(context, 'SEARCH', query);

  // Check if setValue(`${query}\n`) already submitted and opened search results!
  await delay(1_400, context.signal);
  let resultsXml = await context.driver.getPageSource().catch(() => '');
  let resultsLoaded = isSearchResultsScreenXml(resultsXml);

  if (!resultsLoaded) {
    // Prefer pressing the keyboard Search/Return key before tapping firstSuggestion
    // (tapping firstSuggestion can accidentally open a user profile instead of search results).
    const keyboardKey = await firstDisplayedSelector(context.driver, [
      instagramSelectors.search.keyboardSearchKey,
    ]);
    if (keyboardKey) {
      await traceLiveAction(context, `submit search via keyboard ${keyboardKey}`);
      try { await clickDisplayed(context.driver, keyboardKey, 3_000); } catch { /* Best effort */ }
    } else {
      try {
        await context.driver.keys(['\uE007']);
      } catch { /* Best effort */ }
    }
    await delay(1_800, context.signal);
    resultsXml = await context.driver.getPageSource().catch(() => '');
    resultsLoaded = isSearchResultsScreenXml(resultsXml);
  }

  if (!resultsLoaded) {
    // Last fallback: tap first search suggestion row
    const suggestionKey = await firstDisplayedSelector(context.driver, [
      instagramSelectors.search.firstSuggestion,
    ]);
    if (suggestionKey) {
      await traceLiveAction(context, `submit search via suggestion ${suggestionKey}`);
      try { await clickDisplayed(context.driver, suggestionKey, 3_000); } catch { /* Best effort */ }
      await delay(1_800, context.signal);
      resultsXml = await context.driver.getPageSource().catch(() => '');
      resultsLoaded = isSearchResultsScreenXml(resultsXml);
    }
  }

  if (!resultsLoaded) {
    context.log('warn', `Niche search probe (${query}): submit did not produce results screen; returning to Reels (no retry loop)`);
    await saveLiveActionScreenshot(context, `${artifactPrefix}_search_no_results_${Date.now()}.png`);
    await enterReelsPlayer(context, true);
    return 2;
  }

  context.log('info', `Endurance search probe: results loaded for “${query}”`);
  await delay(900, context.signal);

  const filter = parseXmlNodes(resultsXml).find(node => node.visible && node.enabled
    && node.type === 'XCUIElementTypeButton' && node.centerY > 0 && node.centerY < windowSize.height * 0.24
    && node.centerX > 0 && node.centerX < windowSize.width
    && [node.name, node.label].some(label => /^(?:reels|рилс|search-reels-serp)$/iu.test(label)));
  if (filter && Date.now() < effectiveDeadlineMs && !/^(?:1|true|selected)$/iu.test(filter.value)) {
    await tapPoint(context.driver, Math.round(filter.centerX), Math.round(filter.centerY));
    await delay(800, context.signal);
  }

  let playerSource = '';
  let previousCard = '';
  for (let attempt = 0; attempt < 2 && Date.now() < effectiveDeadlineMs; attempt++) {
    throwIfAborted(context.signal);
    // Refresh the grid after any navigation. A stale coordinate could hit a user row or profile.
    resultsXml = await withUiWatchdog(context, 'search results snapshot', () => context.driver.getPageSource());
    const cards = findVerifiedSearchVideoCards(resultsXml, windowSize.width, windowSize.height);
    const card = cards.find(node => JSON.stringify([node.name, node.label, node.x, node.y]) !== previousCard);
    if (!card) break;
    previousCard = JSON.stringify([card.name, card.label, card.x, card.y]);
    await traceLiveAction(context, `tap verified search video ${card.name || card.label} (${card.centerX}, ${card.centerY})`);
    await tapPoint(context.driver, Math.round(card.centerX), Math.round(card.centerY));
    await delay(1_200, context.signal);
    const opened = await withUiWatchdog(context, 'search result screen', () => context.driver.getPageSource());
    if (evaluateScreenFromXml(opened, 'reels-player')?.passed) {
      playerSource = opened;
      break;
    }
    const surface = classifyInstagramScreenFromXml(opened).screen;
    if (isSearchResultsScreenXml(opened)) continue;
    if (surface !== 'creator-profile' && surface !== 'post-detail') break;
    const back = await firstDisplayedSelector(context.driver, [...instagramSelectors.search.backButton, '~profile-back-button']);
    if (!back) break;
    await clickDisplayed(context.driver, back, 2_500);
    await delay(750, context.signal);
  }

  if (!playerSource) {
    await saveLiveActionScreenshot(context, `${artifactPrefix}_search_player_not_opened_${Date.now()}.png`);
    context.log('warn', `[Search] No confirmed video player for “${query}”; returning to Reels`);
    context.setCurrentAction?.('Результат поиска не открылся');
    await enterReelsPlayer(context, true);
    return 3;
  }

  const { width, height } = windowSize;
  const videoCount = options?.maxVideos ?? context.config.nicheSearchWindowSize ?? 10;
  const keywordFilter = new ContentKeywordFilter(context.config.testKeywords);
  const seenGuard = getSeenVideoGuardForProfile(context.profileId);
  let consecutiveSeenSkips = 0;
  let currentSearchXml: string | undefined = playerSource;
  let videosViewed = 0;

  for (let i = 1; i <= videoCount; i += 1) {
    throwIfAborted(context.signal);
    if (Date.now() >= effectiveDeadlineMs) {
      context.log('info', `[Поиск Ниши CS2 · ${tag}] Достигнут лимит времени визита/слайса на видео (${i}/${videoCount}) -> завершение поиска`);
      break;
    }
    const { source, inspection: rawInspection } = await inspectCurrentReel(context, keywordFilter, { initialSource: currentSearchXml });
    currentSearchXml = source;
    if (!evaluateScreenFromXml(source, 'reels-player')?.passed) break;

    // Never watch, comment on, or like Ads inside search video player!
    const adCheck = detectReelsAd(source);
    if (adCheck.isAd) {
      context.log('info', `[Поиск Ниши CS2 · ${tag}] Ad detected (${adCheck.markers.join(', ')}) -> instant skip`);
      await recordScenarioAction(context, 'AD_SKIPPED', 'search');
      const skipAd = await performVerifiedReelsSwipe(context, `search_ad_skip_${Date.now()}_${i}`, 2, source);
      currentSearchXml = skipAd.afterSource;
      steps += skipAd.attempts;
      if (!skipAd.playerAvailable) break;
      continue;
    }

    // In local edition, apply strict language + ad + topical priority so non-English videos are never engaged
    const localPriority = process.env.LOCAL_IPHONE_EDITION === '1' ? inspectLocalReelPriority(source) : null;
    const inspection = localPriority
      ? { ...rawInspection, tier: localPriority.tier }
      : rawInspection;

    const fingerprint = fingerprintReelsSource(source, height);

    if (
      (seenGuard.hasSeen(fingerprint) || isCurrentReelLikedInXml(source))
      && consecutiveSeenSkips < 3
    ) {
      consecutiveSeenSkips += 1;
      context.log(
        'info',
        `[Поиск Ниши CS2 · ${tag}] ⏭️ Видео (${i}/${videoCount}) уже просмотрено/лайкнуто (пропуск ${consecutiveSeenSkips}/3) -> верифицированный свайп вперёд`,
      );
      const skipTransition = await performVerifiedReelsSwipe(
        context,
        `search_seen_skip_${Date.now()}_${i}`,
        2,
        source,
      );
      currentSearchXml = skipTransition.afterSource;
      steps += skipTransition.attempts;
      if (!skipTransition.playerAvailable) break;
      continue;
    }
    consecutiveSeenSkips = 0;
    seenGuard.markSeen(fingerprint, false);

    if (context.profileId && context.sessionStateStore?.recordContentTier) {
      await context.sessionStateStore.recordContentTier(context.profileId, inspection.tier);
    }

    let dwellDurationSec: number;
    if (inspection.tier === 'english-cs2') {
      dwellDurationSec = randomInteger(16, 26, context.random);
    } else if (inspection.tier === 'english-general') {
      dwellDurationSec = randomInteger(8, 14, context.random);
    } else {
      dwellDurationSec = randomInteger(2, 4, context.random);
    }

    const engagementLabel = inspection.tier === 'english-cs2'
      ? `Приоритет #1 (${inspection.coreMatches.join(', ') || 'cs2'})`
      : inspection.tier === 'english-general'
        ? 'Приоритет #2 (English)'
        : 'Приоритет #3 (пропуск без вовлечения)';

    context.log(
      'info',
      `[Поиск Ниши CS2 · ${tag}] Видео (${i}/${videoCount}): ${engagementLabel}, просмотр ${dwellDurationSec}с`,
    );
    context.setCurrentAction?.(`Прогрев ниши CS2 (${query}) [${i}/${videoCount}]`, dwellDurationSec);
    if (!await waitForWarmupDwell(context, dwellDurationSec * 1_000, effectiveDeadlineMs, true)) break;
    videosViewed++;
    options?.onVideoViewed?.();
    if (Date.now() >= effectiveDeadlineMs) break;

    // Priority-based engagement inside search feed. Non-target reels are
    // skipped without any like/comment/repost interaction.
    const engageSteps = await executeHumanEngagementForTier(context, inspection.tier, true);
    steps += engageSteps;
    if (engageSteps > 0) {
      seenGuard.markSeen(fingerprint, true);
    }

    // Heartbeat & progress: prevent false PC sleep detection during long search probes
    const warmupTargetReached = await context.onWarmupCycleProgress?.(steps, videoCount);
    if (warmupTargetReached === true) {
      context.log('info', `[Поиск Ниши CS2 · ${tag}] Цель прогрева визита достигнута на видео (${i}/${videoCount}) -> завершение поиска`);
      break;
    }

    if (i < videoCount && Date.now() < effectiveDeadlineMs) {
      context.log('info', `[Поиск Ниши CS2] Верифицированный свайп к следующему видео (${i + 1}/${videoCount}) внутри полноэкранного плеера`);
      const transition = await performVerifiedReelsSwipe(
        context,
        `search_feed_swipe_${Date.now()}_${i}`,
        2,
        engageSteps === 0 ? source : undefined,
      );
      currentSearchXml = transition.afterSource;
      steps += transition.attempts;
      if (!transition.playerAvailable) break;
    }
  }

  context.log('info', `[Поиск Ниши CS2 · ${tag}] Просмотрено ${videosViewed} из ${videoCount} видео; возврат в основную ленту Reels`);
  await enterReelsPlayer(context, true);
  return 8 + steps;
}

export async function isReelAlreadyLiked(driver: Driver): Promise<boolean> {
  try {
    // WATCHDOG (2026-09-07 audit): called before every like attempt.
    const pageSource = await driver.getPageSource().catch(() => '');
    if (
      /name="unlike-button"/iu.test(pageSource) ||
      /label="[^"]*(?:не нравится|отменить отметку|отметка «нравится» поставлена|unlike)[^"]*"/iu.test(pageSource) ||
      /name="like-button"[^>]*(?:value="1"|selected="true"|selected="1")/iu.test(pageSource)
    ) {
      return true;
    }

    const likeBtn = await firstDisplayedSelector(driver, [
      instagramSelectors.reels.likeScoped,
      instagramSelectors.reels.like,
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "like" OR label CONTAINS[c] "Нравится" OR label CONTAINS[c] "Like" OR name CONTAINS[c] "unlike" OR label CONTAINS[c] "Не нравится") AND visible == 1',
    ]);
    if (likeBtn) {
      const el = await driver.$(likeBtn);
      const [val, selected, label, name] = await Promise.all([
        el.getAttribute('value').catch(() => null),
        el.getAttribute('selected').catch(() => null),
        el.getAttribute('label').catch(() => ''),
        el.getAttribute('name').catch(() => ''),
      ]);
      const labelStr = String(label || '').toLowerCase();
      const nameStr = String(name || '').toLowerCase();
      if (
        val === '1' ||
        val === 'true' ||
        selected === '1' ||
        selected === 'true' ||
        labelStr.includes('unlike') ||
        labelStr.includes('не нравится') ||
        labelStr.includes('отменить') ||
        labelStr.includes('поставлен') ||
        nameStr.includes('unlike')
      ) {
        return true;
      }
    }
  } catch {}
  return false;
}

export async function validateEnduranceControls(
  context: ScenarioContext,
  plan: EnduranceEventPlan,
): Promise<number> {
  const artifactPrefix = (context.profileId ?? 'profile').replace(/[^a-z0-9_-]+/giu, '_');
  let steps = 0;
  if (plan.validateLikeControl) {
    steps += await validateControl(context, instagramSelectors.reels.likeScoped, 'Like');
  }
  if (plan.validateRepostControl) {
    steps += await validateControl(context, instagramSelectors.reels.repostScoped, 'Repost');
  }
  if (plan.exerciseCommentsModal) {
    const selector = await firstDisplayedSelector(context.driver, [
      instagramSelectors.reels.commentsScoped,
      instagramSelectors.reels.comments,
    ]);
    if (selector) {
      context.setCurrentAction?.('Анализ комментариев', 4);
      await traceLiveAction(context, `tap ${selector}`);
      await withUiWatchdog(context, 'open comments', async () => {
        await clickDisplayed(context.driver, selector, 4_000);
      });
      await saveLiveActionScreenshot(context, `${artifactPrefix}_comments_opened.png`);
      await recordScenarioAction(context, 'COMMENTS_OPENED', 'current-reel');
      context.log('info', 'Comments modal opened for neutral UI responsiveness check');
      const commentDuration = context.config.validationSessionSeconds > 0
        ? 4
        : randomInteger(5, 15, context.random);
      context.setCurrentAction?.('Анализ комментариев', commentDuration);
      try {
        const { width, height } = await context.driver.getWindowSize();
        await context.driver.performActions([{
          type: 'pointer',
          id: 'comment-scroll-down',
          parameters: { pointerType: 'touch' },
          actions: [
            { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.75) },
            { type: 'pointerDown', button: 0 },
            { type: 'pause', duration: 60 },
            { type: 'pointerMove', duration: 350, x: Math.round(width * 0.49), y: Math.round(height * 0.45) },
            { type: 'pointerUp', button: 0 },
          ],
        }]);
        await context.driver.releaseActions();
        await delay(2_000, context.signal);
        await context.driver.performActions([{
          type: 'pointer',
          id: 'comment-scroll-up',
          parameters: { pointerType: 'touch' },
          actions: [
            { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.45) },
            { type: 'pointerDown', button: 0 },
            { type: 'pause', duration: 60 },
            { type: 'pointerMove', duration: 300, x: Math.round(width * 0.51), y: Math.round(height * 0.7) },
            { type: 'pointerUp', button: 0 },
          ],
        }]);
        await context.driver.releaseActions();
      } catch { /* Best-effort comment scroll. */ }
      await delay(Math.max(1_000, commentDuration * 1_000 - 3_000), context.signal);
      await withUiWatchdog(context, 'close comments', async () => {
        await dismissReelsOverlay(context);
      });
      await traceLiveAction(context, 'tap/safe-dismiss comments overlay completed');
      await saveLiveActionScreenshot(context, `${artifactPrefix}_comments_closed.png`);
      context.log('info', 'Comments modal closed and Reels player revalidated');
      if (context.validationEventState) context.validationEventState.commentsDone = true;
      steps += 2;
    } else {
      context.log('warn', 'Comments modal probe skipped: control is not visible');
    }
  }
  return steps;
}

async function validateControl(
  context: ScenarioContext,
  selector: string,
  label: string,
): Promise<number> {
  const element = await context.driver.$(selector);
  const [existing, displayed, enabled] = await Promise.all([
    element.isExisting(),
    element.isDisplayed().catch(() => false),
    element.isEnabled().catch(() => false),
  ]);
  context.log(
    existing && displayed && enabled ? 'info' : 'warn',
    `${label} control contract: existing=${existing}, displayed=${displayed}, enabled=${enabled}; no click`,
  );
  return 1;
}

export async function executeHumanEngagementForTier(
  context: ScenarioContext,
  tier: ContentPriorityTier,
  isSearchProbe: boolean = false,
): Promise<number> {
  if (
    context.enduranceConfig?.interactionMode === 'validate-only'
    || context.config.enableLiveInteractions === false
  ) {
    const reason = context.enduranceConfig?.interactionMode === 'validate-only'
      ? 'validate-only runtime policy'
      : 'enableLiveInteractions=false';
    context.log('info', `Engagement controls inspected only (${tier}); physical actions are disabled by ${reason}`);
    return 0;
  }
  let steps = 0;
  const randomVal = () => context.random();

  let likeChance = 0.0;
  let commentChance = 0.0;
  let repostChance = 0.0;
  let followChance = 0.0;

  if (tier === 'english-cs2') {
    // Priority #1: near-guaranteed like, strong comment odds, solid repost/follow.
    likeChance = context.config.priority1LikeProb ?? 0.95;
    commentChance = context.config.priority1CommentProb ?? (isSearchProbe ? 0.65 : 0.60);
    repostChance = context.config.priority1RepostProb ?? (isSearchProbe ? 0.45 : 0.40);
    followChance = context.config.priority1FollowProb ?? (isSearchProbe ? 0.45 : 0.40);
  } else if (tier === 'english-general') {
    // Priority #2: moderate like chance plus comment browsing; no repost, no follow.
    likeChance = isSearchProbe ? 0.60 : 0.45;
    commentChance = isSearchProbe ? 0.30 : 0.25;
    repostChance = 0.0;
    followChance = 0.0;
  }

  // 1. LIKE Action with Idempotent Double-Tap & Already-Liked Inspection
  if (randomVal() < likeChance) {
    try {
      const alreadyLiked = await withUiWatchdog(context, 'like status check', async () =>
        isReelAlreadyLiked(context.driver),
      );
      if (alreadyLiked) {
        context.log('info', `Human engagement (${tier}): Reel was already liked; preserving state without counting a new like.`);
      } else {
        const { width, height } = await context.driver.getWindowSize();
        await traceLiveAction(context, `double-tap video center (${tier})`);
        await context.driver.performActions([{
          type: 'pointer',
          id: 'double-tap-like',
          parameters: { pointerType: 'touch' },
          actions: [
            { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.45) },
            { type: 'pointerDown', button: 0 },
            { type: 'pause', duration: 60 },
            { type: 'pointerUp', button: 0 },
            { type: 'pause', duration: 100 },
            { type: 'pointerDown', button: 0 },
            { type: 'pause', duration: 60 },
            { type: 'pointerUp', button: 0 },
          ],
        }]);
        await context.driver.releaseActions();
        let verify = await verifyLikeAction(context.driver, false, 1_500);
        if (!verify.verified) {
          const likeSelector = await firstDisplayedSelector(context.driver, [
            instagramSelectors.reels.likeScoped,
            instagramSelectors.reels.like,
          ]);
          if (likeSelector && (await isLikeButtonExplicitlyInactive(context.driver, likeSelector))) {
            await clickDisplayed(context.driver, likeSelector, 2_000).catch(() => {});
            await delay(600, context.signal);
            verify = await verifyLikeAction(context.driver, false, 1_500);
          }
        }
        if (verify.verified) {
          if (context.validationEventState) context.validationEventState.likesCount += 1;
          await recordScenarioAction(context, 'LIKE', 'tier-engagement');
          steps += 1;
          context.log('info', `Human engagement (${tier}): Like confirmed by software verification ✅ (${verify.method})`);
        } else {
          context.log('warn', `Human engagement (${tier}): Like unverified (${verify.error || 'timeout'}) -> counter not incremented`);
        }
        await delay(500, context.signal);
      }
    } catch (err) {
      context.log('warn', `Like engagement notice: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // 2. COMMENT Analysis & Scroll Action with Verified Modal Check & Comment Liking
  if (randomVal() < commentChance) {
    try {
      const commentBtn = await withUiWatchdog(context, 'find comment button', async () =>
        firstDisplayedSelector(context.driver, [
          instagramSelectors.reels.commentsScoped,
          instagramSelectors.reels.comments,
          '-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "comment" OR label CONTAINS[c] "комментар" OR label CONTAINS[c] "Comment") AND visible == 1',
        ]),
      );
      if (commentBtn) {
        context.setCurrentAction?.('Анализ комментариев', 4);
        await traceLiveAction(context, `tap comment button (${tier}) -> ${commentBtn}`);
        await clickDisplayed(context.driver, commentBtn, 4_000);
        await delay(1_500, context.signal);

        // Verify while the sheet is still open. A check after dismissal cannot
        // prove that the comment sheet was ever displayed.
        const sheetOpened = await verifyCommentSheetAction(context.driver, 1_000);
        if (!sheetOpened.verified) {
          context.log('warn', `Human engagement (${tier}): comment sheet was not verified (${sheetOpened.error ?? 'unknown result'}); not counting this view.`);
          await dismissReelsOverlay(context).catch(() => {});
        } else {

        const { width, height } = await context.driver.getWindowSize();
        await context.driver.performActions([{
          type: 'pointer',
          id: 'comment-sheet-scroll-down',
          parameters: { pointerType: 'touch' },
          actions: [
            { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.75) },
            { type: 'pointerDown', button: 0 },
            { type: 'pause', duration: 80 },
            { type: 'pointerMove', duration: 350, x: Math.round(width * 0.49), y: Math.round(height * 0.45) },
            { type: 'pointerUp', button: 0 },
          ],
        }]);
        await context.driver.releaseActions();
        await delay(1_500, context.signal);

        // 2b. LIKE TOP COMMENTS
        const enableCommentLiking = context.config.enableCommentLiking ?? true;
        const commentLikeProb = context.config.priority1CommentLikeProb ?? (tier === 'english-cs2' ? 0.65 : 0.25);
        if (enableCommentLiking && randomVal() < commentLikeProb) {
          try {
            const commentLikeBtn = await firstDisplayedSelector(context.driver, [
              '-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeCell") AND (name CONTAINS[c] "like" OR label CONTAINS[c] "Нравится" OR name CONTAINS[c] "comment_like_button" OR label CONTAINS[c] "Like comment") AND visible == 1',
            ]);
            if (commentLikeBtn) {
              await clickDisplayed(context.driver, commentLikeBtn, 3_000);
              context.log('info', `Human engagement (${tier}): Liked top comment via element`);
            } else {
              await context.driver.performActions([{
                type: 'pointer',
                id: 'comment-like-fallback-tap',
                parameters: { pointerType: 'touch' },
                actions: [
                  { type: 'pointerMove', duration: 0, x: Math.round(width * 0.88), y: Math.round(height * 0.40) },
                  { type: 'pointerDown', button: 0 },
                  { type: 'pause', duration: 80 },
                  { type: 'pointerUp', button: 0 },
                ],
              }]);
              await context.driver.releaseActions();
              context.log('info', `Human engagement (${tier}): Liked top comment via coordinate fallback`);
            }
            await delay(1_000, context.signal);
          } catch (err) {
            context.log('warn', `Comment like notice: ${err instanceof Error ? err.message : String(err)}`);
          }
        }

        // Do NOT drag downward (0.45 -> 0.70) inside comment sheet: if the sheet
        // closed early or has few comments, a downward drag swipes the underlying
        // Reels/Search player UP onto the previous already-watched video.
        await delay(900, context.signal);

        await dismissReelsOverlay(context);
        context.log('info', `Human engagement (${tier}): comment sheet was verified, browsed, and closed.`);
        if (context.validationEventState) {
          context.validationEventState.commentsCount += 1;
          context.validationEventState.commentsDone = true;
        }
        await recordScenarioAction(context, 'COMMENTS_OPENED', 'tier-engagement');
        steps += 1;
        }
      }
    } catch (err) {
      context.log('warn', `Comment engagement notice: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // 3. REPOST Action with Session State Persistence
  // MISCLICK GUARD (live 2026-09-09 14:36-14:38): the repost button was
  // tapped 3x in 2 minutes — the FIRST tap opens the repost/share sheet and
  // the following taps hit that sheet (repost toggling / sheet flapping).
  // Per-run cap + close the sheet right after the tap.
  const repostsThisRun = context.validationEventState?.repostsCount ?? 0;
  const repostCap = context.config.maxRepostsPerRun ?? 2;
  if (randomVal() < repostChance && repostsThisRun < repostCap) {
    try {
      const repostBtn = await firstDisplayedSelector(context.driver, [
        instagramSelectors.reels.repostScoped,
        instagramSelectors.reels.repost,
        '-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "repost" OR name CONTAINS[c] "share" OR label CONTAINS[c] "репост" OR label CONTAINS[c] "Repost") AND visible == 1',
      ]);
      if (repostBtn) {
        await traceLiveAction(context, `tap repost button (${tier}) -> ${repostBtn}`);
        await clickDisplayed(context.driver, repostBtn, 3_000);
        const verify = await verifyRepostAction(context.driver, 1_500);
        if (verify.verified) {
          context.log('info', `Human engagement (${tier}): Repost exercised and verified ✅`);
          if (context.validationEventState) context.validationEventState.repostsCount += 1;
          await recordScenarioAction(context, 'REPOST', 'tier-engagement');
          steps += 1;
        } else {
          context.log('warn', `Human engagement (${tier}): Repost unverified -> counter not incremented`);
        }
        await delay(1_000, context.signal);
        // The tap usually opens a confirmation sheet — close it so the next
        // swipe/engagement does not tap INSIDE the sheet (misclick source).
        await dismissReelsOverlay(context);
      }
    } catch (err) {
      context.log('warn', `Repost engagement notice: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // 4. SUBSCRIBE / FOLLOW Creator Action
  // ACCOUNT-HEALTH GUARD (live 2026-09-07 19:52-19:59): the wide follow
  // predicate also matches an already-followed account's button — tapping it
  // AGAIN unfollows! The log showed 5 follow taps in 6 minutes inside one
  // search probe. Hard per-run cap + already-following check prevent both
  // the unfollow bug and follow-spam patterns.
  const followedThisRun = context.validationEventState?.followsCount ?? 0;
  const followCap = context.config.maxFollowsPerRun ?? 2;
  if (randomVal() < followChance && followedThisRun < followCap) {
    try {
      const followBtn = await firstDisplayedSelector(context.driver, [
        instagramSelectors.reels.followScoped,
        instagramSelectors.reels.follow,
        '-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "follow" OR label CONTAINS[c] "Подписаться" OR label CONTAINS[c] "Follow") AND visible == 1',
        '-ios class chain:**/XCUIElementTypeButton[`name CONTAINS[c] "follow" OR label CONTAINS[c] "Подписаться" OR label CONTAINS[c] "Follow"`]',
      ]);
      if (followBtn) {
        // STATE CHECK: only tap when the button reads as an actionable
        // «Подписаться»/«Follow». An already-following row renders as
        // «Подписки»/«Отписаться»/«Following» — tapping those UNFOLLOWS.
        const el = await context.driver.$(followBtn);
        const btnLabel = String((await el.getAttribute('label').catch(() => '')) || (await el.getAttribute('name').catch(() => '')) || '');
        const normalized = btnLabel.toLowerCase().trim();
        const isFollowAction = /подписаться/u.test(normalized)
          || (normalized.includes('follow') && !/following|подписк[аи]|отписк/u.test(normalized));
        if (!isFollowAction) {
          context.log('info', `Human engagement (${tier}): follow button label "${btnLabel.slice(0, 30)}" is not an actionable Follow -> skip tap (unfollow protection)`);
        } else {
          await traceLiveAction(context, `tap follow button (${tier}) -> ${followBtn}`);
          await clickDisplayed(context.driver, followBtn, 3_000);
          context.log('info', `Human engagement (${tier}): Follow/Subscribe exercised`);
          if (context.validationEventState) context.validationEventState.followsCount = (context.validationEventState.followsCount ?? 0) + 1;
          steps += 1;
          await delay(800, context.signal);
        }
      }
    } catch (err) {
      context.log('warn', `Follow engagement notice: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // 5. INTERESTED ("Интересует") / NOT INTERESTED ("Не интересует") Recommendation Prompt Selection
  try {
    if (tier === 'english-cs2' || tier === 'english-general') {
      const interestedBtn = await firstDisplayedSelector(context.driver, [
        '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Интересует" OR label == "Интересует" OR name CONTAINS[c] "Interested" OR label CONTAINS[c] "Interested") AND visible == 1',
      ]);
      if (interestedBtn) {
        await traceLiveAction(context, `tap "Интересует" button (${tier}) -> ${interestedBtn}`);
        await clickDisplayed(context.driver, interestedBtn, 2_500);
        context.log('info', `Human engagement (${tier}): "Интересует" button exercised to boost niche recommendations`);
        steps += 1;
        await delay(500, context.signal);
      }
    } else if (tier === 'non-target' && randomVal() < 0.50) {
      const notInterestedBtn = await firstDisplayedSelector(context.driver, [
        '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Не интересует" OR label == "Не интересует" OR name CONTAINS[c] "Not interested" OR label CONTAINS[c] "Not interested") AND visible == 1',
      ]);
      if (notInterestedBtn) {
        await traceLiveAction(context, `tap "Не интересует" button (${tier}) -> ${notInterestedBtn}`);
        await clickDisplayed(context.driver, notInterestedBtn, 2_500);
        context.log('info', 'Human engagement (non-target): "Не интересует" button exercised to filter out irrelevant content');
        steps += 1;
        await delay(500, context.signal);
      }
    }
  } catch (err) {
    context.log('warn', `Interested/Not Interested notice: ${err instanceof Error ? err.message : String(err)}`);
  }

  // 6. SAVE / BOOKMARK Action (highest retention and trust signal in Meta Reels 2026)
  const saveProb = tier === 'english-cs2' ? 0.35 : (tier === 'english-general' ? 0.15 : 0.0);
  if (randomVal() < saveProb) {
    try {
      const saveBtn = await firstDisplayedSelector(context.driver, [
        instagramSelectors.reels.saveScoped,
        instagramSelectors.reels.save,
        '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "save-button" OR label CONTAINS[c] "Сохранить" OR label CONTAINS[c] "Save" OR name CONTAINS[c] "bookmark") AND visible == 1',
      ]);
      if (saveBtn) {
        await traceLiveAction(context, `tap save button (${tier}) -> ${saveBtn}`);
        await clickDisplayed(context.driver, saveBtn, 3_000);
        context.log('info', `Human engagement (${tier}): Reel saved to bookmarks (high-trust signal) 🔖`);
        await recordScenarioAction(context, 'SAVE', 'tier-engagement');
        steps += 1;
        await delay(600, context.signal);
        await dismissReelsOverlay(context);
      }
    } catch (err) {
      context.log('warn', `Save engagement notice: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // 7. CREATOR PROFILE INSPECTION (18% on English CS2, max 1 per run to mimic organic creator discovery)
  const inspectedCount = context.profilesInspectedCount ?? 0;
  if (tier === 'english-cs2' && inspectedCount < 1 && randomVal() < 0.18) {
    try {
      const authorSelector = await firstDisplayedSelector(context.driver, [
        instagramSelectors.reels.authorName,
        '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "reel-author-name" OR name == "reels_author_name" OR label CONTAINS[c] "Профиль" OR name CONTAINS[c] "author") AND visible == 1',
        '-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeStaticText") AND (name CONTAINS[c] "profile" OR label CONTAINS[c] "profile") AND visible == 1',
      ]);
      if (authorSelector) {
        context.log('info', `Human engagement (${tier}): Viewing creator profile to signal genuine niche interest 👤`);
        context.setCurrentAction?.('Изучение профиля автора', 5);
        await clickDisplayed(context.driver, authorSelector, 3_000);
        context.profilesInspectedCount = inspectedCount + 1;
        await delay(2_500, context.signal);

        // Gentle scroll to glance at profile grid
        const { width, height } = await context.driver.getWindowSize();
        await context.driver.performActions([{
          type: 'pointer',
          id: 'profile-peek-scroll',
          parameters: { pointerType: 'touch' },
          actions: [
            { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.65) },
            { type: 'pointerDown', button: 0 },
            { type: 'pause', duration: 80 },
            { type: 'pointerMove', duration: 300, x: Math.round(width * 0.5), y: Math.round(height * 0.48) },
            { type: 'pointerUp', button: 0 },
          ],
        }]).catch(() => {});
        await context.driver.releaseActions().catch(() => {});
        await delay(1_500, context.signal);

        // Tap Back button to return to Reels
        const backBtn = await firstDisplayedSelector(context.driver, [
          '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Назад" OR label == "Назад" OR name == "Back" OR label == "Back" OR name == "navigation-bar-back-button") AND visible == 1',
        ]);
        if (backBtn) {
          await clickDisplayed(context.driver, backBtn, 3_000);
        } else {
          await tapPoint(context.driver, Math.round(width * 0.08), Math.round(height * 0.06));
        }
        await delay(1_000, context.signal);
        await enterReelsPlayer(context);
        await recordScenarioAction(context, 'CREATOR_INSPECT', 'tier-engagement');
        steps += 1;
      }
    } catch (err) {
      context.log('warn', `Creator profile inspection notice: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // 8. HIGH-IMPACT SENDS / COPY LINK (Meta AI's #1 Ranked Virality Signal)
  // In Meta's Reels recommendation models, external shares / sends carry up to
  // 5x higher predictive weight than simple likes. Tapping Share -> "Copy Link"
  // registers a verified share event without messaging real users.
  const sharesThisRun = context.validationEventState?.sharesCount ?? 0;
  const shareLinkProb = tier === 'english-cs2' ? 0.22 : 0.0;
  if (randomVal() < shareLinkProb && sharesThisRun < 2) {
    try {
      const shareBtn = await firstDisplayedSelector(context.driver, [
        instagramSelectors.reels.sendScoped,
        instagramSelectors.reels.send,
        instagramSelectors.reels.repostScoped,
        instagramSelectors.reels.repost,
        '-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "share" OR label CONTAINS[c] "Поделиться" OR label CONTAINS[c] "Share" OR name CONTAINS[c] "send") AND visible == 1',
      ]);
      if (shareBtn) {
        await traceLiveAction(context, `tap share button (${tier}) -> ${shareBtn}`);
        await clickDisplayed(context.driver, shareBtn, 3_000);
        await delay(1_500, context.signal);

        const copyLinkBtn = await firstDisplayedSelector(context.driver, [
          '-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeCell") AND (name CONTAINS[c] "copy" OR label CONTAINS[c] "Копировать" OR label CONTAINS[c] "Скопировать" OR name CONTAINS[c] "Copy link" OR label CONTAINS[c] "Copy Link") AND visible == 1',
        ]);
        if (copyLinkBtn) {
          await clickDisplayed(context.driver, copyLinkBtn, 2_500);
          context.log('info', `Human engagement (${tier}): External share via "Copy Link" exercised (top Meta virality signal) 🔗`);
          await recordScenarioAction(context, 'SHARE_LINK', 'tier-engagement');
          if (context.validationEventState) context.validationEventState.sharesCount = sharesThisRun + 1;
          steps += 1;
        }
        await delay(800, context.signal);
        await dismissReelsOverlay(context);
      }
    } catch (err) {
      context.log('warn', `Share link notice: ${err instanceof Error ? err.message : String(err)}`);
      await dismissReelsOverlay(context).catch(() => {});
    }
  }

  // 9. ORGANIC MICRO-HOLD PAUSE GESTURE
  // Authentic human behavior: holding down on the video for 2-3.5s to pause
  // and inspect on-screen kill feed / scoreboard / text details in CS2 clips.
  if (tier === 'english-cs2' && randomVal() < 0.25) {
    try {
      const { width, height } = await context.driver.getWindowSize();
      const holdDurationMs = randomInteger(2_000, 3_500, context.random);
      context.log('info', `Human engagement (${tier}): Micro-hold pause gesture (${Math.round(holdDurationMs / 100) / 10}s) ⏸️`);
      await context.driver.performActions([{
        type: 'pointer',
        id: 'micro-hold-pause',
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.42) },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: holdDurationMs },
          { type: 'pointerUp', button: 0 },
        ],
      }]);
      await context.driver.releaseActions();
      await delay(500, context.signal);
      steps += 1;
    } catch (err) {
      context.log('warn', `Micro-hold pause notice: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // 10. AUDIO PIVOT (Original Audio Interest)
  // Meta's Reels System Cards evaluate likelihood of user visiting the audio page.
  if (tier === 'english-cs2' && randomVal() < 0.15) {
    try {
      const audioSelector = await firstDisplayedSelector(context.driver, [
        '-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeStaticText") AND (name CONTAINS[c] "audio" OR label CONTAINS[c] "аудио" OR name CONTAINS[c] "music" OR label CONTAINS[c] "музык" OR label CONTAINS[c] "Оригинальн") AND visible == 1',
      ]);
      if (audioSelector) {
        context.log('info', `Human engagement (${tier}): Navigating to Audio page (Audio Pivot signal) 🎵`);
        context.setCurrentAction?.('Изучение аудиодорожки', 4);
        await clickDisplayed(context.driver, audioSelector, 3_000);
        await delay(2_500, context.signal);

        const { width, height } = await context.driver.getWindowSize();
        const backBtn = await firstDisplayedSelector(context.driver, [
          '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Назад" OR label == "Назад" OR name == "Back" OR label == "Back" OR name == "navigation-bar-back-button") AND visible == 1',
        ]);
        if (backBtn) {
          await clickDisplayed(context.driver, backBtn, 3_000);
        } else {
          await tapPoint(context.driver, Math.round(width * 0.08), Math.round(height * 0.06));
        }
        await delay(1_000, context.signal);
        await enterReelsPlayer(context);
        await recordScenarioAction(context, 'AUDIO_INSPECT', 'tier-engagement');
        steps += 1;
      }
    } catch (err) {
      context.log('warn', `Audio inspection notice: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // 11. CAPTION EXPANSION («ещё» / «more»)
  if ((tier === 'english-cs2' || tier === 'english-general') && randomVal() < 0.20) {
    try {
      const moreBtn = await firstDisplayedSelector(context.driver, [
        '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "ещё" OR label == "ещё" OR name == "more" OR label == "more" OR label CONTAINS[c] "ещё") AND visible == 1',
      ]);
      if (moreBtn) {
        await clickDisplayed(context.driver, moreBtn, 2_000);
        context.log('info', `Human engagement (${tier}): Caption expanded via "ещё" button 📖`);
        await delay(1_500, context.signal);
        steps += 1;
      }
    } catch { /* best effort caption expand */ }
  }

  return steps;
}
