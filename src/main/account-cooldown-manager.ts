import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const DEFAULT_COOLDOWN_HOURS = 14;
const DEFAULT_COOLDOWN_MS = DEFAULT_COOLDOWN_HOURS * 60 * 60 * 1000;

export interface AccountCooldownEntry {
  profileId: string;
  lastPublishedAt: string; // ISO 8601 UTC string
  cooldownHours: number;
  nextEligibleAt: string; // ISO 8601 UTC string
  verified: boolean;
  mediaPath?: string;
  details?: Record<string, unknown>;
}

interface CooldownStorageData {
  version: 1;
  accounts: Record<string, AccountCooldownEntry>;
  appliedPublicationEventIds?: string[];
}

export interface AccountCooldownStatus {
  profileId: string;
  onCooldown: boolean;
  remainingMs: number;
  remainingHours: number;
  remainingMinutes: number;
  formattedRemaining: string;
  lastPublishedAt: string | null;
  nextEligibleAt: string | null;
  message: string;
}

export class AccountOnCooldownError extends Error {
  constructor(
    public readonly profileId: string,
    public readonly status: AccountCooldownStatus,
  ) {
    super(
      `[Account Cooldown] ⏳ Аккаунт @${profileId} находится на 14-часовом кулдауне публикации (осталось ${status.formattedRemaining}, до ${status.nextEligibleAt}). Публикация заблокирована во избежание спама.`,
    );
    this.name = 'AccountOnCooldownError';
  }
}

export class AccountCooldownManager {
  private data: CooldownStorageData = { version: 1, accounts: {}, appliedPublicationEventIds: [] };
  private readonly storagePath: string;
  private readonly temporaryPath: string;
  private flushQueue: Promise<void> = Promise.resolve();
  private readonly cooldownHours: number;
  private initialized = false;

  constructor(
    storagePath?: string,
    cooldownHours: number = DEFAULT_COOLDOWN_HOURS,
  ) {
    this.storagePath = storagePath ?? path.join(process.cwd(), 'data', 'account-cooldowns.json');
    this.temporaryPath = `${this.storagePath}.tmp`;
    this.cooldownHours = cooldownHours;
  }

  public async initialize(existingMediaHistoryPath?: string): Promise<void> {
    if (this.initialized) return;
    await mkdir(path.dirname(this.storagePath), { recursive: true });
    let loaded = false;

    try {
      const raw = await readFile(this.storagePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<CooldownStorageData>;
      if (parsed && parsed.accounts && typeof parsed.accounts === 'object') {
        this.data = {
          version: 1,
          accounts: parsed.accounts as Record<string, AccountCooldownEntry>,
          appliedPublicationEventIds: Array.isArray(parsed.appliedPublicationEventIds)
            ? parsed.appliedPublicationEventIds.filter((id): id is string => typeof id === 'string')
            : [],
        };
        loaded = true;
      }
    } catch {
      /* file does not exist yet */
    }

    // If cooldown file is empty or newly created, bootstrap from media-history.json if available
    if (!loaded && existingMediaHistoryPath) {
      await this.bootstrapFromMediaHistory(existingMediaHistoryPath).catch(() => {});
    }
    this.initialized = true;
  }

  /**
   * Reads media-history.json and restores cooldowns based on the most recent publishedAt
   * timestamps of each account.
   */
  public async bootstrapFromMediaHistory(mediaHistoryPath: string): Promise<void> {
    try {
      const raw = await readFile(mediaHistoryPath, 'utf8');
      const parsed = JSON.parse(raw) as { entries?: Array<{ profileId?: string; publishedAt?: string; verifiedOnProfile?: boolean; path?: string }> };
      if (!Array.isArray(parsed.entries)) return;

      const latestPerProfile: Record<string, { publishedAt: string; verifiedOnProfile?: boolean; path?: string }> = {};

      for (const entry of parsed.entries) {
        if (!entry.profileId || !entry.publishedAt) continue;
        const normId = normalizeProfileId(entry.profileId);
        const existing = latestPerProfile[normId];
        if (!existing || Date.parse(entry.publishedAt) > Date.parse(existing.publishedAt)) {
          latestPerProfile[normId] = {
            publishedAt: entry.publishedAt,
            verifiedOnProfile: entry.verifiedOnProfile,
            path: entry.path,
          };
        }
      }

      for (const [normId, item] of Object.entries(latestPerProfile)) {
        if (!this.data.accounts[normId]) {
          const publishedTimestamp = Date.parse(item.publishedAt);
          if (!Number.isNaN(publishedTimestamp)) {
            const nextEligibleMs = publishedTimestamp + this.cooldownHours * 3600 * 1000;
            this.data.accounts[normId] = {
              profileId: normId,
              lastPublishedAt: new Date(publishedTimestamp).toISOString(),
              cooldownHours: this.cooldownHours,
              nextEligibleAt: new Date(nextEligibleMs).toISOString(),
              verified: item.verifiedOnProfile ?? true,
              mediaPath: item.path,
            };
          }
        }
      }

      await this.flush();
    } catch {
      /* ignore read errors */
    }
  }

  /**
   * Checks whether the account is currently on publication cooldown.
   * Compares the PC system wall-clock (Date.now()) with the persistent UTC nextEligibleAt.
   * Resilient to app restarts and PC shutdown: elapsed time continues naturally.
   */
  public checkCooldown(profileId: string, currentTimestampMs: number = Date.now()): AccountCooldownStatus {
    const normId = normalizeProfileId(profileId);
    const entry = this.data.accounts[normId];

    if (!entry) {
      return {
        profileId: normId,
        onCooldown: false,
        remainingMs: 0,
        remainingHours: 0,
        remainingMinutes: 0,
        formattedRemaining: '0м',
        lastPublishedAt: null,
        nextEligibleAt: null,
        message: `Аккаунт @${normId} готов к публикации (кулдаун не активен)`,
      };
    }

    const nextEligibleMs = Date.parse(entry.nextEligibleAt);
    const remainingMs = Math.max(0, nextEligibleMs - currentTimestampMs);
    const onCooldown = remainingMs > 0;

    const remainingMinutesTotal = Math.ceil(remainingMs / 60_000);
    const remainingHours = Math.floor(remainingMinutesTotal / 60);
    const remainingMinutes = remainingMinutesTotal % 60;
    const formattedRemaining = formatRemaining(remainingHours, remainingMinutes);

    return {
      profileId: normId,
      onCooldown,
      remainingMs,
      remainingHours,
      remainingMinutes,
      formattedRemaining,
      lastPublishedAt: entry.lastPublishedAt,
      nextEligibleAt: entry.nextEligibleAt,
      message: onCooldown
        ? `Аккаунт @${normId} на 14-часовом кулдауне (осталось ${formattedRemaining}, до ${entry.nextEligibleAt})`
        : `Аккаунт @${normId} готов к публикации (14-часовой кулдаун истёк)`,
    };
  }

  /**
   * Throws AccountOnCooldownError if the account is currently on cooldown.
   */
  public assertCanPublish(profileId: string, currentTimestampMs: number = Date.now()): void {
    const status = this.checkCooldown(profileId, currentTimestampMs);
    if (status.onCooldown) {
      throw new AccountOnCooldownError(profileId, status);
    }
  }

  /**
   * Records a confirmed successful publication for this account.
   * Starts the 14-hour persistent cooldown timer anchored to the host PC system time.
   */
  public async recordPublication(
    profileId: string,
    mediaPath?: string,
    details?: Record<string, unknown>,
    publishedTimestampMs: number = Date.now(),
  ): Promise<AccountCooldownEntry> {
    const normId = normalizeProfileId(profileId);
    const nextEligibleMs = publishedTimestampMs + this.cooldownHours * 3600 * 1000;

    const entry: AccountCooldownEntry = {
      profileId: normId,
      lastPublishedAt: new Date(publishedTimestampMs).toISOString(),
      cooldownHours: this.cooldownHours,
      nextEligibleAt: new Date(nextEligibleMs).toISOString(),
      verified: true,
      mediaPath,
      details,
    };

    this.data.accounts[normId] = entry;
    await this.flush();
    return entry;
  }

  public async recordPublicationProjection(
    eventId: string,
    profileId: string,
    mediaPath: string,
    details: Record<string, unknown>,
    publishedTimestampMs: number,
  ): Promise<AccountCooldownEntry> {
    if (!Number.isFinite(publishedTimestampMs)) throw new Error('Publication event timestamp is invalid.');
    if (this.data.appliedPublicationEventIds?.includes(eventId)) {
      const existing = this.data.accounts[normalizeProfileId(profileId)];
      if (!existing) throw new Error(`Applied publication event ${eventId} has no cooldown entry.`);
      return existing;
    }
    const normId = normalizeProfileId(profileId);
    const nextEligibleMs = publishedTimestampMs + this.cooldownHours * 3600 * 1000;
    const entry: AccountCooldownEntry = {
      profileId: normId,
      lastPublishedAt: new Date(publishedTimestampMs).toISOString(),
      cooldownHours: this.cooldownHours,
      nextEligibleAt: new Date(nextEligibleMs).toISOString(),
      verified: true,
      mediaPath,
      details,
    };
    this.data.accounts[normId] = entry;
    this.data.appliedPublicationEventIds = [...(this.data.appliedPublicationEventIds ?? []), eventId];
    await this.flush();
    return entry;
  }

  /**
   * Resets or clears the cooldown for an account (useful for testing or manual override).
   */
  public async clearCooldown(profileId: string): Promise<void> {
    const normId = normalizeProfileId(profileId);
    delete this.data.accounts[normId];
    await this.flush();
  }

  /**
   * Returns cooldown statuses for all tracked accounts.
   */
  public getAllCooldownStatus(currentTimestampMs: number = Date.now()): AccountCooldownStatus[] {
    return Object.keys(this.data.accounts).map(id => this.checkCooldown(id, currentTimestampMs));
  }

  private async flush(): Promise<void> {
    const contents = JSON.stringify(this.data, null, 2);
    this.flushQueue = this.flushQueue.then(async () => {
      await writeFile(this.temporaryPath, contents, 'utf8');
      await rename(this.temporaryPath, this.storagePath);
    });
    await this.flushQueue;
  }
}

export function normalizeProfileId(profileId: string): string {
  return profileId.replace(/^@+/u, '').trim().toLocaleLowerCase();
}

export function formatRemaining(hours: number, minutes: number): string {
  if (hours <= 0 && minutes <= 0) return '0м';
  if (hours > 0 && minutes > 0) return `${hours}ч ${minutes}м`;
  if (hours > 0) return `${hours}ч`;
  return `${minutes}м`;
}

// Singleton instance for global process usage
let globalCooldownManager: AccountCooldownManager | null = null;

export function getAccountCooldownManager(): AccountCooldownManager {
  if (!globalCooldownManager) {
    globalCooldownManager = new AccountCooldownManager();
  }
  return globalCooldownManager;
}
