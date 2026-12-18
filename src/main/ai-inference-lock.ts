/**
 * Local AI Inference Concurrency Limiter
 *
 * Prevents concurrent neural network requests from multiple devices to local Ollama / LM Studio.
 * Solves:
 * 1. GPU VRAM spike / Out-Of-Memory (OOM) crashes on local consumer GPUs.
 * 2. Model thrashing and context switching in Ollama when 2 devices send heavy Vision/Llama requests at once.
 * 3. Appium command timeout freezes caused by queue stalls.
 */

export interface AiInferenceOptions {
  callerLabel?: string;
  maxQueueWaitMs?: number;
}

export class LocalAiInferenceLock {
  private activeTask: Promise<void> = Promise.resolve();
  private queuedCount = 0;
  private isProcessing = false;

  get queueLength(): number {
    return this.queuedCount;
  }

  get busy(): boolean {
    return this.isProcessing;
  }

  /**
   * Run an AI inference task with serialization.
   * If another device is currently using the local neural network, the task waits in FIFO queue.
   * If wait time exceeds maxQueueWaitMs, it gracefully executes fallback without throwing.
   */
  async runSerialized<T>(
    task: () => Promise<T>,
    fallback: (reason: string) => T | Promise<T>,
    options?: AiInferenceOptions,
  ): Promise<T> {
    const label = options?.callerLabel || 'AI Task';
    const maxWaitMs = options?.maxQueueWaitMs ?? 10_000;

    this.queuedCount += 1;

    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    let didTimeout = false;

    const timeoutPromise = new Promise<'timeout'>((resolve) => {
      timeoutId = setTimeout(() => {
        didTimeout = true;
        resolve('timeout');
      }, maxWaitMs);
    });

    const previousTask = this.activeTask;
    let releaseCurrentTask: () => void = () => {};

    // Chain this task into the queue
    this.activeTask = new Promise<void>((resolve) => {
      releaseCurrentTask = resolve;
    });

    try {
      // Wait for previous task to complete or timeout
      const waitResult = await Promise.race([
        previousTask.then(() => 'ready' as const).catch(() => 'ready' as const),
        timeoutPromise,
      ]);

      if (timeoutId) clearTimeout(timeoutId);
      this.queuedCount = Math.max(0, this.queuedCount - 1);

      if (waitResult === 'timeout' || didTimeout) {
        // If we timed out while previousTask was still running,
        // bridge previousTask to releaseCurrentTask so downstream tasks wait for previousTask
        previousTask.finally(() => {
          releaseCurrentTask();
        });
        return await fallback(`Таймаут ожидания очереди нейросети (${maxWaitMs}мс)`);
      }

      this.isProcessing = true;
      const result = await task();
      return result;
    } catch (error) {
      return await fallback(error instanceof Error ? error.message : String(error));
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      this.isProcessing = false;
      if (!didTimeout) {
        releaseCurrentTask();
      }
    }
  }
}

/** Global singleton instance */
export const localAiLock = new LocalAiInferenceLock();
