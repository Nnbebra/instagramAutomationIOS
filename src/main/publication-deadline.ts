/** Abort a timed-out publication but keep its device occupied until it settles. */
export async function runPublicationWithDeadline<T>(
  parentSignal: AbortSignal,
  timeoutMs: number,
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const deadline = new AbortController();
  const signal = AbortSignal.any([parentSignal, deadline.signal]);
  const timer = setTimeout(() => deadline.abort(new Error('Publication deadline exceeded')), timeoutMs);
  try {
    if (signal.aborted) throw signal.reason;
    const result = await operation(signal);
    if (signal.aborted) throw signal.reason;
    return result;
  } finally {
    clearTimeout(timer);
  }
}
