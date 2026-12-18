import { mkdir, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { MediaQueueItem } from '../shared/types.js';

const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.m4v']);

export function resolveMediaQueueDirectory(defaultDirectory = 'video-queue'): string {
  return path.resolve(process.env.TRAFFIC_AUTOMATION_MEDIA_QUEUE_DIRECTORY?.trim() || defaultDirectory);
}

export async function ensureMediaQueue(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true });
}

export async function listMediaQueue(
  directory: string,
  publishedPaths = new Set<string>(),
): Promise<MediaQueueItem[]> {
  await ensureMediaQueue(directory);
  const entries = await readdir(directory, { withFileTypes: true });
  const files = entries.filter(entry =>
    entry.isFile() && VIDEO_EXTENSIONS.has(path.extname(entry.name).toLowerCase()),
  );

  const items = await Promise.all(files.map(async entry => {
    const filePath = path.join(directory, entry.name);
    const details = await stat(filePath);
    return {
      name: entry.name,
      path: filePath,
      sizeBytes: details.size,
      modifiedAt: details.mtime.toISOString(),
      status: publishedPaths.has(filePath.toLocaleLowerCase()) ? 'published' : 'queued',
    } satisfies MediaQueueItem;
  }));

  return items.sort((left, right) => left.modifiedAt.localeCompare(right.modifiedAt));
}
