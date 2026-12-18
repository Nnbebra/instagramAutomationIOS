import { describe, it, expect } from 'vitest';
import { LocalAiInferenceLock } from './ai-inference-lock.js';

describe('LocalAiInferenceLock', () => {
  it('executes a single inference task successfully', async () => {
    const lock = new LocalAiInferenceLock();
    const result = await lock.runSerialized(
      async () => 'inference_result',
      () => 'fallback_result',
    );
    expect(result).toBe('inference_result');
    expect(lock.busy).toBe(false);
    expect(lock.queueLength).toBe(0);
  });

  it('serializes concurrent tasks so only one executes at any given time', async () => {
    const lock = new LocalAiInferenceLock();
    const executionLog: string[] = [];

    const task1 = lock.runSerialized(
      async () => {
        executionLog.push('start-1');
        await new Promise(r => setTimeout(r, 60));
        executionLog.push('end-1');
        return 'res-1';
      },
      () => 'fallback-1',
    );

    const task2 = lock.runSerialized(
      async () => {
        executionLog.push('start-2');
        await new Promise(r => setTimeout(r, 20));
        executionLog.push('end-2');
        return 'res-2';
      },
      () => 'fallback-2',
    );

    const [res1, res2] = await Promise.all([task1, task2]);

    expect(res1).toBe('res-1');
    expect(res2).toBe('res-2');
    // Task 2 must never start before Task 1 ends
    expect(executionLog).toEqual(['start-1', 'end-1', 'start-2', 'end-2']);
    expect(lock.busy).toBe(false);
  });

  it('triggers graceful fallback when queue wait timeout expires', async () => {
    const lock = new LocalAiInferenceLock();

    // Long running task (120ms)
    const longTask = lock.runSerialized(
      async () => {
        await new Promise(r => setTimeout(r, 120));
        return 'done-long';
      },
      () => 'fallback-long',
    );

    // Second task with short timeout (30ms)
    const timedOutTask = lock.runSerialized(
      async () => 'done-short',
      (reason) => `fallback:${reason}`,
      { maxQueueWaitMs: 30 },
    );

    const [longRes, shortRes] = await Promise.all([longTask, timedOutTask]);

    expect(longRes).toBe('done-long');
    expect(shortRes).toContain('fallback:Таймаут ожидания очереди нейросети');
  });

  it('guarantees downstream task waits for predecessor even if an intermediate task times out', async () => {
    const lock = new LocalAiInferenceLock();
    const timeline: string[] = [];

    // Task 1: 100ms
    const task1 = lock.runSerialized(
      async () => {
        timeline.push('task1-start');
        await new Promise(r => setTimeout(r, 100));
        timeline.push('task1-end');
        return 'task1';
      },
      () => 'fail1',
    );

    // Task 2: times out after 20ms
    const task2 = lock.runSerialized(
      async () => {
        timeline.push('task2-start');
        return 'task2';
      },
      () => {
        timeline.push('task2-fallback');
        return 'fail2';
      },
      { maxQueueWaitMs: 20 },
    );

    // Task 3: generous timeout (300ms)
    const task3 = lock.runSerialized(
      async () => {
        timeline.push('task3-start');
        await new Promise(r => setTimeout(r, 20));
        timeline.push('task3-end');
        return 'task3';
      },
      () => 'fail3',
      { maxQueueWaitMs: 300 },
    );

    await Promise.all([task1, task2, task3]);

    // Timeline must verify task 3 started ONLY AFTER task 1 finished
    expect(timeline.indexOf('task1-end')).toBeLessThan(timeline.indexOf('task3-start'));
    expect(timeline).toContain('task2-fallback');
  });

  it('returns fallback gracefully if task throws an error', async () => {
    const lock = new LocalAiInferenceLock();
    const result = await lock.runSerialized(
      async () => {
        throw new Error('CUDA Out of Memory');
      },
      (err) => `handled:${err}`,
    );
    expect(result).toBe('handled:CUDA Out of Memory');
    expect(lock.busy).toBe(false);
  });
});
