import path from 'node:path';
import type { ScenarioContext } from './context.js';
import { clickDisplayed, delay, firstDisplayedSelector, firstVisibleSelector, getCachedPageSource, tapPoint } from './context.js';
import { parseXmlNodes } from '../dom/fast-xml-index.js';
import { instagramSelectors } from './instagram-selectors.js';
import { dismissSystemAlertSafely } from '../device-unlock.js';
import { saveVisualQaScreenshot } from '../visual-qa.js';
import { withUiWatchdog } from '../ui-watchdog.js';
import { collectAndSaveInstagramProfileInventory, type InstagramInventoryResult } from '../instagram-profile-inventory.js';
import { createInstagramWdaInventoryAdapter } from '../instagram-wda-inventory.js';
import { withProjectIpadFrameProvider } from '../ipad-fast-frame-scope.js';
import { compareMediaIdentity, type MediaIdentityInput } from '../media-identity.js';
import { extractVideoVisualFingerprint } from '../video-visual-fingerprint.js';

/**
 * Centralized publish-dialog recovery.
 *
 * Field reports (live-run 2026-08-27 artifacts) identified two fatal hang
 * modes of the publish flow:
 *
 * 1. "Продолжить редактирование черновика?" sheet with actions
 *    «Продолжить» / «Начать новое видео». The legacy overlay handler only
 *    knew «Сбросить» / «Начать сначала», so the sheet stayed open forever and
 *    the runner stalled before the gallery ever opened.
 *
 * 2. "Информация о Reels" consent sheet with actions
 *    «Поделиться» / «Отмена». The legacy fallback tapped the blind coordinate
 *    y=94% which lands on «Отмена» — the publish was silently cancelled while
 *    the run still recorded the video as published.
 *
 * This module resolves every known blocking dialog by explicit visible-button
 * matching (never blind coordinates when an element exists) and verifies the
 * reel actually landed on the profile grid before the ledger is updated.
 */

export type PublishDialogKind =
  | 'draft-resume'
  | 'draft-discard'
  | 'reels-info-consent'
  | 'discover-people'
  | 'ad-experience'
  | 'facebook-link'
  | 'threads-link'
  | 'audio-recommendation'
  | 'edits-promo'
  | 'meta-verified-promo'
  | 'reels-boost-promo'
  | 'repost-settings'
  | 'publish-error'
  | 'generic-confirm'
  | 'system-alert'
  | 'unknown';

export interface PublishDialogPlan {
  kind: PublishDialogKind;
  /** Button labels in strict priority order; the first visible one wins. */
  preferredButtonLabels: string[];
  /** Labels that must NEVER be tapped for this dialog (e.g. «Отмена»). */
  forbiddenButtonLabels: string[];
  /** Draft dialogs are preserved and block publishing; no UI action is safe to infer. */
  blocked?: boolean;
}

/**
 * Pure resolver: map visible dialog text to the prioritized action plan.
 * Unit-tested; keep it deterministic and free of driver access.
 */
export function resolvePublishDialogPlan(dialogText: string): PublishDialogPlan {
  const text = dialogText.toLowerCase();

  // Draft resume sheet: preserve the user's pending work. The automation may
  // not choose Continue, Start New, or Discard on the owner's behalf.
  // LIVE 2026-09-07 19:40: the dialog body reads «…не сохранив последний
  // ЧЕРНОВИКА.» (accusative!) — the old exact 'черновик' substring missed it
  // because the header word ends differently; matching the stem 'черновик'
  // with the action phrase (or the actual button labels) is grammar-proof.
  // 10 consecutive generic-confirm screenshots = this dialog looping while
  // taps hit the text instead of «Начать новое видео».
  if (
    (
      text.includes('черновик')
      || text.includes('draft')
      || text.includes('не сохранив')
    )
    && (
      text.includes('продолжить редактирование')
      || text.includes('создать новый')
      || text.includes('continue editing')
      || text.includes('create a new')
      || text.includes('начать новое')
      || text.includes('не сохранив')
    )
  ) {
    return {
      kind: 'draft-resume',
      preferredButtonLabels: [],
      forbiddenButtonLabels: ['Продолжить', 'Continue', 'Сохранить', 'Save'],
      blocked: true,
    };
  }

  // Exit confirmation: "Остаться или опубликовать черновик?" / "Начать сначала?"
  // NOTE: the bare gallery-folder title «Черновики» (Drafts) is NOT a dialog —
  // it is a static screen header. Requiring a question mark or an explicit
  // action phrase prevents the false positive that burned the 2026-08-28
  // proof run (3 wasted 12s cycles tapping y=51% on a plain screen).
  if (
    (
      text.includes('черновик') || text.includes('draft')
    ) && (
      text.includes('?')
      || text.includes('остаться')
      || text.includes('начать сначала')
      || text.includes('сбросить')
      || text.includes('discard')
      || text.includes('start over')
      || text.includes('опубликовать черновик')
    )
  ) {
    return {
      kind: 'draft-discard',
      preferredButtonLabels: [],
      forbiddenButtonLabels: ['Остаться', 'Продолжить', 'Продолжить редактирование', 'Continue editing', 'Сохранить черновик', 'Save draft'],
      blocked: true,
    };
  }

  // Post-share consent: "Информация о Reels" / original audio notice.
  // The ONLY correct action is the primary confirm button; «Отмена» cancels
  // the whole publication.
  if (
    text.includes('информация о reels')
    || text.includes('информация о видео')
    || text.includes('оригинального аудио')
    || text.includes('original audio')
    || text.includes('общедоступным')
    || text.includes('где ещё поделиться')
    || text.includes('where else to share')
  ) {
    return {
      kind: 'reels-info-consent',
      preferredButtonLabels: ['Поделиться', 'Share', 'Готово', 'Done', 'OK', 'ОК', 'Далее', 'Next'],
      forbiddenButtonLabels: ['Отмена', 'Cancel'],
    };
  }

  // Recommended audio track sheet (checked BEFORE the Facebook branch — the
  // sheet title contains «Рекомендуемая», which also matches the Facebook
  // recommendation heuristic).
  if (text.includes('аудиодорожка') || text.includes('recommended audio') || text.includes('suggested audio')) {
    return {
      kind: 'audio-recommendation',
      preferredButtonLabels: ['Пропустить', 'Skip', 'Готово', 'Done', 'Далее'],
      forbiddenButtonLabels: [],
    };
  }

  // Full-screen Discover people view ("Discover people" / "Connect to Facebook" / "Connect contacts").
  if (text.includes('discover people') || text.includes('интересные люди') || text.includes('connect contacts')) {
    return {
      kind: 'discover-people',
      preferredButtonLabels: ['Back', 'Назад', 'back-button', 'Close', 'Закрыть'],
      forbiddenButtonLabels: ['Connect', 'Подключить', 'Follow', 'Follow back', 'Подписаться'],
    };
  }

  // Ad experience consent card ("You can manage your ad experience" -> "Remind me later").
  if (text.includes('ad experience') || text.includes('remind me later') || text.includes('напомнить позже')) {
    return {
      kind: 'ad-experience',
      preferredButtonLabels: ['Remind me later', 'Напомнить позже', 'Not now', 'Не сейчас', 'Close', 'Закрыть'],
      forbiddenButtonLabels: ['Get started', 'Начать'],
    };
  }

  // Facebook linking / recommendation prompt.
  if (text.includes('facebook') || text.includes('подключить')) {
    return {
      kind: 'facebook-link',
      preferredButtonLabels: ['Не сейчас', 'Not now', 'Отмена', 'Cancel', 'Готово', 'OK'],
      forbiddenButtonLabels: [],
    };
  }

  // Threads cross-posting / linking prompt ("Делиться в Threads" / "Share to Threads").
  if (text.includes('threads')) {
    return {
      kind: 'threads-link',
      preferredButtonLabels: ['Не сейчас', 'Not now', 'Отмена', 'Cancel', 'Позже', 'Later', 'Готово', 'OK', 'Закрыть', 'Close'],
      forbiddenButtonLabels: [],
    };
  }

  // iOS Low Battery alert ("Low Battery" / "Низкий уровень заряда"): ALWAYS click Close / Закрыть,
  // NEVER click "Low Power Mode" / "Режим энергосбережения" (which sits right next to Close and forces 30s Auto-Lock).
  if (text.includes('низкий уровень заряда') || text.includes('low battery') || text.includes('режим энергосбережения') || text.includes('low power mode')) {
    return {
      kind: 'system-alert',
      preferredButtonLabels: ['Закрыть', 'Close', 'OK', 'ОК', 'Отмена', 'Cancel'],
      forbiddenButtonLabels: ['Режим энергосбережения', 'Вкл. режим энергосбережения', 'Low Power Mode', 'Enable Low Power Mode'],
    };
  }

  // Upload failure banner / dialog: retry is the correct recovery action.
  if (text.includes('не удалось') || text.includes('ошибка публикации') || text.includes('try again') || text.includes('failed')) {
    return {
      kind: 'publish-error',
      preferredButtonLabels: ['Попробовать снова', 'Повторить', 'Try again', 'Retry', 'OK', 'Готово'],
      forbiddenButtonLabels: ['Отмена', 'Cancel'],
    };
  }

  // Edits promo sheet («Усовершенствуйте свои видео с помощью Edits»).
  // LIVE 2026-09-07 18:48: blocked a real publish mid-flow — the sheet has
  // NO close/skip button in the accessibility tree (only a grabber), so the
  // old coordinate fallback tapped y=51% = the sheet TEXT, the sheet stayed
  // open and the publish stalled until WDA died. Same dismissal class as
  // reels-boost-promo: swipe-down by grabber ONLY, taps forbidden.
  if (text.includes('edits') || text.includes('усовершенствуйте') || text.includes('видеоредактор') || text.includes('эдитор')) {
    return {
      kind: 'edits-promo',
      preferredButtonLabels: ['Закрыть', 'Close', 'Не сейчас', 'Not now', 'Пропустить', 'Skip', 'X'],
      forbiddenButtonLabels: ['Obtener', 'Get', 'Открыть', 'App Store', 'Установить', 'Install'],
    };
  }

  // App review / rating prompt ("Вам нравится Instagram?" / "Rate Instagram")
  if (text.includes('вам нравится') || text.includes('оцените') || text.includes('rate instagram') || text.includes('enjoying instagram')) {
    return {
      kind: 'generic-confirm',
      preferredButtonLabels: ['Не сейчас', 'Not now', 'Позже', 'Later', 'Отмена', 'Cancel', 'Нет', 'No'],
      forbiddenButtonLabels: [],
    };
  }

  // System/in-app notifications prompt ("Включите уведомления" / "Turn on notifications")
  if (text.includes('включите уведомления') || text.includes('включить уведомления') || text.includes('turn on notifications') || text.includes('разрешить уведомления')) {
    return {
      kind: 'generic-confirm',
      preferredButtonLabels: ['Не сейчас', 'Not now', 'Пропустить', 'Skip', 'Позже', 'Later', 'Отмена', 'Cancel'],
      forbiddenButtonLabels: [],
    };
  }

  // Save login info prompt ("Сохранить данные для входа?" / "Save your login info?")
  if (text.includes('сохранить данные для входа') || text.includes('save your login info') || text.includes('сохранить пароль')) {
    return {
      kind: 'generic-confirm',
      preferredButtonLabels: ['Не сейчас', 'Not now', 'Сохранить', 'Save', 'OK', 'ОК'],
      forbiddenButtonLabels: [],
    };
  }

  // Meta Verified promo sheet ("Получите больше результатов от следующего…"
  // with a «Начать» CTA). Dismiss-only: the subscription must never be
  // started by automation. Found live on 2026-08-28 right after a publish.
  if (text.includes('meta verified') || text.includes('значок подтверждения') || text.includes('подписку meta')) {
    return {
      kind: 'meta-verified-promo',
      preferredButtonLabels: ['Закрыть', 'Close', 'Не сейчас', 'Not now', 'Пропустить', 'Skip', 'X'],
      forbiddenButtonLabels: ['Начать', 'Get started', 'Подписаться', 'Subscribe'],
    };
  }

  // Reels "boost" promo sheet — "Получите больше результатов от следующего
  // видео Reels" (LIVE 2026-09-04, blocked post-share flow 5 times): the
  // header does NOT contain "Meta Verified" — only the body does, so the
  // matcher above missed it and the coordinate fallback tapped the TEXT.
  // The ONLY control is the blue «Начать» CTA at the bottom, which starts a
  // subscription — tapping it is FORBIDDEN. Dismiss = swipe the sheet down
  // by its grabber (handled by the coordinate fallback below).
  if (text.includes('больше результатов от следующего') || text.includes('more results from your next')) {
    return {
      kind: 'reels-boost-promo',
      preferredButtonLabels: [], // no safe button exists — swipe-to-dismiss only
      forbiddenButtonLabels: ['Начать', 'Get started', 'Подписаться', 'Subscribe'],
    };
  }

  // Repost settings sheet ("Репост публикаций" with an OK CTA). Found live on
  // 2026-08-31 blocking the whole UI after an edit session. Dismiss-only:
  // «Управлять настройками»/«Подробнее» must never be tapped.
  if (text.includes('репост публикаций') || text.includes('ремиксы, цепочки, шаблоны')) {
    return {
      kind: 'repost-settings',
      preferredButtonLabels: ['OK', 'ОК', 'Готово', 'Done', 'Закрыть', 'Close'],
      forbiddenButtonLabels: ['Управлять настройками', 'Подробнее'],
    };
  }

  // Editor exit confirmations preserve the in-progress draft and block the new publish.
  if (
    text.includes('если вы выйдете сейчас')
    || text.includes('if you leave now')
    || (text.includes('черновик') && text.includes('не сохранится'))
  ) {
    return {
      kind: 'generic-confirm',
      preferredButtonLabels: [],
      forbiddenButtonLabels: ['Начать сначала', 'Start over', 'Сбросить', 'Discard'],
      blocked: true,
    };
  }

  // Unknown draft dialogs are blocked too; bare folder headers are not dialogs.
  if (
    (text.includes('черновик') || text.includes('draft'))
    && (
      text.includes('?')
      || text.includes('начать')
      || text.includes('сброс')
      || text.includes('сохранить')
      || text.includes('start over')
      || text.includes('discard')
      || text.includes('save')
    )
  ) {
    return {
      kind: 'draft-discard',
      preferredButtonLabels: [],
      forbiddenButtonLabels: ['Продолжить', 'Continue', 'Продолжить редактирование', 'Continue editing'],
      blocked: true,
    };
  }
  return {
    kind: 'generic-confirm',
    preferredButtonLabels: ['Готово', 'Done', 'OK', 'ОК', 'Поделиться', 'Share', 'Далее', 'Next', 'Продолжить', 'Continue'],
    forbiddenButtonLabels: [],
  };
}

function buttonLabelPredicate(labels: string[], forbidden: string[]): string {
  const escaped = labels.map(label => label.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'));
  const forbiddenPart = forbidden.length > 0
    ? ` AND NOT (name == "${forbidden.map(l => l.replace(/"/gu, '\\"')).join('" OR name == "')}" OR label == "${forbidden.map(l => l.replace(/"/gu, '\\"')).join('" OR label == "')}")`
    : '';
  const clauses = escaped.map(label =>
    label.length > 3
      ? `name == "${label}" OR label == "${label}" OR label CONTAINS[c] "${label}"`
      : `name == "${label}" OR label == "${label}"`,
  );
  return `-ios predicate string:type == "XCUIElementTypeButton" AND (${clauses.join(' OR ')}) AND visible == 1${forbiddenPart}`;
}

const DIALOG_TEXT_SELECTOR = [
  '-ios predicate string:type == "XCUIElementTypeAlert" AND visible == 1',
  '-ios predicate string:(type == "XCUIElementTypeStaticText" OR type == "XCUIElementTypeOther") AND (label CONTAINS[c] "Продолжить редактирование" OR label CONTAINS[c] "не сохранив" OR label CONTAINS[c] "не сохранится" OR label CONTAINS[c] "Continue editing" OR label CONTAINS[c] "If you leave now") AND visible == 1',
  // Dialog TITLES and Promos — question/action phrases and sheet titles, never
  // bare nouns like «Черновики» (the gallery Drafts folder header is not a dialog).
  '-ios predicate string:(type == "XCUIElementTypeStaticText" OR type == "XCUIElementTypeOther") AND (label CONTAINS[c] "черновик?" OR label CONTAINS[c] "Начать сначала?" OR label CONTAINS[c] "Начать новое" OR label CONTAINS[c] "Остаться или" OR label CONTAINS[c] "Draft?" OR label CONTAINS[c] "Discard" OR label CONTAINS[c] "Информация о Reels" OR label CONTAINS[c] "Информация о видео" OR label CONTAINS[c] "оригинального аудио" OR label CONTAINS[c] "Original audio" OR label CONTAINS[c] "общедоступным" OR label CONTAINS[c] "Не удалось" OR label CONTAINS[c] "Рекомендуемая аудиодорожка" OR label CONTAINS[c] "Recommended audio" OR label CONTAINS[c] "Suggested audio" OR label CONTAINS[c] "Усовершенствуйте" OR label CONTAINS[c] "Edits" OR label CONTAINS[c] "эдитор" OR label CONTAINS[c] "видеоредактор" OR label CONTAINS[c] "Meta Verified" OR label CONTAINS[c] "значок подтверждения" OR label CONTAINS[c] "больше результатов от следующего" OR label CONTAINS[c] "Репост публикаций" OR label CONTAINS[c] "ремиксы, цепочки, шаблоны" OR label CONTAINS[c] "Вам нравится Instagram" OR label CONTAINS[c] "Включите уведомления" OR label CONTAINS[c] "Turn on notifications" OR label CONTAINS[c] "Сохранить данные для входа" OR label CONTAINS[c] "Save your login" OR label CONTAINS[c] "Делиться в Threads" OR label CONTAINS[c] "Share to Threads" OR label CONTAINS[c] "ad experience" OR label CONTAINS[c] "facebook") AND visible == 1',
];

export interface DismissedDialogReport {
  kind: PublishDialogKind;
  buttonLabel: string | null;
}

export class UnresolvedInstagramDraftError extends Error {
  constructor(kind: PublishDialogKind) {
    super(`Publication blocked: Instagram shows an unresolved Reel draft (${kind}). The draft was preserved; explicitly resolve it before starting a new video.`);
    this.name = 'UnresolvedInstagramDraftError';
  }
}

/**
 * Instagram's full-screen Suggested audio page is not always exposed with an
 * accessible title. Its visible Skip + Next + Search buttons form a narrow
 * signature for this sheet.
 */
export function isSuggestedAudioRecommendationSheet(xml: string): boolean {
  if (!xml) return false;
  const visible = parseXmlNodes(xml).filter(node => node.visible);
  const buttonLabels = visible
    .filter(node => node.type === 'XCUIElementTypeButton')
    .flatMap(node => [node.label, node.name])
    .map(value => value.trim().toLocaleLowerCase());
  const hasSkip = buttonLabels.some(value => value === 'skip' || value === 'пропустить');
  if (!hasSkip) return false;

  const allText = visible.flatMap(node => [node.label, node.name]).join(' ').toLocaleLowerCase();
  const hasAudioTitle = /suggested audio|recommended audio|рекомендуемая аудиодорожка|автоматически синхронизировать клипы/iu.test(allText);
  const hasNext = buttonLabels.some(value => value === 'next' || value === 'далее');
  const hasSearch = buttonLabels.some(value => value === 'search' || value === 'поиск');
  return hasAudioTitle || (hasNext && hasSearch);
}

/**
 * Detect and resolve ONE visible blocking dialog. Returns the report or null
 * when no known dialog is on screen. Safe to call repeatedly in a loop.
 */
export async function dismissSinglePublishDialog(
  context: ScenarioContext,
): Promise<DismissedDialogReport | null> {
  const { driver } = context;

  // Fetch cached XML snapshot once so alert check + dialog pre-filter stay in milliseconds.
  const pageXml = await getCachedPageSource(driver, 600).catch(() => '');

  // 1. Native system alert first (highest priority — blocks everything).
  // Use dismissSystemAlertSafely so Low Battery alerts always pick Close/Закрыть
  // and never accidentally tap Low Power Mode.
  try {
    const alertResult = await dismissSystemAlertSafely(driver, {
      log: (lvl, msg) => context.log(lvl, msg),
      pageXml,
      beforeDismiss: alertText => {
        const plan = resolvePublishDialogPlan(alertText);
        if (plan.blocked) throw new UnresolvedInstagramDraftError(plan.kind);
      },
    });
    if (alertResult.dismissed) {
      await delay(700, context.signal);
      return { kind: 'system-alert', buttonLabel: alertResult.buttonLabel };
    }
  } catch (err) {
    if (err instanceof UnresolvedInstagramDraftError) throw err;
  }

  // Instagram may expose this full-screen audio recommendation by its buttons
  // but omit the "Suggested audio" heading from WDA's accessibility tree.
  // Skip it before preview identity sampling so the editor canvas is stable.
  if (isSuggestedAudioRecommendationSheet(pageXml)) {
    const skipSelector = await firstDisplayedSelector(driver, [
      instagramSelectors.publish.audioSkip,
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Пропустить" OR label == "Пропустить" OR name == "Skip" OR label == "Skip") AND visible == 1',
    ]).catch(() => null);
    const { width, height } = await driver.getWindowSize();
    if (skipSelector) {
      context.log('info', '[Dialog] Suggested audio sheet detected from visible Skip/Next/Search controls -> tapping Skip to keep the video original audio.');
      await clickDisplayed(driver, skipSelector, 2_000);
    } else {
      context.log('warn', '[Dialog] Suggested audio sheet signature verified in WDA XML; using its bottom-left Skip control.');
      await tapPoint(driver, Math.round(width * 0.10), Math.round(height * 0.95));
    }
    await delay(1_000, context.signal);
    const afterSkipXml = await getCachedPageSource(driver, 600).catch(() => '');
    if (isSuggestedAudioRecommendationSheet(afterSkipXml)) {
      context.log('warn', '[Dialog] Suggested audio sheet is still visible after Skip; another bounded dialog pass may retry.');
    } else {
      context.log('info', '[Dialog] Suggested audio sheet dismissed before preview identity verification.');
    }
    return { kind: 'audio-recommendation', buttonLabel: skipSelector ? 'Skip' : 'Skip (verified coordinate)' };
  }

  // 1b. Fast in-memory XML pre-check (< 2ms): skip the expensive 38-clause DIALOG_TEXT_SELECTOR RPC
  // on clean Reels / Home / Explore / Profile screens (and ignore Reel audio labels like "Original audio by ...").
  if (pageXml && pageXml.length > 50) {
    if (/discover\s*people|интересные\s*люди/iu.test(pageXml)
      && /connect\s*(?:to\s*facebook|contacts)|suggested\s*for\s*you/iu.test(pageXml)
      && !pageXml.includes('mainfeed-tab')) {
      const backSelector = await firstDisplayedSelector(driver, [
        '~back-button',
        '~Back',
        '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Back" OR label == "Back" OR name == "Назад" OR label == "Назад") AND visible == 1',
      ]);
      if (backSelector) {
        context.log('warn', `[Dialog] Discover people screen detected -> tapping ${backSelector}`);
        await clickDisplayed(driver, backSelector, 3_000).catch(() => {});
      } else {
        const { width, height } = await driver.getWindowSize();
        context.log('warn', '[Dialog] Discover people screen detected -> tapping top-left back button');
        await tapPoint(driver, Math.round(width * 0.06), Math.round(height * 0.06));
      }
      await delay(900, context.signal);
      return { kind: 'discover-people', buttonLabel: 'Back' };
    }

    const hasExplicitAlert = pageXml.includes('<XCUIElementTypeAlert');
    if (!hasExplicitAlert) {
      const hasModalSheet = /XCUIElementTypeSheet|ig-partial-modal-sheet|bottom_sheet_background/iu.test(pageXml);
      const nodes = parseXmlNodes(pageXml);
      let hasDialogCandidate = false;
      for (const node of nodes) {
        if (!node.visible) continue;
        if (node.type !== 'XCUIElementTypeStaticText' && node.type !== 'XCUIElementTypeOther' && node.type !== 'XCUIElementTypeAlert') continue;
        // Never treat Reel captions or "Go to audio page for Original audio by ..." as a blocking publish dialog
        if (node.name === 'ads-caption-button' || /^Go to audio page for/iu.test(node.label) || /^Go to audio page for/iu.test(node.name)) {
          continue;
        }
        const text = `${node.label} ${node.name}`.trim();
        if (text.length < 4) continue;
        if (
          /продолжить редактирование|не сохранив|не сохранится|continue editing|if you leave now|черновик\?|начать сначала\?|начать новое|остаться или|draft\?|discard|информация о reels|информация о видео|общедоступным|не удалось|рекомендуемая аудиодорожка|recommended audio|suggested audio|усовершенствуйте|meta verified|репост публикаций|вам нравится instagram|включите уведомления|turn on notifications|сохранить данные для входа|save your login|делиться в threads|share to threads|ad experience|remind me later/iu.test(text) ||
          (hasModalSheet && /оригинального аудио|original audio|\bedits\b|видеоредактор|facebook/iu.test(text))
        ) {
          hasDialogCandidate = true;
          break;
        }
      }
      if (!hasDialogCandidate) {
        return null;
      }
    }
  }

  // 2. In-app dialog detection via visible dialog text.
  // Watchdog: on a dead WDA relay these queries hang forever; the dialog
  // sweep runs at EVERY publish transition, so a hang here froze the whole
  // publish mid-flow (2026-09-07 incident).
  const dialogSelector = await withUiWatchdog(context, 'publish dialog text scan', async () =>
    firstVisibleSelector(driver, DIALOG_TEXT_SELECTOR));
  if (!dialogSelector) return null;

  let dialogText = '';
  try {
    const dialogElement = await driver.$(dialogSelector);
    dialogText = (await dialogElement.getAttribute('label')) ?? (await dialogElement.getAttribute('name')) ?? '';
  } catch { /* attribute read failed; plan falls back to generic-confirm */ }

  const plan = resolvePublishDialogPlan(dialogText);
  await saveVisualQaScreenshot(context, 'publish_dialog', `dialog_${plan.kind}_${Date.now()}`);
  context.log('warn', `[Dialog] ${plan.kind} detected: "${dialogText.slice(0, 120)}" -> preferred: ${plan.preferredButtonLabels.join(' > ')}`);
  if (plan.blocked) {
    context.log('error', `[Dialog] Refusing to alter the unresolved Instagram draft (${plan.kind}).`);
    throw new UnresolvedInstagramDraftError(plan.kind);
  }

  // 3. Tap the first VISIBLE preferred button (strict element match).
  const buttonSelector = buttonLabelPredicate(plan.preferredButtonLabels, plan.forbiddenButtonLabels);
  const found = await withUiWatchdog(context, `publish dialog button scan (${plan.kind})`, async () =>
    firstDisplayedSelector(driver, [buttonSelector]));
  if (found) {
    try {
      const element = await driver.$(found);
      const buttonLabel = String((await element.getAttribute('label').catch(() => '')) || plan.preferredButtonLabels[0] || '');
      context.log('warn', `[Dialog] Tapping "${buttonLabel}" for ${plan.kind}`);
      await clickDisplayed(driver, found, 3_000);
      await delay(1_200, context.signal);
      return { kind: plan.kind, buttonLabel };
    } catch (error) {
      context.log('warn', `[Dialog] Element tap failed for ${plan.kind}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // 4. Fallback dismissal for bottom sheets and dialogs without a tapped button.
  //    In iOS Instagram, modal bottom sheets (reels-boost-promo, meta-verified-promo,
  //    edits-promo, etc.) have a dimmed backdrop covering the upper ~35% of the screen.
  //    Tapping this backdrop instantly dismisses the sheet safely without touching
  //    subscription or purchase CTAs. If that doesn't dismiss it, a swipe DOWN from
  //    the sheet grabber inside the sheet body pulls it closed.
  const { width, height } = await driver.getWindowSize();
  const isBottomSheetKind = (
    plan.kind === 'reels-boost-promo'
    || plan.kind === 'meta-verified-promo'
    || plan.kind === 'edits-promo'
  );

  if (isBottomSheetKind) {
    // Step 4a: Backdrop tap above the sheet (dimmed area at y ~ 18%)
    context.log('warn', `[Dialog] ${plan.kind}: no safe button -> attempting backdrop tap at y=18% (outside sheet)`);
    await tapPoint(driver, Math.round(width * 0.5), Math.round(height * 0.18));
    await delay(1_000, context.signal);

    let stillVisible = await firstVisibleSelector(driver, DIALOG_TEXT_SELECTOR).catch(() => null);
    if (!stillVisible) {
      context.log('info', `[Dialog] ${plan.kind}: successfully dismissed via backdrop tap`);
      return { kind: plan.kind, buttonLabel: 'backdrop-tap' };
    }

    // Step 4b: Swipe down starting from INSIDE the sheet grabber (~56% height)
    // (Live fix 2026-09-13: startY=38% was outside the sheet, so iOS ignored the drag)
    const swipeDownFrom = async (startY: number): Promise<void> => {
      await driver.performActions([{
        type: 'pointer',
        id: 'dialog-sheet-dismiss',
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: startY },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 180 },
          { type: 'pointerMove', duration: 550, x: Math.round(width * 0.5), y: Math.round(height * 0.95) },
          { type: 'pointerUp', button: 0 },
        ],
      }]).catch(async () => {
        await driver.releaseActions().catch(() => {});
      });
      await driver.releaseActions().catch(() => {});
      await delay(1_500, context.signal);
    };

    const firstStartY = Math.round(height * 0.56);
    context.log('warn', `[Dialog] ${plan.kind}: sheet still present -> swiping down from grabber at y=${firstStartY}`);
    await swipeDownFrom(firstStartY);

    stillVisible = await firstVisibleSelector(driver, DIALOG_TEXT_SELECTOR).catch(() => null);
    if (stillVisible) {
      const retryStartY = Math.round(height * 0.50);
      context.log('warn', `[Dialog] ${plan.kind}: sheet still visible after first swipe -> retrying from y=${retryStartY}`);
      await swipeDownFrom(retryStartY);
    }
    return { kind: plan.kind, buttonLabel: 'swipe-down' };
  }

  // Universal close button hunter before blind coordinate fallback
  const forbidsCancel = (plan.forbiddenButtonLabels ?? []).some(label => /отмена|cancel/iu.test(label));
  const cancelClause = forbidsCancel
    ? ''
    : ' OR name == "Отмена" OR label == "Отмена" OR name == "Cancel" OR label == "Cancel"';
  const universalCloseSelector = await firstDisplayedSelector(driver, [
    `-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Закрыть" OR label == "Закрыть" OR name == "Close" OR label == "Close" OR name == "Не сейчас" OR label == "Не сейчас" OR name == "Not now" OR label == "Not now" OR name == "Позже" OR label == "Позже" OR name == "Later" OR label == "Later" OR name == "Пропустить" OR label == "Пропустить" OR name == "Skip" OR label == "Skip" OR name == "Понятно" OR label == "Понятно" OR name == "Got it" OR label == "Got it"${cancelClause} OR name == "OK" OR label == "OK" OR name == "ОК" OR label == "ОК") AND visible == 1`,
    '~close-button',
    '~dismiss-button',
  ]);
  if (universalCloseSelector) {
    context.log('warn', `[Dialog] Found universal dismiss button -> tapping ${universalCloseSelector}`);
    await clickDisplayed(driver, universalCloseSelector, 3_000);
    await delay(1_200, context.signal);
    return { kind: plan.kind, buttonLabel: 'universal-close' };
  }

  if (plan.kind === 'threads-link' || plan.kind === 'facebook-link' || plan.kind === 'discover-people') {
    context.log('info', `[Dialog] ${plan.kind}: dismiss control not confirmed -> skipping blind coordinate tap to prevent misclick`);
    return null;
  }
  const fallbackY = plan.kind === 'reels-info-consent' ? 0.85 : 0.51;
  context.log('warn', `[Dialog] Element not found -> coordinate fallback for ${plan.kind} at y=${Math.round(fallbackY * 100)}%`);
  await tapPoint(driver, Math.round(width * 0.5), Math.round(height * fallbackY));
  await delay(1_200, context.signal);
  return { kind: plan.kind, buttonLabel: plan.preferredButtonLabels[0] ?? null };
}

/**
 * Sweep ALL blocking dialogs for up to `maxRounds` rounds. Use this instead of
 * the legacy dismissAllStaleOverlays at every publish transition point.
 */
export async function dismissAllPublishDialogs(
  context: ScenarioContext,
  maxRounds = 4,
): Promise<number> {
  let dismissed = 0;
  for (let round = 0; round < maxRounds; round += 1) {
    let report: DismissedDialogReport | null;
    try {
      report = await dismissSinglePublishDialog(context);
    } catch (error) {
      if (error instanceof UnresolvedInstagramDraftError) throw error;
      report = null;
    }
    if (!report) break;
    dismissed += 1;
  }
  if (dismissed > 0) {
    context.log('info', `[Dialog] Sweep complete: ${dismissed} dialog(s) resolved`);
  }
  return dismissed;
}

export class PublishVerificationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PublishVerificationError';
  }
}

/** Return only a single unambiguous content match from a fully verified run. */
export function findUniquePublishedObservation(source: MediaIdentityInput, inventory: InstagramInventoryResult): string | null {
  if (inventory.coverage !== 'complete') return null;
  const comparisons = inventory.observations.map(observation => ({ observation, result: compareMediaIdentity(source,
    { frames: observation.frameFingerprints, coverage: observation.fingerprintStatus === 'collected' ? 'complete' : 'unavailable' },
  ) }));
  const matches = comparisons.filter(item => item.result.verdict === 'match');
  if (matches.length !== 1 || comparisons.some(item => item.result.verdict !== 'match' && item.result.verdict !== 'different')) return null;
  return matches[0]!.observation.observationId;
}

/** Find a unique content match; the ledger separately verifies account, newness and ownership. */
export async function verifyReelPublishedOnProfile(
  context: ScenarioContext,
  mediaPath: string,
  targetProfileId?: string,
  options?: { strictMode?: boolean },
): Promise<{ verified: boolean; gridMatch: boolean; observationId?: string; dualAiVerified?: boolean }> {
  const { driver, signal } = context;
  const fileName = path.basename(mediaPath);

  // Mandatory: the share screen must be gone.
  const shareStillVisible = await firstVisibleSelector(context.driver, [
    ...instagramSelectors.publish.share,
  ].filter(Boolean));
  if (shareStillVisible) {
    await saveVisualQaScreenshot(context, 'publish_failed', 'share_screen_still_visible');
    throw new PublishVerificationError(
      `❌ Публикация не выполнена: экран Share всё ещё виден после финального тапа (${shareStillVisible}). Видео НЕ помечено как опубликованное.`,
    );
  }

  if (!targetProfileId || !context.videoVault) {
    throw new PublishVerificationError('Невозможно подтвердить публикацию без целевого аккаунта и постоянного каталога доказательств.');
  }
  const capabilities = driver.capabilities as Record<string, unknown>;
  const deviceId = context.config.deviceUdid || (typeof capabilities?.udid === 'string' ? capabilities.udid : '');
  if (!deviceId) throw new PublishVerificationError('Невозможно подтвердить публикацию без идентификатора устройства.');
  let source;
  try { source = await extractVideoVisualFingerprint(mediaPath); }
  catch { throw new PublishVerificationError('Не удалось повторно прочитать содержимое выбранного видео.'); }
  if (source.frames.length < 3) throw new PublishVerificationError('У выбранного видео недостаточно кадров для подтверждения.');

  // Best-effort grid confirmation with retries (upload/render latency).
  const delays = [4_000, 7_000, 10_000, 12_000, 15_000];
  const maxAttempts = delays.length;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    throwIfAbortedLocal(signal);
    await delay(delays[attempt] ?? 4_000, signal);
    try {
      const result = await withProjectIpadFrameProvider(driver, signal, frameProvider =>
        collectAndSaveInstagramProfileInventory(context.videoVault!,
          createInstagramWdaInventoryAdapter(driver, undefined, frameProvider), {
            profileId: targetProfileId, deviceId, signal,
          }));
      const observationId = findUniquePublishedObservation(
        { durationSeconds: source.durationSeconds, frames: source.frames, coverage: 'complete' }, result,
      );
      if (observationId) {
        context.log('info', `[Verify] Найдено одно наблюдение содержимого для ${fileName} (попытка ${attempt + 1}/${maxAttempts}); новизну проверит журнал.`);
        await saveVisualQaScreenshot(context, 'publish_verified', `grid_match_${Date.now()}`);
        return { verified: true, gridMatch: true, observationId };
      }
      context.log('info', `[Verify] Обход ${result.coverage}, однозначного содержательного совпадения нет: ${result.reason}`);
      if (result.reason.includes('Non-empty or unverifiable profiles require content-level collection')) break;
    } catch (error) {
      context.log('warn', `[Verify] Скан сетки недоступен (${error instanceof Error ? error.message : String(error)})`);
    }
  }

  await saveVisualQaScreenshot(context, 'publish_failed', `grid_unconfirmed_${Date.now()}`);
  throw new PublishVerificationError(
    `❌ Публикация ${fileName} не подтверждена по содержимому на профиле @${targetProfileId ?? 'unknown'}. Закрытый Share или изменившийся счётчик не подтверждают, что опубликован именно выбранный ролик.`,
  );
}

export async function ensureProfileReelsGridInView(context: ScenarioContext): Promise<void> {
  const { driver, signal } = context;

  // 1. Ensure we are on the profile tab
  const profileTab = await driver.$(instagramSelectors.tabs.profile);
  if (await profileTab.isDisplayed().catch(() => false)) {
    await profileTab.click().catch(() => {});
    await delay(1_500, signal);
  }

  // 2. Select the Reels tab on the profile
  const reelsTab = await firstDisplayedSelector(driver, [
    instagramSelectors.profile.reelsTab,
    '-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "Reels" OR label CONTAINS[c] "Reels") AND visible == 1',
    '-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeCell") AND (name CONTAINS[c] "Reels" OR label CONTAINS[c] "Reels") AND visible == 1',
  ]);
  if (reelsTab) {
    await clickDisplayed(driver, reelsTab, 3_000).catch(() => {});
    await delay(1_500, signal);
  }

  // 3. Pull-to-refresh to fetch fresh uploads from Instagram servers
  const { width, height } = await driver.getWindowSize();
  await driver.performActions([{
    type: 'pointer',
    id: 'verify-pull-refresh',
    parameters: { pointerType: 'touch' },
    actions: [
      { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.3) },
      { type: 'pointerDown', button: 0 },
      { type: 'pointerMove', duration: 700, x: Math.round(width * 0.5), y: Math.round(height * 0.75) },
      { type: 'pointerUp', button: 0 },
    ],
  }]);
  await driver.releaseActions();
  await delay(3_000, signal);

  // 4. Check if "Интересные люди" (Recommended People) carousel is pushing the grid below fold
  const pageXml = await withUiWatchdog(context, 'grid check suggestions', async () =>
    driver.getPageSource().catch(() => ''));
  const hasSuggestions = /интересные\s*люди|рекомендации\s*для\s*вас|общий\s*подписчик|общих\s*подписчик|mutual|discover\s*people|suggested\s*for\s*you/iu.test(pageXml);

  if (hasSuggestions) {
    context.log('info', '[Verify] Обнаружен блок «Интересные люди» — выполняю прокрутку страницы вниз (38%), чтобы сетка Reels попала в экран...');
    await driver.performActions([{
      type: 'pointer',
      id: 'scroll-past-suggestions',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.70) },
        { type: 'pointerDown', button: 0 },
        { type: 'pointerMove', duration: 600, x: Math.round(width * 0.5), y: Math.round(height * 0.32) },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await driver.releaseActions();
    await delay(2_000, signal);
  }
}

/**
 * Count video cells on the profile Reels grid (after pull-to-refresh).
 * Returns null when the grid is unreachable — callers treat that as
 * "inconclusive", never as a positive signal.
 */
export async function countProfileGridVideos(context: ScenarioContext): Promise<number | null> {
  const { driver } = context;
  try {
    await ensureProfileReelsGridInView(context);

    // XML-SWEEP (2026-09-08 hang audit): one page-source read + regex instead
    // of per-cell isDisplayed/getAttribute calls (up to 90 hung HTTP calls).
    const gridXml = await withUiWatchdog(context, 'grid count sweep', async () =>
      driver.getPageSource().catch(() => ''));
    let count = 0;
    let firstVideoSig: string | null = null;
    for (const m of gridXml.matchAll(/<XCUIElementTypeCell\b[^>]*>/gu)) {
      const tag = m[0];
      if (!/visible="true"/u.test(tag)) continue;
      const name = tag.match(/name="([^"]*)"/u)?.[1] ?? '';
      const label = tag.match(/label="([^"]*)"/u)?.[1] ?? '';
      const combined = `${name} ${label}`.trim();
      if (isExcludedGridText(combined)) continue;
      if (!firstVideoSig) {
        firstVideoSig = combined.slice(0, 100);
      }
      count += 1;
    }
    context.profileFirstVideoSignatureCurrent = firstVideoSig;

    const headerPostsMatch = gridXml.match(/(\d+)\s*(?:публикац|posts|публикации)/i);
    if (headerPostsMatch && headerPostsMatch[1]) {
      context.profileHeaderPostsCurrent = parseInt(headerPostsMatch[1], 10);
    }

    context.log('info', `[Verify] Сетка Reels: насчитано ${count} видео-ячеек (постов в шапке: ${context.profileHeaderPostsCurrent ?? '—'}) [xml sweep]`);
    return count;
  } catch (error) {
    context.log('warn', `[Verify] Подсчёт сетки недоступен: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

function isExcludedGridText(text: string): boolean {
  return /запись\s*экрана|screen\s*recording|webdriver|runner|xctrunner|screenshot|скриншот|история|публикация|камера|теги|отметки|интересные\s*люди|рекомендации|подписаться|общий\s*подписчик|общих\s*подписчик|подписчик|followers|mutual|discover\s*people|suggested/iu.test(text);
}

function throwIfAbortedLocal(signal: AbortSignal): void {
  if (signal.aborted) throw new Error('Run stopped by user');
}

/**
 * Universal active overlay dismissal.
 * Safely dismisses any blocking popup, sheet, promo banner, or system alert
 * across both publish and warmup flows without causing misclicks.
 */
export async function dismissAnyActiveOverlay(
  context: ScenarioContext,
  maxRounds = 3,
): Promise<number> {
  let dismissed = 0;
  try {
    dismissed += await dismissAllPublishDialogs(context, maxRounds);
  } catch {
    /* best effort */
  }
  return dismissed;
}
