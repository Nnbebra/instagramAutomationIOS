export interface RecoveryOptions {
  timeoutMs: number;
  intervalMs: number;
}

export async function waitForServiceRecovery(
  probe: () => Promise<boolean>,
  options: RecoveryOptions,
  sleep: (milliseconds: number) => Promise<void> = milliseconds =>
    new Promise(resolve => setTimeout(resolve, milliseconds)),
): Promise<number> {
  const startedAt = Date.now();
  let attempts = 0;
  while (Date.now() - startedAt <= options.timeoutMs) {
    attempts += 1;
    try {
      if (await probe()) return attempts;
    } catch {
      // A failed probe is expected while the transport is recovering.
    }
    await sleep(options.intervalMs);
  }
  throw new Error(`Service did not recover within ${options.timeoutMs}ms`);
}

export function isDeadSessionError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    /invalid session id|session (?:does not exist|is not active|terminated)|session.+(?:deleted|not found)|NoSuchDriverError|A session is either terminated or not started|UND_ERR_CLOSED|target frame detached/i.test(message)
    || /зомби-сессия|сессия (?:удалена|завершена|мертва)/i.test(message)
  );
}

export function isRecoverableAutomationError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  // Normal DOM / element wait timeouts should not be mistaken for transport drops
  const isElementWaitTimeout =
    /element\s*(?:\(.*?\))?\s*still not (?:displayed|existing|clickable)/i.test(message) ||
    /waitUntil condition timed out/i.test(message) ||
    /selector was not found/i.test(message);

  const isTransportDrop =
    /ECONNRESET|ECONNREFUSED|EPIPE|ENOTFOUND|EHOSTUNREACH|socket hang up|fetch failed|invalid session id|session (?:does not exist|is not active|terminated)|session.+(?:deleted|not found)|NoSuchDriverError|Could not proxy command|ETIMEDOUT|ESOCKETTIMEDOUT|socket timed out|WebDriverAgent|WDA|502 Bad Gateway|Bad Gateway|500 Internal Server Error|device disconnected|device not found|UND_ERR_CLOSED/i.test(message)
    // RU transport vocabulary + intentional re-throws (2026-09-08): the runner
    // bubbles zombie-session / hard-cap / pre-flight failures UP specifically
    // so the ENGINE re-creates the driver — the old regex missed the Russian
    // wording and the run ended in 'failed' demanding a manual restart.
    || /зомби-сессия|жёсткий лимит|не восстановлен|транспорт|пересоздани[ея] драйвера|WDA завис|не отвечает|устройство не найдено|ошибка связи/i.test(message);

  if (isElementWaitTimeout && !isTransportDrop) {
    return false;
  }

  return isTransportDrop || /timed?\s*out/i.test(message);
}
