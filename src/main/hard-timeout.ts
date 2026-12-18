import type { ScenarioContext } from './scenarios/context.js';
import { isRecoverableAutomationError } from './network-recovery.js';

/**
 * Fire-and-forget timeout race used by error/recovery paths that must NEVER
 * hang the run even when the WDA transport is dead (a plain await there
 * previously froze the whole engine inside its own catch block).
 */
export async function withHardTimeout<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  fallback: T,
  onTimeout?: () => void,
  timeoutBehavior: 'fallback' | 'reject' = 'fallback',
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const operationController = new AbortController();
  try {
    return await Promise.race([
      operation(operationController.signal),
      new Promise<T>((resolve, reject) => {
        timer = setTimeout(() => {
          // Cooperative callers must stop issuing new commands after this point.
          operationController.abort(new Error('Operation timed out'));
          onTimeout?.();
          if (timeoutBehavior === 'reject') {
            reject(new Error(`Operation timed out after ${timeoutMs}ms; driver state must be recovered before retry.`));
          } else {
            resolve(fallback);
          }
        }, timeoutMs);
      }),
    ]);
  } catch (error) {
    if (
      isRecoverableAutomationError(error) ||
      (error instanceof Error &&
        (error.message === 'Run stopped by user' ||
          error.name === 'AbortError' ||
          error.message.includes('aborted')))
    ) {
      throw error;
    }
    // The operation failed — callers treat errors as best-effort anyway.
    return fallback;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Timeout for best-effort driver screenshots/page-source snapshots. */
export const ARTIFACT_CAPTURE_TIMEOUT_MS = 20_000;

export function contextLog(context: ScenarioContext | null, level: 'info' | 'warn' | 'error', message: string): void {
  context?.log(level, message);
}
