import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import ffmpeg from 'ffmpeg-static';
import { makeRecentVideoCopy } from './local-recent-video-copy.js';

describe('recent Photos import copy', () => {
  it('updates the video creation date while preserving the original file', async () => {
    const executable = ffmpeg as unknown as string | null;
    if (!executable) throw new Error('FFmpeg is missing');
    const root = await mkdtemp(path.join(tmpdir(), 'recent-video-test-'));
    const source = path.join(root, 'old.mp4');
    const previousFfmpeg = process.env.FFMPEG_PATH;
    process.env.FFMPEG_PATH = executable;
    try {
      execFileSync(executable, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=red:s=64x64:d=1',
        '-c:v', 'libx264', '-metadata', 'creation_time=2020-01-01T00:00:00Z', source]);
      const before = await stat(source);
      const copy = await makeRecentVideoCopy(source);
      try {
        const info = spawnSync(executable, ['-hide_banner', '-i', copy.path], { encoding: 'utf8' });
        expect(info.stderr).toContain(`creation_time   : ${new Date().getUTCFullYear()}`);
      } finally {
        await copy.cleanup();
      }
      expect((await stat(source)).size).toBe(before.size);
    } finally {
      if (previousFfmpeg === undefined) delete process.env.FFMPEG_PATH;
      else process.env.FFMPEG_PATH = previousFfmpeg;
      await rm(root, { recursive: true, force: true });
    }
  }, 30_000);
});
