import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';

export interface VideoFingerprint {
  path: string;
  fileName: string;
  sha256: string;
  sizeBytes: number;
  modifiedTimeMs: number;
}

const fingerprintCache = new Map<string, VideoFingerprint>();

/**
 * Computes a deterministic SHA-256 hash of a video file using streaming I/O.
 * Uses an in-memory cache keyed by path + mtime + size to avoid repeated disk reads.
 */
export async function getVideoFingerprint(filePath: string): Promise<VideoFingerprint> {
  const resolvedPath = path.resolve(filePath);
  const fileStat = await stat(resolvedPath);

  const cached = fingerprintCache.get(resolvedPath);
  if (
    cached &&
    cached.sizeBytes === fileStat.size &&
    cached.modifiedTimeMs === fileStat.mtimeMs
  ) {
    return cached;
  }

  const sha256 = await computeFileSha256(resolvedPath);
  const fingerprint: VideoFingerprint = {
    path: resolvedPath,
    fileName: path.basename(resolvedPath),
    sha256,
    sizeBytes: fileStat.size,
    modifiedTimeMs: fileStat.mtimeMs,
  };

  fingerprintCache.set(resolvedPath, fingerprint);
  return fingerprint;
}

/**
 * Computes SHA-256 for a file via streaming to prevent memory spikes.
 */
function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);

    stream.on('data', chunk => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

/**
 * Clears the internal fingerprint cache (useful for tests or hot reloads).
 */
export function clearFingerprintCache(): void {
  fingerprintCache.clear();
}
