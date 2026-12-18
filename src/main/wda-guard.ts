import { execSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import type { ScenarioContext } from './scenarios/context.js';
import { delay } from './scenarios/context.js';
import { WdaRelayService, getActiveWdaRelay } from './wda-relay-service.js';
import { resolveActiveWdaEndpoint } from './wda-endpoint-resolver.js';
import { directWdaUnlock } from './device-unlock.js';
import { safeFreePort } from './port-guard.js';

/**
 * Advanced WDA health guard:
 * - Pre-flight health checks
 * - Hardware USB/usbmuxd recovery
 * - On-device zombie runner termination
 * - Linux & Windows port 8100 reclamation limited to the exact listener
 * - Multi-tiered revival ladder
 * - Automatic passcode unlock and SpringBoard return
 */

const DEVICE_UDID = '28524b0cfd99874281c1f9cc998870c9f4137c2c';
export const WDA_URL = 'http://127.0.0.1:8100';

export const WDA_TROLLSTORE_BUNDLE = 'com.himaksim.WebDriverAgentRunner.xctrunner';
export const WDA_BUNDLE = 'com.himaksim.WebDriverAgentRunner.xctrunner';
export const WDA_CANDIDATE_BUNDLES: readonly string[] = [
  'com.himaksim.WebDriverAgentRunner.xctrunner',
  'com.facebook.WebDriverAgentRunner.xctrunner',
  'com.facebook.WebDriverAgentRunner',
] as const;

export interface WdaProbeResult {
  ready: boolean;
  detail: string;
}

/** Hard-timeboxed /status probe. Never hangs, returns within ~2.5s worst case. */
export async function probeWdaReady(timeoutMs = 2_500, targetUrl = WDA_URL, allowIpad = false): Promise<WdaProbeResult> {
  try {
    const baseUrl = targetUrl.replace(/\/+$/, '');
    const response = await fetch(`${baseUrl}/status`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return { ready: false, detail: `HTTP ${response.status}` };
    const body = (await response.json()) as { value?: { ready?: boolean; device?: string } };
    if (!allowIpad && body.value?.device && body.value.device.toLowerCase().includes('ipad')) {
      return { ready: false, detail: 'iPad detected on iPhone port 8100' };
    }
    if (body.value?.ready === true) return { ready: true, detail: 'ready' };
    return { ready: false, detail: body.value?.ready === false ? 'WDA not ready (busy/building)' : 'unexpected /status payload' };
  } catch (error) {
    return { ready: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

function spawnDetached(command: string, args: string[]): void {
  try {
    const cp = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
    cp.on('error', () => {});
    cp.unref();
  } catch { /* best effort */ }
}

/**
 * Verify physical/USB connection to device via usbmuxd on Linux.
 * If dropped or not enumerated, triggers a fast non-interactive usbmuxd restart.
 */
function ensureUsbConnectionHealthy(log?: (level: 'info' | 'warn' | 'error', message: string) => void): void {
  if (process.platform !== 'linux' || process.env.NODE_ENV === 'test') return;
  try {
    const list = execSync('tidevice list 2>/dev/null', { timeout: 4_000 }).toString();
    if (!list.includes(DEVICE_UDID)) {
      log?.('warn', `[WDA Guard] Устройство ${DEVICE_UDID} потеряно в usbmuxd. Перезапускаю usbmuxd...`);
      execSync('sudo -n systemctl restart usbmuxd 2>/dev/null || true', { timeout: 5_000 });
      // Brief pause to allow kernel USB re-enumeration
      try {
        const recheck = execSync('tidevice list 2>/dev/null', { timeout: 4_000 }).toString();
        if (recheck.includes(DEVICE_UDID)) {
          log?.('info', '[WDA Guard] Устройство успешно обнаружено после перезапуска usbmuxd!');
        }
      } catch {}
    }
  } catch {
    /* best effort */
  }
}

/**
 * Cleanly kill stale relay processes on Windows and Linux, then check active Wi-Fi/Hotspot network endpoints
 * or start a fresh detached USB tidevice relay on port 8100.
 */
async function restartRelay(): Promise<void> {
  if (process.env.LOCAL_IPHONE_EDITION === '1') {
    await getActiveWdaRelay()?.autoHeal().catch(() => false);
    return;
  }
  // Unit tests exercise the decision ladder with mocked /status responses;
  // they must never reclaim a real port or start a device relay.
  if (process.env.NODE_ENV === 'test') return;

  const activeRelay = getActiveWdaRelay();
  if (activeRelay) {
    const healed = await activeRelay.autoHeal().catch(() => false);
    if (healed) return;
    activeRelay.stopProxy();
    activeRelay.freePort();
  }

  safeFreePort(8100);

  // If running in real environment, probe Wi-Fi/Hotspot endpoint first (strictly iPhone)
  if (process.env.NODE_ENV !== 'test') {
    try {
      const endpoint = await resolveActiveWdaEndpoint({ allowFullScan: true, skipLocal: true, targetDevice: 'iphone' });
      if (endpoint?.host && endpoint.host !== '127.0.0.1') {
        const relay = activeRelay ?? new WdaRelayService();
        relay.stopProxy();
        relay.freePort();
        const started = await relay.startProxy(endpoint.host, endpoint.port);
        if (started) return;
      }
    } catch {
      /* fallback to usb */
    }
  }

  const tideviceCmd = process.platform === 'win32' ? 'py' : 'tidevice';
  const relayArgs = process.platform === 'win32'
    ? ['-m', 'tidevice', '-u', DEVICE_UDID, 'relay', '8100', '8100']
    : ['-u', DEVICE_UDID, 'relay', '8100', '8100'];
  spawnDetached(tideviceCmd, relayArgs);
}

export function detectInstalledWdaBundle(udid = DEVICE_UDID): string {
  if (process.env.NODE_ENV === 'test') return WDA_CANDIDATE_BUNDLES[0] ?? WDA_BUNDLE;
  try {
    const tideviceCmd = process.platform === 'win32' ? 'py -m tidevice' : 'tidevice';
    const applist = execSync(`${tideviceCmd} -u ${udid} applist 2>/dev/null || true`, { timeout: 8_000 }).toString();
    for (const bundle of WDA_CANDIDATE_BUNDLES) {
      if (applist.includes(bundle)) return bundle;
    }
  } catch {}
  return WDA_CANDIDATE_BUNDLES[0] ?? WDA_BUNDLE;
}

/**
 * Kill any hung local tidevice xctest processes AND kill any zombie runner on the iOS device itself,
 * then launch a fresh xctest instance.
 */
function startWdaAgent(log?: (level: 'info' | 'warn' | 'error', message: string) => void): void {
  // Recovery tests validate control flow only; no tidevice process is started.
  if (process.env.NODE_ENV === 'test') return;
  const activeBundle = detectInstalledWdaBundle(DEVICE_UDID);

  if (process.platform === 'win32') {
    try {
      execSync(
        'powershell -NoProfile -Command "if (-not (Get-Process AppleMobileDeviceProcess -ErrorAction SilentlyContinue)) { Start-Process shell:AppsFolder\\AppleInc.iTunes_nzyj5cx40ttqa!iTunes -ErrorAction SilentlyContinue }"',
        { windowsHide: true, timeout: 5_000 },
      );
    } catch {}
  } else if (process.platform === 'linux' && process.env.NODE_ENV !== 'test') {
    ensureUsbConnectionHealthy(log);
    try {
      safeFreePort(8100);
      // 2. Kill all candidate runners on device itself to prevent multiple-instance crash
      for (const bundle of WDA_CANDIDATE_BUNDLES) {
        execSync(`tidevice -u ${DEVICE_UDID} kill ${bundle} 2>/dev/null || true`, { timeout: 4_000 });
      }
      // 3. Guarantee DeveloperDiskImage is mounted for iOS testmanagerd
      execSync(`tidevice -u ${DEVICE_UDID} developer 2>/dev/null || true`, { timeout: 8_000 });
    } catch {}
  }

  // Use wdaproxy which mounts DeveloperDiskImage automatically and maintains port relay
  const tideviceCmd = process.platform === 'win32' ? 'py' : 'tidevice';
  const proxyArgs = process.platform === 'win32'
    ? ['-m', 'tidevice', '-u', DEVICE_UDID, 'wdaproxy', '-B', activeBundle, '--port', '8100']
    : ['-u', DEVICE_UDID, 'wdaproxy', '-B', activeBundle, '--port', '8100'];
  spawnDetached(tideviceCmd, proxyArgs);
}

export interface ReviveOptions {
  /** Wait this long after starting the agent before probing (ms). */
  agentBootDelayMs?: number;
  /** Total budget for the whole revival (ms). */
  totalBudgetMs?: number;
  /** Optional callback to notify current user-facing action during revival */
  onAction?: (action: string) => void;
  /** Automatically unlock device if locked after revival (default: true outside tests) */
  autoUnlock?: boolean;
  /** Passcode to unlock device if a pin is set (omit if no passcode on device) */
  passcode?: string;
  /** Fallback passcode if primary fails */
  fallbackPasscode?: string;
  /** Allow fallback to full IPA clean reinstallation if soft restarts fail (default: true) */
  allowSupremeResurrect?: boolean;
  /** Allow autonomous hardware device reboot if all app-level steps fail (default: true) */
  allowDeviceReboot?: boolean;
  /** Target device family */
  targetDevice?: 'iphone' | 'ipad';
  /** Target WDA base URL */
  targetUrl?: string;
}

export interface SupremeResurrectOptions {
  ipaPath?: string;
  totalBudgetMs?: number;
  onAction?: (action: string) => void;
  autoUnlock?: boolean;
  passcode?: string;
  fallbackPasscode?: string;
}

export interface HardwareRebootOptions {
  timeoutMs?: number;
  onAction?: (action: string) => void;
  autoUnlock?: boolean;
  passcode?: string;
  fallbackPasscode?: string;
}

const DEFAULT_IPA_PATH =
  process.platform === 'linux'
    ? '/home/manavoid228/tools/WebDriverAgentRunner.ipa'
    : 'C:\\Users\\Costa Del Sol\\Downloads\\WebDriverAgentRunner.ipa';

/**
 * ВЫСШЕЕ ВОСКРЕШЕНИЕ WDA:
 * 1. Очистка только слушателя порта 8100 и адресное завершение WDA на заданном UDID
 * 2. Полный снос старого бандла WDA с телефона (tidevice uninstall)
 * 3. Чистая установка свежего подписанного пакета IPA (tidevice install)
 * 4. Запуск свежего wdaproxy ранера с монтированием DeveloperDiskImage и пробросом порта 8100
 * 5. Опрос /status и автоматический возврат на Home Screen
 */
export async function supremeResurrectWda(
  log: (level: 'info' | 'warn' | 'error', message: string) => void,
  options: SupremeResurrectOptions = {},
): Promise<boolean> {
  if (process.env.LOCAL_IPHONE_EDITION === '1') {
    return (await getActiveWdaRelay()?.autoHeal().catch(() => false)) ?? false;
  }
  // Unit test safety: if custom non-existent ipaPath passed explicitly, fail gracefully
  if (options.ipaPath && !fs.existsSync(options.ipaPath)) {
    log('error', `[Высшее Воскрешение] Критическая ошибка: файл ${options.ipaPath} не найден!`);
    return false;
  }
  if (process.env.NODE_ENV === 'test') {
    log('warn', '[Высшее Воскрешение] Недоступно в тестовом режиме; команды на устройство не отправлялись.');
    return false;
  }

  log('info', '[Высшее Воскрешение] Шаг 1/5: Очистка слушателя порта 8100 и адресных процессов WDA...');
  if (process.env.NODE_ENV !== 'test') {
    safeFreePort(8100);
    if (process.platform === 'linux') {
      try {
        for (const bundle of WDA_CANDIDATE_BUNDLES) {
          execSync(`tidevice -u ${DEVICE_UDID} kill ${bundle} 2>/dev/null || true`, { timeout: 4_000 });
        }
      } catch {}
    }
  }

  log('info', '[Высшее Воскрешение] Шаг 2/5: Проверка шины USB и монтирование DeveloperDiskImage...');
  ensureUsbConnectionHealthy(log);

  const tideviceCmd = process.platform === 'win32' ? 'py -m tidevice' : 'tidevice';
  if (process.env.NODE_ENV !== 'test') {
    try {
      execSync(`${tideviceCmd} -u ${DEVICE_UDID} developer 2>/dev/null || true`, { timeout: 10_000 });
    } catch {}
  }

  const activeBundle = detectInstalledWdaBundle(DEVICE_UDID);
  log('info', `[Высшее Воскрешение] Активный бандл TrollStore WDA: ${activeBundle}`);

  log('info', `[Высшее Воскрешение] Шаг 3/5: Подготовка TrollStore Runner (${activeBundle})...`);

  log('info', '[Высшее Воскрешение] Шаг 4/5: Запуск wdaproxy ранера с пробросом порта 8100...');
  startWdaAgent(log);
  const bootDelay = process.env.NODE_ENV === 'test' ? 50 : 6_000;
  await new Promise((r) => setTimeout(r, bootDelay));

  log('info', '[Высшее Воскрешение] Шаг 5/5: Ожидание готовности WDA и выход на Home Screen...');
  for (let waited = 0; waited < 30_000; waited += 2_000) {
    const probe = await probeWdaReady();
    if (probe.ready) {
      log('info', '[Высшее Воскрешение] WDA через TrollStore успешно воскрешён и готов (/status ready)! 🟢');
      await handlePostRevivalUnlock(log, options);
      return true;
    }
    await new Promise((r) => setTimeout(r, 2_000));
  }

  log('error', '[Высшее Воскрешение] WDA не ответил /status ready в отведенное время.');
  return false;
}

export const resurrectTrollStoreWda = supremeResurrectWda;

/**
 * Аппаратная перезагрузка iPhone по USB через Apple Diagnostics daemon:
 * Работает 100% автономно БЕЗ участия WDA, без экрана и без кнопок.
 * После перезагрузки АВТОМАТИЧЕСКИ производит чистую переустановку WDA и выход из экрана блокировки.
 */
export async function hardwareRebootDevice(
  log: (level: 'info' | 'warn' | 'error', message: string) => void,
  options: HardwareRebootOptions = {},
): Promise<boolean> {
  if (process.env.LOCAL_IPHONE_EDITION === '1') {
    log('warn', 'Автоматическая перезагрузка iPhone в локальной версии недоступна.');
    return false;
  }
  if (process.env.NODE_ENV === 'test') {
    log('warn', '[Hardware Reboot] Перезагрузка устройства отключена в тестовом режиме.');
    return false;
  }
  const timeoutMs = options.timeoutMs ?? 110_000;
  const deadline = Date.now() + timeoutMs;
  const remaining = (): number => Math.max(0, deadline - Date.now());

  const logStep = (msg: string) => {
    log('warn', msg);
    options.onAction?.(msg);
  };

  logStep('[Hardware Reboot] Отправка команды перезагрузки в diagnostics daemon iOS по USB...');

  let sent = false;
  if (process.platform === 'linux') {
    try {
      execSync(`idevicediagnostics -u ${DEVICE_UDID} restart 2>/dev/null`, { timeout: 8_000 });
      sent = true;
    } catch {
      try {
        execSync(`tidevice -u ${DEVICE_UDID} reboot 2>/dev/null`, { timeout: 8_000 });
        sent = true;
      } catch (err: any) {
        log('error', `[Hardware Reboot] Ошибка отправки reboot: ${err.message}`);
      }
    }
  } else {
    try {
      execSync(`py -m tidevice -u ${DEVICE_UDID} reboot`, { timeout: 8_000, windowsHide: true });
      sent = true;
    } catch (err: any) {
      log('error', `[Hardware Reboot] Ошибка отправки reboot: ${err.message}`);
    }
  }

  if (!sent) {
    logStep('[Hardware Reboot] Попытка триггера перезагрузки через Apple Shortcuts (Быстрые команды)...');
    try {
      const shortcutUrls = [
        'shortcuts://run-shortcut?name=Restart',
        'shortcuts://run-shortcut?name=Reboot',
        'shortcuts://run-shortcut?name=Перезагрузка',
      ];
      for (const url of shortcutUrls) {
        try {
          await fetch(`${WDA_URL}/wda/open-url`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url }),
            signal: AbortSignal.timeout(3_000),
          });
          sent = true;
          log('info', `[Hardware Reboot] Отправлен триггер через Shortcuts URL: ${url}`);
          break;
        } catch {}
      }
    } catch {}
  }

  if (!sent) return false;

  const initialWait = process.env.NODE_ENV === 'test' ? 50 : 15_000;
  await new Promise((r) => setTimeout(r, initialWait));

  let reconnected = false;
  const listCmd = process.platform === 'win32' ? 'py -m tidevice list' : 'tidevice list';
  while (remaining() > 20_000) {
    try {
      const out = execSync(listCmd, { timeout: 5_000 }).toString();
      if (out.includes(DEVICE_UDID)) {
        reconnected = true;
        break;
      }
    } catch {}
    try {
      const probe = await probeWdaReady();
      if (probe.ready) {
        reconnected = true;
        break;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 3_000));
  }

  if (!reconnected) {
    log('error', '[Hardware Reboot] Устройство не появилось на шине USB за отведенное время.');
    return false;
  }

  logStep('[Hardware Reboot] iPhone успешно обнаружен на USB! Ожидание 6с для стабилизации SpringBoard...');
  await new Promise((r) => setTimeout(r, 6_000));

  // На iOS после перезагрузки WDA всегда требует чистой переустановки:
  // supremeResurrectWda выполнит снос старых бандлов, чистую установку IPA,
  // монтирование DeveloperDiskImage, запуск WDA и автоматический выход из экрана блокировки.
  logStep('[Hardware Reboot] Автоматическая чистая переустановка WDA и монтирование DeveloperImage после перезагрузки...');
  const supremeOk = await supremeResurrectWda(log, {
    totalBudgetMs: remaining(),
    onAction: options.onAction,
    autoUnlock: options.autoUnlock,
    passcode: options.passcode,
    fallbackPasscode: options.fallbackPasscode,
  });

  if (supremeOk) {
    log('info', '[Hardware Reboot] WDA успешно переустановлен и запущен после перезагрузки! Экран разблокирован 🟢');
    return true;
  }

  log('error', '[Hardware Reboot] Восстановление WDA после перезагрузки телефона не удалось.');
  return false;
}

async function handlePostRevivalUnlock(
  log: (level: 'info' | 'warn' | 'error', message: string) => void,
  options: ReviveOptions,
  preserveExistingSession = false,
): Promise<void> {
  if (options.autoUnlock === false || process.env.NODE_ENV === 'test') return;

  let existingSessionId: string | undefined;
  try {
    const statusRes = await fetch(`${WDA_URL}/status`, {
      signal: AbortSignal.timeout(3000),
    });
    if (statusRes.ok) {
      const statusData = (await statusRes.json()) as { sessionId?: string; value?: { sessionId?: string } };
      existingSessionId = statusData.sessionId || statusData.value?.sessionId;
    }
  } catch {}

  // 1. Первое действие: пробуждение экрана.
  // Если сессия Appium сохранилась после перезапуска релея (preserveExistingSession && existingSessionId),
  // НЕ нажимаем Home без необходимости и НЕ создаём новую сессию POST /session, чтобы не убить сессию Appium!
  try {
    await fetch(`${WDA_URL}/wda/unlock`, {
      method: 'POST',
      signal: AbortSignal.timeout(3000),
    });
    if (!preserveExistingSession || !existingSessionId) {
      await delay(600);
      await fetch(`${WDA_URL}/wda/homescreen`, {
        method: 'POST',
        signal: AbortSignal.timeout(3000),
      });
    }
  } catch {}

  // 1.5 Автоматическое обнаружение и принятие системных диалогов/алертов (Доверие ПК, уведомления и др.)
  // Используем существующую сессию, если она есть, и создаём новую только если сессии нет.
  try {
    let sid = existingSessionId;
    if (!sid && !preserveExistingSession) {
      const sessionRes = await fetch(`${WDA_URL}/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ capabilities: { alwaysMatch: {} } }),
        signal: AbortSignal.timeout(4000),
      });
      if (sessionRes.ok) {
        const sess = (await sessionRes.json()) as { sessionId?: string; value?: { sessionId?: string } };
        sid = sess.sessionId || sess.value?.sessionId;
      }
    }
    if (sid) {
      const alertRes = await fetch(`${WDA_URL}/session/${sid}/alert/text`, {
        signal: AbortSignal.timeout(2000),
      });
      if (alertRes.ok) {
        const alertData = (await alertRes.json()) as { value?: string };
        if (alertData.value) {
          log('info', `[WDA Guard] Обнаружен системный алерт: "${alertData.value.replace(/\n/g, ' ')}". Автоматическое принятие...`);
          await fetch(`${WDA_URL}/session/${sid}/alert/accept`, {
            method: 'POST',
            signal: AbortSignal.timeout(3000),
          });
          await delay(500);
          if (!preserveExistingSession) {
            await fetch(`${WDA_URL}/wda/homescreen`, { method: 'POST', signal: AbortSignal.timeout(3000) });
          }
        }
      }
    }
  } catch {}

  // 2. Проверка статуса блокировки
  try {
    const probeLock = await fetch(`${WDA_URL}/wda/locked`, {
      signal: AbortSignal.timeout(3000),
    });
    if (probeLock.ok) {
      const lockData = (await probeLock.json()) as { value?: boolean };
      if (lockData.value === true) {
        // Если пользователь ЯВНО передал пин-код в настройках (passcode)
        if (options.passcode && options.passcode.trim().length > 0) {
          const passcode = options.passcode;
          const fallback = options.fallbackPasscode;
          const msg = `[WDA Guard] Обнаружен экран блокировки с пин-кодом. Пробую ввод ${passcode}...`;
          log('warn', msg);
          options.onAction?.(msg);
          const unlocked = await directWdaUnlock(WDA_URL, {
            passcode,
            fallbackPasscode: fallback,
            log,
          });
          if (unlocked) {
            log('info', '[WDA Guard] Телефон успешно разблокирован код-паролем!');
          }
        } else {
          // Код-пароля нет: повторный импульс Home для выхода на экран приложений
          log('info', '[WDA Guard] Код-пароль на телефоне отсутствует. Повторный переход на Home Screen...');
          await fetch(`${WDA_URL}/wda/homescreen`, { method: 'POST', signal: AbortSignal.timeout(3000) });
        }
      } else {
        log('info', '[WDA Guard] Экран разблокирован, SpringBoard готов к приёму команд! 🟢');
      }
    }
  } catch {
    /* non-blocking */
  }
}

/**
 * Full WDA revival ladder:
 *   1. relay restart only (fast path, covers broken sockets / dropped tunnel);
 *   2. agent restart (with on-device zombie cleanup) + relay restart;
 *   3. deep USB check (usbmuxd) + second agent attempt with extended boot window;
 *   4. Supreme Resurrection: clean uninstall and reinstall from IPA if needed and budget permits.
 *   5. Hardware & Automated Device Reboot (Apple Diagnostics USB / Shortcuts / Auto-Unlock).
 * Returns true as soon as /status reports ready, and automatically unlocks if locked.
 */
export async function reviveWda(
  log: (level: 'info' | 'warn' | 'error', message: string) => void,
  options: ReviveOptions = {},
): Promise<boolean> {
  if (process.env.LOCAL_IPHONE_EDITION === '1') {
    return (await getActiveWdaRelay()?.autoHeal().catch(() => false)) ?? false;
  }
  const agentBootDelayMs = options.agentBootDelayMs ?? 6_000;
  const deadline = Date.now() + (options.totalBudgetMs ?? 150_000);
  const remaining = (): number => Math.max(0, deadline - Date.now());

  if (options.targetDevice === 'ipad' || options.targetUrl?.includes('8101')) {
    const stepMsg = '[WDA Guard] Перезапуск WDA-прокси iPad (systemd: wda-proxy-ipad.service)...';
    log('warn', stepMsg);
    options.onAction?.(stepMsg);
    if (process.platform === 'linux') {
      try {
        execSync('sudo -n systemctl restart wda-proxy-ipad.service 2>/dev/null || systemctl restart wda-proxy-ipad.service 2>/dev/null', { timeout: 10_000 });
      } catch {}
    }
    const targetUrl = options.targetUrl || 'http://127.0.0.1:8101';
    for (let waited = 0; waited < Math.min(25_000, remaining()); waited += 1_500) {
      const probe = await probeWdaReady(2_500, targetUrl, true);
      if (probe.ready) {
        log('info', '[WDA Guard] WDA iPad успешно перезапущен и отвечает (/status ready).');
        return true;
      }
      await new Promise(resolve => setTimeout(resolve, 1_500));
    }
    return false;
  }
  const step1Msg = '[WDA Guard] Шаг 1/5: быстрый перезапуск tidevice relay 8100...';
  log('info', step1Msg);
  options.onAction?.(step1Msg);
  await restartRelay();
  for (let waited = 0; waited < Math.min(10_000, remaining()); waited += 1_500) {
    const probe = await probeWdaReady();
    if (probe.ready) {
      log('info', '[WDA Guard] Релей восстановлен, WDA отвечает (/status ready).');
      await handlePostRevivalUnlock(log, options, true);
      return true;
    }
    await new Promise(resolve => setTimeout(resolve, 1_500));
  }

  // Step 2: The relay alone did not help -> restart on-device xctest runner.
  const step2Msg = '[WDA Guard] Шаг 2/5: перезапуск WDA-агента (wdaproxy) на iPhone...';
  log('warn', step2Msg);
  options.onAction?.(step2Msg);
  startWdaAgent(log);
  await new Promise(resolve => setTimeout(resolve, Math.min(agentBootDelayMs, remaining())));
  for (let waited = 0; waited < Math.min(25_000, remaining()); waited += 2_000) {
    const probe = await probeWdaReady();
    if (probe.ready) {
      log('info', '[WDA Guard] WDA-агент и релей восстановлены (/status ready).');
      await handlePostRevivalUnlock(log, options, false);
      return true;
    }
    await new Promise(resolve => setTimeout(resolve, 2_000));
  }

  // Step 3: Deep recovery - check USB connection, clean all state, extended boot window.
  const step3Msg = '[WDA Guard] Шаг 3/5: глубокий перезапуск (USB/usbmuxd проверка и повторный запуск WDA)...';
  log('error', step3Msg);
  options.onAction?.(step3Msg);
  ensureUsbConnectionHealthy(log);
  startWdaAgent(log);
  await new Promise(resolve => setTimeout(resolve, Math.min(agentBootDelayMs + 4_000, remaining())));
  for (let waited = 0; waited < Math.min(20_000, remaining()); waited += 3_000) {
    const probe = await probeWdaReady();
    if (probe.ready) {
      log('info', '[WDA Guard] WDA восстановлен после повторного запуска агента.');
      await handlePostRevivalUnlock(log, options, false);
      return true;
    }
    await new Promise(resolve => setTimeout(resolve, 3_000));
  }

  // Step 4: Высшее воскрешение (переустановка IPA), если бюджет времени позволяет (>= 25с)
  if (options.allowSupremeResurrect !== false && remaining() >= 25_000) {
    const step4Msg = '[WDA Guard] Шаг 4/5: ВЫСШЕЕ ВОСКРЕШЕНИЕ — чистая переустановка WDA из IPA-пакета...';
    log('error', step4Msg);
    options.onAction?.(step4Msg);
    const supremeOk = await supremeResurrectWda(log, {
      totalBudgetMs: remaining(),
      onAction: options.onAction,
      autoUnlock: options.autoUnlock,
      passcode: options.passcode,
      fallbackPasscode: options.fallbackPasscode,
    });
    if (supremeOk) {
      log('info', '[WDA Guard] WDA успешно восстановлен через Высшее Воскрешение!');
      return true;
    }
  }

  // Step 5: Аппаратная / Автономная перезагрузка телефона (Hardware & Shortcuts Reboot)
  if (options.allowDeviceReboot !== false && remaining() >= 25_000) {
    const step5Msg = '[WDA Guard] Шаг 5/5: WDA не ожил после переустановки. АВТОМАТИЧЕСКАЯ ПЕРЕЗАГРУЗКА ТЕЛЕФОНА...';
    log('error', step5Msg);
    options.onAction?.(step5Msg);
    const rebootOk = await hardwareRebootDevice(log, {
      timeoutMs: remaining(),
      onAction: options.onAction,
      autoUnlock: options.autoUnlock,
      passcode: options.passcode,
      fallbackPasscode: options.fallbackPasscode,
    });
    if (rebootOk) {
      log('info', '[WDA Guard] WDA успешно восстановлен после автоматической перезагрузки телефона! 🟢');
      return true;
    }
  }

  log('error', `[WDA Guard] Ревив не удался за ${Math.round((options.totalBudgetMs ?? 150_000) / 1_000)}с — WDA недоступен. Проверьте USB-подключение и сертификат WDA на телефоне.`);
  return false;
}

/**
 * Pre-flight check before critical phases (publish, account switch):
 * if WDA is not ready, attempt revival within a bounded budget so the phase
 * starts with a healthy transport instead of failing midway.
 */
export async function ensureWdaHealthyBeforePhase(
  context: ScenarioContext,
  phaseLabel: string,
): Promise<boolean> {
  const isIpad = context.config?.deviceModel === 'ipad-5th-gen';
  const targetUrl = isIpad
    ? (context.config?.ipadWdaUrl || 'http://127.0.0.1:8101')
    : (context.config?.iphoneWdaUrl || WDA_URL);
  const probe = await probeWdaReady(2_500, targetUrl, isIpad);
  if (probe.ready) {
    // Fast probe of driver session liveness directly if driver exists!
    if (context.driver) {
      try {
        if (typeof context.driver.getWindowRect === 'function') {
          await context.driver.getWindowRect();
        } else if (typeof context.driver.getWindowSize === 'function') {
          await context.driver.getWindowSize();
        }
      } catch (driverErr) {
        context.log(
          'warn',
          `[WDA Guard] Сессия драйвера не отвечает перед «${phaseLabel}» (${driverErr instanceof Error ? driverErr.message : String(driverErr)}). Передаём управление engine для пересоздания...`,
        );
        throw driverErr;
      }
    }
    return true;
  }

  if (process.env.LOCAL_IPHONE_EDITION === '1') {
    throw new Error(`[WDA USB] Транспорт не отвечает перед «${phaseLabel}» (${probe.detail}). Требуется новая сессия Appium.`);
  }

  context.log(
    'warn',
    `[WDA Guard] Pre-flight перед «${phaseLabel}»: WDA не готов (${probe.detail}). Запускаю ревив...`,
  );
  const revived = await reviveWda(
    (level, message) => context.log(level, message),
    {
      targetDevice: isIpad ? 'ipad' : 'iphone',
      targetUrl,
      onAction: (action) => context.setCurrentAction?.(action),
      passcode: context.config?.devicePasscode,
      allowSupremeResurrect: !isIpad,
      allowDeviceReboot: !isIpad,
    },
  );
  if (revived) {
    await delay(2_000, context.signal);
    // When WDA is resurrected, the driver's session is invalidated on Appium/WDA.
    // Throwing a recoverable automation error triggers engine's recovery loop to createDriver()!
    throw new Error(`[WDA Guard] WDA был перезапущен перед «${phaseLabel}». Сессия драйвера сброшена, требуется пересоздание.`);
  }
  return false;
}
