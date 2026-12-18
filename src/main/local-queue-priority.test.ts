import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { chooseLocalQueuedVideo } from './local-queue-priority.js';
import type { StartupQueueCandidateAudit } from './publication-queue-preflight.js';

const directory = path.resolve('queue');
const profileId = 'wexblood3';
const video = (videoId: string, createdAt: string, targetProfileId?: string) => ({
  sourceStatus: 'ready-for-identity-check' as const,
  reason: 'ready',
  video: {
    id: 1, videoId, fileName: videoId + '.mov', filePath: path.join(directory, videoId + '.mov'),
    fileSizeBytes: 123, fileHashSha256: videoId, durationSeconds: 30, durationLabel: '0:30',
    width: 1080, height: 1920, rotationDegrees: null, geometrySource: 'ffmpeg' as const,
    visualHash: '', squareVisualHash: '', colorSignature: [], frameFingerprints: [],
    status: 'queued' as const, uploadedVia: 'filesystem', createdAt, targetProfileId,
  },
});
const first = video('first', '2026-12-01T22:00:00Z');
const next = video('next', '2026-12-02T22:00:00Z');
const forAnother = video('another', '2026-11-30T22:00:00Z', 'wexbloodsoftware');
const snapshot = {
  runId: 'run', deviceId: 'iphone', directory, capturedAt: '2026-12-03T22:00:00Z',
  importedCount: 3, generationSha256: '', items: [next, first, forAnother],
};
const audit = (videoId: string, patch: Partial<StartupQueueCandidateAudit> = {}): StartupQueueCandidateAudit => ({
  videoId, profileId, verdict: 'unknown', reason: '', photosVerdict: 'match',
  instagramVerdict: 'clear', pickerStatus: 'pending', ...patch,
});

describe('local publication queue priority', () => {
  it('prefers stronger evidence and uses FIFO to break ties', () => {
    expect(chooseLocalQueuedVideo(snapshot, [audit('first'), audit('next'), audit('another')], profileId, '')).toBe(first.video.filePath);
    expect(chooseLocalQueuedVideo(snapshot, [
      audit('first'), audit('next', { verdict: 'clear', pickerStatus: 'linked' }),
    ], profileId, '')).toBe(next.video.filePath);
  });

  it('honors an eligible explicit choice and rejects duplicates and other-account reservations', () => {
    const audits = [audit('first'), audit('next'), audit('another')];
    expect(chooseLocalQueuedVideo(snapshot, audits, profileId, next.video.filePath)).toBe(next.video.filePath);
    const alreadyPublished = vi.fn((_id, _file, hash) => hash === 'next');
    expect(chooseLocalQueuedVideo(snapshot, audits, profileId, next.video.filePath, { hasBeenPublished: alreadyPublished })).toBe(first.video.filePath);
    expect(chooseLocalQueuedVideo(snapshot, [audit('first', { instagramVerdict: 'unknown' }), audit('next')], profileId, '', {
      hasBeenPublished: () => false, isReservedByOther: () => true,
    })).toBeNull();
  });

  it('normalizes profile IDs and gates Photos-unavailable candidates by USB import allowance', () => {
    const audits = [
      audit('first', { profileId: '@WexBlood3', photosVerdict: 'unavailable', verdict: 'unknown' }),
      audit('next', { profileId: 'wexblood3', photosVerdict: 'match', verdict: 'unknown' }),
    ];
    expect(chooseLocalQueuedVideo(snapshot, audits, '@WexBlood3', '')).toBe(next.video.filePath);
    expect(chooseLocalQueuedVideo(snapshot, [audits[0]!], '@WexBlood3', first.video.filePath)).toBeNull();
    expect(chooseLocalQueuedVideo(snapshot, [audits[0]!], '@WexBlood3', first.video.filePath, undefined, {
      allowPhotosUnavailable: true,
    })).toBe(first.video.filePath);
  });
});
