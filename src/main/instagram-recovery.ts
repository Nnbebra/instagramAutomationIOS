import type { ScenarioContext } from './scenarios/context.js';
import { delay } from './scenarios/context.js';

/**
 * Instagram restart recovery — the operator's chosen deadlock exit:
 * whenever the automation paints itself into a corner (wrong screen,
 * unresolvable dialog loop, editor never opening), terminate and relaunch
 * Instagram, then let the caller re-enter the flow at its natural resume
 * point. Terminating the app also drops any half-open story/editor session
 * so the next attempt starts from a clean navigation state.
 */
let lastRestartTimestamp = 0;

export async function restartInstagramApp(
  context: ScenarioContext,
  reason: string,
): Promise<boolean> {
  const now = Date.now();
  if (now - lastRestartTimestamp < 8_000) {
    context.log('info', `[Recovery] Пропуск повторного перезапуска Instagram (${reason}) — перезапущен менее 8 сек назад`);
    return true;
  }
  lastRestartTimestamp = now;
  const bundleId = context.config.bundleId;
  context.log('warn', `[Recovery] Перезапуск Instagram для выхода из тупика: ${reason}`);
  try {
    await context.driver.executeScript('mobile: terminateApp', [{ bundleId }]);
    await delay(2_000, context.signal);
    await context.driver.executeScript('mobile: activateApp', [{ bundleId }]);
    await delay(4_000, context.signal);
    context.log('info', '[Recovery] Instagram перезапущен — чистое состояние навигации восстановлено');
    return true;
  } catch (error) {
    context.log(
      'error',
      `[Recovery] Не удалось перезапустить Instagram: ${error instanceof Error ? error.message : String(error)}`,
    );
    return false;
  }
}

/** Marker error: the publish flow found itself on a wrong/dead-end screen. */
export class PublishEnvironmentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PublishEnvironmentError';
  }
}
