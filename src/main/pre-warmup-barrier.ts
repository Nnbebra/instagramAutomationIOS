/**
 * Coordinates dual-device warmup so every publication-capable device has
 * completed startup inventory before either device begins feed activity.
 */
export interface PreWarmupBarrier {
  arrive(participantId: string): Promise<void>;
  fail(error: unknown): void;
}

export function createPreWarmupBarrier(participantIds: readonly string[], signal?: AbortSignal): PreWarmupBarrier {
  const participants = new Set(participantIds);
  if (participants.size !== participantIds.length || participants.size === 0
    || [...participants].some(id => !id.trim())) {
    throw new Error('Pre-warmup barrier requires unique, non-empty participants.');
  }

  const arrived = new Set<string>();
  let failure: Error | undefined;
  let resolveReady!: () => void;
  let rejectReady!: (error: Error) => void;
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  // A worker can fail before its peers have entered the barrier. Attach a
  // rejection observer now; callers still receive the rejection at `arrive`.
  void ready.catch(() => {});
  // The barrier may be configured after the signal has already been aborted.
  if (signal?.aborted) failure = new Error('Pre-warmup inventory barrier was cancelled.');

  function fail(error: unknown): void {
    if (failure || arrived.size === participants.size) return;
    failure = error instanceof Error ? error : new Error(String(error));
    rejectReady(failure);
  }

  if (!signal?.aborted) {
    signal?.addEventListener('abort', () => fail(new Error('Pre-warmup inventory barrier was cancelled.')), { once: true });
  }

  if (failure) rejectReady(failure);

  return {
    fail,
    async arrive(participantId: string): Promise<void> {
      if (!participants.has(participantId)) throw new Error(`Unexpected pre-warmup barrier participant: ${participantId}`);
      if (failure) throw failure;
      if (arrived.has(participantId)) throw new Error(`Duplicate pre-warmup barrier arrival: ${participantId}`);
      arrived.add(participantId);
      if (arrived.size === participants.size) resolveReady();
      await ready;
      if (signal?.aborted) throw new Error('Pre-warmup inventory barrier was cancelled.');
    },
  };
}
