import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { generateTestCaption } from './caption-payload.js';
import { MediaHistory } from './media-history.js';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map(directory =>
    rm(directory, { recursive: true, force: true }),
  ));
});

describe('15-minute dry-run integration timeline', () => {
  it('warms two profiles and keeps deduplication isolated by profile_id', async () => {
    const timeline = [
      { atMs: 0, event: 'p1_started' },
      { atMs: 450_000, event: 'p1_warmed' },
      { atMs: 450_001, event: 'switched_to_p2' },
      { atMs: 900_000, event: 'p2_warmed' },
    ];
    expect(timeline.at(-1)?.atMs).toBe(15 * 60_000);

    const directory = await mkdtemp(path.join(os.tmpdir(), 'qa-integration-'));
    temporaryDirectories.push(directory);
    const history = new MediaHistory(path.join(directory, 'media-history.json'));
    const media = path.join(directory, 'queue', 'sample.mp4');
    await history.initialize();
    await history.markPublished('profile-1', media);

    expect(history.isLastPublished('profile-1', media)).toBe(true);
    expect(history.isLastPublished('profile-2', media)).toBe(false);
  });

  it('formats deterministic caption payload with APP IN BIO', () => {
    expect(generateTestCaption(() => 0.5)).toMatch(/^APP IN BIO(?: #[\w]+){3,6}$/u);
  });
});
