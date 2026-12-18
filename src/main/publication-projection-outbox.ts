import type { AccountCooldownManager } from './account-cooldown-manager.js';
import type { MediaHistory } from './media-history.js';
import type { SessionStateStore } from './session-state.js';
import type { PublicationProjectionEvent, VideoVault } from './video-vault.js';

export type PublicationProjectionStage = 'media-history' | 'cooldown' | 'session-action';
export interface PublicationProjectionReplayOptions {
  /** Test seam invoked after an idempotent projection write and before its SQLite ack. */
  afterProjectionBeforeAck?: (stage: PublicationProjectionStage, event: PublicationProjectionEvent) => void | Promise<void>;
}

/**
 * Replays projections from the durable VideoVault outbox. Every projection
 * stores the event ID atomically with its own write, so a crash between that
 * write and the SQLite ack is safe to replay.
 */
export async function replayPublicationProjectionOutbox(input: {
  videoVault: VideoVault;
  mediaHistory: MediaHistory;
  cooldownManager: AccountCooldownManager;
  sessionStateStore: SessionStateStore;
}, options: PublicationProjectionReplayOptions = {}): Promise<number> {
  const events = await input.videoVault.getPendingPublicationProjectionEvents();
  let completed = 0;
  for (const event of events) {
    const publishedTimestampMs = Date.parse(event.publishedAt);
    if (!Number.isFinite(publishedTimestampMs) || !event.eventId || !event.profileId || !event.mediaPath) {
      throw new Error(`Publication projection event ${event.eventId || '(missing id)'} has malformed payload.`);
    }

    if (!event.applied['media-history']) {
      await input.mediaHistory.markPublishedProjection(event.profileId, event.mediaPath, {
        hash: event.sha256,
        fileSizeBytes: event.fileSizeBytes,
        verifiedOnProfile: true,
      }, event.eventId, event.publishedAt);
      await options.afterProjectionBeforeAck?.('media-history', event);
      await input.videoVault.markPublicationProjectionApplied(event.eventId, 'media-history');
    }

    if (!event.applied.cooldown) {
      await input.cooldownManager.recordPublicationProjection(event.eventId, event.profileId, event.mediaPath, {
        verifiedOnProfile: true,
        dualAiBound: true,
        hash: event.sha256,
      }, publishedTimestampMs);
      await options.afterProjectionBeforeAck?.('cooldown', event);
      await input.videoVault.markPublicationProjectionApplied(event.eventId, 'cooldown');
    }

    if (!event.applied['session-action']) {
      await input.sessionStateStore.recordAction(event.profileId, 'PUBLISH', event.mediaName, {
        eventId: event.eventId,
        timestamp: event.publishedAt,
      });
      await options.afterProjectionBeforeAck?.('session-action', event);
      await input.videoVault.markPublicationProjectionApplied(event.eventId, 'session-action');
    }
    completed += 1;
  }
  return completed;
}

/**
 * Initialize the singleton account-cooldown store and replay pending durable
 * publication projections before an automation run begins. Callers must have
 * already initialized MediaHistory and SessionStateStore at application boot.
 */
export async function replayPublicationProjectionOutboxBeforeRun(input: {
  videoVault: VideoVault;
  mediaHistory: MediaHistory;
  cooldownManager: AccountCooldownManager;
  sessionStateStore: SessionStateStore;
}): Promise<number> {
  await input.cooldownManager.initialize();
  return replayPublicationProjectionOutbox(input);
}
