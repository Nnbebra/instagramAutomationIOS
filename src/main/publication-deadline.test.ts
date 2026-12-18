import { describe, expect, it, vi } from 'vitest';
import { runPublicationWithDeadline } from './publication-deadline.js';

describe('publication deadline', () => {
  it('aborts on timeout but does not release the caller while the operation is still running', async () => {
    vi.useFakeTimers();
    try {
      let finish!: () => void;
      let operationSignal: AbortSignal | undefined;
      let settled = false;
      const running = runPublicationWithDeadline(new AbortController().signal, 100, async signal => {
        operationSignal = signal;
        await new Promise<void>(resolve => { finish = resolve; });
      });
      const observed = running.then(() => { settled = true; }, () => { settled = true; });
      await vi.advanceTimersByTimeAsync(100);
      expect(operationSignal?.aborted).toBe(true);
      expect(settled).toBe(false);
      finish();
      await observed;
      await expect(running).rejects.toThrow('Publication deadline exceeded');
    } finally { vi.useRealTimers(); }
  });
});
