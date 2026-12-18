import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AccountCooldownManager } from './account-cooldown-manager.js';
import { MediaHistory } from './media-history.js';
import { replayPublicationProjectionOutbox, replayPublicationProjectionOutboxBeforeRun } from './publication-projection-outbox.js';
import { SessionStateStore } from './session-state.js';
import { VideoVault } from './video-vault.js';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

async function makeProjectionFixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'publication-outbox-'));
  roots.push(root);
  const databasePath = path.join(root, 'vault.sqlite');
  const mediaHistoryPath = path.join(root, 'media-history.json');
  const cooldownPath = path.join(root, 'cooldown.json');
  const sessionPath = path.join(root, 'session-state.json');
  const eventId = 'publication:attempt-outbox-fixture';
  const publishedAt = '2026-11-11T10:20:30.000Z';
  const payload = {
    profileId: 'outbox-profile',
    mediaPath: path.join(root, 'chosen-video.mp4'),
    mediaName: 'chosen-video.mp4',
    sha256: 'a'.repeat(64),
    fileSizeBytes: 12345,
    publishedAt,
  };
  const vault = new VideoVault(databasePath);
  await vault.initialize();
  await (vault as any).runSql(`INSERT INTO publication_projection_outbox(
    event_id,attempt_id,payload_json,created_at
  ) VALUES('${eventId}','attempt-outbox-fixture','${JSON.stringify(payload)}','${publishedAt}');`);
  const mediaHistory = new MediaHistory(mediaHistoryPath);
  await mediaHistory.initialize();
  const cooldownManager = new AccountCooldownManager(cooldownPath, 14);
  await cooldownManager.initialize();
  const sessionStateStore = new SessionStateStore(sessionPath);
  await sessionStateStore.initialize();
  await sessionStateStore.ensure('outbox-profile', publishedAt.slice(0, 10), {
    warmupTargetSeconds: 1800,
    plannedPublishMinute: null,
  });
  return { databasePath, mediaHistoryPath, cooldownPath, sessionPath, eventId, publishedAt, payload,
    vault, mediaHistory, cooldownManager, sessionStateStore };
}

describe('durable publication projection outbox', () => {
  it('recovers pending projections before a warmup-only run and stays idempotent after restart', async () => {
    const fixture = await makeProjectionFixture();
    const firstRestart = {
      videoVault: new VideoVault(fixture.databasePath),
      mediaHistory: new MediaHistory(fixture.mediaHistoryPath),
      cooldownManager: new AccountCooldownManager(fixture.cooldownPath, 14),
      sessionStateStore: new SessionStateStore(fixture.sessionPath),
    };
    await Promise.all([
      firstRestart.videoVault.initialize(),
      firstRestart.mediaHistory.initialize(),
      firstRestart.cooldownManager.initialize(),
      firstRestart.sessionStateStore.initialize(),
    ]);

    // This is the engine startup recovery path. No media-publish scenario runs
    // afterward: the next mode is pure warmup, so replay must happen before it.
    await expect(replayPublicationProjectionOutboxBeforeRun(firstRestart)).resolves.toBe(1);

    const warmupOnlyRestart = {
      videoVault: new VideoVault(fixture.databasePath),
      mediaHistory: new MediaHistory(fixture.mediaHistoryPath),
      cooldownManager: new AccountCooldownManager(fixture.cooldownPath, 14),
      sessionStateStore: new SessionStateStore(fixture.sessionPath),
    };
    await Promise.all([
      warmupOnlyRestart.videoVault.initialize(),
      warmupOnlyRestart.mediaHistory.initialize(),
      warmupOnlyRestart.cooldownManager.initialize(),
      warmupOnlyRestart.sessionStateStore.initialize(),
    ]);
    await expect(replayPublicationProjectionOutboxBeforeRun(warmupOnlyRestart)).resolves.toBe(0);

    const mediaHistoryJson = JSON.parse(await readFile(fixture.mediaHistoryPath, 'utf8')) as {
      entries: Array<{ profileId: string; publishedAt: string }>;
    };
    expect(mediaHistoryJson.entries).toHaveLength(1);
    expect(mediaHistoryJson.entries[0]).toMatchObject({ profileId: 'outbox-profile', publishedAt: fixture.publishedAt });
    expect(warmupOnlyRestart.cooldownManager.checkCooldown('outbox-profile', Date.parse(fixture.publishedAt) + 1).lastPublishedAt)
      .toBe(fixture.publishedAt);
    const session = warmupOnlyRestart.sessionStateStore.get('outbox-profile')!;
    expect(session.dailyCounters.videosPublishedCount).toBe(1);
    expect(session.actionHistoryLog.filter(action => action.eventId === fixture.eventId)).toHaveLength(1);
    expect(await warmupOnlyRestart.videoVault.getPendingPublicationProjectionEvents()).toEqual([]);
  });

  it.each(['media-history', 'cooldown', 'session-action'] as const)(
    'replays safely after a crash after %s projection but before its outbox acknowledgement',
    async failedStage => {
      const fixture = await makeProjectionFixture();
      const deps = {
        videoVault: fixture.vault,
        mediaHistory: fixture.mediaHistory,
        cooldownManager: fixture.cooldownManager,
        sessionStateStore: fixture.sessionStateStore,
      };

      await expect(replayPublicationProjectionOutbox(deps, {
        afterProjectionBeforeAck: stage => {
          if (stage === failedStage) throw new Error(`simulated crash at ${stage}`);
        },
      })).rejects.toThrow(`simulated crash at ${failedStage}`);

      // Simulate process restart: construct fresh readers from the durable files/DB.
      const restarted = {
        videoVault: new VideoVault(fixture.databasePath),
        mediaHistory: new MediaHistory(fixture.mediaHistoryPath),
        cooldownManager: new AccountCooldownManager(fixture.cooldownPath, 14),
        sessionStateStore: new SessionStateStore(fixture.sessionPath),
      };
      await Promise.all([
        restarted.videoVault.initialize(),
        restarted.mediaHistory.initialize(),
        restarted.cooldownManager.initialize(),
        restarted.sessionStateStore.initialize(),
      ]);

      await expect(replayPublicationProjectionOutbox(restarted)).resolves.toBe(1);
      await expect(replayPublicationProjectionOutbox(restarted)).resolves.toBe(0);
      expect(await restarted.videoVault.getPendingPublicationProjectionEvents()).toEqual([]);

      const mediaHistoryJson = JSON.parse(await readFile(fixture.mediaHistoryPath, 'utf8')) as {
        entries: Array<{ profileId: string; hash?: string; publishedAt: string }>;
        appliedPublicationEventIds: string[];
      };
      expect(mediaHistoryJson.entries).toHaveLength(1);
      expect(mediaHistoryJson.entries[0]).toMatchObject({ profileId: 'outbox-profile', hash: fixture.payload.sha256,
        publishedAt: fixture.publishedAt });
      expect(mediaHistoryJson.appliedPublicationEventIds).toEqual([fixture.eventId]);

      const cooldownJson = JSON.parse(await readFile(fixture.cooldownPath, 'utf8')) as {
        accounts: Record<string, { lastPublishedAt: string; nextEligibleAt: string }>;
        appliedPublicationEventIds: string[];
      };
      expect(cooldownJson.accounts['outbox-profile']?.lastPublishedAt).toBe(fixture.publishedAt);
      expect(Date.parse(cooldownJson.accounts['outbox-profile']!.nextEligibleAt) - Date.parse(fixture.publishedAt))
        .toBe(14 * 60 * 60 * 1000);
      expect(cooldownJson.appliedPublicationEventIds).toEqual([fixture.eventId]);

      const session = restarted.sessionStateStore.get('outbox-profile')!;
      expect(session.dailyCounters.videosPublishedCount).toBe(1);
      expect(session.publishDoneToday).toBe(true);
      expect(session.lastPublishedAt).toBe(fixture.publishedAt);
      expect(session.actionHistoryLog.filter(action => action.eventId === fixture.eventId)).toHaveLength(1);
    },
  );
});
