import { readdir, stat, unlink } from 'node:fs/promises';
import path from 'node:path';

export interface PruneResult {
  deletedCount: number;
  freedBytes: number;
  errors: string[];
}

const PROTECTED_EXTENSIONS = new Set(['.db', '.sqlite', '.sqlite3', '.json', '.env', '.ts', '.js']);

/**
 * Sweeps temporary artifacts, screenshots, and old run logs to ensure
 * multi-day 24/7 unattended execution never exhausts server disk space.
 */
export async function pruneOldArtifacts(
  dirs: string[],
  maxAgeHours = 48,
  maxFilesPerDir = 1500,
): Promise<PruneResult> {
  const result: PruneResult = {
    deletedCount: 0,
    freedBytes: 0,
    errors: [],
  };

  const cutoffMs = Date.now() - maxAgeHours * 60 * 60 * 1000;

  for (const dir of dirs) {
    try {
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      const fileStats: Array<{ fullPath: string; mtimeMs: number; size: number }> = [];

      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const ext = path.extname(entry.name).toLowerCase();
        if (PROTECTED_EXTENSIONS.has(ext)) continue;

        const fullPath = path.join(dir, entry.name);
        try {
          const s = await stat(fullPath);
          fileStats.push({ fullPath, mtimeMs: s.mtimeMs, size: s.size });
        } catch {
          // ignore stat error
        }
      }

      // Sort oldest first
      fileStats.sort((a, b) => a.mtimeMs - b.mtimeMs);

      for (let i = 0; i < fileStats.length; i++) {
        const item = fileStats[i];
        if (!item) continue;
        const isExpired = item.mtimeMs < cutoffMs;
        const isExcess = fileStats.length - i > maxFilesPerDir;

        if (isExpired || isExcess) {
          try {
            await unlink(item.fullPath);
            result.deletedCount += 1;
            result.freedBytes += item.size;
          } catch (delErr) {
            result.errors.push(`Failed to delete ${item.fullPath}: ${String(delErr)}`);
          }
        }
      }
    } catch (dirErr) {
      result.errors.push(`Failed to process dir ${dir}: ${String(dirErr)}`);
    }
  }

  return result;
}

/**
 * Starts a background periodic sweeper that unrefs its timer to not block process shutdown.
 */
export function startArtifactSweeper(
  dirs: string[],
  intervalHours = 6,
  maxAgeHours = 48,
): () => void {
  const runSweep = (): void => {
    pruneOldArtifacts(dirs, maxAgeHours).catch(() => {});
  };

  // Run initial sweep after a short 15s warm-up
  const initialTimer = setTimeout(runSweep, 15_000);
  if (typeof initialTimer.unref === 'function') initialTimer.unref();

  const intervalMs = intervalHours * 60 * 60 * 1000;
  const intervalTimer = setInterval(runSweep, intervalMs);
  if (typeof intervalTimer.unref === 'function') intervalTimer.unref();

  return () => {
    clearTimeout(initialTimer);
    clearInterval(intervalTimer);
  };
}
