import { describe, expect, it } from 'vitest';
import type { DuplicateGateAuditSummary, MediaPreflightStatus } from '../../shared/types';
import { formatDuplicateGateAuditSummary, getMediaPreflightBanner } from './media-preflight-view-model';

const readyStatus = (): MediaPreflightStatus => ({
  deviceId: 'device', deviceModel: 'iphone-7-plus', profileId: 'profile', stage: 'ready',
  photosCoverage: 'complete', photosProcessed: 20, photosTotal: 20,
  photosScope: { kind: 'recent-videos', count: 20 },
  instagramCoverage: 'complete', instagramProcessed: 8, instagramTotal: 8,
  duplicateVerdict: 'clear', reason: null, updatedAt: '2026-11-12T00:00:00.000Z',
});

describe('media preflight banner', () => {
  it('returns no banner when there is no media preflight', () => {
    expect(getMediaPreflightBanner([])).toBeNull();
  });

  it('describes a complete pass while keeping final Share authority explicit', () => {
    expect(getMediaPreflightBanner([readyStatus()])).toEqual({
      state: 'verified', text: 'Сверка пройдена; разрешение проверяется повторно перед Share',
    });
  });

  it('reports duplicate and ambiguous results as blocked', () => {
    expect(getMediaPreflightBanner([{ ...readyStatus(), duplicateVerdict: 'duplicate' }])).toMatchObject({ state: 'blocked' });
    expect(getMediaPreflightBanner([{ ...readyStatus(), duplicateVerdict: 'unknown' }])).toMatchObject({ state: 'blocked' });
  });

  it('requires every configured device to be complete before showing verified', () => {
    expect(getMediaPreflightBanner([readyStatus(), { ...readyStatus(), deviceId: 'ipad', photosCoverage: 'partial' }]))
      .toMatchObject({ state: 'blocked' });
    expect(getMediaPreflightBanner([{ ...readyStatus(), stage: 'instagram-history', duplicateVerdict: 'pending' }]))
      .toMatchObject({ state: 'pending' });
  });
});

describe('duplicate gate audit summary', () => {
  it('renders concise matcher evidence without exposing internal fingerprints', () => {
    const audit: DuplicateGateAuditSummary = {
      gateId: 'gate-1', attemptId: 'attempt-1', profileId: 'creator', runId: 'run-1', deviceId: 'ipad',
      phase: 'pre-share', verdict: 'clear', algorithmVersion: 'temporal-v4', reason: 'Complete history differs.',
      recordedAt: '2026-11-12T12:00:00.000Z', matcher: { inventoryCoverage: 'complete', inventoryObservedItems: 7,
        comparedItems: 7, matches: 0, different: 7, unavailable: 0, ambiguous: 0 },
    };
    expect(formatDuplicateGateAuditSummary(audit)).toBe('7 сравнений · 0 совпадений · 7 различий · история Instagram: complete (7 видео)');
    expect(JSON.stringify(audit)).not.toMatch(/hash|fingerprint|sha256/iu);
  });
});
