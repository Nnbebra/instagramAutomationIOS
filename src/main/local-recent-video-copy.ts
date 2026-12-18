import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);

/** Copy streams losslessly and give Photos a recent creation date for its recent-video scope. */
export async function makeRecentVideoCopy(source: string): Promise<{ path: string; cleanup(): Promise<void> }> {
  const ffmpeg = process.env.FFMPEG_PATH;
  if (!ffmpeg) throw new Error('FFmpeg is required to prepare a recent Photos import.');
  const directory = await mkdtemp(path.join(tmpdir(), 'instagram-flow-recent-'));
  const output = path.join(directory, `import${path.extname(source).toLowerCase() || '.mp4'}`);
  const creationTime = new Date().toISOString();
  const cleanup = () => rm(directory, { recursive: true, force: true });
  try {
    await execute(ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-y', '-i', source, '-map', '0', '-map_metadata', '0', '-c', 'copy',
      '-metadata', `creation_time=${creationTime}`,
      '-metadata:s:v:0', `creation_time=${creationTime}`,
      '-metadata:s:a:0', `creation_time=${creationTime}`,
      output,
    ], { timeout: 60_000, windowsHide: true });
    return { path: output, cleanup };
  } catch (error) {
    await cleanup();
    throw new Error('Could not prepare the video for the recent Photos scope.', { cause: error });
  }
}
