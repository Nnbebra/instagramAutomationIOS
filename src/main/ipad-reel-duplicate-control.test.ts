import { mkdtemp, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { VideoVault } from './video-vault.js';
import { compareMediaIdentity, type TimedFrameFingerprint } from './media-identity.js';
const capture = JSON.parse(readFileSync(new URL('./__fixtures__/ipad-reel-duplicate-control.json', import.meta.url), 'utf8')) as {
  device: string; profileId: string; postId: string;
  first: { durationSeconds: number; frames: TimedFrameFingerprint[] };
  second: { durationSeconds: number; frames: TimedFrameFingerprint[] };
};

async function removeTemporaryVaultDirectory(directory: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rm(directory, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      // SQLite journals can be released a moment after the final bridge call
      // on Windows. Retry only transient sharing violations; preserve all
      // other cleanup failures and keep the wait strictly bounded.
      if (!['EBUSY', 'EPERM'].includes(code ?? '') || attempt >= 7) throw error;
      await new Promise(resolve => setTimeout(resolve, 75));
    }
  }
}

// These are independent captures of one physical iPad Reel. They exercise the
// real content path without treating the post ID itself as candidate identity.
describe('physical iPad Reel duplicate control', () => {
  it('blocks a previously observed content sequence for the exact account, even after a partial scan', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ipad-reel-duplicate-control-'));
    try {
      const vault = new VideoVault(path.join(root, 'vault.sqlite'));
      await vault.initialize();
      const frames = capture.first.frames as TimedFrameFingerprint[];
      await vault.saveInstagramProfileInventory({
        profileId: capture.profileId,
        deviceId: capture.device,
        inventoryRunId: 'physical-ipad-partial-scan',
        scope: 'profile-reels-and-video-posts',
        accountVerified: true,
        terminalObserved: false,
        coverage: 'partial',
        observedItems: 1,
        observations: [{
          observationId: 'physical-ipad-reel',
          platformPostId: capture.postId,
          surface: 'profile-reels-tab',
          fingerprintStatus: 'collected',
          frameFingerprints: frames,
          evidence: { accountVerified: true, endObserved: true },
        }],
      });

      const duplicate = await vault.checkTemporalDuplicateForProfile(capture.profileId, {
        durationSeconds: capture.first.durationSeconds,
        frames,
        coverage: 'complete',
      });
      expect(duplicate.verdict).toBe('duplicate');
      expect(duplicate.matchedIdentifier).toBe(capture.postId);
      expect(duplicate.inventoryCoverage).toBe('partial');

      const independent = await vault.checkTemporalDuplicateForProfile(capture.profileId, {
        durationSeconds: capture.second.durationSeconds,
        frames: capture.second.frames as TimedFrameFingerprint[],
        coverage: 'complete',
      });
      // Current sparse captures are inconclusive. They must never clear Share.
      expect(independent.verdict).not.toBe('clear');
      const crossAccount = await vault.checkTemporalDuplicateForProfile('other-account', {
        durationSeconds: capture.first.durationSeconds,
        frames,
        coverage: 'complete',
      });
      expect(crossAccount.verdict).toBe('unknown');
      expect(compareMediaIdentity({ durationSeconds: capture.first.durationSeconds, frames, coverage: 'complete' }, {
        durationSeconds: capture.second.durationSeconds,
        frames: capture.second.frames as TimedFrameFingerprint[], coverage: 'complete',
      }).verdict).toBe('ambiguous');
    } finally {
      await removeTemporaryVaultDirectory(root);
    }
  });
});
