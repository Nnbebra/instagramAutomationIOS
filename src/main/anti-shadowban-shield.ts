import type { ScenarioContext } from './scenarios/context.js';
import { clickDisplayed, delay, firstDisplayedSelector, getCachedPageSource, throwIfAborted } from './scenarios/context.js';
import { parseXmlNodes } from './dom/fast-xml-index.js';
import { instagramSelectors } from './scenarios/instagram-selectors.js';
import { clearDevicePasteboard, terminateAppBundle, activateAppBundle } from './target-app-activator.js';
import { INSTAGRAM_BUNDLE_ID, rotateVpnForProfile } from './cyberghost-vpn.js';
import { resolveExternalIp } from './network-diagnostics.js';
import { withUiWatchdog } from './ui-watchdog.js';
import { dismissSystemAlertSafely } from './device-unlock.js';
import { normalizeProfileHandle } from './scenarios/account-switcher.js';
import type { AccountReachMetrics, SessionState } from '../shared/types.js';

export interface RestrictionCheckResult {
  isRestricted: boolean;
  actionBlocked: boolean;
  checkpoint: boolean;
  sessionExpired: boolean;
  reason?: string;
  matchedIndicator?: string;
}

export interface InterstitialDismissResult {
  dismissed: boolean;
  dismissedModals: string[];
  checkpointDetected: boolean;
  actionBlocked: boolean;
}

export interface SafeLandingResult {
  success: boolean;
  feedVerified: boolean;
  dwellTimeMs: number;
  scrollsPerformed: number;
  restrictionDetected: boolean;
  restrictionDetails?: RestrictionCheckResult;
}

export interface CleanHandoffResult {
  success: boolean;
  pasteboardCleared: boolean;
  appTerminated: boolean;
  vpnRotated: boolean;
  preIp: string | null;
  postIp: string | null;
  ipVerified: boolean;
  message: string;
}

export const ACTION_BLOCK_KEYWORDS = [
  'действие заблокировано',
  'action blocked',
  'мы ограничиваем определенные действия',
  'we limit how often',
  'we restrict certain activity',
  'попробуйте еще раз позже',
  'попробуйте позже',
  'try again later',
  'сообщите нам, если считаете, что мы ошиблись',
  'tell us if you think we made a mistake',
  'community guidelines',
];

export const CHECKPOINT_KEYWORDS = [
  'необычная попытка входа',
  'подозрительная попытка входа',
  'suspicious login attempt',
  'подтвердите личность',
  'подтвердите, что это вы',
  'подтвердите, что вы — человек',
  'подтвердите, что вы - человек',
  'подтвердите, что вы человек',
  'чтобы использовать свой аккаунт',
  'займет около 30',
  'confirm your identity',
  'confirm it\'s you',
  'help us confirm you own this account',
  'ваш аккаунт заблокирован',
  'your account has been disabled',
  'security code',
  'введите код безопасности',
  'checkpoint',
];

export const SESSION_EXPIRED_KEYWORDS = [
  'вы вышли из системы',
  'сессия устарела',
  'session expired',
  'please log back in',
  'войти снова',
];

/**
 * Scans on-screen text hierarchies to detect Instagram Action Blocks,
 * Checkpoints, or expired session alerts.
 */
export async function detectInAppRestrictions(
  driver: any,
  log?: (level: 'info' | 'warn' | 'error', msg: string) => void,
): Promise<RestrictionCheckResult> {
  const result: RestrictionCheckResult = {
    isRestricted: false,
    actionBlocked: false,
    checkpoint: false,
    sessionExpired: false,
  };

  if (!driver) return result;

  try {
    // 0. Fast in-memory XML scan if pageSource is available
    const pageXml = await getCachedPageSource(driver, 600).catch(() => '');
    if (pageXml && pageXml.length > 50) {
      const nodes = parseXmlNodes(pageXml);
      for (const node of nodes) {
        if (!node.visible || (node.width <= 0 && node.height <= 0)) continue;
        const text = `${node.name} ${node.label} ${node.value}`.toLowerCase();
        if (text.length < 4) continue;

        for (const kw of ACTION_BLOCK_KEYWORDS) {
          if (text.includes(kw)) {
            result.isRestricted = true;
            result.actionBlocked = true;
            result.reason = `Instagram Action Block detected in XML: "${text.slice(0, 80)}"`;
            result.matchedIndicator = kw;
            log?.('error', `[Anti-Shadowban Shield] ⛔ ${result.reason}`);
            return result;
          }
        }

        for (const kw of CHECKPOINT_KEYWORDS) {
          if (text.includes(kw)) {
            result.isRestricted = true;
            result.checkpoint = true;
            result.reason = `Instagram Checkpoint challenge detected in XML: "${text.slice(0, 80)}"`;
            result.matchedIndicator = kw;
            log?.('error', `[Anti-Shadowban Shield] ⚠️ ${result.reason}`);
            return result;
          }
        }

        for (const kw of SESSION_EXPIRED_KEYWORDS) {
          if (text.includes(kw)) {
            result.isRestricted = true;
            result.sessionExpired = true;
            result.reason = `Instagram session expired in XML: "${text.slice(0, 80)}"`;
            result.matchedIndicator = kw;
            log?.('warn', `[Anti-Shadowban Shield] 🔄 ${result.reason}`);
            return result;
          }
        }
      }
      return result;
    }

    // 1. Check for system or native in-app alert view
    const alert = await driver.$('-ios class chain:**/XCUIElementTypeAlert');
    if (await alert.isExisting().catch(() => false)) {
      const alertText = (
        ((await alert.getAttribute('label').catch(() => '')) ||
         (await alert.getAttribute('name').catch(() => '')) ||
         '')
      ).toLowerCase();

      for (const kw of ACTION_BLOCK_KEYWORDS) {
        if (alertText.includes(kw)) {
          result.isRestricted = true;
          result.actionBlocked = true;
          result.reason = `Instagram Action Block detected in alert: "${alertText.slice(0, 80)}"`;
          result.matchedIndicator = kw;
          log?.('error', `[Anti-Shadowban Shield] ⛔ ${result.reason}`);
          return result;
        }
      }

      for (const kw of CHECKPOINT_KEYWORDS) {
        if (alertText.includes(kw)) {
          result.isRestricted = true;
          result.checkpoint = true;
          result.reason = `Instagram Checkpoint challenge detected in alert: "${alertText.slice(0, 80)}"`;
          result.matchedIndicator = kw;
          log?.('error', `[Anti-Shadowban Shield] ⚠️ ${result.reason}`);
          return result;
        }
      }

      for (const kw of SESSION_EXPIRED_KEYWORDS) {
        if (alertText.includes(kw)) {
          result.isRestricted = true;
          result.sessionExpired = true;
          result.reason = `Instagram session expired in alert: "${alertText.slice(0, 80)}"`;
          result.matchedIndicator = kw;
          log?.('warn', `[Anti-Shadowban Shield] 🔄 ${result.reason}`);
          return result;
        }
      }
    }

    // 2. Scan visible static texts and headers
    // Fast targeted predicate to avoid up to 15 sequential WDA HTTP round-trips
    const targetedSelector = '-ios predicate string:type == "XCUIElementTypeStaticText" AND visible == 1 AND (label CONTAINS[c] "ограничиваем" OR label CONTAINS[c] "try again later" OR label CONTAINS[c] "попробуйте позже" OR label CONTAINS[c] "попробуйте еще раз" OR label CONTAINS[c] "community guidelines" OR label CONTAINS[c] "необычная попытка" OR label CONTAINS[c] "suspicious login" OR label CONTAINS[c] "подтвердите личность" OR label CONTAINS[c] "confirm your identity" OR label CONTAINS[c] "заблокирован" OR label CONTAINS[c] "disabled" OR label CONTAINS[c] "security code" OR label CONTAINS[c] "вы вышли из системы" OR label CONTAINS[c] "сессия устарела" OR label CONTAINS[c] "session expired" OR label CONTAINS[c] "войти снова")';
    let targetedElem: any = null;
    try {
      targetedElem = await driver.$(targetedSelector);
    } catch {}
    if (targetedElem && (await targetedElem.isExisting().catch(() => false))) {
      const val = (
        ((await targetedElem.getAttribute('label').catch(() => '')) ||
         (await targetedElem.getAttribute('name').catch(() => '')) ||
         '')
      ).toLowerCase();

      for (const kw of ACTION_BLOCK_KEYWORDS) {
        if (val.includes(kw)) {
          result.isRestricted = true;
          result.actionBlocked = true;
          result.reason = `Action Block text on screen: "${val.slice(0, 80)}"`;
          result.matchedIndicator = kw;
          log?.('error', `[Anti-Shadowban Shield] ⛔ ${result.reason}`);
          return result;
        }
      }

      for (const kw of CHECKPOINT_KEYWORDS) {
        if (val.includes(kw)) {
          result.isRestricted = true;
          result.checkpoint = true;
          result.reason = `Checkpoint text on screen: "${val.slice(0, 80)}"`;
          result.matchedIndicator = kw;
          log?.('error', `[Anti-Shadowban Shield] ⚠️ ${result.reason}`);
          return result;
        }
      }

      for (const kw of SESSION_EXPIRED_KEYWORDS) {
        if (val.includes(kw)) {
          result.isRestricted = true;
          result.sessionExpired = true;
          result.reason = `Session expired text on screen: "${val.slice(0, 80)}"`;
          result.matchedIndicator = kw;
          log?.('warn', `[Anti-Shadowban Shield] 🔄 ${result.reason}`);
          return result;
        }
      }
    }

    const texts = await driver.$$(
      '-ios predicate string:type == "XCUIElementTypeStaticText" AND visible == 1',
    ).catch(() => []);

    for (const elem of texts.slice(0, 15)) {
      const val = (
        ((await elem.getAttribute('label').catch(() => '')) ||
         (await elem.getAttribute('name').catch(() => '')) ||
         '')
      ).toLowerCase();

      if (!val || val.length < 5) continue;

      for (const kw of ACTION_BLOCK_KEYWORDS) {
        if (val.includes(kw)) {
          result.isRestricted = true;
          result.actionBlocked = true;
          result.reason = `Action Block text on screen: "${val.slice(0, 80)}"`;
          result.matchedIndicator = kw;
          log?.('error', `[Anti-Shadowban Shield] ⛔ ${result.reason}`);
          return result;
        }
      }

      for (const kw of CHECKPOINT_KEYWORDS) {
        if (val.includes(kw)) {
          result.isRestricted = true;
          result.checkpoint = true;
          result.reason = `Checkpoint text on screen: "${val.slice(0, 80)}"`;
          result.matchedIndicator = kw;
          log?.('error', `[Anti-Shadowban Shield] ⚠️ ${result.reason}`);
          return result;
        }
      }

      for (const kw of SESSION_EXPIRED_KEYWORDS) {
        if (val.includes(kw)) {
          result.isRestricted = true;
          result.sessionExpired = true;
          result.reason = `Session expired text on screen: "${val.slice(0, 80)}"`;
          result.matchedIndicator = kw;
          log?.('warn', `[Anti-Shadowban Shield] 🔄 ${result.reason}`);
          return result;
        }
      }
    }
  } catch (err) {
    // Fail-safe: inspection should never crash caller
  }

  return result;
}

/**
 * Automatically dismisses interstitial sheets and modals that frequently pop up
 * during or immediately after switching accounts in Instagram.
 *
 * Examples:
 * - "Сохранить данные для входа?" (Save login info?) -> taps "Не сейчас" or "Сохранить"
 * - "Напоминание о безопасности" (Security reminder) -> taps "Напомнить позже" / "Закрыть"
 * - "Включите уведомления" (Turn on notifications) -> taps "Не сейчас" / "Not Now"
 * - "Meta Verified" promo modal -> taps "Закрыть" / "Не сейчас"
 */
export async function dismissAccountSwitchInterstitials(
  driver: any,
  signal?: AbortSignal,
  log?: (level: 'info' | 'warn' | 'error', msg: string) => void,
): Promise<InterstitialDismissResult> {
  const result: InterstitialDismissResult = {
    dismissed: false,
    dismissedModals: [],
    checkpointDetected: false,
    actionBlocked: false,
  };

  if (!driver) return result;

  // Fast in-memory XML check (< 2ms): inspect ONLY visible alerts/modals/buttons/consent texts
  // so hidden/non-modal nodes (like "Close Friends" or drag handles) never trigger 7 slow WDA queries.
  const pageXml = await getCachedPageSource(driver, 600).catch(() => '');
  if (pageXml && pageXml.length > 50) {
    const hasModalOrAlert = /XCUIElementTypeAlert|XCUIElementTypeSheet|ig-partial-modal-sheet|bottom_sheet_background|PopoverDismissRegion/iu.test(pageXml);
    const hasAdConsent = /обрабатывать ваши данные|показа рекламы|без денежной оплаты|use free of charge|персонализированной рекламой|personalized ads|разрешить все cookie|allow all cookies/iu.test(pageXml);
    let hasVisibleInterstitialButton = false;
    if (!hasModalOrAlert && !hasAdConsent) {
      const nodes = parseXmlNodes(pageXml);
      for (const node of nodes) {
        if (!node.visible) continue;
        if (node.type !== 'XCUIElementTypeButton') continue;
        if (
          node.name === 'feed-controls-menu-drag-handle' ||
          node.name === 'bottom_sheet_background' ||
          node.name.includes('drag-handle')
        ) {
          continue;
        }
        const label = (node.label || node.name || '').trim();
        if (/^(?:Не сейчас|Not Now|Сохранить данные|Save Info|Dismiss|Напомнить позже|Remind Me Later|Позже|Разрешить все|Allow all|Отклонить необязательные|Decline optional)$/iu.test(label)) {
          hasVisibleInterstitialButton = true;
          break;
        }
      }
    }
    if (!hasModalOrAlert && !hasAdConsent && !hasVisibleInterstitialButton) {
      return result;
    }
  }

  for (let pass = 0; pass < 6; pass++) {
    if (signal) throwIfAborted(signal);

    const passXml = pass === 0 && pageXml ? pageXml : await getCachedPageSource(driver, 400).catch(() => '');

    // 0. Native system alert first (e.g. Low Battery / Wi-Fi / Personal Hotspot modal popups)
    try {
      const alertResult = await dismissSystemAlertSafely(driver, { log, pageXml: passXml });
      if (alertResult.dismissed) {
        result.dismissed = true;
        result.dismissedModals.push(`system-alert:${alertResult.alertText}`);
        if (signal) await delay(700, signal);
        continue;
      }
    } catch { /* no system alert */ }

    // 1. Check restrictions first
    const restriction = await detectInAppRestrictions(driver, log);
    if (restriction.actionBlocked) {
      result.actionBlocked = true;
      return result;
    }
    if (restriction.checkpoint) {
      result.checkpointDetected = true;
      return result;
    }

    // 1.5. Meta Regional / GDPR 4-step Ad Consent Wizard ("Укажите, можем ли мы обрабатывать ваши данные в целях показа рекламы")
    let snapshotXml = '';
    try {
      snapshotXml = await getCachedPageSource(driver, 400).catch(() => '');
      const currentXml = snapshotXml;
      const isAdConsentScreen = /обрабатывать ваши данные|показа рекламы|без денежной оплаты|Use free of charge|персонализированной рекламой|personalized ads/iu.test(currentXml);
      if (isAdConsentScreen) {
        // Step 2: Radio option "Использовать без денежной оплаты" ("Use free of charge") + "Продолжить" ("Continue")
        const freeAdOption = await driver.$(
          '-ios predicate string:(name CONTAINS[c] "Использовать без денежной оплаты" OR label CONTAINS[c] "Использовать без денежной оплаты" OR name CONTAINS[c] "Use free of charge" OR label CONTAINS[c] "Use free of charge") AND visible == 1',
        );
        if ((await freeAdOption.isExisting().catch(() => false)) && (await freeAdOption.isDisplayed().catch(() => false))) {
          const optName = ((await freeAdOption.getAttribute('name').catch(() => '')) || '').trim();
          const optValue = ((await freeAdOption.getAttribute('value').catch(() => '')) || '').trim();
          const alreadySelected = /выбрано|selected/iu.test(optName) || optValue === '1';
          if (!alreadySelected) {
            log?.('info', `[Anti-Shadowban Shield] Rекламное окно Meta (Шаг 2): выбор «Использовать без денежной оплаты»...`);
            await freeAdOption.click().catch(() => {});
            await delay(800, signal);
          }
          const continueBtn = await driver.$(
            '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Продолжить" OR label == "Продолжить" OR name == "Continue" OR label == "Continue") AND visible == 1',
          );
          if ((await continueBtn.isExisting().catch(() => false)) && (await continueBtn.isDisplayed().catch(() => false))) {
            log?.('info', `[Anti-Shadowban Shield] Рекламное окно Meta (Шаг 2): нажатие «Продолжить»...`);
            await continueBtn.click().catch(() => {});
            result.dismissed = true;
            result.dismissedModals.push('ad-consent:free-with-ads');
            await delay(1_500, signal);
            continue;
          }
        }

        // Steps 1, 3, 4: "Начать" / "Get Started", "Принимаю" / "Agree", "ОК" / "OK"
        const adWizardBtn = await driver.$(
          '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Начать" OR label == "Начать" OR name == "Get Started" OR label == "Get Started" OR name == "Принимаю" OR label == "Принимаю" OR name == "I Agree" OR label == "I Agree" OR name == "Agree" OR label == "Agree" OR name == "ОК" OR label == "ОК" OR name == "OK" OR label == "OK" OR name CONTAINS[c] "Продолжить с персонализированной рекламой" OR label CONTAINS[c] "Продолжить с персонализированной рекламой" OR name CONTAINS[c] "Continue with personalized ads" OR label CONTAINS[c] "Continue with personalized ads") AND visible == 1',
        );
        if ((await adWizardBtn.isExisting().catch(() => false)) && (await adWizardBtn.isDisplayed().catch(() => false))) {
          const btnLabel = ((await adWizardBtn.getAttribute('label').catch(() => '')) ||
                            (await adWizardBtn.getAttribute('name').catch(() => '')) ||
                            'ad-consent-btn').trim();
          log?.('info', `[Anti-Shadowban Shield] Прохождение рекламного мастера Meta: нажатие «${btnLabel}»...`);
          await adWizardBtn.click().catch(() => {});
          result.dismissed = true;
          result.dismissedModals.push(`ad-consent:${btnLabel}`);
          await delay(1_500, signal);
          continue;
        }
      }
    } catch {
      // Continue to regular dismiss selectors
    }

    // 2. Interstitial dismiss buttons (ordered by priority)
    const dismissSelectors = [
      // Cookie consent modals (EU/US GDPR prompt on cold/VPN launch)
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "Разрешить все cookie" OR label CONTAINS[c] "Разрешить все cookie" OR name CONTAINS[c] "Разрешить все" OR label CONTAINS[c] "Разрешить все" OR name CONTAINS[c] "Allow all" OR label CONTAINS[c] "Allow all" OR name CONTAINS[c] "cookie" OR label CONTAINS[c] "cookie") AND visible == 1',
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "Отклонить необязательные" OR label CONTAINS[c] "Отклонить необязательные" OR name CONTAINS[c] "Decline optional" OR label CONTAINS[c] "Decline optional") AND visible == 1',
      // Save login info sheet
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Не сейчас" OR label == "Не сейчас" OR name == "Not Now" OR label == "Not Now") AND visible == 1',
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Сохранить данные" OR label == "Сохранить данные" OR name == "Save Info" OR label == "Save Info") AND visible == 1',
      // Generic dismiss / close (EXCLUDING account drawer drag handles and bottom sheet backgrounds)
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Dismiss" OR label == "Dismiss" OR name == "Закрыть" OR label == "Закрыть" OR name == "Close" OR label == "Close") AND name != "feed-controls-menu-drag-handle" AND label != "feed-controls-menu-drag-handle" AND name != "bottom_sheet_background" AND visible == 1',
      // Remind later / Cancel
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Напомнить позже" OR label == "Напомнить позже" OR name == "Remind Me Later" OR label == "Remind Me Later" OR name == "Позже" OR label == "Позже") AND visible == 1',
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Отмена" OR label == "Отмена" OR name == "Cancel" OR label == "Cancel") AND visible == 1',
    ];

    // Fast XML pre-filter: avoid 7 sequential WDA element queries (35-45s) when no modal/interstitial exists in DOM,
    // and never click "Close" on own-profile suggestion cards when no modal/sheet/alert is open.
    const hasSnapshot = snapshotXml.length > 50;
    const hasModalContainer = !hasSnapshot || /XCUIElementTypeAlert|XCUIElementTypeSheet|ig-partial-modal-sheet|bottom_sheet_background|PopoverDismissRegion/iu.test(snapshotXml);
    const isCleanOwnProfile = hasSnapshot
      && !hasModalContainer
      && snapshotXml.includes('user-switch-title-button')
      && snapshotXml.includes('profile-action-bar-button');
    if (hasSnapshot && !/cookie|Разрешить все|Allow all|Отклонить необязательные|Decline optional|Не сейчас|Not Now|Сохранить данные|Save Info|Dismiss|Закрыть|Close|Напомнить позже|Remind Me Later|Позже|Отмена|Cancel/iu.test(snapshotXml)) {
      break;
    }

    let dismissedInPass = false;
    for (const selector of dismissSelectors) {
      if (isCleanOwnProfile && selector.includes('name == "Close"')) {
        // Own-profile "Complete your profile" cards expose tiny "Close" buttons — never tap them as interstitials.
        continue;
      }
      try {
        const btn = await driver.$(selector);
        if ((await btn.isExisting().catch(() => false)) && (await btn.isDisplayed().catch(() => false))) {
          const btnName = ((await btn.getAttribute('name').catch(() => '')) || '').trim();
          if (btnName === 'feed-controls-menu-drag-handle' || btnName === 'bottom_sheet_background' || btnName.includes('drag-handle')) {
            continue; // Do not dismiss account switcher drawer handles
          }
          const btnLabel = ((await btn.getAttribute('label').catch(() => '')) ||
                            btnName ||
                            selector).trim();
          log?.('info', `[Anti-Shadowban Shield] Закрытие модального окна переключения аккаунта: «${btnLabel}»`);
          await btn.click().catch(() => {});
          result.dismissed = true;
          result.dismissedModals.push(btnLabel);
          dismissedInPass = true;
          await delay(1_000, signal);
          break;
        }
      } catch {
        // Continue checking
      }
    }

    if (!dismissedInPass) {
      break;
    }
  }

  return result;
}

/**
 * Organic Safe Landing Routine (Anti-Velocity Shock & Human Telemetry Anchor).
 *
 * Crucial Anti-Ban Mechanism: Meta's risk engine flags automated sessions where
 * an account switch is followed within 2 seconds by high-risk actions (publish, follow, search).
 * Real human users land on the Feed, pause for 3–6 seconds, perform 1–2 gentle scrolls,
 * and view posts before proceeding.
 */
export async function performOrganicSafeLanding(
  context: ScenarioContext,
  profileId: string,
): Promise<SafeLandingResult> {
  const { driver, signal } = context;
  const cleanId = normalizeProfileHandle(profileId).toLowerCase();

  const result: SafeLandingResult = {
    success: false,
    feedVerified: false,
    dwellTimeMs: 0,
    scrollsPerformed: 0,
    restrictionDetected: false,
  };

  throwIfAborted(signal);
  const startTime = Date.now();

  try {
    context.log(
      'info',
      `[Anti-Shadowban Shield] Запуск Organic Safe Landing для @${cleanId} (имитация человеческого поведения и укоренение сессии)...`,
    );

    // 1. Clear any lingering interstitial modals
    await dismissAccountSwitchInterstitials(driver, signal, (lvl, msg) => context.log(lvl, msg));

    // 2. Pre-landing restriction check
    const restriction = await detectInAppRestrictions(driver, (lvl, msg) => context.log(lvl, msg));
    if (restriction.isRestricted) {
      result.restrictionDetected = true;
      result.restrictionDetails = restriction;
      if (restriction.actionBlocked && context.sessionStateStore?.setQuarantine) {
        await context.sessionStateStore.setQuarantine(
          cleanId,
          true,
          restriction.reason || 'Action Block detected during safe landing',
          24,
        );
      }
      return result;
    }

    // 3. Switch to Home Feed tab (or Reels if Home is not accessible)
    const isTesting = Boolean(process.env.VITEST || process.env.NODE_ENV === 'test');
    let homeTab: any = null;
    try {
      homeTab = await driver.$(instagramSelectors.tabs.home);
    } catch {}
    if (homeTab && (await homeTab.isExisting().catch(() => false)) && (await homeTab.isDisplayed().catch(() => false))) {
      await homeTab.click().catch(() => {});
    } else {
      await clickDisplayed(driver, instagramSelectors.tabs.reels, 2_500).catch(() => {});
    }
    await delay(isTesting ? 15 : 1_500, signal);

    // 4. Natural human dwell pause: scanning top posts/stories (3.2s – 5.8s)
    const dwellJitter = isTesting ? 20 : (3_200 + Math.floor((context.random ? context.random() : Math.random()) * 2_600));
    context.log('info', `[Anti-Shadowban Shield] @${cleanId}: Органическая пауза просмотра ленты (${(dwellJitter / 1000).toFixed(1)}с)...`);
    await delay(dwellJitter, signal);

    // 5. Gentle humanized micro-scroll (1 or 2 small fluid swipes down)
    const { width, height } = typeof driver.getWindowSize === 'function'
      ? await driver.getWindowSize().catch(() => ({ width: 414, height: 736 }))
      : { width: 414, height: 736 };

    const scrollCount = 1 + (Math.random() > 0.4 ? 1 : 0);
    for (let i = 0; i < scrollCount; i++) {
      if (signal) throwIfAborted(signal);

      const startX = Math.round(width * (0.46 + Math.random() * 0.08));
      const startY = Math.round(height * (0.64 + Math.random() * 0.06));
      const endY = Math.round(height * (0.36 + Math.random() * 0.06));
      const duration = 420 + Math.floor(Math.random() * 180);

      await driver.performActions([
        {
          type: 'pointer',
          id: `safe_landing_scroll_${i}`,
          parameters: { pointerType: 'touch' },
          actions: [
            { type: 'pointerMove', duration: 0, x: startX, y: startY },
            { type: 'pointerDown', button: 0 },
            { type: 'pointerMove', duration, x: startX, y: endY },
            { type: 'pointerUp', button: 0 },
          ],
        },
      ]).catch(() => {});
      await driver.releaseActions().catch(() => {});

      result.scrollsPerformed += 1;

      // Realistic reading dwell after scroll (2.0s – 3.8s)
      const readDwell = isTesting ? 15 : (2_000 + Math.floor(Math.random() * 1_800));
      await delay(readDwell, signal);
    }

    // 6. Vitality verification: ensure feed didn't error out
    let retryButton: any = null;
    try {
      retryButton = await driver.$('-ios predicate string:label CONTAINS[c] "Повторить" OR label CONTAINS[c] "Retry" OR name CONTAINS[c] "retry"');
    } catch {}
    const hasRetry = retryButton && typeof retryButton.isExisting === 'function' ? await retryButton.isExisting().catch(() => false) : false;
    result.feedVerified = !hasRetry;

    // 7. Record Safe Landing in SessionStateStore
    if (context.sessionStateStore?.recordSafeLanding) {
      await context.sessionStateStore.recordSafeLanding(cleanId);
    }

    result.dwellTimeMs = Date.now() - startTime;
    result.success = true;

    context.log(
      'info',
      `[Anti-Shadowban Shield] Organic Safe Landing завершён для @${cleanId} (${(result.dwellTimeMs / 1000).toFixed(1)}с, ${result.scrollsPerformed} скролла) — телеметрия естественного поведения закреплена 🟢`,
    );
  } catch (error) {
    context.log(
      'warn',
      `[Anti-Shadowban Shield] Предупреждение во время Safe Landing для @${cleanId}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  return result;
}

/**
 * Enforces strict, zero-cross-contamination session handoff between accounts:
 * 1. Clear device clipboard (prevents Instagram clipboard telemetry leakage)
 * 2. Terminate Instagram app completely (severs HTTP/2, WebSocket, WebRTC sockets)
 * 3. Inspect pre-rotation external IP
 * 4. Rotate VPN to target account's assigned server
 * 5. Verify post-rotation external IP has changed or is valid US IP
 * 6. Air-lock delay for network stability
 * 7. Cold relaunch Instagram fresh
 */
export async function enforceCleanSessionHandoff(
  context: ScenarioContext,
  fromProfileId: string,
  toProfileId: string,
): Promise<CleanHandoffResult> {
  const { driver, signal } = context;
  const cleanFrom = normalizeProfileHandle(fromProfileId).toLowerCase();
  const cleanTo = normalizeProfileHandle(toProfileId).toLowerCase();

  const result: CleanHandoffResult = {
    success: false,
    pasteboardCleared: false,
    appTerminated: false,
    vpnRotated: false,
    preIp: null,
    postIp: null,
    ipVerified: false,
    message: '',
  };

  throwIfAborted(signal);

  try {
    context.log(
      'info',
      `[Anti-Shadowban Shield] Изоляция сессии при переходе @${cleanFrom || 'предыдущий'} → @${cleanTo}: очистка буфера, уничтожение сокетов, ротация VPN...`,
    );

    // 1. Wipe pasteboard
    await clearDevicePasteboard(driver);
    result.pasteboardCleared = true;

    // 2. Cold terminate Instagram app
    await terminateAppBundle(driver, INSTAGRAM_BUNDLE_ID);
    result.appTerminated = true;
    await delay(1_500, signal);

    // 3. Pre-rotation IP lookup
    try {
      const pre = await resolveExternalIp();
      result.preIp = pre.ip;
    } catch {}

    // 4. Rotate CyberGhost VPN to target profile's pinned US server
    const vpnOk = await rotateVpnForProfile(context, cleanTo);
    result.vpnRotated = vpnOk;

    if (!vpnOk) {
      result.message = `Не удалось подключить VPN для @${cleanTo}`;
      context.log('error', `[Anti-Shadowban Shield] ${result.message}`);
      return result;
    }

    // 5. Post-rotation IP lookup & verification
    try {
      const post = await resolveExternalIp();
      result.postIp = post.ip;
      if (result.postIp && result.preIp && result.postIp !== result.preIp) {
        result.ipVerified = true;
        context.log('info', `[Anti-Shadowban Shield] IP успешно сменён: ${result.preIp} → ${result.postIp} 🟢`);
      } else if (result.postIp) {
        result.ipVerified = true;
        context.log('info', `[Anti-Shadowban Shield] Активный IP подтверждён: ${result.postIp} 🟢`);
      }
    } catch {}

    // 6. Network stabilization air-lock (3.5s)
    context.log('info', '[Anti-Shadowban Shield] Стабилизация сетевого шлюза и DNS (Air-Lock 3.5с)...');
    await delay(3_500, signal);

    // 7. Cold relaunch Instagram fresh
    await activateAppBundle(driver, INSTAGRAM_BUNDLE_ID);
    await delay(2_500, signal);

    result.success = true;
    result.message = `Сессия между @${cleanFrom} и @${cleanTo} полностью изолирована`;
    context.log('info', `[Anti-Shadowban Shield] ${result.message} 🟢`);
  } catch (error) {
    result.message = `Ошибка изоляции сессии: ${error instanceof Error ? error.message : String(error)}`;
    context.log('warn', `[Anti-Shadowban Shield] ${result.message}`);
  }

  return result;
}

/**
 * Checks if an account is in quarantine due to an Action Block or severe restriction.
 */
export function isAccountQuarantined(state: SessionState | null | undefined): {
  inQuarantine: boolean;
  remainingHours?: number;
  reason?: string;
} {
  if (!state || !state.quarantined) {
    return { inQuarantine: false };
  }

  if (state.quarantineExpiresAt) {
    const remainingMs = Date.parse(state.quarantineExpiresAt) - Date.now();
    if (remainingMs <= 0) {
      return { inQuarantine: false };
    }
    return {
      inQuarantine: true,
      remainingHours: Number((remainingMs / (3600 * 1000)).toFixed(1)),
      reason: state.quarantineReason,
    };
  }

  return { inQuarantine: true, reason: state.quarantineReason };
}

/**
 * Analyzes reach and engagement metrics to detect shadowban indicators:
 * e.g. An established account that published multiple videos but suddenly
 * experiences 0-20 views while historical average was 400+.
 */
export function analyzeShadowbanReachRisk(reachMetrics?: AccountReachMetrics): {
  hasShadowbanRisk: boolean;
  riskLevel: 'low' | 'moderate' | 'high';
  reason?: string;
  recommendedAction: string;
} {
  if (!reachMetrics) {
    return {
      hasShadowbanRisk: false,
      riskLevel: 'low',
      recommendedAction: 'Недостаточно данных для анализа охватов',
    };
  }

  const { totalPostsCount, totalViews, avgViews } = reachMetrics;

  // Severe reach suppression: 3+ posts published but average views < 25
  if (totalPostsCount >= 3 && avgViews < 25) {
    return {
      hasShadowbanRisk: true,
      riskLevel: 'high',
      reason: `Критическое подавление охватов: ${totalPostsCount} видео со средними просмотрами ${avgViews} (<25)`,
      recommendedAction: 'Приостановить публикации на 24-48ч, проводить только органический прогрев ленты без ссылок и хештегов',
    };
  }

  // Moderate suppression: 2+ posts, average views < 60
  if (totalPostsCount >= 2 && avgViews < 60) {
    return {
      hasShadowbanRisk: true,
      riskLevel: 'moderate',
      reason: `Низкие охваты: ${totalPostsCount} видео, средние просмотры ${avgViews} (<60)`,
      recommendedAction: 'Увеличить время прогрева в 1.5x, использовать разные звуки и разнообразить темы',
    };
  }

  return {
    hasShadowbanRisk: false,
    riskLevel: 'low',
    recommendedAction: 'Охваты в пределах нормы',
  };
}
