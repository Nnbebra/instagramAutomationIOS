import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveMediaQueueDirectory } from './media-queue.js';

afterEach(() => vi.unstubAllEnvs());

describe('media queue location', () => {
  it('uses the desktop queue independently of the executable working directory', () => {
    const directory = path.resolve('videos', 'Instagram Flow iPhone 11', 'video-queue');
    vi.stubEnv('TRAFFIC_AUTOMATION_MEDIA_QUEUE_DIRECTORY', directory);
    expect(resolveMediaQueueDirectory()).toBe(directory);
  });

  it('retains the project queue when no desktop directory is configured', () => {
    vi.stubEnv('TRAFFIC_AUTOMATION_MEDIA_QUEUE_DIRECTORY', undefined);
    expect(resolveMediaQueueDirectory()).toBe(path.resolve('video-queue'));
  });
});
