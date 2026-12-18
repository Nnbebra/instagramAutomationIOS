import { describe, expect, it, vi } from 'vitest';
import { withHardTimeout } from './hard-timeout.js';

describe('withHardTimeout', () => {
  it('aborts the operation signal when the deadline expires', async () => {
    vi.useFakeTimers();
    try {
      let observedSignal: AbortSignal | undefined;
      const resultPromise = withHardTimeout(
        (signal) => {
          observedSignal = signal;
          return new Promise<boolean>(() => {});
        },
        50,
        false,
      );

      await vi.advanceTimersByTimeAsync(50);
      await expect(resultPromise).resolves.toBe(false);
      expect(observedSignal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('can reject on timeout so a caller does not retry against an uncertain device state', async () => {
    vi.useFakeTimers();
    try {
      const resultPromise = withHardTimeout(
        () => new Promise<boolean>(() => {}),
        25,
        false,
        undefined,
        'reject',
      );
      const assertion = expect(resultPromise).rejects.toThrow('driver state must be recovered before retry');
      await vi.advanceTimersByTimeAsync(25);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });
});
