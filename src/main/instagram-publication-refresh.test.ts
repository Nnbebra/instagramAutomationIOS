import { describe, expect, it, vi } from 'vitest';
import { refreshInstagramInventoryAndCheckCandidate } from './instagram-publication-refresh.js';

function makeVault(verdict: 'clear' | 'duplicate' | 'unknown' = 'clear') {
  const duplicateCheck = {
    verdict,
    reason: `inventory says ${verdict}`,
    matchedIdentifier: verdict === 'duplicate' ? 'existing-post-id' : undefined,
    evidence: { algorithm: 'temporal-dhash-phash-v3' },
  };
  return {
    duplicateCheck,
    checkTemporalDuplicateForProfile: vi.fn(async (_profile: string, _candidate: unknown, _options: unknown) => duplicateCheck),
    recordInstagramDuplicateGateAudit: vi.fn(async (_audit: unknown) => undefined),
  };
}

describe('fresh Instagram inventory before media picker', () => {
  const baseInput = {
    profileId: '@MyAccount',
    runId: 'run-current',
    deviceId: 'ipad-udid',
    attemptId: 'attempt-1',
    sourceVideoSha256: 'a'.repeat(64),
    sourceLocator: 'video-opaque-id',
    candidate: { sha256: 'b'.repeat(64), durationSeconds: 12, frames: [], coverage: 'complete' as const },
  };

  it('uses a newly refreshed, exact-profile generation for duplicate check and persisted gate evidence', async () => {
    const videoVault = makeVault();
    const refreshProfileInventory = vi.fn(async (profile: string) => ({ profileId: profile, inventoryRunId: 'fresh-generation' }));
    const result = await refreshInstagramInventoryAndCheckCandidate({
      ...baseInput,
      videoVault: videoVault as never,
      refreshProfileInventory,
    });

    expect(refreshProfileInventory).toHaveBeenCalledWith('myaccount');
    expect(videoVault.checkTemporalDuplicateForProfile).toHaveBeenCalledWith('myaccount', baseInput.candidate, {
      requiredInventoryRunId: 'fresh-generation',
      maxInventoryAgeMs: 10 * 60_000,
    });
    expect(videoVault.recordInstagramDuplicateGateAudit).toHaveBeenCalledWith(expect.objectContaining({
      profileId: 'myaccount', runId: 'run-current', deviceId: 'ipad-udid',
      attemptId: 'attempt-1', phase: 'candidate', verdict: 'clear',
      sourceVideoSha256: baseInput.sourceVideoSha256, contentSha256: baseInput.candidate.sha256,
    }));
    expect(result).toEqual({ inventoryRunId: 'fresh-generation', duplicateCheck: videoVault.duplicateCheck });
  });

  it('records an ambiguous or duplicate verdict and returns it for the caller to block', async () => {
    const videoVault = makeVault('duplicate');
    const result = await refreshInstagramInventoryAndCheckCandidate({
      ...baseInput,
      videoVault: videoVault as never,
      refreshProfileInventory: async profile => ({ profileId: profile, inventoryRunId: 'fresh-generation' }),
    });
    expect(result.duplicateCheck.verdict).toBe('duplicate');
    expect(videoVault.recordInstagramDuplicateGateAudit).toHaveBeenCalledWith(expect.objectContaining({
      verdict: 'duplicate', matchedIdentifier: 'existing-post-id',
    }));
  });

  it('reuses a verified current-run generation and refreshes it when the vault cannot clear it', async () => {
    const vault = makeVault();
    const refreshProfileInventory = vi.fn(async (profile: string) => ({ profileId: profile, inventoryRunId: 'refreshed' }));
    const input = { ...baseInput, videoVault: vault as never, currentRunInventoryId: 'current', refreshProfileInventory };
    const first = await refreshInstagramInventoryAndCheckCandidate(input);
    expect(first.inventoryRunId).toBe('current');
    expect(refreshProfileInventory).not.toHaveBeenCalled();
    expect(vault.checkTemporalDuplicateForProfile).toHaveBeenLastCalledWith('myaccount', baseInput.candidate,
      { requiredInventoryRunId: 'current', maxInventoryAgeMs: 5 * 60_000 });

    vault.checkTemporalDuplicateForProfile.mockResolvedValueOnce({ ...vault.duplicateCheck, verdict: 'unknown' });
    const second = await refreshInstagramInventoryAndCheckCandidate(input);
    expect(second.inventoryRunId).toBe('refreshed');
    expect(refreshProfileInventory).toHaveBeenCalledTimes(1);
  });

  it('blocks incomplete refresh wiring and any account mismatch before querying the matcher', async () => {
    const missingVault = makeVault();
    await expect(refreshInstagramInventoryAndCheckCandidate({ ...baseInput, videoVault: missingVault as never }))
      .rejects.toThrow(/fresh account inventory callback/u);

    const wrongProfileVault = makeVault();
    await expect(refreshInstagramInventoryAndCheckCandidate({
      ...baseInput,
      videoVault: wrongProfileVault as never,
      refreshProfileInventory: async () => ({ profileId: 'other-account', inventoryRunId: 'fresh-generation' }),
    })).rejects.toThrow(/belongs to @other-account/u);
    expect(wrongProfileVault.checkTemporalDuplicateForProfile).not.toHaveBeenCalled();
  });
});
