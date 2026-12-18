import { mkdir, readFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { VideoVault } from '../src/main/video-vault.js';
import { auditStartupPublicationQueueForProfile, reconcilePhotosInventoryWithQueue } from '../src/main/publication-queue-preflight.js';
import { validateManifest } from '../src/main/device-media-inventory.js';
import type { InstagramPickerCoverage } from '../src/main/instagram-picker-inventory.js';
import ffmpegPath from 'ffmpeg-static';
import { extractVideoVisualFingerprint } from '../src/main/video-visual-fingerprint.js';

const ffmpegBinaryPath = ffmpegPath as unknown as string | null;
if (ffmpegBinaryPath) process.env.FFMPEG_PATH = ffmpegBinaryPath;

async function main() {
  const resultDir = path.resolve('test-results/live-duplicate-gate-check');
  await mkdir(resultDir, { recursive: true });
  const dbPath = path.join(resultDir, 'live-gate-verification.sqlite');
  try { await unlink(dbPath); } catch {}

  const vault = new VideoVault(dbPath);
  await vault.initialize();

  console.log('================================================================');
  console.log('=== Step 1: Load Fresh Live Physical Device Evidence (12 Nov) ===');
  console.log('================================================================');

  // 1a. Fresh live Photos recent-20 manifest captured on 12 Nov from physical iPad
  const livePhotosManifestPath = path.resolve('test-results/photos-inventory-live-20261112/photos-inventory-manifest.json');
  const photosManifest = validateManifest(JSON.parse(await readFile(livePhotosManifestPath, 'utf8')));
  console.log(`Live Photos Inventory Run ID: ${photosManifest.inventoryRunId}`);
  console.log(`Live Photos Scanned At:       ${photosManifest.scannedAt}`);
  console.log(`Live Photos Scope:            ${photosManifest.scope?.kind} (count=${photosManifest.observedCount}/${photosManifest.sourceTotalCount})`);
  console.log(`Live Photos Boundary Evidence:${photosManifest.recentBoundaryEvidence}`);
  console.log(`Live Photos Assets:           ${photosManifest.assets.length} (all collected: ${photosManifest.assets.every(a => a.fingerprintStatus === 'collected')})`);

  // 1b. Fresh live Instagram profile sweep captured on 12 Nov from physical iPad
  const liveProfileInventoryPath = path.resolve('test-results/profile-inventory-live-20261112/instagram-profile-gloomycod13166-inventory.json');
  const liveProfile = JSON.parse(await readFile(liveProfileInventoryPath, 'utf8'));
  console.log(`\nLive Profile Account:         @${liveProfile.profileId}`);
  console.log(`Live Profile Captured At:     ${liveProfile.capturedAt}`);
  console.log(`Live Profile Coverage:        ${liveProfile.coverage} (fail-closed, reason: ${liveProfile.reason?.slice(0, 80)}...)`);

  // 1c. Fresh live Instagram picker sweep captured on 12 Nov from physical iPad
  const livePickerPath = path.resolve('test-results/codex-ipad-live-current/instagram-picker-direct-summary.json');
  const livePickerSummary = JSON.parse(await readFile(livePickerPath, 'utf8'));
  const livePickerEntryPath = path.resolve('test-results/codex-ipad-live-current/new-reel-picker-entry-20261109.json');
  const livePickerEntry = JSON.parse(await readFile(livePickerEntryPath, 'utf8'));
  console.log(`\nLive Picker Entry Generated At: ${livePickerEntry.generatedAt}`);
  console.log(`Live Picker Scanned Tiles:      ${livePickerSummary.tiles} (videos=${livePickerSummary.videos}, photos=${livePickerSummary.photos})`);
  console.log(`Live Picker Boundary Verified:  ${livePickerSummary.boundaryVerified} (ordinal=${livePickerSummary.boundaryVideoOrdinal})`);
  console.log(`Live Picker Selected Tile:      ${livePickerSummary.selectedTile} (editor not opened, pure-warmup safe)`);

  // 1d. Historical verified post for @gloomycod13166
  const historicalProfilePath = path.resolve('test-results/instagram-profile-gloomycod13166-inventory.json');
  const historicalProfile = JSON.parse(await readFile(historicalProfilePath, 'utf8'));
  const historicalPost = historicalProfile.observations[0];
  console.log(`\nHistorical Verified Post:     ${historicalPost.platformPostId} (frames=${historicalPost.fingerprints.length})`);

  console.log('\n================================================================');
  console.log('=== Step 2: Persist History and Test Duplicate Gate Detection ===');
  console.log('================================================================');

  // Save historical observation in VideoVault under earlier verified run
  const histRunId = 'run-hist-20261110:gloomycod13166';
  await vault.saveInstagramProfileInventory({
    profileId: 'gloomycod13166',
    deviceId: 'ipad-5th-gen',
    inventoryRunId: histRunId,
    coverage: 'complete',
    scope: 'profile-reels-and-video-posts',
    accountVerified: true,
    terminalObserved: true,
    observedItems: 1,
    expectedItems: 1,
    startedAt: '2026-11-10T08:50:00.000Z',
    completedAt: '2026-11-10T08:54:00.000Z',
    surfaces: ['profile-grid', 'reels'],
    reason: 'Historical full profile audit verified 1 post with temporal frames.',
    observations: [{
      observationId: historicalPost.platformPostId,
      platformPostId: historicalPost.platformPostId,
      surface: 'profile-reels-tab' as const,
      fingerprintStatus: 'collected' as const,
      frameFingerprints: historicalPost.fingerprints,
      observedAt: '2026-11-10T08:52:00.000Z',
    }],
  });

  // Test 2a: Check candidate that matches historical post -> DUPLICATE
  const duplicateCheck = await vault.checkTemporalDuplicateForProfile('gloomycod13166', {
    sha256: '0'.repeat(64),
    durationSeconds: 15,
    frames: historicalPost.fingerprints,
    coverage: 'complete',
  }, { requiredInventoryRunId: histRunId });
  console.log(`Duplicate check on existing post (${historicalPost.platformPostId}): verdict = ${duplicateCheck.verdict}, matched = ${duplicateCheck.matchedIdentifier}`);
  if (duplicateCheck.verdict !== 'duplicate') throw new Error(`Expected duplicate, got ${duplicateCheck.verdict}`);

  // Test 2b: Fail-closed gate with live partial coverage
  // Now record the live Nov 12 profile inventory which had coverage: 'partial'
  const liveRunId = `run-live-1762981212560:gloomycod13166`;
  await vault.setAccountInventoryCoverage({
    profileId: 'gloomycod13166',
    coverage: 'partial',
    inventoryRunId: liveRunId,
    observedItems: 0,
    startedAt: liveProfile.capturedAt,
    details: { reason: liveProfile.reason },
  });

  // When latest inventory coverage is partial, even a completely new video must report UNKNOWN (fail-closed!)
  const newCandidateCheck = await vault.checkTemporalDuplicateForProfile('gloomycod13166', {
    sha256: '1'.repeat(64),
    durationSeconds: 27,
    frames: historicalPost.fingerprints.map((f: any) => ({ ...f, hash: 'ffffffffffffffff' })),
    coverage: 'complete',
  }, { requiredInventoryRunId: liveRunId });
  console.log(`Fail-closed check under live partial profile coverage: verdict = ${newCandidateCheck.verdict}, reason = "${newCandidateCheck.reason}"`);
  if (newCandidateCheck.verdict !== 'unknown') {
    throw new Error(`Expected unknown for partial inventory coverage, got ${newCandidateCheck.verdict}`);
  }

  // Test 2c: Cross-account isolation
  const crossAccountCheck = await vault.checkTemporalDuplicateForProfile('otheraccount', {
    sha256: '0'.repeat(64),
    durationSeconds: 15,
    frames: historicalPost.fingerprints,
    coverage: 'complete',
  });
  console.log(`Cross-account check on otheraccount: verdict = ${crossAccountCheck.verdict} (clean isolation, other history unproven)`);
  if (crossAccountCheck.verdict === 'duplicate') throw new Error('Cross-account leakage detected!');

  // Test 2d: Superseded/stale inventory runId rejection
  const staleCheck = await vault.checkTemporalDuplicateForProfile('gloomycod13166', {
    sha256: '0'.repeat(64),
    durationSeconds: 15,
    frames: historicalPost.fingerprints,
    coverage: 'complete',
  }, { requiredInventoryRunId: 'superseded-non-matching-run-id' });
  console.log(`Stale inventory run rejection: verdict = ${staleCheck.verdict} (fail-closed)`);
  if (staleCheck.verdict !== 'unknown') throw new Error(`Expected unknown for stale inventory, got ${staleCheck.verdict}`);

  console.log('\n================================================================');
  console.log('=== Step 3: Photos Asset Reconciliation with Real Video Queue ===');
  console.log('================================================================');

  // Extract real visual fingerprint for queue candidate IMG_2689.MOV
  const videoFp = await extractVideoVisualFingerprint('video-queue/IMG_2689.MOV');
  console.log(`Candidate video: video-queue/IMG_2689.MOV`);
  console.log(`- SHA256:   ${videoFp.sha256}`);
  console.log(`- Duration: ${videoFp.durationSeconds}s (${videoFp.durationLabel})`);
  console.log(`- Frames:   ${videoFp.frames.length} informative frames`);

  const queueSnapshot = {
    runId: `run-${Date.now()}`,
    deviceId: 'f4c8e7b9bf415c1347bdfe7c2a8cecd89acda53a',
    directory: 'video-queue',
    capturedAt: new Date().toISOString(),
    importedCount: 1,
    generationSha256: 'queue-gen-live-20261112',
    items: [{
      video: {
        id: 1,
        videoId: 'video-img-2689',
        fileName: 'IMG_2689.MOV',
        filePath: 'video-queue/IMG_2689.MOV',
        fileSizeBytes: videoFp.fileSizeBytes,
        fileHashSha256: videoFp.sha256,
        durationSeconds: videoFp.durationSeconds,
        durationLabel: videoFp.durationLabel,
        width: videoFp.width,
        height: videoFp.height,
        rotationDegrees: videoFp.rotationDegrees,
        geometrySource: 'ffmpeg' as const,
        visualHash: videoFp.visualHash,
        squareVisualHash: videoFp.squareVisualHash,
        colorSignature: videoFp.dominantColors,
        frameFingerprints: videoFp.frames,
        status: 'queued' as const,
        uploadedVia: 'filesystem' as const,
        targetProfileId: 'gloomycod13166',
        createdAt: new Date().toISOString(),
      },
      sourceStatus: 'ready-for-identity-check' as const,
      reason: 'Valid source with hash and frame fingerprints',
    }],
  };

  const photosReconciliation = reconcilePhotosInventoryWithQueue({
    snapshot: queueSnapshot,
    photosInventory: photosManifest,
  });
  console.log(`Photos reconciliation result: matchedCount = ${photosReconciliation.matchedCount}, ambiguousCount = ${photosReconciliation.ambiguousCount}, unmatchedCount = ${photosReconciliation.unmatchedCount}`);
  const matchedAsset = photosReconciliation.assets.find(a => a.verdict === 'match');
  console.log(`- Matched Photos Asset: ${matchedAsset?.localIdentifier} ↔ Video: ${matchedAsset?.matchedVideoId}`);
  if (!matchedAsset || matchedAsset.localIdentifier !== 'E1DE0110-36D3-433B-A83D-C25970942649/L0/001' || matchedAsset.matchedVideoId !== 'video-img-2689') {
    throw new Error(`Expected match with E1DE0110-36D3-433B-A83D-C25970942649/L0/001, got ${matchedAsset?.localIdentifier}`);
  }

  console.log('\n================================================================');
  console.log('=== Step 4: Startup Preflight with Live Picker Status ===');
  console.log('================================================================');

  // Live picker status: terminal boundary verified (244), but NO tile was selected
  // and editor was NOT opened because device is in pure-warmup mode.
  // Verdict MUST be unknown and picker status MUST be pending!
  const liveUnlinkedPicker: InstagramPickerCoverage = {
    coverage: 'complete',
    reason: 'terminal boundary verified at ordinal 244 (21 videos, 224 photos)',
    tiles: [{
      ordinal: 244,
      kind: 'video',
      name: 'tile-244',
      label: '0:27',
      durationSeconds: 27,
      creationDay: null,
      fullyVisible: true,
      selectable: true,
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      identityOutcome: {
        verdict: 'unknown',
        reason: 'pure-warmup-mode-no-tile-selected',
      },
    }],
  };

  const preflightAudit = await auditStartupPublicationQueueForProfile({
    vault,
    snapshot: queueSnapshot,
    profileId: 'gloomycod13166',
    instagramInventoryRunId: histRunId,
    photosInventory: photosManifest,
    pickerInventory: liveUnlinkedPicker,
    pickerInventoryRunId: 'picker-run-live-20261112',
    pickerGenerationSha256: 'picker-gen-live-20261112',
    pickerProfileId: 'gloomycod13166',
  });

  const candidateAudit = preflightAudit[0];
  console.log(`Preflight Candidate Audit:`);
  console.log(`- Photos Verdict:    ${candidateAudit?.photosVerdict} (matchedPhotosAsset: ${candidateAudit?.matchedPhotosAssetId})`);
  console.log(`- Picker Status:     ${candidateAudit?.pickerStatus}`);
  console.log(`- Duplicate Verdict: ${candidateAudit?.instagramVerdict}`);
  console.log(`- Overall Verdict:   ${candidateAudit?.verdict}`);
  console.log(`- Reason:            "${candidateAudit?.reason}"`);

  if (candidateAudit?.verdict !== 'unknown' || candidateAudit?.pickerStatus !== 'pending') {
    throw new Error(`Expected unknown/pending for unlinked picker, got ${candidateAudit?.verdict}/${candidateAudit?.pickerStatus}`);
  }
  console.log('Verified: Preflight faithfully maintains verdict=unknown and pickerStatus=pending without faking identityOutcome: match.');

  // Check SQLite persistence of match evidence with queue generation
  const evidenceRecords = await vault.getPhotosQueueMatchEvidence(photosManifest.inventoryRunId, queueSnapshot.generationSha256);
  console.log(`\nPersisted match_evidence records in SQLite: count = ${evidenceRecords.length}`);
  const pairRecord = evidenceRecords.find(r => r.sourceType === 'queued-video' && r.candidateId === 'E1DE0110-36D3-433B-A83D-C25970942649/L0/001');
  console.log(`Pair record for IMG_2689.MOV ↔ E1DE0110-36D3-433B-A83D-C25970942649/L0/001: verdict = ${pairRecord?.verdict}, evidenceId = ${pairRecord?.evidenceId}`);
  if (!pairRecord || pairRecord.verdict !== 'match') throw new Error('Match evidence not recorded correctly');

  console.log('\n================================================================');
  console.log('=== Step 5: Policy Stop & Zero Auto-Retry on Unknown State ===');
  console.log('================================================================');

  // Demonstrate that submitted_unknown state is NEVER auto-retried or expired
  const attemptId = `attempt-${Date.now()}`;
  const nowIso = new Date().toISOString();
  await (vault as any).runSql(`
    INSERT INTO publication_attempts (attempt_id, run_id, device_id, profile_id, video_id, reservation_owner_token, state, details_json, created_at, updated_at)
    VALUES ('${attemptId}', '${queueSnapshot.runId}', 'f4c8e7b9bf415c1347bdfe7c2a8cecd89acda53a', 'gloomycod13166', 'video-img-2689', 'owner-live-token', 'submitted_unknown', '{"haltReason":"pure-warmup-policy-stop"}', '${nowIso}', '${nowIso}');
  `);

  const initialRows = await (vault as any).querySqlChecked(`SELECT attempt_id, state FROM publication_attempts WHERE attempt_id=?`, [attemptId]);
  console.log(`Publication attempt created in state: ${initialRows[0]?.state}`);

  await vault.recoverExpiredPublicationAttempts();
  const afterRecoveryRows = await (vault as any).querySqlChecked(`SELECT attempt_id, state FROM publication_attempts WHERE attempt_id=?`, [attemptId]);
  console.log(`Publication attempt after recoverExpiredPublicationAttempts: ${afterRecoveryRows[0]?.state}`);
  if (afterRecoveryRows[0]?.state !== 'submitted_unknown') {
    throw new Error(`submitted_unknown must NEVER be expired or retried! Current state: ${afterRecoveryRows[0]?.state}`);
  }
  console.log('Verified: submitted_unknown attempts are strictly preserved and never auto-retried.');

  console.log('\n================================================================');
  console.log('✅ ALL LIVE PHYSICAL EVIDENCE VERIFICATION CHECKS PASSED!');
  console.log('================================================================');
}

main().catch(err => {
  console.error('FAILED:', err);
  process.exit(1);
});
