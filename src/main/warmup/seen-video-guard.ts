const MAX_SEEN_FINGERPRINTS = 120;

export interface SeenVideoEntry {
  fingerprint: string;
  seenAtMs: number;
  engaged: boolean;
}

/**
 * Per-session ring buffer of watched/engaged Reel & Search video fingerprints.
 * Prevents the bot from re-watching or re-liking a video if iOS or Instagram
 * lands back on an already-seen card.
 */
export class SeenVideoGuard {
  private readonly entries = new Map<string, SeenVideoEntry>();
  private readonly maxEntries: number;

  constructor(maxEntries: number = MAX_SEEN_FINGERPRINTS) {
    this.maxEntries = Math.max(20, maxEntries);
  }

  hasSeen(fingerprint: string | null | undefined): boolean {
    if (!fingerprint) return false;
    return this.entries.has(fingerprint);
  }

  wasEngaged(fingerprint: string | null | undefined): boolean {
    if (!fingerprint) return false;
    return this.entries.get(fingerprint)?.engaged === true;
  }

  markSeen(fingerprint: string | null | undefined, engaged = false): void {
    if (!fingerprint) return;
    const prev = this.entries.get(fingerprint);
    if (prev) {
      this.entries.delete(fingerprint);
    }
    this.entries.set(fingerprint, {
      fingerprint,
      seenAtMs: Date.now(),
      engaged: engaged || prev?.engaged === true,
    });
    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
    }
  }

  size(): number {
    return this.entries.size;
  }

  clear(): void {
    this.entries.clear();
  }
}

const sessionGuardsByProfile = new Map<string, SeenVideoGuard>();

export function getSeenVideoGuardForProfile(profileId?: string | null): SeenVideoGuard {
  const key = (profileId || 'default').replace(/^@+/u, '').trim().toLowerCase() || 'default';
  let guard = sessionGuardsByProfile.get(key);
  if (!guard) {
    guard = new SeenVideoGuard();
    sessionGuardsByProfile.set(key, guard);
  }
  return guard;
}

export function resetSeenVideoGuardForProfile(profileId?: string | null): void {
  const key = (profileId || 'default').replace(/^@+/u, '').trim().toLowerCase() || 'default';
  sessionGuardsByProfile.delete(key);
}

/**
 * Checks whether the currently visible Reel/Search video in XML is already liked.
 */
export function isCurrentReelLikedInXml(xml: string): boolean {
  if (!xml) return false;
  return (
    /name="unlike-button"[^>]*visible="true"/iu.test(xml) ||
    /visible="true"[^>]*name="unlike-button"/iu.test(xml) ||
    /label="[^"]*(?:отменить отметку|отметка «нравится» поставлена|unlike)[^"]*"[^>]*visible="true"/iu.test(xml) ||
    /name="(?:ufi-)?like-button"[^>]*(?:value="1"|selected="true"|selected="1")[^>]*visible="true"/iu.test(xml)
  );
}
