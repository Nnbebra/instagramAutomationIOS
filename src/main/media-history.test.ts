import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MediaHistory } from './media-history.js';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map(directory =>
    rm(directory, { recursive: true, force: true }),
  ));
});

describe('MediaHistory per-profile deduplication', () => {
  it('matches only the latest publication for the account by name or hash', async () => {
    const { history, directory } = await createHistory();
    const first = path.join(directory, 'first.mp4');
    const second = path.join(directory, 'second.mp4');
    await history.markPublished('profile-1', first, { hash: 'first-hash' });
    await history.markPublished('profile-1', second, { hash: 'second-hash' });
    expect(history.matchesLastPublished('profile-1', first, 'first-hash')).toBe(false);
    expect(history.matchesLastPublished('profile-1', second)).toBe(true);
    expect(history.matchesLastPublished('profile-1', 'renamed.mp4', 'SECOND-HASH')).toBe(true);
    expect(history.matchesLastPublished('profile-2', second, 'second-hash')).toBe(false);
  });
  it('blocks only the last filename for the same profile', async () => {
    const { history, directory } = await createHistory();
    const first = path.join(directory, 'queue', 'first.mp4');
    const second = path.join(directory, 'queue', 'second.mp4');

    await history.markPublished('profile-1', first);
    expect(history.isLastPublished('profile-1', first)).toBe(true);
    expect(history.isLastPublished('profile-2', first)).toBe(false);

    await history.markPublished('profile-1', second);
    expect(history.isLastPublished('profile-1', first)).toBe(false);
    expect(history.isLastPublished('profile-1', second)).toBe(true);
    expect(history.publishedPaths('profile-1')).toEqual([path.resolve(first), path.resolve(second)]);
  });

  it('persists profile_id with the filename and hash metadata', async () => {
    const { history, historyPath, directory } = await createHistory();
    await history.markPublished('Profile-A', path.join(directory, 'sample.mp4'), {
      hash: 'abc123sha256hash',
      fileSizeBytes: 1024,
      verifiedOnProfile: true,
    });

    const saved = JSON.parse(await readFile(historyPath, 'utf8')) as {
      version: number;
      entries: Array<{ profileId: string; status: string; name: string; hash?: string }>;
    };
    expect(saved.version).toBe(2);
    expect(saved.entries[0]).toMatchObject({
      profileId: 'profile-a',
      status: 'published',
      name: 'sample.mp4',
      hash: 'abc123sha256hash',
    });
  });

  it('enforces strict zero-duplicate policy and rejects already published candidates', async () => {
    const { history, directory } = await createHistory();
    const video1 = path.join(directory, 'IMG_2440.MOV');
    const video2 = path.join(directory, 'IMG_2441.MOV');
    const video3 = path.join(directory, 'IMG_2442.MOV');
    const pool = [video1, video2, video3];

    // Initially with no history, picks first candidate
    const firstPick = history.pickNextEligibleVideo('profile-1', pool);
    expect(firstPick).toBe(video1);

    // After publishing video1, video1 is eliminated; picks video2
    await history.markPublished('profile-1', video1);
    const secondPick = history.pickNextEligibleVideo('profile-1', pool);
    expect(secondPick).toBe(video2);

    // But for profile-2, video1 was never published, so video1 is still eligible!
    expect(history.pickNextEligibleVideo('profile-2', pool)).toBe(video1);

    // After publishing video2 on profile-1, video2 is eliminated, rotating to video3
    await history.markPublished('profile-1', video2);
    const thirdPick = history.pickNextEligibleVideo('profile-1', pool);
    expect(thirdPick).toBe(video3);

    // After publishing video3, ALL pool videos have been published on profile-1 -> STRICT ZERO-DUPLICATE returns null!
    await history.markPublished('profile-1', video3);
    const fourthPick = history.pickNextEligibleVideo('profile-1', pool);
    expect(fourthPick).toBeNull();

    // Profile-2 still has fresh videos
    expect(history.pickNextEligibleVideo('profile-2', pool)).toBe(video1);
  });

  it('detects duplicates by SHA-256 hash even if filename is renamed', async () => {
    const { history, directory } = await createHistory();
    const original = path.join(directory, 'IMG_2440.MOV');
    const renamed = path.join(directory, 'cs2_renamed_copy.mp4');
    const hashes = {
      [original]: 'sha256_identical_hash_12345',
      [renamed]: 'sha256_identical_hash_12345',
    };

    await history.markPublished('profile-1', original, { hash: hashes[original] });

    // hasBeenPublished detects by hash
    expect(history.hasBeenPublished('profile-1', renamed, hashes[renamed])).toBe(true);

    // pickNextEligibleVideo rejects renamed file with same hash
    expect(history.pickNextEligibleVideo('profile-1', [renamed], hashes)).toBeNull();
  });
});

async function createHistory(): Promise<{
  history: MediaHistory;
  historyPath: string;
  directory: string;
}> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'ios-media-history-'));
  temporaryDirectories.push(directory);
  const historyPath = path.join(directory, 'media-history.json');
  const history = new MediaHistory(historyPath);
  await history.initialize();
  return { history, historyPath, directory };
}
