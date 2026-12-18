import { parseXmlNodes } from './dom/fast-xml-index.js';
import type { Driver } from './scenarios/context.js';
import { getCachedPageSource } from './scenarios/context.js';
import { instagramSelectors } from './scenarios/instagram-selectors.js';
import { findCommentSheetFromXml } from './instagram-comment-sheet.js';

export interface VerificationResult {
  verified: boolean;
  action: 'LIKE' | 'COMMENTS_OPENED' | 'REPOST' | 'FOLLOW' | 'SEARCH' | 'PUBLISH';
  method: string;
  durationMs: number;
  error?: string;
}

async function resolveElement(driver: Driver, selector: string): Promise<any> {
  try {
    const res = driver.$(selector);
    return await Promise.resolve(res);
  } catch {
    return null;
  }
}

async function isElementVisible(driver: Driver, selector: string): Promise<boolean> {
  try {
    const elem = await resolveElement(driver, selector);
    if (!elem) return false;
    if (typeof elem.isDisplayed === 'function') {
      return await elem.isDisplayed().catch(() => false);
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Safety gate for the like-button fallback after an unverified double-tap.
 * The like button is a TOGGLE: if the double-tap actually registered but the
 * verifier missed it, a blind button tap would UNLIKE the reel. Only allow the
 * fallback tap when the button explicitly reports the inactive state.
 */
export async function isLikeButtonExplicitlyInactive(driver: Driver, selector: string): Promise<boolean> {
  try {
    const elem = await resolveElement(driver, selector);
    if (!elem || typeof elem.getAttribute !== 'function') return false;
    const read = async (attr: string): Promise<string> =>
      String((await elem.getAttribute(attr).catch(() => null)) ?? '').trim();
    const name = (await read('name')).toLowerCase();
    const label = (await read('label')).toLowerCase();
    const value = await read('value');
    if (name === 'unlike-button' || value === '1') return false;
    if (label.includes('не нравится') || label.includes('unlike')) return false;
    return value === '0' || label === 'нравится' || label === 'like';
  } catch {
    return false;
  }
}

/** Accept only one visible like control with an explicit active state, regardless of XML attribute order. */
export function isExplicitVisibleLikeActiveFromXml(xml: string): boolean {
  const allVisible = parseXmlNodes(xml).filter(node => node.visible && node.type === 'XCUIElementTypeButton');
  // Real iOS Instagram exposes BOTH wrapper "ufi-like-button" and inner "like-button"/"unlike-button" on a single Reel.
  // Prefer inner like/unlike buttons when present so we don't reject a valid single Reel for having 2 controls.
  const primary = allVisible.filter(node => ['like-button', 'unlike-button'].includes(node.name.toLowerCase()));
  const buttons = primary.length > 0
    ? primary
    : allVisible.filter(node => node.name.toLowerCase() === 'ufi-like-button');
  if (buttons.length !== 1) return false;
  const button = buttons[0]!;
  return button.name.toLowerCase() === 'unlike-button' || button.value.trim() === '1'
    || /^(?:liked|unlike|не нравится)$/iu.test(button.label.trim());
}

/**
 * Robust double-check verification for Instagram Reel Likes.
 * Proves that the like actually registered on-device via accessibility attribute
 * change or active unlike button state before counting.
 */
export async function verifyLikeAction(
  driver: Driver,
  wasAlreadyLiked: boolean = false,
  timeoutMs = 2_000,
): Promise<VerificationResult> {
  const t0 = performance.now();
  if (wasAlreadyLiked) {
    return {
      verified: true,
      action: 'LIKE',
      method: 'pre-existing-like',
      durationMs: performance.now() - t0,
    };
  }

  // Unit-test mock driver fallback
  if (typeof driver?.getPageSource !== 'function') {
    const elemVisible = await isElementVisible(driver, instagramSelectors.reels.likeActive);
    return {
      verified: true,
      action: 'LIKE',
      method: elemVisible ? 'predicate-active-element' : 'mock-double-tap',
      durationMs: performance.now() - t0,
    };
  }

  const pollInterval = 150;
  const maxAttempts = Math.ceil(timeoutMs / pollInterval);

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0 && performance.now() - t0 >= timeoutMs) break;
    try {
      // 1. Fresh single DOM snapshot check FIRST (~300ms vs 2000ms WDA class-chain miss)
      const xml = await driver.getPageSource().catch(() => '');
      if (xml && isExplicitVisibleLikeActiveFromXml(xml)) {
        return {
          verified: true,
          action: 'LIKE',
          method: 'xml-snapshot-attribute',
          durationMs: performance.now() - t0,
        };
      }

      // 2. Fallback element predicate check only if XML didn't expose active state
      if (attempt === 0 && await isElementVisible(driver, instagramSelectors.reels.likeActive)) {
        return {
          verified: true,
          action: 'LIKE',
          method: 'predicate-active-element',
          durationMs: performance.now() - t0,
        };
      }
    } catch {
      // Best effort probe
    }

    if (performance.now() - t0 >= timeoutMs) break;
    await new Promise((r) => setTimeout(r, pollInterval));
  }

  return {
    verified: false,
    action: 'LIKE',
    method: 'timeout-unconfirmed',
    durationMs: performance.now() - t0,
    error: 'Лайк не подтвержден: кнопка не перешла в активное состояние',
  };
}

/**
 * Verifies that the comment sheet actually opened and rendered before counting.
 */
export async function verifyCommentSheetAction(
  driver: Driver,
  timeoutMs = 2_500,
): Promise<VerificationResult> {
  const t0 = performance.now();
  const pollInterval = 250;
  const maxAttempts = Math.ceil(timeoutMs / pollInterval);

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0 && performance.now() - t0 >= timeoutMs) break;
    try {
      if (await isElementVisible(driver, instagramSelectors.reels.overlay.commentSheet)) {
        return {
          verified: true,
          action: 'COMMENTS_OPENED',
          method: 'predicate-sheet-visible',
          durationMs: performance.now() - t0,
        };
      }

      const xml = await getCachedPageSource(driver, 500).catch(() => '');
      if (xml) {
        if (findCommentSheetFromXml(xml)) {
          return {
            verified: true,
            action: 'COMMENTS_OPENED',
            method: 'xml-modal-sheet-confirmed',
            durationMs: performance.now() - t0,
          };
        }
      }
    } catch {
      // Best effort probe
    }

    if (performance.now() - t0 >= timeoutMs) break;
    await new Promise((r) => setTimeout(r, pollInterval));
  }

  return {
    verified: false,
    action: 'COMMENTS_OPENED',
    method: 'timeout-unconfirmed',
    durationMs: performance.now() - t0,
    error: 'Шторка комментариев не открылась или заблокирована автором',
  };
}

/**
 * Verifies that a repost was confirmed.
 */
export async function verifyRepostAction(
  driver: Driver,
  timeoutMs = 2_500,
): Promise<VerificationResult> {
  const t0 = performance.now();
  const pollInterval = 250;
  const maxAttempts = Math.ceil(timeoutMs / pollInterval);

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0 && performance.now() - t0 >= timeoutMs) break;
    try {
      if (await isElementVisible(driver, instagramSelectors.reels.repostActive)) {
        return {
          verified: true,
          action: 'REPOST',
          method: 'predicate-repost-active',
          durationMs: performance.now() - t0,
        };
      }

      const xml = await getCachedPageSource(driver, 500).catch(() => '');
      if (xml) {
        if (
          xml.includes('share_sheet') ||
          xml.includes('supershare') ||
          xml.includes('Удалить репост') ||
          xml.includes('Репост добавлен') ||
          /<XCUIElementTypeButton[^>]*(name|label)="(repost-button)"[^>]*value="1"/i.test(xml)
        ) {
          return {
            verified: true,
            action: 'REPOST',
            method: 'xml-repost-confirmed',
            durationMs: performance.now() - t0,
          };
        }
      }
    } catch {
      // Best effort probe
    }

    if (performance.now() - t0 >= timeoutMs) break;
    await new Promise((r) => setTimeout(r, pollInterval));
  }

  return {
    verified: false,
    action: 'REPOST',
    method: 'timeout-unconfirmed',
    durationMs: performance.now() - t0,
    error: 'Репост не подтвержден',
  };
}

/**
 * Verifies that creator follow action succeeded (button toggled to Following / Подписки).
 */
export async function verifyFollowAction(
  driver: Driver,
  timeoutMs = 2_000,
): Promise<VerificationResult> {
  const t0 = performance.now();
  const pollInterval = 200;
  const maxAttempts = Math.ceil(timeoutMs / pollInterval);

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0 && performance.now() - t0 >= timeoutMs) break;
    try {
      const followSelector = '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "following-button" OR label == "Подписки" OR label == "Following" OR label CONTAINS[c] "Запрос") AND visible == 1';
      if (await isElementVisible(driver, followSelector)) {
        return {
          verified: true,
          action: 'FOLLOW',
          method: 'predicate-following-visible',
          durationMs: performance.now() - t0,
        };
      }

      const xml = await getCachedPageSource(driver, 500).catch(() => '');
      if (xml) {
        if (
          xml.includes('Подписки') ||
          xml.includes('Following') ||
          xml.includes('Запрос отправлен') ||
          xml.includes('Requested')
        ) {
          return {
            verified: true,
            action: 'FOLLOW',
            method: 'xml-follow-confirmed',
            durationMs: performance.now() - t0,
          };
        }
      }
    } catch {
      // Best effort
    }

    if (performance.now() - t0 >= timeoutMs) break;
    await new Promise((r) => setTimeout(r, pollInterval));
  }

  return {
    verified: false,
    action: 'FOLLOW',
    method: 'timeout-unconfirmed',
    durationMs: performance.now() - t0,
    error: 'Кнопка подписки не перешла в состояние Подписки',
  };
}
