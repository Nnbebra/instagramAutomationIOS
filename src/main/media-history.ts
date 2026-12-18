import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

export interface MediaHistoryEntry {
  profileId: string;
  path: string;
  name: string;
  hash?: string;
  fileSizeBytes?: number;
  status: 'published';
  publishedAt: string;
  verifiedOnProfile?: boolean;
}

interface MediaHistoryData {
  version: 2;
  entries: MediaHistoryEntry[];
  appliedPublicationEventIds?: string[];
}

export class MediaHistory {
  private data: MediaHistoryData = { version: 2, entries: [] };
  private readonly temporaryPath: string;
  private flushQueue: Promise<void> = Promise.resolve();
  private inFlightReservations = new Map<string, { profileId: string; expiresAt: number }>();

  constructor(private readonly filePath: string) {
    this.temporaryPath = `${filePath}.tmp`;
  }

  async initialize(): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    try {
      const raw = await readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as {
        entries?: Array<Partial<MediaHistoryEntry>>;
        appliedPublicationEventIds?: string[];
      };
      this.data = {
        version: 2,
        appliedPublicationEventIds: Array.isArray(parsed.appliedPublicationEventIds)
          ? parsed.appliedPublicationEventIds.filter((id): id is string => typeof id === 'string')
          : [],
        entries: Array.isArray(parsed.entries)
          ? parsed.entries
            .filter(entry => typeof entry.path === 'string')
            .map(entry => ({
              profileId: normalizeProfileId(entry.profileId ?? 'legacy-profile'),
              path: path.resolve(entry.path!),
              name: entry.name ?? path.basename(entry.path!),
              hash: entry.hash,
              fileSizeBytes: entry.fileSizeBytes,
              status: 'published' as const,
              publishedAt: entry.publishedAt ?? new Date(0).toISOString(),
              verifiedOnProfile: entry.verifiedOnProfile ?? false,
            }))
          : [],
      };
      await this.flush();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      await this.flush();
    }
  }

  /**
   * Temporarily claim a video for in-flight publishing on a specific device/account.
   * Prevents another device in dual mode from picking the exact same video file.
   */
  reserveVideo(filePath: string, profileId: string, ttlMs = 15 * 60 * 1000): boolean {
    this.cleanExpiredReservations();
    const key = normalizeFilename(filePath);
    const existing = this.inFlightReservations.get(key);
    if (existing && existing.profileId !== normalizeProfileId(profileId)) {
      return false; // Reserved by another device/account
    }
    this.inFlightReservations.set(key, {
      profileId: normalizeProfileId(profileId),
      expiresAt: Date.now() + ttlMs,
    });
    return true;
  }

  releaseReservation(filePath: string): void {
    this.inFlightReservations.delete(normalizeFilename(filePath));
  }

  isReservedByOther(filePath: string, currentProfileId: string): boolean {
    this.cleanExpiredReservations();
    const key = normalizeFilename(filePath);
    const existing = this.inFlightReservations.get(key);
    return Boolean(existing && existing.profileId !== normalizeProfileId(currentProfileId));
  }

  private cleanExpiredReservations(): void {
    const now = Date.now();
    for (const [key, res] of this.inFlightReservations.entries()) {
      if (res.expiresAt <= now) {
        this.inFlightReservations.delete(key);
      }
    }
  }

  isLastPublished(profileId: string, filePath: string): boolean {
    const last = this.lastEntry(profileId);
    return last !== null && normalizeFilename(last.name) === normalizeFilename(filePath);
  }

  matchesLastPublished(profileId: string, filePath: string, hash?: string): boolean {
    const last = this.lastEntry(profileId);
    if (!last) return false;
    return normalizeFilename(last.name) === normalizeFilename(filePath)
      || Boolean(hash && last.hash && hash.toLowerCase() === last.hash.toLowerCase());
  }

  hasBeenPublished(profileId: string, filePath: string, hash?: string): boolean {
    const normalizedProfileId = normalizeProfileId(profileId);
    const targetName = normalizeFilename(filePath);
    return this.data.entries.some(e => {
      if (normalizeProfileId(e.profileId) !== normalizedProfileId) return false;
      if (normalizeFilename(e.name) === targetName) return true;
      if (hash && e.hash && e.hash.toLowerCase() === hash.toLowerCase()) return true;
      return false;
    });
  }

  /**
   * Returns list of videos that have never been published to this profile.
   * Compares both file name and SHA-256 fingerprint hash.
   */
  getUnpublishedCandidates(
    profileId: string,
    availablePaths: string[],
    candidateHashes?: Record<string, string>,
  ): string[] {
    return availablePaths.filter(
      candidatePath => !this.hasBeenPublished(profileId, candidatePath, candidateHashes?.[candidatePath]),
    );
  }

  /**
   * Strictly picks the next eligible video for this profile.
   * ZERO-DUPLICATE POLICY: If all available videos have been published,
   * returns null (never recycles or re-publishes old videos).
   * Also respects in-flight reservations by concurrent devices.
   */
  pickNextEligibleVideo(
    profileId: string,
    availablePaths: string[],
    candidateHashes?: Record<string, string>,
  ): string | null {
    if (availablePaths.length === 0) return null;

    const unreservedCandidates = availablePaths.filter(
      p => !this.isReservedByOther(p, profileId),
    );
    const neverPublished = this.getUnpublishedCandidates(profileId, unreservedCandidates, candidateHashes);

    if (neverPublished.length === 0) {
      // Strict zero-duplicate policy: NEVER recycle previously published videos
      return null;
    }

    const last = this.lastEntry(profileId);
    const nonConsecutive = last
      ? neverPublished.filter(p => normalizeFilename(p) !== normalizeFilename(last.name))
      : neverPublished;

    return (nonConsecutive[0] ?? neverPublished[0])!;
  }

  publishedPaths(profileId: string): string[] {
    const normalizedProfileId = normalizeProfileId(profileId);
    return this.data.entries
      .filter(e => normalizeProfileId(e.profileId) === normalizedProfileId)
      .map(e => e.path);
  }

  publishedEntries(profileId: string): MediaHistoryEntry[] {
    const normalizedProfileId = normalizeProfileId(profileId);
    return this.data.entries.filter(e => normalizeProfileId(e.profileId) === normalizedProfileId);
  }

  async markPublished(
    profileId: string,
    filePath: string,
    meta?: { hash?: string; fileSizeBytes?: number; verifiedOnProfile?: boolean },
  ): Promise<void> {
    return this.markPublishedProjection(profileId, filePath, meta);
  }

  async markPublishedProjection(
    profileId: string,
    filePath: string,
    meta: { hash?: string; fileSizeBytes?: number; verifiedOnProfile?: boolean } = {},
    eventId = `media-history:${randomUUID()}`,
    publishedAt = new Date().toISOString(),
  ): Promise<void> {
    if (this.data.appliedPublicationEventIds?.includes(eventId)) return;
    this.releaseReservation(filePath);
    const normalizedProfileId = normalizeProfileId(profileId);
    const normalizedName = normalizeFilename(filePath);
    this.data.entries = this.data.entries.filter(entry =>
      !(
        normalizeProfileId(entry.profileId) === normalizedProfileId
        && (
          normalizeFilename(entry.name) === normalizedName
          || (meta?.hash && entry.hash && entry.hash.toLowerCase() === meta.hash.toLowerCase())
        )
      ),
    );
    this.data.entries.push({
      profileId: normalizedProfileId,
      path: path.resolve(filePath),
      name: path.basename(filePath),
      hash: meta?.hash,
      fileSizeBytes: meta?.fileSizeBytes,
      status: 'published',
      publishedAt,
      verifiedOnProfile: meta?.verifiedOnProfile ?? false,
    });
    this.data.entries = this.data.entries.slice(-500);
    this.data.appliedPublicationEventIds = [...(this.data.appliedPublicationEventIds ?? []), eventId];
    await this.flush();
  }

  private lastEntry(profileId: string): MediaHistoryEntry | null {
    const normalizedProfileId = normalizeProfileId(profileId);
    return this.data.entries
      .slice()
      .reverse()
      .find(entry => normalizeProfileId(entry.profileId) === normalizedProfileId)
      ?? null;
  }

  private async flush(): Promise<void> {
    const contents = JSON.stringify(this.data, null, 2);
    this.flushQueue = this.flushQueue.then(async () => {
      await writeFile(this.temporaryPath, contents, 'utf8');
      await rename(this.temporaryPath, this.filePath);
    });
    await this.flushQueue;
  }
}

function normalizeProfileId(profileId: string): string {
  return profileId.replace(/^@+/u, '').trim().toLocaleLowerCase();
}

function normalizeFilename(candidate: string): string {
  return path.basename(candidate).trim().toLocaleLowerCase();
}
