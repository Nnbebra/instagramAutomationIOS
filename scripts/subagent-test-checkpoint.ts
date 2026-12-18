import path from 'node:path';
import { rm } from 'node:fs/promises';
import { SessionCheckpointStore, assessResume } from '../src/main/session-checkpoint.js';
import type { SessionCheckpoint } from '../src/shared/types.js';

async function runCheckpointSubagentTest() {
  console.log('=== [Subagent: Checkpoint & Recovery Test] Starting scenario tests ===');

  const testFile = path.resolve(process.cwd(), 'data', 'test-checkpoints-subagent.json');
  try {
    await rm(testFile, { force: true });
  } catch {}

  const store = new SessionCheckpointStore(testFile);
  await store.initialize();

  // 1. Test Warmup interruption & resume
  const warmupCp: SessionCheckpoint = {
    profileId: 'wexblood67',
    stage: 'warmup',
    workflow: 'warmup',
    step: 'reels_feed',
    stepStartedAt: new Date().toISOString(),
    details: {
      cycleIndex: 14,
      lastVerifiedScreen: 'reels_feed',
    },
  };
  await store.save(warmupCp);

  const saved1 = store.get('wexblood67');
  if (!saved1 || saved1.step !== 'reels_feed') {
    throw new Error('Failed to retrieve saved warmup checkpoint');
  }

  const resumeWarmupInReels = assessResume(saved1, 'reels-player');
  console.log(`Resume Warmup in Reels: strategy = "${resumeWarmupInReels.strategy}" (reason: ${resumeWarmupInReels.reason})`);
  if (resumeWarmupInReels.strategy !== 'recover-to-reels-and-warmup') {
    throw new Error(`Unexpected resume strategy: ${resumeWarmupInReels.strategy}`);
  }

  // 2. Test Publish caption_input interruption & resume when on camera-story
  const publishCp: SessionCheckpoint = {
    profileId: 'wexblood67',
    stage: 'publishing',
    workflow: 'publishing',
    step: 'caption_input',
    stepStartedAt: new Date().toISOString(),
    details: {
      mediaPath: 'video-queue/test.mp4',
      caption: 'Test caption APP IN BIO',
      lastVerifiedScreen: 'share_screen',
    },
  };
  await store.save(publishCp);

  const saved2 = store.get('wexblood67');
  const resumeCaptionOnStory = assessResume(saved2, 'camera-story');
  console.log(`Resume Caption on camera-story: strategy = "${resumeCaptionOnStory.strategy}" (reason: ${resumeCaptionOnStory.reason})`);
  if (resumeCaptionOnStory.strategy !== 'continue-caption-and-share') {
    throw new Error(`Unexpected resume strategy for caption: ${resumeCaptionOnStory.strategy}`);
  }

  // 3. Test Publish sharing_pending interruption & resume when returned to reels-player
  const sharingCp: SessionCheckpoint = {
    profileId: 'wexblood67',
    stage: 'publishing',
    workflow: 'publishing',
    step: 'sharing_pending',
    stepStartedAt: new Date().toISOString(),
    details: {
      mediaPath: 'video-queue/test.mp4',
      lastVerifiedScreen: 'share_screen',
    },
  };
  await store.save(sharingCp);
  const saved3 = store.get('wexblood67');
  const resumeSharingInReels = assessResume(saved3, 'reels-player');
  console.log(`Resume Sharing in Reels: strategy = "${resumeSharingInReels.strategy}" (reason: ${resumeSharingInReels.reason})`);
  if (resumeSharingInReels.strategy !== 'verify-published-and-complete') {
    throw new Error(`Unexpected resume strategy for sharing: ${resumeSharingInReels.strategy}`);
  }

  // 4. Test Clearing checkpoint
  await store.clear('wexblood67');
  const afterClear = store.get('wexblood67');
  if (afterClear !== null) {
    throw new Error('Checkpoint was not cleared');
  }

  await rm(testFile, { force: true });
  console.log('✅ [Subagent: Checkpoint & Recovery Test] PASSED: All crash recovery states correctly assessed.');
}

runCheckpointSubagentTest().catch(err => {
  console.error('Error in subagent test:', err);
  process.exit(1);
});
