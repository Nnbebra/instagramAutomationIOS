import type { Driver } from './scenarios/context.js';

export interface UnlockOptions {
  passcode?: string;
  fallbackPasscode?: string;
  wdaUrl?: string;
  deviceLabel?: string;
  log?: (level: 'info' | 'warn' | 'error', message: string) => void;
  allowCreateSession?: boolean;
  skipHomePress?: boolean;
  udid?: string;
}

/** Calibrated screen key centers for iPhone 7 Plus (414 x 736 pt, scale @3x) */
export const KEYPAD_COORDS: Record<string, { x: number; y: number }> = {
  '1': { x: 92, y: 270 },
  '2': { x: 207, y: 270 },
  '3': { x: 322, y: 270 },
  '4': { x: 92, y: 367 },
  '5': { x: 207, y: 367 },
  '6': { x: 322, y: 367 },
  '7': { x: 92, y: 465 },
  '8': { x: 207, y: 465 },
  '9': { x: 322, y: 465 },
  '0': { x: 207, y: 562 },
};

async function wakeAsleepDisplayIfNoVisibleUi(
  driver: Driver,
  log?: (level: 'info' | 'warn' | 'error', message: string) => void,
): Promise<void> {
  if (typeof (driver as unknown as { getPageSource?: unknown }).getPageSource !== 'function'
    || typeof (driver as unknown as { executeScript?: unknown }).executeScript !== 'function') {
    return;
  }
  const xml = await driver.getPageSource().catch(() => '');
  if (xml && !xml.includes('visible="true"')) {
    log?.('info', '[Unlock] Экран устройства погашен (visible="false") — пробуждаем дисплей кнопкой Home...');
    await driver.executeScript('mobile: pressButton', [{ name: 'home' }]).catch(() => {});
    await new Promise(r => setTimeout(r, 900));
  }
}

export async function isDeviceLocked(driver: Driver): Promise<boolean> {
  try {
    const isLockedFn = (driver as unknown as { isLocked?: () => Promise<boolean> }).isLocked;
    if (typeof isLockedFn === 'function') {
      const locked = await isLockedFn.call(driver).catch(() => false);
      if (locked) return true;
    }
    // Check if CoverSheet / lock screen indicators exist on screen
    const cta = await driver.$('~call-to-action-label');
    if (await cta.isExisting().catch(() => false)) return true;

    const lockIcon = await driver.$('-ios predicate string:name == "Заблокировано" OR label == "Заблокировано"');
    if (await lockIcon.isExisting().catch(() => false)) return true;

    const notifCenter = await driver.$('-ios predicate string:name CONTAINS[c] "Центр уведомлений" OR label CONTAINS[c] "Центр уведомлений"');
    if (await notifCenter.isExisting().catch(() => false)) return true;

  } catch {
    return false;
  }
  return false;
}

const SAFE_SYSTEM_ALERT_BUTTON_LABELS = [
  'Закрыть',
  'Close',
  'Не сейчас',
  'Not Now',
  'Not now',
  'Позже',
  'Later',
  'Отмена',
  'Cancel',
  'Пропустить',
  'Skip',
  'Понятно',
  'Got it',
  'Dismiss',
  'Хорошо',
  'OK',
  'ОК',
];

const FORBIDDEN_SYSTEM_ALERT_BUTTON_RE = /low\s*power|энергосбереж|вкл\.?\s*режим|enable\s*low\s*power|turn\s*on\s*low\s*power/iu;
const LOW_BATTERY_ALERT_RE = /low\s*battery|низкий\s*уровень\s*заряда|осталось\s*(?:10|20)%|10%\s*battery|20%\s*battery|low\s*power\s*mode|энергосбереж/iu;

export interface SafeAlertDismissOptions {
  log?: (level: 'info' | 'warn' | 'error', message: string) => void;
  preferredLabels?: string[];
  allowAcceptFallback?: boolean;
  beforeDismiss?: (alertText: string) => void | Promise<void>;
  /** Optional already-fetched XML snapshot to avoid a slow WDA tree scan when no alert exists. */
  pageXml?: string;
}

export interface SafeAlertDismissResult {
  dismissed: boolean;
  alertText: string;
  buttonLabel: string | null;
}

/**
 * Safely dismiss an active iOS system alert (such as the <20% Low Battery warning)
 * by explicitly choosing dismissive controls (Close / Закрыть / Not Now) and strictly
 * never tapping Low Power Mode (Режим энергосбережения).
 */
export async function dismissSystemAlertSafely(
  driver: Driver,
  options: SafeAlertDismissOptions = {},
): Promise<SafeAlertDismissResult> {
  const { log, preferredLabels, allowAcceptFallback = false, beforeDismiss, pageXml } = options;
  let isAlertPresent = false;
  const hasIsAlertOpen = typeof (driver as unknown as { isAlertOpen?: () => Promise<boolean> }).isAlertOpen === 'function';
  if (hasIsAlertOpen) {
    isAlertPresent = await (driver as unknown as { isAlertOpen: () => Promise<boolean> }).isAlertOpen().catch(() => false);
  }
  const xmlConfirmsNoAlert = typeof pageXml === 'string' && pageXml.length > 50 && !pageXml.includes('<XCUIElementTypeAlert');
  if (!isAlertPresent && !(hasIsAlertOpen && xmlConfirmsNoAlert)) {
    if (!xmlConfirmsNoAlert) {
      try {
        const alertElem = await driver.$('-ios predicate string:type == "XCUIElementTypeAlert" AND visible == 1');
        if (alertElem) {
          isAlertPresent = await alertElem.isExisting().catch(() => false);
        }
      } catch {
        // ignore selector probe errors
      }
    }
  }
  if (!isAlertPresent) {
    return { dismissed: false, alertText: '', buttonLabel: null };
  }

  const getAlertTextFn = (driver as unknown as { getAlertText?: () => Promise<string> }).getAlertText;
  const alertText = typeof getAlertTextFn === 'function'
    ? (await getAlertTextFn.call(driver).catch(() => '')) ?? ''
    : '';

  if (beforeDismiss) {
    await beforeDismiss(alertText);
  }

  const isBatteryAlert = LOW_BATTERY_ALERT_RE.test(alertText);
  const candidateLabels = isBatteryAlert
    ? ['Закрыть', 'Close', 'OK', 'ОК', 'Отмена', 'Cancel', 'Dismiss']
    : (preferredLabels?.length
        ? preferredLabels.filter(label => !FORBIDDEN_SYSTEM_ALERT_BUTTON_RE.test(label))
        : SAFE_SYSTEM_ALERT_BUTTON_LABELS);

  const buttonsFn = (driver as unknown as { $$?: (selector: string) => Promise<any[]> }).$$;
  if (typeof buttonsFn === 'function') {
    try {
      const alertButtons = await buttonsFn.call(driver, '-ios class chain:**/XCUIElementTypeAlert/**/XCUIElementTypeButton');
      const inspected: Array<{ btn: any; label: string }> = [];
      for (const btn of alertButtons ?? []) {
        const visible = typeof btn?.isDisplayed === 'function' ? await btn.isDisplayed().catch(() => true) : true;
        if (!visible) continue;
        const label = String((await btn?.getAttribute?.('label').catch(() => '')) || (await btn?.getAttribute?.('name').catch(() => '')) || '').trim();
        if (!label || FORBIDDEN_SYSTEM_ALERT_BUTTON_RE.test(label)) continue;
        inspected.push({ btn, label });
      }
      for (const target of candidateLabels) {
        const match = inspected.find(item => item.label.toLowerCase() === target.toLowerCase());
        if (match) {
          log?.('warn', `[Alert Guard] Системный алерт "${alertText.slice(0, 80)}" -> нажимаю безопасную кнопку "${match.label}"`);
          await match.btn.click();
          await new Promise(r => setTimeout(r, 700));
          return { dismissed: true, alertText, buttonLabel: match.label };
        }
      }
    } catch {
      // fall through to predicate lookup
    }
  }

  const labelClauses = candidateLabels
    .map(label => label.replace(/"/gu, '\\"'))
    .map(label => `name == "${label}" OR label == "${label}"`)
    .join(' OR ');
  if (labelClauses) {
    const safePredicate = `-ios predicate string:type == "XCUIElementTypeButton" AND (${labelClauses}) AND NOT (name CONTAINS[c] "энергосбереж" OR label CONTAINS[c] "энергосбереж" OR name CONTAINS[c] "Low Power" OR label CONTAINS[c] "Low Power") AND visible == 1`;
    let safeBtn: Awaited<ReturnType<Driver['$']>> | null = null;
    try {
      safeBtn = await driver.$(safePredicate);
    } catch {
      safeBtn = null;
    }
    if (safeBtn && (await safeBtn.isDisplayed().catch(() => false))) {
      const btnLabel = String((await safeBtn.getAttribute?.('label').catch(() => '')) || (await safeBtn.getAttribute?.('name').catch(() => '')) || candidateLabels[0] || 'Close').trim();
      if (!FORBIDDEN_SYSTEM_ALERT_BUTTON_RE.test(btnLabel)) {
        log?.('warn', `[Alert Guard] Системный алерт "${alertText.slice(0, 80)}" -> нажимаю "${btnLabel}"`);
        await safeBtn.click();
        await new Promise(r => setTimeout(r, 700));
        return { dismissed: true, alertText, buttonLabel: btnLabel };
      }
    }
  }

  const dismissAlertFn = (driver as unknown as { dismissAlert?: () => Promise<void> }).dismissAlert;
  if (typeof dismissAlertFn === 'function') {
    log?.('warn', `[Alert Guard] Системный алерт "${alertText.slice(0, 80)}" -> безопасный dismissAlert()`);
    await dismissAlertFn.call(driver).catch(() => {});
    await new Promise(r => setTimeout(r, 700));
    return { dismissed: true, alertText, buttonLabel: 'dismissAlert' };
  }

  if (allowAcceptFallback && !isBatteryAlert) {
    const acceptAlertFn = (driver as unknown as { acceptAlert?: () => Promise<void> }).acceptAlert;
    if (typeof acceptAlertFn === 'function') {
      log?.('info', `[Alert Guard] Системный алерт "${alertText.slice(0, 80)}" -> acceptAlert()`);
      await acceptAlertFn.call(driver).catch(() => {});
      await new Promise(r => setTimeout(r, 700));
      return { dismissed: true, alertText, buttonLabel: 'acceptAlert' };
    }
  }

  return { dismissed: false, alertText, buttonLabel: null };
}

export async function dismissSystemAlerts(driver: Driver): Promise<void> {
  try {
    await dismissSystemAlertSafely(driver);
    const laterBtn = await driver.$('-ios predicate string:label CONTAINS[c] "Позже" OR name CONTAINS[c] "Позже" OR label CONTAINS[c] "Later"');
    if (await laterBtn.isExisting().catch(() => false)) {
      await laterBtn.click().catch(() => {});
      await new Promise(r => setTimeout(r, 1000));
    }
    const remindLaterBtn = await driver.$('-ios predicate string:label CONTAINS[c] "Напомнить позже" OR name CONTAINS[c] "Напомнить позже"');
    if (await remindLaterBtn.isExisting().catch(() => false)) {
      await remindLaterBtn.click().catch(() => {});
      await new Promise(r => setTimeout(r, 1000));
    }
  } catch {}
}

/**
 * Direct WDA HTTP REST unlock without requiring an active Appium session.
 * Supports waking a passcode-free device, or entering a passcode only when explicitly configured,
 * entering passcode digits with native elements or calibrated coordinates,
 * and checking /wda/locked.
 */
export async function directWdaUnlock(
  wdaUrl = 'http://127.0.0.1:8100',
  options: UnlockOptions = {},
): Promise<boolean> {
  const primaryPasscode = options.passcode?.trim() || undefined;
  const fallbackPasscode = options.fallbackPasscode?.trim() || undefined;
  const deviceLabel = options.deviceLabel?.trim() || 'устройство';
  const log = options.log || (() => {});

  const baseUrl = wdaUrl.replace(/\/+$/, '');

  const req = async (path: string, method = 'GET', body: unknown = null) => {
    try {
      const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : null,
        signal: AbortSignal.timeout(12_000),
      });
      return await res.json().catch(() => ({}));
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  };

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  try {
    // 1. Check if already unlocked
    const initialLock = await req('/wda/locked');
    if (initialLock.value === false) {
      log('info', `[directWdaUnlock] ${deviceLabel} уже разблокировано (locked = false).`);
      return true;
    }

    log('info', `[directWdaUnlock] ${deviceLabel} заблокировано. Получаю WDA сессию...`);
    const status = await req('/status');
    let sid = status.sessionId || status.value?.sessionId;
    if (!sid && options.allowCreateSession !== false) {
      const sessRes = await req('/session', 'POST', {
        capabilities: {
          alwaysMatch: {
            platformName: 'iOS',
            'appium:automationName': 'XCUITest',
            ...(options.udid ? { udid: options.udid } : {}),
          },
        },
      });
      sid = sessRes.sessionId || sessRes.value?.sessionId;
    }
    if (!sid) {
      log('error', '[directWdaUnlock] Не удалось получить или создать сессию WDA.');
      return false;
    }

    if (!primaryPasscode) {
      log('info', '[directWdaUnlock] Код-пароль не задан; выполняю безопасную разблокировку WDA без ввода цифр.');
      await req('/wda/unlock', 'POST', {});
      await sleep(700);
      const afterWdaUnlock = await req('/wda/locked');
      if (afterWdaUnlock.value === false) {
        return true;
      }
      if (!options.skipHomePress) {
        await req(`/session/${sid}/wda/pressButton`, 'POST', { name: 'home' });
        await sleep(550);
        // Home-button devices (iPhone 7 Plus / iOS 15) wake on 1st press and unlock on 2nd press.
        await req(`/session/${sid}/wda/pressButton`, 'POST', { name: 'home' });
        await sleep(750);
        await req(`/session/${sid}/actions`, 'POST', {
          actions: [{
            type: 'pointer', id: 'wake-swipe', parameters: { pointerType: 'touch' },
            actions: [
              { type: 'pointerMove', duration: 0, x: 207, y: 650 },
              { type: 'pointerDown', button: 0 },
              { type: 'pause', duration: 100 },
              { type: 'pointerMove', duration: 250, x: 207, y: 180 },
              { type: 'pointerUp', button: 0 },
            ],
          }],
        });
        await req(`/session/${sid}/actions`, 'DELETE').catch(() => {});
        await sleep(700);
      }
      const lockAfterWake = await req('/wda/locked');
      return lockAfterWake.value === false;
    }

    const tapCoords = async (x: number, y: number, duration = 80) => {
      await req(`/session/${sid}/actions`, 'POST', {
        actions: [{
          type: 'pointer',
          id: `tap-${Math.round(x)}-${Math.round(y)}`,
          parameters: { pointerType: 'touch' },
          actions: [
            { type: 'pointerMove', duration: 0, x: Math.round(x), y: Math.round(y) },
            { type: 'pointerDown', button: 0 },
            { type: 'pause', duration },
            { type: 'pointerUp', button: 0 },
          ],
        }],
      });
      await req(`/session/${sid}/actions`, 'DELETE').catch(() => {});
    };

    const triggerKeypad = async () => {
      // 1. Wake screen with Home button
      log('info', '[directWdaUnlock] Пробуждение экрана кнопкой Home...');
      await req(`/session/${sid}/wda/pressButton`, 'POST', { name: 'home' });
      await sleep(1000);

      // Helper to find and click a notification button
      const tryClickNotif = async (): Promise<boolean> => {
        const buttons = await req(`/session/${sid}/elements`, 'POST', {
          using: 'class name',
          value: 'XCUIElementTypeButton',
        });
        for (const b of (buttons.value || [])) {
          const id = b['element-6066-11e4-a52e-4f735466cecf'] || b.ELEMENT;
          const txt = (await req(`/session/${sid}/element/${id}/text`)).value || '';
          const upper = txt.toUpperCase();

          // Reject non-notification buttons immediately
          if (
            txt.includes('Нажмите') || txt.includes('Домой') || txt.includes('открыть') ||
            txt.includes('Очистить') || txt.includes('Параметры') || txt.includes('Центр') ||
            txt.includes('Заблокировано') || txt.includes('Камера') || txt.includes('Фонарик')
          ) {
            continue;
          }

          if (
            upper.includes('TIKTOK') || upper.includes('INSTAGRAM') ||
            upper.includes('TELEGRAM') || upper.includes('WALLAPOP') ||
            upper.includes('DISCORD') || upper.includes('DUOLINGO') ||
            upper.includes('WHATSAPP') || upper.includes('VK') ||
            txt.includes('назад') || txt.includes('вчера') ||
            (txt.includes(',') && txt.length > 15)
          ) {
            log('info', `[directWdaUnlock] Клик по уведомлению: ${txt.slice(0, 30)}...`);
            await req(`/session/${sid}/element/${id}/click`, 'POST', {});
            return true;
          }
        }
        return false;
      };

      // 2. Check if notification is already on screen
      let clickedNotif = await tryClickNotif();

      // If not, swipe up to reveal Notification Center list
      if (!clickedNotif) {
        log('info', '[directWdaUnlock] Уведомления не видны сразу, свайп вверх для открытия Центра уведомлений...');
        await req(`/session/${sid}/actions`, 'POST', {
          actions: [{
            type: 'pointer',
            id: 'swipe-unlock',
            parameters: { pointerType: 'touch' },
            actions: [
              { type: 'pointerMove', duration: 0, x: 207, y: 650 },
              { type: 'pointerDown', button: 0 },
              { type: 'pause', duration: 100 },
              { type: 'pointerMove', duration: 250, x: 207, y: 200 },
              { type: 'pointerUp', button: 0 },
            ],
          }],
        });
        await req(`/session/${sid}/actions`, 'DELETE').catch(() => {});
        await sleep(1200);

        clickedNotif = await tryClickNotif();
      }
      await sleep(1200);

      // 3. Find and click "Код-пароль" button if present
      const btnsAfter = await req(`/session/${sid}/elements`, 'POST', {
        using: 'class name',
        value: 'XCUIElementTypeButton',
      });
      for (const b of (btnsAfter.value || [])) {
        const id = b['element-6066-11e4-a52e-4f735466cecf'] || b.ELEMENT;
        const txt = (await req(`/session/${sid}/element/${id}/text`)).value || '';
        if (txt.includes('Код') || txt.toLowerCase().includes('passcode')) {
          log('info', `[directWdaUnlock] Нажатие кнопки «Код-пароль»...`);
          await req(`/session/${sid}/element/${id}/click`, 'POST', {});
          await sleep(1000);
          break;
        }
      }
    };

    const enterPasscode = async (code: string): Promise<boolean> => {
      log('info', `[directWdaUnlock] Ввод пин-кода [${code}]...`);
      // Find XCUIElementTypeKey keypad elements
      const keys = await req(`/session/${sid}/elements`, 'POST', {
        using: 'class name',
        value: 'XCUIElementTypeKey',
      });
      const keyMap: Record<string, string> = {};
      for (const k of (keys.value || [])) {
        const id = k['element-6066-11e4-a52e-4f735466cecf'] || k.ELEMENT;
        const name = (await req(`/session/${sid}/element/${id}/text`)).value;
        if (name) {
          keyMap[name] = id;
        }
      }

      for (const digit of code.split('')) {
        const elId = keyMap[digit];
        if (elId) {
          await req(`/session/${sid}/element/${elId}/click`, 'POST', {});
        } else if (KEYPAD_COORDS[digit]) {
          const pt = KEYPAD_COORDS[digit];
          await tapCoords(pt.x, pt.y);
        }
        await sleep(350);
      }

      // Allow iOS animation to complete (do NOT press home button during transition!)
      await sleep(2000);

      const check = await req('/wda/locked');
      return check.value === false;
    };

    // Attempt 1: with primaryPasscode
    await triggerKeypad();
    let unlocked = await enterPasscode(primaryPasscode);

    if (unlocked) {
      log('info', `[directWdaUnlock] 🎉 Телефон успешно разблокирован пин-кодом [${primaryPasscode}]!`);
      if (!options.skipHomePress) {
        await sleep(800);
        await req(`/session/${sid}/wda/pressButton`, 'POST', { name: 'home' }).catch(() => {});
      }
      return true;
    }

    // Attempt 2: with fallbackPasscode if specified
    if (fallbackPasscode && fallbackPasscode !== primaryPasscode) {
      log('warn', `[directWdaUnlock] Пин-код [${primaryPasscode}] не снял блокировку, пробуем альтернативный [${fallbackPasscode}]...`);
      // Check if keypad is already active on screen
      const existingKeys = await req(`/session/${sid}/elements`, 'POST', {
        using: 'class name',
        value: 'XCUIElementTypeKey',
      });
      if ((existingKeys.value?.length || 0) < 10) {
        log('info', '[directWdaUnlock] Клавиатура скрыта, повторный вызов пин-пада...');
        await triggerKeypad();
      } else {
        log('info', '[directWdaUnlock] Клавиатура остаётся на экране, вводим альтернативный пин-код сразу...');
      }
      unlocked = await enterPasscode(fallbackPasscode);
      if (unlocked) {
        log('info', `[directWdaUnlock] 🎉 Телефон успешно разблокирован альтернативным кодом [${fallbackPasscode}]!`);
        if (!options.skipHomePress) {
          await sleep(800);
          await req(`/session/${sid}/wda/pressButton`, 'POST', { name: 'home' }).catch(() => {});
        }
        return true;
      }
    }

    log('error', `[directWdaUnlock] Не удалось разблокировать телефон.`);
    return false;
  } catch (error) {
    log('error', `[directWdaUnlock] Ошибка разблокировки: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

export async function ensureDeviceUnlocked(
  driver: Driver,
  options: UnlockOptions = {},
): Promise<boolean> {
  const passcode = options.passcode?.trim() || undefined;
  const log = options.log || (() => {});
  const capabilities = (driver.capabilities ?? {}) as Record<string, unknown>;
  const capabilityWdaUrl = capabilities['appium:webDriverAgentUrl'] ?? capabilities.webDriverAgentUrl;
  const wdaUrl = options.wdaUrl?.trim()
    || (typeof capabilityWdaUrl === 'string' ? capabilityWdaUrl.trim() : '')
    || 'http://127.0.0.1:8100';

  try {
    await dismissSystemAlerts(driver);

    const locked = await isDeviceLocked(driver);
    if (!locked) {
      await wakeAsleepDisplayIfNoVisibleUi(driver, log);
      return true;
    }

    log(passcode ? 'warn' : 'info', passcode
      ? 'Device is locked / screen asleep. Trying explicitly configured passcode unlock.'
      : 'Device is locked / screen asleep. Trying wake and swipe without entering a passcode.');

    // Try fast direct WDA unlock first (reuse existing session only, never destroy active Appium session or press Home)
    const directOk = await directWdaUnlock(wdaUrl, {
      passcode,
      fallbackPasscode: options.fallbackPasscode,
      deviceLabel: options.deviceLabel,
      log,
      allowCreateSession: false,
      skipHomePress: true,
    });
    if (directOk) {
      await wakeAsleepDisplayIfNoVisibleUi(driver, log);
      await dismissSystemAlerts(driver);
      return true;
    }

    const { width, height } = await driver.getWindowSize().catch(() => ({ width: 414, height: 736 }));

    // Fallback: Unlock via mobile: unlock or double Home press (1st wakes, 2nd unlocks Home-button iPhones)
    if (!passcode) {
      await driver.executeScript('mobile: unlock', []).catch(() => {});
      await new Promise(r => setTimeout(r, 700));
      if (await isDeviceLocked(driver)) {
        try {
          await driver.executeScript('mobile: pressButton', [{ name: 'home' }]);
          await new Promise(r => setTimeout(r, 600));
          await driver.executeScript('mobile: pressButton', [{ name: 'home' }]);
          await new Promise(r => setTimeout(r, 900));
        } catch {
          try {
            await driver.performActions([{
              type: 'pointer',
              id: 'wake-swipe',
              parameters: { pointerType: 'touch' },
              actions: [
                { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.9) },
                { type: 'pointerDown', button: 0 },
                { type: 'pause', duration: 100 },
                { type: 'pointerMove', duration: 250, x: Math.round(width * 0.5), y: Math.round(height * 0.4) },
                { type: 'pointerUp', button: 0 },
              ],
            }]);
            await driver.releaseActions();
            await new Promise(r => setTimeout(r, 1000));
          } catch { /* best effort */ }
        }
      }
      await dismissSystemAlerts(driver);
      return !(await isDeviceLocked(driver));
    }

    // Passcode configured: wake the device by pressing Home button before tapping keypad
    try {
      await driver.executeScript('mobile: pressButton', [{ name: 'home' }]);
      await new Promise(r => setTimeout(r, 1000));
    } catch {
      try {
        await driver.performActions([{
          type: 'pointer',
          id: 'wake-swipe',
          parameters: { pointerType: 'touch' },
          actions: [
            { type: 'pointerMove', duration: 0, x: Math.round(width * 0.5), y: Math.round(height * 0.9) },
            { type: 'pointerDown', button: 0 },
            { type: 'pause', duration: 100 },
            { type: 'pointerMove', duration: 250, x: Math.round(width * 0.5), y: Math.round(height * 0.4) },
            { type: 'pointerUp', button: 0 },
          ],
        }]);
        await driver.releaseActions();
        await new Promise(r => setTimeout(r, 1000));
      } catch { /* best effort */ }
    }

    // Trigger passcode keypad via notification tap
    log('info', 'Activating passcode keypad (tap notification cell)...');
    await driver.performActions([{
      type: 'pointer',
      id: 'tap-notif',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.48), y: Math.round(height * 0.49) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }]).catch(() => {});
    await driver.releaseActions().catch(() => {});
    await new Promise(r => setTimeout(r, 1200));

    // Tap "Код-пароль" button
    await driver.performActions([{
      type: 'pointer',
      id: 'tap-passcode-btn',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(width * 0.50), y: Math.round(height * 0.60) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }]).catch(() => {});
    await driver.releaseActions().catch(() => {});
    await new Promise(r => setTimeout(r, 1200));

    // Enter passcode digits
    const digits = passcode.split('');
    for (const digit of digits) {
      const keySelector = `-ios predicate string:(type == "XCUIElementTypeKey" OR type == "XCUIElementTypeButton") AND (name == "${digit}" OR label == "${digit}")`;
      let tapped = false;
      try {
        const key = await driver.$(keySelector);
        if (await key.isExisting() && await key.isDisplayed()) {
          await key.click();
          tapped = true;
        }
      } catch { /* fallback to coords */ }

      if (!tapped && KEYPAD_COORDS[digit]) {
        const pt = KEYPAD_COORDS[digit];
        await driver.performActions([{
          type: 'pointer',
          id: `tap-key-${digit}`,
          parameters: { pointerType: 'touch' },
          actions: [
            { type: 'pointerMove', duration: 0, x: pt.x, y: pt.y },
            { type: 'pointerDown', button: 0 },
            { type: 'pause', duration: 80 },
            { type: 'pointerUp', button: 0 },
          ],
        }]).catch(() => {});
        await driver.releaseActions().catch(() => {});
      }
      await new Promise(r => setTimeout(r, 350));
    }

    // Wait for transition without pressing Home
    await new Promise(r => setTimeout(r, 2000));
    await dismissSystemAlerts(driver);

    return !(await isDeviceLocked(driver));
  } catch (error) {
    log('error', `Failed to check/unlock device: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

export async function keepDeviceAwake(driver: Driver): Promise<void> {
  try {
    if (await isDeviceLocked(driver)) {
      await ensureDeviceUnlocked(driver);
    }
  } catch { /* ignore */ }
}
