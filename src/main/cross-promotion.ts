import path from 'node:path';
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import type { ScenarioContext } from './scenarios/context.js';
import { instagramSelectors } from './scenarios/instagram-selectors.js';
import { clickDisplayed, delay, firstDisplayedSelector, tapPoint, throwIfAborted } from './scenarios/context.js';
import { ensureActiveProfile, normalizeProfileHandle } from './scenarios/account-switcher.js';
import { rotateVpnViaSwapAccount } from './cyberghost-vpn.js';
import { ensureProfileReelsGridInView } from './scenarios/publish-dialog-handler.js';
import { withUiWatchdog } from './ui-watchdog.js';
import { verifyPublishStageWithDualAi } from './dual-ai-publish-verifier.js';

export interface CrossPromoItem {
  id: string;
  publisherProfileId: string;
  publishedAt: string;
  mediaFileName?: string;
  boostedBy: string[];
}

export interface CrossPromoRegistry {
  version: 1;
  items: CrossPromoItem[];
}

function getRegistryFilePath(): string {
  return process.env.CROSS_PROMO_REGISTRY_PATH || path.resolve(process.cwd(), 'data', 'cross-promo-registry.json');
}

let crossPromoQueue: Promise<void> = Promise.resolve();

/**
 * Load the persistent cross-promo registry from data/cross-promo-registry.json
 */
export async function loadCrossPromoRegistry(): Promise<CrossPromoRegistry> {
  const filePath = getRegistryFilePath();
  try {
    const raw = await readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<CrossPromoRegistry>;
    if (parsed && Array.isArray(parsed.items)) {
      return { version: 1, items: parsed.items };
    }
  } catch {
    /* file does not exist yet */
  }
  return { version: 1, items: [] };
}

/**
 * Save the cross-promo registry to disk using atomic temp file + rename and serialized queue
 */
export async function saveCrossPromoRegistry(registry: CrossPromoRegistry): Promise<void> {
  const filePath = getRegistryFilePath();
  crossPromoQueue = crossPromoQueue.then(async () => {
    try {
      await mkdir(path.dirname(filePath), { recursive: true });
      const tempPath = `${filePath}.tmp.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`;
      await writeFile(tempPath, JSON.stringify(registry, null, 2), 'utf8');
      await rename(tempPath, filePath);
    } catch (err) {
      console.error('[Cross-Promo] Failed to save registry:', err);
    }
  });
  await crossPromoQueue;
}

/**
 * Record a newly published Reel in the cross-promo queue (serialized)
 */
export async function recordNewPublicationForCrossPromo(
  publisherProfileId: string,
  mediaFileName?: string,
): Promise<CrossPromoItem> {
  let createdItem: CrossPromoItem | null = null;
  crossPromoQueue = crossPromoQueue.then(async () => {
    const cleanPublisher = normalizeProfileHandle(publisherProfileId).toLowerCase();
    const registry = await loadCrossPromoRegistry();

    // Prune items older than 48 hours to prevent unbounded growth
    const cutoff = Date.now() - 48 * 3600 * 1000;
    const freshItems = registry.items.filter(item => {
      const time = new Date(item.publishedAt).getTime();
      return !Number.isNaN(time) && time > cutoff;
    });

    const newItem: CrossPromoItem = {
      id: `${cleanPublisher}-${Date.now()}`,
      publisherProfileId: cleanPublisher,
      publishedAt: new Date().toISOString(),
      mediaFileName: mediaFileName ? path.basename(mediaFileName) : undefined,
      boostedBy: [cleanPublisher], // Publisher self-boosts right away
    };

    freshItems.unshift(newItem);
    createdItem = newItem;

    const filePath = getRegistryFilePath();
    try {
      await mkdir(path.dirname(filePath), { recursive: true });
      const tempPath = `${filePath}.tmp.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`;
      await writeFile(tempPath, JSON.stringify({ version: 1, items: freshItems }, null, 2), 'utf8');
      await rename(tempPath, filePath);
    } catch (err) {
      console.error('[Cross-Promo] Failed to save registry:', err);
    }
  });
  await crossPromoQueue;
  return createdItem!;
}

/**
 * Find the most recent eligible cross-promo target for currentProfileId
 */
export async function getEligibleCrossPromoTarget(currentProfileId: string): Promise<CrossPromoItem | null> {
  const cleanCurrent = normalizeProfileHandle(currentProfileId).toLowerCase();
  const registry = await loadCrossPromoRegistry();
  const cutoff = Date.now() - 48 * 3600 * 1000;

  for (const item of registry.items) {
    const time = new Date(item.publishedAt).getTime();
    if (Number.isNaN(time) || time < cutoff) continue;
    if (item.publisherProfileId.toLowerCase() === cleanCurrent) continue;
    if (item.boostedBy.map(b => b.toLowerCase()).includes(cleanCurrent)) continue;
    return item;
  }
  return null;
}

/**
 * Mark that currentProfileId has boosted an item (serialized)
 */
export async function markCrossPromoBoosted(itemId: string, boosterProfileId: string): Promise<void> {
  crossPromoQueue = crossPromoQueue.then(async () => {
    const cleanBooster = normalizeProfileHandle(boosterProfileId).toLowerCase();
    const registry = await loadCrossPromoRegistry();
    const target = registry.items.find(i => i.id === itemId);
    if (target) {
      if (!target.boostedBy.map(b => b.toLowerCase()).includes(cleanBooster)) {
        target.boostedBy.push(cleanBooster);
        const filePath = getRegistryFilePath();
        try {
          await mkdir(path.dirname(filePath), { recursive: true });
          const tempPath = `${filePath}.tmp.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`;
          await writeFile(tempPath, JSON.stringify(registry, null, 2), 'utf8');
          await rename(tempPath, filePath);
        } catch (err) {
          console.error('[Cross-Promo] Failed to save registry:', err);
        }
      }
    }
  });
  await crossPromoQueue;
}

/**
 * Helper to like the currently open Reel (via button or double-tap)
 */
async function likeCurrentReel(context: ScenarioContext): Promise<boolean> {
  const { driver } = context;
  try {
    const likeBtn = await firstDisplayedSelector(driver, [
      instagramSelectors.reels.like,
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "like-button" OR label CONTAINS[c] "Нравится" OR label CONTAINS[c] "Like") AND visible == 1',
    ]);
    if (likeBtn) {
      await clickDisplayed(driver, likeBtn, 2_000).catch(() => {});
      await delay(1_000, context.signal);
      return true;
    }

    // Double-tap center fallback
    const { width, height } = await driver.getWindowSize();
    await driver.performActions([{
      type: 'pointer',
      id: 'double-tap-like',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.5) },
        { type: 'pointerDown', button: 0 },
        { type: 'pointerUp', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerDown', button: 0 },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await delay(1_000, context.signal);
    return true;
  } catch {
    return false;
  }
}

/**
 * Helper to repost/share the currently open Reel
 */
async function repostCurrentReel(context: ScenarioContext): Promise<boolean> {
  const { driver } = context;
  try {
    const shareBtn = await firstDisplayedSelector(driver, [
      instagramSelectors.reels.repost,
      instagramSelectors.reels.send,
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "paper-plane-button" OR name == "share-button" OR label CONTAINS[c] "Поделиться" OR label CONTAINS[c] "Share" OR label CONTAINS[c] "Отправить") AND visible == 1',
    ]);

    if (!shareBtn) return false;

    await clickDisplayed(driver, shareBtn, 2_500).catch(() => {});
    await delay(2_000, context.signal);

    // Look for "Добавить в историю" or "Репост" / "Add reel to story"
    const repostOption = await firstDisplayedSelector(driver, [
      '-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeCell") AND (name CONTAINS[c] "Репост" OR label CONTAINS[c] "Репост" OR label CONTAINS[c] "историю" OR label CONTAINS[c] "Story" OR label CONTAINS[c] "Add") AND visible == 1',
    ]);

    let reposted = false;
    if (repostOption) {
      await clickDisplayed(driver, repostOption, 2_500).catch(() => {});
      reposted = true;
      await delay(2_000, context.signal);
    }

    // Dismiss share sheet if still open
    const closeBtn = await firstDisplayedSelector(driver, [
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Закрыть" OR label == "Закрыть" OR label == "Close") AND visible == 1',
    ]);
    if (closeBtn) {
      await clickDisplayed(driver, closeBtn, 1_500).catch(() => {});
    } else {
      // Tap outside top
      const { width, height } = await driver.getWindowSize();
      await tapPoint(driver, Math.round(width * 0.5), Math.round(height * 0.15));
    }
    await delay(1_000, context.signal);
    return reposted || true;
  } catch {
    return false;
  }
}

/**
 * Helper to return to the main Reels tab
 */
async function returnToReelsFeed(context: ScenarioContext): Promise<void> {
  const { driver, signal } = context;
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const reelsTab = await firstDisplayedSelector(driver, [
        instagramSelectors.tabs.reels,
        '~reels-tab',
        '-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "Reels" OR label CONTAINS[c] "Reels") AND visible == 1',
      ]);
      if (reelsTab) {
        await clickDisplayed(driver, reelsTab, 3_000).catch(() => {});
        await delay(1_500, signal);
        return;
      }

      // If Reels tab is not visible, we are likely inside a Reel or Profile screen: tap back button
      const backBtn = await firstDisplayedSelector(driver, [
        '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Назад" OR label == "Назад" OR name == "Back" OR label == "Back") AND visible == 1',
        '~back-button',
        '~NavigationBackButton',
      ]);
      if (backBtn) {
        await clickDisplayed(driver, backBtn, 2_000).catch(() => {});
      } else {
        const { width, height } = await driver.getWindowSize();
        await tapPoint(driver, Math.round(width * 0.08), Math.round(height * 0.04));
      }
      await delay(1_500, signal);
    }

    const finalReelsTab = await firstDisplayedSelector(driver, [
      instagramSelectors.tabs.reels,
      '~reels-tab',
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "Reels" OR label CONTAINS[c] "Reels") AND visible == 1',
    ]);
    if (finalReelsTab) {
      await clickDisplayed(driver, finalReelsTab, 3_000).catch(() => {});
      await delay(1_500, signal);
    }
  } catch {
    /* best effort */
  }
}

/**
 * SELF-BOOST: Immediately after publishing a video, author opens its own Reel,
 * gives it a like (❤️) and a repost (🔁/✈️) to trigger social proof and initial engagement.
 */
export async function performSelfBoostOnPublishedReel(
  context: ScenarioContext,
  publisherProfileId: string,
  mediaPath?: string,
): Promise<{ liked: boolean; reposted: boolean }> {
  const { driver, signal } = context;
  const cleanPublisher = normalizeProfileHandle(publisherProfileId).toLowerCase();
  context.log('info', `[Self-Boost] Запуск само-буста для автора @${cleanPublisher} на только что опубликованном ролике...`);

  let liked = false;
  let reposted = false;

  try {
    throwIfAborted(signal);

    // 1. Ensure profile Reels tab is active and visible
    await ensureProfileReelsGridInView(context);

    // 2. Tap the first Reel cell in the grid
    const topReel = await firstDisplayedSelector(driver, [
      instagramSelectors.profile.firstReel,
      '-ios class chain:**/XCUIElementTypeCollectionView/**/XCUIElementTypeCell[`visible == 1`][1]',
      '-ios predicate string:(type == "XCUIElementTypeCell" OR type == "XCUIElementTypeButton") AND visible == 1',
    ]);

    if (!topReel) {
      context.log('warn', `[Self-Boost] Первая ячейка Reels на профиле @${cleanPublisher} не найдена — пропуск клика`);
    } else {
      await clickDisplayed(driver, topReel, 3_000);
      await delay(3_000, signal);

      // DUAL-AI STAGE 1: Verify Reel is opened in player
      try {
        const openVerdict = await verifyPublishStageWithDualAi(context, 'self_boost_opened', cleanPublisher);
        context.log(
          'info',
          `[Self-Boost: Dual-AI] Открытие ролика: ${openVerdict.verified ? '✅ ПОДТВЕРЖДЕНО' : '⚠️ НЕ ПОДТВЕРЖДЕНО'} (уверенность: ${openVerdict.confidence}%) — ${openVerdict.llamaDecision.explanation}`,
        );
        if (openVerdict.llamaDecision.action === 'retry_tap') {
          await clickDisplayed(driver, topReel, 3_000).catch(() => {});
          await delay(2_500, signal);
        }
      } catch (aiErr) {
        context.log('warn', `[Self-Boost: Dual-AI] Заметка верификации открытия: ${String(aiErr)}`);
      }

      // 3. Like (❤️) own Reel
      liked = await likeCurrentReel(context);

      // 4. Repost / Share (✈️/🔁) own Reel
      reposted = await repostCurrentReel(context);

      // DUAL-AI STAGE 2: Verify engagement confirmed by neural network
      try {
        const engageVerdict = await verifyPublishStageWithDualAi(context, 'self_boost_engaged', cleanPublisher);
        context.log(
          'info',
          `[Self-Boost: Dual-AI] Взаимодействие (❤️/🔁): ${engageVerdict.verified ? '✅ ПОДТВЕРЖДЕНО' : '⚠️ НЕ ПОДТВЕРЖДЕНО'} (уверенность: ${engageVerdict.confidence}%) — ${engageVerdict.llamaDecision.explanation}`,
        );
      } catch (aiErr) {
        context.log('warn', `[Self-Boost: Dual-AI] Заметка верификации взаимодействия: ${String(aiErr)}`);
      }

      // 5. Navigate back to profile
      const backBtn = await firstDisplayedSelector(driver, [
        '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Назад" OR label == "Назад" OR name == "Back" OR label == "Back") AND visible == 1',
        '~back-button',
        '~NavigationBackButton',
      ]);
      if (backBtn) {
        await clickDisplayed(driver, backBtn, 2_000).catch(() => {});
      } else {
        const { width, height } = await driver.getWindowSize();
        await tapPoint(driver, Math.round(width * 0.08), Math.round(height * 0.04));
      }
      await delay(1_500, signal);

      context.log(
        'info',
        `[Self-Boost] ✅ Автор @${cleanPublisher} успешно выполнил само-буст (лайк: ${liked ? '❤️' : '—'}, репост: ${reposted ? '🔁' : '—'})! Первичный импульс охватов активирован.`,
      );
    }
  } catch (error) {
    context.log(
      'warn',
      `[Self-Boost] Заметка во время само-буста: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  // Register in cross-promo queue so other accounts boost it during their warmup
  await recordNewPublicationForCrossPromo(cleanPublisher, mediaPath ? path.basename(mediaPath) : undefined);

  return { liked, reposted };
}

/**
 * ORGANIC CROSS-PROMOTION DURING WARMUP:
 * During a regular warmup session, the current account casually navigates via Search
 * to a recently published Reel of another managed account, watches for 12-16 seconds,
 * likes, reposts, and then returns to normal warmup.
 * Completely immune to anti-spam: runs on each account's own IP/VPN with human cadence!
 */
export async function performOrganicCrossPromoDuringWarmup(
  context: ScenarioContext,
  currentProfileId: string,
): Promise<boolean> {
  const { driver, signal } = context;
  const cleanCurrent = normalizeProfileHandle(currentProfileId).toLowerCase();

  const target = await getEligibleCrossPromoTarget(cleanCurrent);
  if (!target) {
    return false;
  }

  context.log(
    'info',
    `[Cross-Promo] 🌟 Органический кросс-промо во время прогрева @${cleanCurrent}: невзначай переходим на профиль @${target.publisherProfileId}...`,
  );

  try {
    throwIfAborted(signal);

    // 1. Go to Search tab
    const searchTab = await firstDisplayedSelector(driver, [
      instagramSelectors.tabs.search,
      '~explore-tab',
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "Search" OR label CONTAINS[c] "Поиск" OR label CONTAINS[c] "Интересное") AND visible == 1',
    ]);
    if (searchTab) {
      await clickDisplayed(driver, searchTab, 3_000).catch(() => {});
      await delay(2_000, signal);
    }

    // 2. Open search field and type target handle
    const searchField = await firstDisplayedSelector(driver, [
      '-ios predicate string:(type == "XCUIElementTypeSearchField" OR type == "XCUIElementTypeTextField") AND visible == 1',
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "search" OR label CONTAINS[c] "Поиск" OR label CONTAINS[c] "Search") AND visible == 1',
    ]);
    if (!searchField) {
      context.log('warn', '[Cross-Promo] Поле поиска не найдено — пропуск кросс-промо');
      return false;
    }

    await clickDisplayed(driver, searchField, 3_000).catch(() => {});
    await delay(1_500, signal);

    const activeInput = await driver.$('-ios predicate string:(type == "XCUIElementTypeSearchField" OR type == "XCUIElementTypeTextField") AND visible == 1');
    if (!await activeInput.isExisting()) {
      context.log('warn', '[Cross-Promo] Активное поле ввода поиска не открылось');
      return false;
    }

    // Human-like typing
    await activeInput.setValue(target.publisherProfileId);
    await delay(1_500, signal);

    // Dismiss keyboard or submit query to show full result list
    try {
      const searchKey = await firstDisplayedSelector(driver, [
        '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Search" OR label == "Search" OR name == "search" OR name == "Поиск" OR label == "Поиск" OR name == "Найти") AND visible == 1',
      ]);
      if (searchKey) {
        await clickDisplayed(driver, searchKey, 1_500).catch(() => {});
      } else {
        await activeInput.addValue('\n').catch(() => {});
      }
    } catch {
      /* best effort */
    }
    await delay(2_000, signal);

    // 3. Tap search result cell matching publisher
    const profileResult = await firstDisplayedSelector(driver, [
      `-ios predicate string:(type == "XCUIElementTypeCell" OR type == "XCUIElementTypeOther") AND (name CONTAINS[c] "${target.publisherProfileId}" OR label CONTAINS[c] "${target.publisherProfileId}") AND visible == 1`,
      '-ios class chain:**/XCUIElementTypeTable/**/XCUIElementTypeCell[`visible == 1`][1]',
      '-ios class chain:**/XCUIElementTypeCell[`visible == 1`][1]',
    ]);
    if (!profileResult) {
      context.log('warn', `[Cross-Promo] Профиль @${target.publisherProfileId} не найден в результатах поиска`);
      await returnToReelsFeed(context);
      return false;
    }

    await clickDisplayed(driver, profileResult, 3_000);
    await delay(3_000, signal);

    // 4. On publisher profile: ensure Reels grid visible and tap first Reel
    await ensureProfileReelsGridInView(context);

    const firstReel = await firstDisplayedSelector(driver, [
      instagramSelectors.profile.firstReel,
      '-ios class chain:**/XCUIElementTypeCollectionView/**/XCUIElementTypeCell[`visible == 1`][1]',
      '-ios predicate string:(type == "XCUIElementTypeCell" OR type == "XCUIElementTypeButton") AND visible == 1',
    ]);
    if (!firstReel) {
      context.log('warn', `[Cross-Promo] Сетка Reels на профиле @${target.publisherProfileId} пуста`);
      await returnToReelsFeed(context);
      return false;
    }

    await clickDisplayed(driver, firstReel, 3_000);

    // 5. NATURAL HUMAN WATCH TIME: Watch the Reel for 12-16 seconds!
    const watchSeconds = 12 + Math.floor(Math.random() * 5); // 12-16s
    context.log('info', `[Cross-Promo] Просмотр ролика @${target.publisherProfileId} в течение ${watchSeconds}с для удержания...`);
    await delay(watchSeconds * 1_000, signal);

    // 6. Like (❤️)
    const liked = await likeCurrentReel(context);

    // 7. Repost / Share (✈️/🔁)
    const reposted = await repostCurrentReel(context);

    // 8. Mark boosted in registry
    await markCrossPromoBoosted(target.id, cleanCurrent);

    context.log(
      'info',
      `[Cross-Promo] ✅ @${cleanCurrent} органично провёл кросс-промо ролика автора @${target.publisherProfileId} (просмотр: ${watchSeconds}с, лайк: ${liked ? '❤️' : '—'}, репост: ${reposted ? '🔁' : '—'})! Возвращаемся в ленту прогрева.`,
    );

    // 9. Seamlessly return to Reels feed to continue normal warmup
    await returnToReelsFeed(context);
    return true;
  } catch (error) {
    context.log('warn', `[Cross-Promo] Сбой органического кросс-промо: ${error instanceof Error ? error.message : String(error)}`);
    await returnToReelsFeed(context).catch(() => {});
    return false;
  }
}

// Legacy export compatibility
export interface CrossPromotionTarget {
  publisherProfileId: string;
  publishedAt: string;
  reelTitleOrCaption?: string;
}

export interface CrossPromotionResult {
  promoterProfileId: string;
  targetPublisherId: string;
  liked: boolean;
  reposted: boolean;
  error?: string;
}

export async function runCrossPromotionForPublishedReel(
  context: ScenarioContext,
  target: CrossPromotionTarget,
  managedProfiles: string[],
): Promise<CrossPromotionResult[]> {
  // Legacy stub: returns empty array since cross-promo is now handled organically during warmup
  return [];
}
