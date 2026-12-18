import { randomUUID } from 'node:crypto';
import { MEDIA_IDENTITY_ALGORITHM, type MediaIdentityInput } from './media-identity.js';
import type { VideoVault } from './video-vault.js';

export const MAX_PUBLICATION_INVENTORY_AGE_MS = 10 * 60_000;

export type InstagramProfileInventoryRefresh = (profileId: string) => Promise<{
  profileId: string;
  inventoryRunId: string;
}>;

/**
 * Checks the resolved source before entering the picker. When the caller
 * supplies a generation already bound to this run and account, SQLite still
 * verifies that it is the latest complete inventory and sufficiently recent.
 * The final pre-Share gate checks the chosen generation again.
 */
export async function refreshInstagramInventoryAndCheckCandidate(input: {
  videoVault: VideoVault;
  refreshProfileInventory?: InstagramProfileInventoryRefresh;
  currentRunInventoryId?: string;
  profileId: string;
  runId: string;
  deviceId: string;
  attemptId?: string;
  sourceVideoSha256: string;
  sourceLocator: string;
  candidate: MediaIdentityInput;
}): Promise<{
  inventoryRunId: string;
  duplicateCheck: Awaited<ReturnType<VideoVault['checkTemporalDuplicateForProfile']>>;
}> {
  const expectedProfile = normalizeProfile(input.profileId);
  if (!expectedProfile) throw new Error('[Instagram Preflight] An exact target account is required.');
  const check = (inventoryRunId: string, maxInventoryAgeMs: number) =>
    input.videoVault.checkTemporalDuplicateForProfile(expectedProfile, input.candidate,
      { requiredInventoryRunId: inventoryRunId, maxInventoryAgeMs });
  let inventoryRunId = input.currentRunInventoryId?.trim() ?? '';
  // Leave time for the picker and editor before the final freshness check.
  let duplicateCheck = inventoryRunId ? await check(inventoryRunId, MAX_PUBLICATION_INVENTORY_AGE_MS / 2) : undefined;
  if (!duplicateCheck || duplicateCheck.verdict === 'unknown') {
    if (!input.refreshProfileInventory) {
      throw new Error('[Instagram Preflight] A fresh account inventory callback is required before opening the picker.');
    }
    const refreshed = await input.refreshProfileInventory(expectedProfile);
    const actualProfile = normalizeProfile(refreshed.profileId);
    if (actualProfile !== expectedProfile) {
      throw new Error(`[Instagram Preflight] Refreshed history belongs to @${actualProfile || 'unknown'}, expected @${expectedProfile}.`);
    }
    inventoryRunId = refreshed.inventoryRunId?.trim();
    if (!inventoryRunId) {
      throw new Error(`[Instagram Preflight] Refreshed history for @${expectedProfile} has no persisted inventory generation.`);
    }
    duplicateCheck = await check(inventoryRunId, MAX_PUBLICATION_INVENTORY_AGE_MS);
  }
  await input.videoVault.recordInstagramDuplicateGateAudit({
    gateId: randomUUID(),
    attemptId: input.attemptId,
    profileId: expectedProfile,
    runId: input.runId,
    deviceId: input.deviceId,
    sourceVideoSha256: input.sourceVideoSha256,
    contentSha256: input.candidate.sha256,
    sourceLocator: input.sourceLocator,
    phase: 'candidate',
    verdict: duplicateCheck.verdict,
    algorithmVersion: duplicateCheck.evidence?.algorithm ?? MEDIA_IDENTITY_ALGORITHM,
    reason: duplicateCheck.reason,
    matchedIdentifier: duplicateCheck.matchedIdentifier,
    matcherEvidence: duplicateCheck,
  });
  return { inventoryRunId, duplicateCheck };
}

function normalizeProfile(profileId: string): string {
  return profileId.replace(/^@+/u, '').trim().toLowerCase();
}
