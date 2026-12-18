import path from 'node:path';
import type { MediaHistory } from './media-history.js';
import type { StartupPublicationQueueSnapshot, StartupQueueCandidateAudit } from './publication-queue-preflight.js';

type QueueHistory = Pick<MediaHistory, 'hasBeenPublished'> & Partial<Pick<MediaHistory, 'isReservedByOther'>>;

function normalizedPath(filePath: string): string {
  const absolute = path.resolve(filePath);
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute;
}

/** Prefers current-run identity evidence, then uses FIFO within the same rank. */
export function chooseLocalQueuedVideo(
  snapshot: StartupPublicationQueueSnapshot,
  audits: readonly StartupQueueCandidateAudit[],
  profileId: string,
  requestedPath: string,
  history?: QueueHistory,
  options?: { allowPhotosUnavailable?: boolean },
): string | null {
  const normalizedProfileId = profileId.replace(/^@+/u, '').trim().toLowerCase();
  const allowPhotosUnavailable = options?.allowPhotosUnavailable ?? false;
  const byId = new Map(
    audits
      .filter(audit => audit.profileId.replace(/^@+/u, '').trim().toLowerCase() === normalizedProfileId)
      .map(audit => [audit.videoId, audit]),
  );
  const candidates = snapshot.items.flatMap(({ video, sourceStatus }) => {
    const audit = byId.get(video.videoId);
    if (sourceStatus !== 'ready-for-identity-check' || !audit || audit.instagramVerdict !== 'clear'
      || audit.verdict === 'blocked' || audit.verdict === 'duplicate'
      || (!allowPhotosUnavailable && audit.verdict !== 'clear' && audit.photosVerdict !== 'match')
      || (video.targetProfileId && video.targetProfileId.replace(/^@+/u, '').trim().toLowerCase() !== normalizedProfileId)
      || normalizedPath(path.dirname(video.filePath)) !== normalizedPath(snapshot.directory)
      || history?.hasBeenPublished(normalizedProfileId, video.filePath, video.fileHashSha256)
      || history?.isReservedByOther?.(video.filePath, normalizedProfileId)) return [];
    const rank = audit.verdict === 'clear' ? 0 : audit.photosVerdict === 'match' ? 1 : 2;
    return [{ video, rank }];
  });
  const requested = requestedPath && candidates.find(({ video }) => normalizedPath(video.filePath) === normalizedPath(requestedPath));
  if (requested) return requested.video.filePath;
  candidates.sort((a, b) => a.rank - b.rank || a.video.createdAt.localeCompare(b.video.createdAt)
    || a.video.fileName.localeCompare(b.video.fileName) || a.video.videoId.localeCompare(b.video.videoId));
  return candidates[0]?.video.filePath ?? null;
}
