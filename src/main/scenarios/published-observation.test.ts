import { describe, expect, it } from 'vitest';
import { findUniquePublishedObservation } from './publish-dialog-handler.js';
import type { InstagramInventoryResult } from '../instagram-profile-inventory.js';

const frames = ['0123456789abcdef', 'fedcba9876543210', '0f0f0f0f0f0f0f0f']
  .map((hash, atSeconds) => ({ atSeconds, hash, informative: true }));
const source = { frames, coverage: 'complete' as const };
const observation = { observationId: 'observation-1', platformPostId: 'post-1',
  surface: 'profile-reels-tab' as const, fingerprintStatus: 'collected' as const, frameFingerprints: frames };
const inventory: InstagramInventoryResult = { profileId: 'target', coverage: 'complete', reason: '',
  expectedVideoCount: 1, observedGridCount: 1, observations: [observation] };

describe('post-Share content selection', () => {
  it('requires a single matching content observation in a complete inventory', () => {
    expect(findUniquePublishedObservation(source, inventory)).toBe('observation-1');
    expect(findUniquePublishedObservation(source, { ...inventory, coverage: 'partial' })).toBeNull();
    expect(findUniquePublishedObservation(source, { ...inventory, observations: [observation, { ...observation, observationId: 'other' }] })).toBeNull();
    expect(findUniquePublishedObservation(source, { ...inventory, observations: [observation, { ...observation, observationId: 'unreadable', fingerprintStatus: 'unavailable', frameFingerprints: [] }] })).toBeNull();
  });
});
