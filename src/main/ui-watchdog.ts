import type { ScenarioContext } from './scenarios/context.js';
import { recordScenarioAction } from './scenarios/context.js';
import { ensureDeviceUnlocked } from './device-unlock.js';

export const UI_WATCHDOG_TIMEOUT_MS = 30_000;

export class UiWatchdogTimeoutError extends Error {
  constructor(public readonly actionLabel: string) {
    super(`UI watchdog timed out after 30 seconds: ${actionLabel}`);
    this.name = 'UiWatchdogTimeoutError';
  }
}

export async function withUiWatchdog<T>(
  context: ScenarioContext,
  actionLabel: string,
  operation: () => Promise<T>,
  timeoutMs = UI_WATCHDOG_TIMEOUT_MS,
): Promise<T> {
  try {
    const result = await raceWithTimeout(
      operation(),
      timeoutMs,
      () => new UiWatchdogTimeoutError(actionLabel),
    );
    // Success resets the consecutive-timeout streak.
    context.uiWatchdogTimeouts = 0;
    return result;
  } catch (error) {
    if (!(error instanceof UiWatchdogTimeoutError)) throw error;
    context.uiWatchdogTimeouts = (context.uiWatchdogTimeouts ?? 0) + 1;
    const isVpnAction = /cyberghost|vpn/i.test(actionLabel);
    if (isVpnAction) {
      context.log('error', `${error.message} (consecutive: ${context.uiWatchdogTimeouts}); skipping Instagram launch during VPN operation to preserve air-gap`);
    } else {
      context.log('error', `${error.message} (consecutive: ${context.uiWatchdogTimeouts}); ensuring device unlocked and restarting Instagram`);
      await recoverInstagram(context, actionLabel);
    }
    // TRANSPORT DISCIPLINE (2026-09-07 final run): one timeout may be a
    // transient hiccup; TWO in a row mean the Appium session itself is dead
    // (live evidence: 13+ min of silent driver hangs while /status stayed
    // ready). Fail fast so the engine's driver re-creation takes over
    // instead of burning 15-minute publish caps in a zombie session.
    if (context.uiWatchdogTimeouts >= 2) {
      context.log(
        'error',
        '[Watchdog] Два подряд таймаута UI — сессия Appium считается мёртвой. Быстрый abort для пересоздания драйвера (защита от зомби-сессии).',
      );
    }
    throw error;
  }
}

async function recoverInstagram(context: ScenarioContext, actionLabel: string): Promise<void> {
  const bundleId = context.config.bundleId;
  const passcode = context.config.devicePasscode;
  try {
    await raceWithTimeout(
      (async () => {
        await ensureDeviceUnlocked(context.driver, { passcode, log: (level, msg) => context.log(level, msg) });
        await context.driver.executeScript('mobile: terminateApp', [{ bundleId }]);
        await context.driver.executeScript('mobile: activateApp', [{ bundleId }]);
      })(),
      15_000,
      () => new Error('Watchdog recovery command timed out'),
    );
    await recordScenarioAction(context, 'WATCHDOG_RECOVERY', actionLabel);
    context.log('warn', `UI watchdog recovery completed for ${actionLabel}`);
  } catch (recoveryError) {
    context.log(
      'error',
      `UI watchdog could not restart Instagram: ${recoveryError instanceof Error ? recoveryError.message : String(recoveryError)}`,
    );
  }
}

function raceWithTimeout<T>(
  operation: Promise<T>,
  timeoutMs: number,
  timeoutError: () => Error,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(timeoutError()), timeoutMs);
    operation.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      error => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
