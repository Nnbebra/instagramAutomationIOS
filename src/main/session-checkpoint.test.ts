import { describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { SessionCheckpointStore } from './session-checkpoint.js';
import type { SessionCheckpoint } from '../shared/types.js';

describe('SessionCheckpointStore', () => {
  it('saves, reloads, and clears checkpoints across restarts', async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'checkpoint-test-'));
    const filePath = path.join(tmpDir, 'checkpoints.json');

    try {
      const store1 = new SessionCheckpointStore(filePath);
      await store1.initialize();

      const sampleCheckpoint: SessionCheckpoint = {
        profileId: 'qa_user_1',
        stage: 'publishing',
        workflow: 'publishing',
        step: 'caption_input',
        stepStartedAt: new Date().toISOString(),
        details: {
          mediaPath: 'video-queue/sample.mp4',
          caption: 'Great gameplay! #cs2',
        },
      };

      await store1.save(sampleCheckpoint);
      expect(store1.get('qa_user_1')).toMatchObject({
        step: 'caption_input',
        details: { caption: 'Great gameplay! #cs2' },
      });

      // Reload in fresh instance
      const store2 = new SessionCheckpointStore(filePath);
      await store2.initialize();
      expect(store2.get('qa_user_1')?.workflow).toBe('publishing');

      await store2.clear('qa_user_1');
      expect(store2.get('qa_user_1')).toBeNull();
    } finally {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it('correctly assesses resume strategies with ASHS v2 screen states', () => {
    const store = new SessionCheckpointStore('/tmp/dummy');

    // 1. Publishing interrupted at caption screen -> camera-story screen
    const pubCheckpoint: SessionCheckpoint = {
      profileId: 'user',
      stage: 'publishing',
      workflow: 'publishing',
      step: 'caption_input',
      stepStartedAt: new Date().toISOString(),
    };
    const assessment1 = store.assessResume(pubCheckpoint, 'camera-story');
    expect(assessment1.strategy).toBe('continue-caption-and-share');

    // 2. Publishing interrupted -> already returned to reels-player
    const assessment2 = store.assessResume(pubCheckpoint, 'reels-player');
    expect(assessment2.strategy).toBe('verify-published-and-complete');

    // 3. Warmup interrupted -> recovers to reels
    const warmupCheckpoint: SessionCheckpoint = {
      profileId: 'user',
      stage: 'warmup',
      workflow: 'warmup',
      step: 'reels_feed_cycle',
      stepStartedAt: new Date().toISOString(),
    };
    const assessment3 = store.assessResume(warmupCheckpoint, 'reels-player');
    expect(assessment3.strategy).toBe('recover-to-reels-and-warmup');
  });
});
