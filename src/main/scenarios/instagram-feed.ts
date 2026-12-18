import {
  clickDisplayed,
  delay,
  firstDisplayedSelector,
  randomDelay,
  recordScenarioAction,
  waitForWarmupDwell,
  tapPoint,
  throwIfAborted,
  type ScenarioContext,
} from './context.js';
import { instagramSelectors } from './instagram-selectors.js';
import { ContentKeywordFilter } from '../content-keyword-filter.js';
import { inspectLocalReelPriority } from '../local-reel-priority.js';
import { detectReelsAd } from '../reels-ad-detector.js';
import {
  dismissReelsOverlay,
  enterReelsPlayer,
} from './reels-state-machine.js';
import { dismissAnyActiveOverlay } from './publish-dialog-handler.js';
import { performVerifiedReelsSwipe } from './reels-swipe.js';
import { saveVisualQaScreenshot } from '../visual-qa.js';
import { verifyReelsAction } from './reels-engagement-verification.js';
import { executeHumanEngagementForTier, runReadOnlySearchProbe } from './endurance-interactions.js';
import { randomInteger } from '../random.js';
import { advancePriorityStreak, shouldTriggerNicheSearch } from '../priority-streak.js';
import { inspectCurrentReel } from './reel-inspection.js';
import { assertScreen, waitForScreen } from '../screen-assert.js';
import { healNavigationToReels } from '../screen-classifier.js';

export const CS2_SEARCH_QUERIES = [
  'CS2 highlights',
  'CS2 clips',
  'CS2 pro gameplay',
  'counter strike 2',
  'CS2 montage',
  's1mple CS2',
  'donk CS2',
  'monesy CS2',
  'CS2 best moments',
  'CS2 ace',
  'CS2 clutch',
  'CS2 tips',
  'CS2 smokes and flashes',
  'CS2 case opening',
  'ESL CS2',
  'BLAST Premier CS2',
  'Counter Strike 2 funny moments',
];

function pickCs2SearchQuery(random: () => number): string {
  const index = Math.floor(random() * CS2_SEARCH_QUERIES.length);
  return CS2_SEARCH_QUERIES[index] ?? 'CS2 highlights';
}

async function runStoriesWarmupRoutine(context: ScenarioContext): Promise<number> {
  const { driver, signal } = context;
  context.log('info', '[Trust Warmup] Запуск просмотра Stories на главной ленте для повышения траст-скора аккаунта 📱');
  let steps = 0;
  try {
    const { width, height } = await driver.getWindowSize();

    // 1. Navigate to Home tab
    const homeTab = await firstDisplayedSelector(driver, [
      instagramSelectors.tabs.home,
      '~mainfeed-tab',
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Главная" OR label == "Главная" OR name == "Home" OR label == "Home" OR name == "main-feed-tab") AND visible == 1',
    ]);
    if (homeTab) {
      await clickDisplayed(driver, homeTab, 3_000);
    } else {
      await tapPoint(driver, Math.round(width * 0.10), Math.round(height * 0.95));
    }
    await delay(2_000, signal);
    await dismissAnyActiveOverlay(context, 1);

    // 2. Look for Stories tray cell or tap second avatar in the top tray (first user story after self)
    const storyItem = await firstDisplayedSelector(driver, [
      '-ios predicate string:(type == "XCUIElementTypeCell" OR type == "XCUIElementTypeButton") AND (name CONTAINS[c] "story" OR label CONTAINS[c] "истори" OR label CONTAINS[c] "Story" OR name CONTAINS[c] "tray") AND visible == 1',
    ]);
    if (storyItem) {
      await clickDisplayed(driver, storyItem, 3_000);
    } else {
      // Calibrated Stories tray avatar slot #2 at (width * 0.32, height * 0.13)
      await tapPoint(driver, Math.round(width * 0.32), Math.round(height * 0.13));
    }
    await delay(1_500, signal);

    // 3. Watch Story 1 for 4 seconds
    context.setCurrentAction?.('Просмотр Story 1/2', 4);
    await delay(4_000, signal);
    steps += 1;

    // 4. Tap right side of screen to transition to Story 2
    await tapPoint(driver, Math.round(width * 0.88), Math.round(height * 0.50));
    context.setCurrentAction?.('Просмотр Story 2/2', 3);
    await delay(3_500, signal);
    steps += 1;

    // 5. Dismiss stories viewer (swipe down gesture)
    await driver.performActions([{
      type: 'pointer',
      id: 'story-swipe-down',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.25) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerMove', duration: 300, x: Math.round(width * 0.5), y: Math.round(height * 0.75) },
        { type: 'pointerUp', button: 0 },
      ],
    }]).catch(() => {});
    await driver.releaseActions().catch(() => {});
    await delay(1_000, signal);

    await recordScenarioAction(context, 'STORY_VIEW', 'home-stories');
    context.log('info', '[Trust Warmup] ✅ Просмотр Stories успешно завершён, траст-активность учтена');
  } catch (err) {
    context.log('warn', `[Trust Warmup] Stories routine notice: ${err instanceof Error ? err.message : String(err)}`);
  }
  return steps;
}

export async function runInstagramFeedScenario(context: ScenarioContext): Promise<number> {
  const { config, random, signal } = context;
  let steps = 0;
  let allowlistClicks = 0;
  const keywordFilter = new ContentKeywordFilter(config.testKeywords);

  // Natural Human Trust Routine (2026): watch Stories once per session to mimic authentic multi-format user
  const shouldWatchStories = !context.storiesWatchedThisSession && (
    context.adaptiveWarmupPlan?.requireStoriesWarmup || random() < 0.40
  );
  if (shouldWatchStories) {
    try {
      context.setCurrentAction?.('Прогрев: просмотр Stories на главной', 15);
      steps += await runStoriesWarmupRoutine(context);
      context.storiesWatchedThisSession = true;
    } catch (storyErr) {
      context.log('warn', `Stories warmup notice: ${storyErr instanceof Error ? storyErr.message : String(storyErr)}`);
    }
  }

  await enterReelsPlayer(context);
  steps += 1;

  // Streak of reels watched since the last Priority #1 (English CS2) video.
  // The niche search fallback fires only after the configured number of
  // consecutive reels WITHOUT a single Priority #1 appearance.
  let videosSinceLastPriority1 = context.videosSinceLastPriority1 ?? 0;
  const searchTriggerThreshold = context.adaptiveWarmupPlan?.searchTriggerAfterNonPriority1 ?? context.config.searchTriggerAfterNonPriority1 ?? 10;

  for (let cycle = 0; cycle < config.cycles; cycle += 1) {
    throwIfAborted(signal);
    if (context.sessionDeadlineMs && Date.now() >= context.sessionDeadlineMs) break;
    const forceSearch = context.config.validationSessionSeconds > 0
      && context.validationEventState?.searchDone === false;

    if (forceSearch) {
      const searchTarget = 'CS2';
      context.setCurrentAction?.(`Поиск ${searchTarget}`);
      steps += await runReadOnlySearchProbe(context, searchTarget);
      if (context.validationEventState) context.validationEventState.searchDone = true;
    }
    await dismissReelsOverlay(context);
    await dismissAnyActiveOverlay(context, 1);
    const profileArtifactId = (context.profileId ?? 'profile').replace(/[^a-z0-9_-]+/giu, '_');
    const cycleId = `${profileArtifactId}_cycle_${String(cycle + 1).padStart(3, '0')}`;

    // ACTIVE SELF-HEALING (ASHS 2026): Ensure we are genuinely on the Reels player
    // BEFORE inspecting content. A misclicked previous action (e.g. into profile, story camera, direct)
    // is healed here within 1-2s rather than performing a false inspection or hard reset.
    const preCheck = await assertScreen(context, 'reels-player');
    if (!preCheck.passed) {
      context.log('warn', `[Self-Healing] Цикл ${cycle + 1}: софт НЕ на Reels-плеере перед анализом (${preCheck.detail}) — запуск активного восстановления`);
      await saveVisualQaScreenshot(context, 'action_interaction', `${cycleId}_pre_misclick`);
      const heal = await healNavigationToReels(context);
      if (!heal.recovered) {
        context.log('error', `[Self-Healing] Цикл ${cycle + 1}: активное восстановление не удалось (${heal.methodUsed}) — пропуск цикла`);
        if (cycle < config.cycles - 1) {
          const skipTransition = await performVerifiedReelsSwipe(context, cycleId);
          steps += skipTransition.attempts;
        }
        continue;
      }
    }

    // 1 + 2. Let captions mount, fetch page source and classify with caption re-polling
    const { source, inspection: legacy } = await inspectCurrentReel(context, keywordFilter);
    const local = process.env.LOCAL_IPHONE_EDITION === '1' ? inspectLocalReelPriority(source) : null;
    const inspection = local ?? legacy;
    const hasFeedEvidence = !local || local.language !== 'unverified';

    // Secondary assertion: if inspection caused a modal or foreign element to appear
    const onPlayer = await assertScreen(context, 'reels-player');
    if (!onPlayer.passed) {
      context.log('warn', `[ScreenAssert] Цикл ${cycle + 1}: софт сместился с Reels-плеера (${onPlayer.detail}) — повторное быстрое восстановление`);
      await saveVisualQaScreenshot(context, 'action_interaction', `${cycleId}_post_inspect_screen`);
      const recovered = await healNavigationToReels(context);
      if (!recovered.recovered) {
        context.log('error', `[ScreenAssert] Цикл ${cycle + 1}: восстановление не удалось (${recovered.methodUsed}) — цикл пропущен без инкремента`);
        if (cycle < config.cycles - 1) {
          const skipTransition = await performVerifiedReelsSwipe(context, cycleId);
          steps += skipTransition.attempts;
        }
        continue;
      }
    }

    const currentAd = detectReelsAd(source);
    if (currentAd.isAd) {
      context.log('warn', `Ad detected -> Skip (${currentAd.markers.join(', ')})`);
      await saveVisualQaScreenshot(context, 'ad_skipped', cycleId);
      const transition = await performVerifiedReelsSwipe(context, cycleId);
      steps += transition.attempts;
      if (local && await context.onWarmupCycleProgress?.(cycle + 1, config.cycles, false)) break;
      continue;
    }

    if (hasFeedEvidence) {
      if (context.sessionStateStore && context.profileId) {
        await context.sessionStateStore.recordContentTier?.(context.profileId, inspection.tier);
      }
      context.consecutiveP1Streak = inspection.tier === 'english-cs2' ? (context.consecutiveP1Streak ?? 0) + 1 : 0;
    }
    if (inspection.tier === 'english-cs2') {
      videosSinceLastPriority1 = 0;
      const dwellMultiplier = context.adaptiveWarmupPlan?.dwellMultiplierP1 ?? 1.0;
      let viewDurationSec = Math.round(randomInteger(16, 26, random) * dwellMultiplier);
      // Human Trust Signal (Loop Retention - Meta Reels #1 Ranking Metric):
      // 30% of CS2 clips are watched 1.5x - 1.9x (simulating re-watching a viral/funny moment)
      if (random() < 0.30) {
        const loopFactor = 1.5 + random() * 0.4;
        viewDurationSec = Math.round(viewDurationSec * loopFactor);
        context.log('info', `[Приоритет #1] Высокий интерес: повторный просмотр ролика (Loop retention ${loopFactor.toFixed(1)}x) -> ${viewDurationSec}с`);
      } else {
        context.log('info', `[Приоритет #1] Англоязычное CS2 видео (${inspection.matchedKeywords.join(', ') || 'cs2'}) -> просмотр ${viewDurationSec}с, высокий шанс лайка/репоста/шеринга`);
      }
      context.setCurrentAction?.('Приоритет #1: English CS2 Reels', viewDurationSec);
      if (!await waitForWarmupDwell(context, viewDurationSec * 1_000, context.sessionDeadlineMs, true)) break;
      steps += await executeHumanEngagementForTier(context, 'english-cs2', false);
    } else {
      // Priority #2 and #3 both advance the streak: neither is a Priority #1 hit.
      if (hasFeedEvidence) videosSinceLastPriority1 = advancePriorityStreak(videosSinceLastPriority1, inspection.tier);

      if (inspection.tier === 'english-general') {
        const dwellMultiplier = context.adaptiveWarmupPlan?.dwellMultiplierP2 ?? 1.0;
        const viewDurationSec = Math.round(randomInteger(8, 14, random) * dwellMultiplier);
        context.log('info', `[Приоритет #2] Англоязычное видео общей тематики -> просмотр ${viewDurationSec}с, шанс лайка и просмотра комментариев`);
        context.setCurrentAction?.('Приоритет #2: English Reels', viewDurationSec);
        if (!await waitForWarmupDwell(context, viewDurationSec * 1_000, context.sessionDeadlineMs, true)) break;
        steps += await executeHumanEngagementForTier(context, 'english-general', false);
      } else {
        const viewDurationSec = randomInteger(1, 3, random);
        context.log('info', `[Приоритет #3] Нецелевое/не-English видео -> быстрый пропуск ${viewDurationSec}с (${videosSinceLastPriority1}/${searchTriggerThreshold} видео без Приоритета #1)`);
        context.setCurrentAction?.('Приоритет #3: Пропуск нецелевого Reels', viewDurationSec);
        if (!await waitForWarmupDwell(context, viewDurationSec * 1_000, context.sessionDeadlineMs, true)) break;
        steps += await executeHumanEngagementForTier(context, 'non-target', false);
      }

      // Niche search ONLY when the whole streak passed without Priority #1 content.
      if (hasFeedEvidence && shouldTriggerNicheSearch(videosSinceLastPriority1, searchTriggerThreshold) && !context.nicheSearchBlocked) {
        const fallbackQuery = pickCs2SearchQuery(random);
        context.log('warn', `[Поиск Ниши CS2] ${videosSinceLastPriority1} видео подряд без единого Приоритета #1 -> запуск обучающего поиска CS2 "${fallbackQuery}"`);
        context.setCurrentAction?.(`Поиск ниши CS2: ${fallbackQuery}`, 25);
        const before = steps;
        steps += await runReadOnlySearchProbe(context, fallbackQuery);
        // Shadow-ban guard: a probe that fails to reach the results screen
        // must NOT be retried on the same account. Repeatedly tapping the
        // search tab without searching is a robot-like pattern; after one
        // failed attempt the rest of the session stays on the Reels feed.
        if (steps - before <= 1) {
          context.nicheSearchBlocked = true;
          context.log('warn', '[Поиск Ниши CS2] Зонд не дошёл до результатов — повторные попытки поиска отключены до конца сессии этого аккаунта (анти-теневой-бан)');
        }
        videosSinceLastPriority1 = 0;
        await enterReelsPlayer(context);
      }
    }

    context.videosSinceLastPriority1 = videosSinceLastPriority1;

    const action = (
      allowlistClicks < config.maxAllowlistClicks
      && random() < config.clickProbability
    )
      ? await clickRandomAllowlistedElement(context)
      : null;
    if (action) {
      allowlistClicks += 1;
      await saveVisualQaScreenshot(context, 'action_interaction', cycleId);
      if (action.executed) {
        steps += 1;
        await verifyReelsAction(context, action.selector, cycleId);
      }
      await randomDelay(context);
      await dismissReelsOverlay(context);
    }

    // 4. Swipe to next video (if not last cycle)
    if (cycle < config.cycles - 1) {
      context.setCurrentAction?.(`Свайп Reels ${cycle + 1}`);
      const transition = await performVerifiedReelsSwipe(context, cycleId);
      steps += transition.attempts;
    }

    // 5. Live per-cycle warmup progress credit
    if (context.onWarmupCycleProgress) {
      const reachedTarget = await context.onWarmupCycleProgress(cycle + 1, config.cycles);
      if (reachedTarget) {
        context.log('info', `[Прогрев] Цель времени прогрева достигнута на цикле ${cycle + 1}/${config.cycles} Reels — завершение сценария ленты`);
        break;
      }
    }
  }

  context.log('info', `Reels E2E passed; ${allowlistClicks} allowlist action(s)`);
  return steps;
}

async function clickRandomAllowlistedElement(
  context: ScenarioContext,
): Promise<{ selector: string; executed: boolean } | null> {
  const selectors = [...context.config.allowedClickSelectors];

  for (const selector of selectors) {
    try {
      context.log('info', `UI action: find -> ${selector}`);
      const element = await context.driver.$(selector);
      if (!(await element.isExisting())) {
        context.log('warn', `UI action: not found -> ${selector}`);
        continue;
      }
      if (!(await element.isDisplayed())) {
        context.log('warn', `UI action: not displayed -> ${selector}`);
        continue;
      }
      if (!(await element.isEnabled())) {
        context.log('warn', `UI action: disabled -> ${selector}`);
        continue;
      }

      const [name, label, value, location, size] = await Promise.all([
        element.getAttribute('name'),
        element.getAttribute('label'),
        element.getAttribute('value'),
        element.getLocation(),
        element.getSize(),
      ]);
      context.log(
        'info',
        `UI action: found name=${name ?? '-'} label=${label ?? '-'} value=${value ?? '-'} rect=${location.x},${location.y},${size.width}x${size.height}`,
      );
      const alreadyActive = (
        (selector.includes('like-button') && (
          value === '1'
          || label?.toLocaleLowerCase().includes('не нравится') === true
        ))
        || (selector.includes('repost-button') && (
          value === '1'
          || label?.toLocaleLowerCase().includes('удалить репост') === true
        ))
      );
      if (alreadyActive) {
        context.log('info', `UI action: already active, skip toggle -> ${selector}`);
        continue;
      }
      if (!context.config.enableLiveInteractions) {
        context.log('info', `Dry-run allowlist selector verified: ${selector}`);
        return { selector, executed: false };
      }

      const kind = selector.includes('repost-button')
        ? 'repost'
        : selector.includes('like-button')
          ? 'like'
          : 'action_interaction';
      if (kind === 'like' || kind === 'repost') {
        await saveVisualQaScreenshot(context, `${kind}_before`, 'pre_click');
      }

      context.log('warn', `UI action: click -> ${selector}`);
      await clickDisplayed(context.driver, selector, 2_000);
      context.log('warn', `UI action: click completed -> ${selector}`);
      return { selector, executed: true };
    } catch (error) {
      context.log(
        'warn',
        `UI action failed for ${selector}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  context.log('warn', 'UI action: no visible allowlisted selector was actionable');
  return null;
}
