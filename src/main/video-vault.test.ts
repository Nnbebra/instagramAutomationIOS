import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import path from 'node:path';
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import ffmpegPath from 'ffmpeg-static';
import { VideoVault, type MatchEvidenceRecord } from './video-vault.js';
import { collectAndSaveInstagramProfileInventory, type InstagramInventoryAdapter } from './instagram-profile-inventory.js';
import { linkPickerVideoTileToVerifiedPreview } from './instagram-picker-inventory.js';
import { PNG } from 'pngjs';
import { compareMediaIdentity } from './media-identity.js';

const execFileAsync = promisify(execFile);

const performanceFixture = {
  stage: 'photos-inventory' as const,
  startedAt: '2026-11-12T12:00:00.000Z', completedAt: '2026-11-12T12:00:01.000Z', durationMs: 1000,
  processCpuUserMs: 100, processCpuSystemMs: 20,
  processRssBeforeBytes: 1000, processRssPeakBytes: 1200, processRssAfterBytes: 1100,
  processHeapBeforeBytes: 500, processHeapPeakBytes: 700, processHeapAfterBytes: 600,
  videoCount: 1, frameCount: 3, evidenceBytes: 256, cacheClassification: 'warm' as const,
  measurementScope: 'electron-main-process; child processes excluded' as const,
};

function fixtureFrame(): Buffer {
  const png = new PNG({ width: 16, height: 16 });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = (i / 4) % 255;
    png.data[i + 1] = 80;
    png.data[i + 2] = 150;
    png.data[i + 3] = 255;
  }
  return PNG.sync.write(png);
}

async function saveCompleteInventory(vault: VideoVault, profileId: string, inventoryRunId: string, observations: Parameters<VideoVault['saveInstagramProfileInventory']>[0]['observations'] = [], deviceId = 'test-device') {
  await vault.saveInstagramProfileInventory({
    profileId, inventoryRunId, deviceId, scope: 'profile-reels-and-video-posts',
    accountVerified: true, terminalObserved: true, coverage: 'complete',
    observedItems: observations.length, expectedItems: observations.length, observations,
  });
}

describe('VideoVault SQLite Service', () => {
  let testRoot!: string;
  let testDbPath!: string;
  let testVideoPath!: string;
  let vault: VideoVault;

  beforeEach(async () => {
    // Each test gets a fresh OS-temp root so parallel Vitest processes cannot
    // open, unlink, or checkpoint another worker's database/WAL files.
    testRoot = await mkdtemp(path.join(tmpdir(), 'video-vault-vitest-'));
    testDbPath = path.join(testRoot, 'recap_analytics.sqlite');
    testVideoPath = path.join(testRoot, 'synthetic-video.mp4');
    vault = new VideoVault(testDbPath);
    await vault.initialize();
    // Create dummy video file
    await writeFile(testVideoPath, Buffer.from('dummy mp4 binary data with some length 1234567890'));
  });

  afterEach(async () => {
    await rm(testRoot, { recursive: true, force: true });
  });

  it('checks the last verified publication for the target account', async () => {
    const python = process.platform === 'win32' ? 'python' : 'python3';
    const setup = `import sqlite3,sys
c=sqlite3.connect(sys.argv[1])
for ident,hash in [('old','a'*64),('latest','b'*64),('copy','b'*64),('other','c'*64)]:
 c.execute("INSERT INTO videos(video_id,file_name,file_path,file_size_bytes,file_hash_sha256,duration_seconds,duration_label,created_at) VALUES(?,?,?,?,?,?,?,?)",(ident,ident+'.mp4','/'+ident,1,hash,1,'0:01','2026-01-01'))
for ident,profile,state,time in [('old','p','published_verified','2026-01-01'),('latest','p','published_verified','2026-01-02'),('other','p','failed_before_submit','2026-01-03'),('other','q','published_verified','2026-01-04')]:
 c.execute("INSERT INTO publication_attempts(attempt_id,run_id,device_id,profile_id,video_id,reservation_owner_token,state,created_at,updated_at,details_json) VALUES(?,?,?,?,?,?,?,?,?,?)",(ident+profile,'run','device',profile,ident,'owner',state,time,time,'{}'))
c.commit()`;
    execFileSync(python, ['-c', setup, testDbPath]);
    expect(await vault.matchesLastPublished('p', 'latest')).toBe(true);
    expect(await vault.matchesLastPublished('p', 'copy')).toBe(true);
    expect(await vault.matchesLastPublished('p', 'old')).toBe(false);
    expect(await vault.matchesLastPublished('p', 'other')).toBe(false);
    expect(await vault.matchesLastPublished('q', 'other')).toBe(true);
    expect(new Set(await vault.findLastPublishedMatches('p', ['old', 'latest', 'copy', 'other'])))
      .toEqual(new Set(['latest', 'copy']));
  });

  it('durably records the account-bound Instagram picker generation and fails closed for identity mismatch', async () => {
    const inventory = {
      coverage: 'complete' as const,
      reason: 'Reached terminal page and verified the recent-20 boundary.',
      scope: { kind: 'recent-videos', limit: 20 } as never,
      boundaryVerified: true,
      boundaryVideoOrdinal: 20,
      performance: { ...performanceFixture, stage: 'instagram-picker' as const, cacheClassification: 'not-applicable' as const },
      tiles: [{ ordinal: 0, kind: 'video' as const, name: 'gallery-video-cell-0', label: '0:12',
        durationSeconds: 12, creationDay: null, fullyVisible: true, selectable: true,
        x: 4, y: 20, width: 90, height: 120,
        identityOutcome: { verdict: 'unknown' as const, reason: 'video-preview-not-collected' as const } }],
    };
    const saved = await vault.saveInstagramPickerInventory({
      deviceId: 'picker-device', profileId: '@Target', accountVerified: true, inventory,
    });
    const mismatch = await vault.saveInstagramPickerInventory({
      deviceId: 'picker-device', profileId: 'other', accountVerified: false, inventory,
    });
    const rows = execFileSync(process.platform === 'win32' ? 'python' : 'python3', [
      '-c', "import sqlite3,sys,json;print(json.dumps(sqlite3.connect(sys.argv[1]).execute(\"select inventory_run_id,coverage,observed_items,details_json from inventory_runs where source='instagram-picker' order by rowid\").fetchall()))",
      testDbPath,
    ], { encoding: 'utf8' }).trim();
    const parsed = JSON.parse(rows) as Array<[string, string, number, string]>;
    expect(saved.generationSha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(mismatch.generationSha256).not.toBe(saved.generationSha256);
    expect(parsed).toHaveLength(2);
    const [first, second] = parsed;
    expect(first?.slice(0, 3)).toEqual([saved.inventoryRunId, 'complete', 1]);
    expect(JSON.parse(first![3])).toMatchObject({ profileId: 'target', accountVerified: true, generationSha256: saved.generationSha256,
      boundaryVerified: true, performance: { stage: 'instagram-picker', videoCount: 1, frameCount: 3 },
      tiles: [{ ordinal: 0, identityOutcome: { verdict: 'unknown', reason: 'video-preview-not-collected' } }] });
    expect(second?.slice(0, 3)).toEqual([mismatch.inventoryRunId, 'partial', 1]);
    expect(JSON.parse(second![3])).toMatchObject({ profileId: 'other', accountVerified: false, coverage: 'partial' });
  });

  it('persists a fresh picker generation with only the preview-verified tile linked to its source', async () => {
    const inventory = {
      coverage: 'complete' as const, reason: 'complete recent picker scope',
      tiles: [
        { ordinal: 0, kind: 'video' as const, name: 'gallery-video-cell-0', label: '0:12', durationSeconds: 12,
          creationDay: null, fullyVisible: true, selectable: true, x: 0, y: 0, width: 100, height: 100,
          identityOutcome: { verdict: 'unknown' as const, reason: 'video-preview-not-collected' as const } },
        { ordinal: 1, kind: 'video' as const, name: 'gallery-video-cell-1', label: '0:10', durationSeconds: 10,
          creationDay: null, fullyVisible: true, selectable: true, x: 100, y: 0, width: 100, height: 100,
          identityOutcome: { verdict: 'unknown' as const, reason: 'video-preview-not-collected' as const } },
        { ordinal: 2, kind: 'photo' as const, name: 'gallery-photo-cell-2', label: 'photo', durationSeconds: null,
          creationDay: null, fullyVisible: true, selectable: true, x: 200, y: 0, width: 100, height: 100,
          identityOutcome: { verdict: 'not-applicable' as const, reason: 'photo-tile' as const } },
      ],
    };
    const initial = await vault.saveInstagramPickerInventory({ deviceId: 'picker-device', profileId: 'target', accountVerified: true, inventory });
    const linked = linkPickerVideoTileToVerifiedPreview(inventory, {
      ordinal: 1, sourceVideoId: 'video-source-1', sourceRevisionSha256: 'a'.repeat(64),
      variantId: 'source:video-source-1', variantSha256: 'b'.repeat(64), previewEvidenceId: 'preview-evidence-1',
      matchedFrameCount: 4, previewFrames: [0, 1, 2, 3].map(atSeconds => ({ atSeconds,
        hash: atSeconds.toString(16).padStart(16, '0'), informative: true })),
    });
    const enriched = await vault.saveInstagramPickerInventory({ deviceId: 'picker-device', profileId: 'target', accountVerified: true, inventory: linked });
    expect(enriched.inventoryRunId).not.toBe(initial.inventoryRunId);
    expect(enriched.generationSha256).not.toBe(initial.generationSha256);
    const detailsJson = JSON.parse(execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c',
      "import json,sqlite3,sys;print(json.dumps(sqlite3.connect(sys.argv[1]).execute(\"select details_json from inventory_runs where inventory_run_id=?\",(sys.argv[2],)).fetchone()[0]))",
      testDbPath, enriched.inventoryRunId], { encoding: 'utf8' })) as string;
    const details = JSON.parse(detailsJson) as { tiles: Array<{ identityOutcome: Record<string, unknown> }> };
    expect(details.tiles.map(tile => tile.identityOutcome.verdict)).toEqual(['unknown', 'match', 'not-applicable']);
    expect(details.tiles[1]?.identityOutcome).toMatchObject({ sourceVideoId: 'video-source-1',
      sourceRevisionSha256: 'a'.repeat(64), variantId: 'source:video-source-1', variantSha256: 'b'.repeat(64),
      previewEvidenceId: 'preview-evidence-1', matchedFrameCount: 4 });
  });

  it('initializes sqlite database schema and tables', async () => {
    const list = await vault.getVideos();
    expect(list).toEqual([]);
    const python = process.platform === 'win32' ? 'python' : 'python3';
    const migrationState = execFileSync(python, ['-c',
      "import sqlite3,sys;c=sqlite3.connect(sys.argv[1]);print('MIGRATIONS='+str(c.execute('select version,name from video_vault_schema_migrations order by version').fetchall()));print('CURRENT_VERSION='+str(c.execute('select coalesce(max(version),0) from video_vault_schema_migrations').fetchone()[0]));print('NORMALIZED_TABLE_COUNT='+str(c.execute('select count(*) from sqlite_master where type=\\\"table\\\" and name in (\\\"media_content_families\\\",\\\"media_assets\\\",\\\"media_variants\\\",\\\"media_fingerprints\\\",\\\"match_evidence\\\",\\\"instagram_duplicate_gate_audits\\\")').fetchone()[0]));c.close()",
      testDbPath], { encoding: 'utf8' });
    expect(migrationState).toContain("(1, 'normalized-media-identity-evidence')");
    expect(migrationState).toContain("(2, 'publication-attempt-content-family')");
    expect(migrationState).toContain("(3, 'instagram-duplicate-gate-audits')");
    expect(migrationState).toContain("(4, 'duplicate-gate-audit-optional-source-sha')");
    expect(migrationState).toContain("(5, 'publication-submitting-worker-identity')");
    expect(migrationState).toContain("(6, 'device-attempt-index-active-only')");
    expect(migrationState).toContain('CURRENT_VERSION=6');
    expect(migrationState).toContain('NORMALIZED_TABLE_COUNT=6');
  });

  it('re-inventories a same-size file replacement at an existing queue path', async () => {
    const queueDirectory = path.join(testRoot, 'replacement-queue');
    await mkdir(queueDirectory);
    const queuedPath = path.join(queueDirectory, 'same-name.mp4');
    const ffmpegBinary = ffmpegPath as unknown as string | null;
    if (!ffmpegBinary) throw new Error('ffmpeg-static did not provide a platform binary');
    const previousFfmpegPath = process.env.FFMPEG_PATH;
    process.env.FFMPEG_PATH = ffmpegBinary;
    const sourceFixture = path.join(testRoot, 'replacement-source-fixture.mp4');
    try {
      await execFileAsync(ffmpegBinary, [
        '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=12:duration=5',
        '-metadata', 'title=AAAA', '-an', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', sourceFixture,
      ], { timeout: 30_000 });
      const originalBytes = await readFile(sourceFixture);
      const titleOffset = originalBytes.indexOf(Buffer.from('AAAA'));
      expect(titleOffset).toBeGreaterThanOrEqual(0);
      const replacementBytes = Buffer.from(originalBytes);
      replacementBytes.write('BBBB', titleOffset, 'ascii');
      expect(replacementBytes.byteLength).toBe(originalBytes.byteLength);
      await writeFile(queuedPath, originalBytes);
      expect(await vault.syncFromDirectory(queueDirectory)).toBe(1);
      const before = (await vault.getVideos()).find(video => video.filePath === queuedPath)!;
      expect(before).toBeDefined();
      expect(before.status).toBe('queued');

      await writeFile(queuedPath, replacementBytes);
      expect(await vault.syncFromDirectory(queueDirectory)).toBe(1);

      const videos = (await vault.getVideos()).filter(video => video.filePath === queuedPath);
      const retired = videos.find(video => video.videoId === before.videoId)!;
      const replacement = videos.find(video => video.videoId !== before.videoId)!;
      expect(videos).toHaveLength(2);
      expect(retired.status).toBe('failed');
      expect(retired.failureReason).toContain('Source file revision changed');
      expect(replacement.status).toBe('queued');
      expect(replacement.fileHashSha256).not.toBe(before.fileHashSha256);
      expect(await vault.reserveVideo(before.videoId, 'replacement-profile', 'stale-revision-owner')).toBeNull();

      // The replacement's exact bytes are now the current revision; a subsequent
      // sync must not create another asset or revive the retired approval.
      expect(await vault.syncFromDirectory(queueDirectory)).toBe(0);
      expect((await vault.getVideos()).filter(video => video.filePath === queuedPath)).toHaveLength(2);

      // Removing a queued file from disk retires its queued DB entry during syncFromDirectory.
      await unlink(queuedPath);
      await vault.syncFromDirectory(queueDirectory);
      expect((await vault.getVideos({ status: 'queued' })).filter(video => video.filePath === queuedPath)).toHaveLength(0);
    } finally {
      if (previousFfmpegPath === undefined) delete process.env.FFMPEG_PATH;
      else process.env.FFMPEG_PATH = previousFfmpegPath;
    }
  });

  it('persists duplicate gate audit evidence across vault instances', async () => {
    const input = {
      gateId: 'gate-persist-1', attemptId: 'attempt-1', profileId: '@Creator', runId: 'run-1', deviceId: 'device-1',
      sourceVideoSha256: 'A'.repeat(64), contentSha256: 'B'.repeat(64), phase: 'pre-share' as const,
      verdict: 'duplicate' as const, algorithmVersion: 'temporal-v3', reason: 'Matched prior post content.',
      matchedIdentifier: 'post-123', matcherEvidence: { score: 0.97, frames: [{ at: 1, hash: 'abc' }] },
    };
    const recorded = await vault.recordInstagramDuplicateGateAudit(input);
    const restartedVault = new VideoVault(testDbPath);
    const restored = await restartedVault.getInstagramDuplicateGateAudit(input.gateId);

    expect(recorded.profileId).toBe('creator');
    expect(recorded.recordedAt).toBeTruthy();
    expect(restored).toEqual(recorded);
  });

  it('lists recent duplicate-gate audit summaries in descending order with a strict result limit', async () => {
    for (const [index, profileId] of [['first', 'creator'], ['second', 'creator'], ['third', 'other']] as const) {
      await vault.recordInstagramDuplicateGateAudit({
        gateId: `recent-${index}`, profileId, runId: `run-${index}`, deviceId: 'ipad',
        sourceVideoSha256: 'a'.repeat(64), phase: 'pre-share', verdict: 'clear', algorithmVersion: 'temporal-v4',
        reason: `Reason ${index}`, matcherEvidence: { inventoryCoverage: 'complete', inventoryObservedItems: 1,
          comparisons: [{ verdict: 'different', evidence: { candidateHash: 'private-hash' } }] },
      });
    }
    const recent = await vault.listRecentInstagramDuplicateGateAudits({ limit: 2 });
    expect(recent.map(item => item.gateId)).toEqual(['recent-third', 'recent-second']);
    expect(recent[0]?.matcher).toEqual({ inventoryCoverage: 'complete', inventoryObservedItems: 1,
      comparedItems: 1, matches: 0, different: 1, unavailable: 0, ambiguous: 0 });
    expect(recent[0]).not.toHaveProperty('sourceVideoSha256');
    expect(JSON.stringify(recent)).not.toContain('private-hash');
    expect((await vault.listRecentInstagramDuplicateGateAudits({ limit: 50, profileId: '@creator' })).map(item => item.gateId))
      .toEqual(['recent-second', 'recent-first']);
    await expect(vault.listRecentInstagramDuplicateGateAudits({ limit: 0 })).rejects.toThrow(/positive integer/u);
  });

  it('makes concurrent same-gate writes idempotent and rejects conflicting replays', async () => {
    const input = {
      gateId: 'gate-idempotent-1', profileId: 'profile-a', runId: 'run-2', deviceId: 'device-2',
      sourceVideoSha256: 'c'.repeat(64), phase: 'candidate' as const,
      verdict: 'clear' as const, algorithmVersion: 'temporal-v3', reason: 'Complete content evidence differs.',
      matcherEvidence: { framesCompared: 4, result: 'different' },
    };
    const [first, replay] = await Promise.all([
      vault.recordInstagramDuplicateGateAudit(input),
      vault.recordInstagramDuplicateGateAudit(input),
    ]);
    expect(first).toEqual(replay);
    const rows = execFileSync(process.platform === 'win32' ? 'python' : 'python3', [
      '-c', "import sqlite3,sys;print(sqlite3.connect(sys.argv[1]).execute('select count(*) from instagram_duplicate_gate_audits where gate_id=?',('gate-idempotent-1',)).fetchone()[0])",
      testDbPath,
    ], { encoding: 'utf8' }).trim();
    expect(rows).toBe('1');
    await expect(vault.recordInstagramDuplicateGateAudit({ ...input, reason: 'Conflicting replay.' }))
      .rejects.toThrow(/already recorded with different audit data/);
  });

  it('persists an unhashable blocked candidate with an opaque source locator', async () => {
    const recorded = await vault.recordInstagramDuplicateGateAudit({
      gateId: 'gate-unhashable-1', profileId: 'profile-a', runId: 'run-3', deviceId: 'device-3',
      phase: 'candidate', verdict: 'blocked', algorithmVersion: 'temporal-v3',
      reason: 'Source bytes are unavailable; candidate cannot be fingerprinted.',
      sourceLocator: 'vault-video:vid_123', matcherEvidence: { sourceAvailable: false },
    });

    expect(recorded.sourceVideoSha256).toBeUndefined();
    expect(recorded.sourceLocator).toBe('vault-video:vid_123');
    expect(await vault.getInstagramDuplicateGateAudit(recorded.gateId)).toEqual(recorded);
  });

  it('upgrades the prior audit schema without losing rows and makes the SHA column nullable', async () => {
    const legacyDb = path.join(testRoot, 'legacy-vault-audit-v3.sqlite');
    try { await unlink(legacyDb); } catch {}
    try {
      execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', `import sqlite3,sys
c=sqlite3.connect(sys.argv[1])
c.execute('CREATE TABLE video_vault_schema_migrations(version INTEGER PRIMARY KEY,name TEXT NOT NULL,applied_at TEXT NOT NULL)')
c.execute('INSERT INTO video_vault_schema_migrations VALUES(3,?,?)',('instagram-duplicate-gate-audits','2026-11-01T00:00:00.000Z'))
c.executescript("""
CREATE TABLE instagram_duplicate_gate_audits (
 gate_id TEXT PRIMARY KEY, attempt_id TEXT, profile_id TEXT NOT NULL, run_id TEXT NOT NULL, device_id TEXT NOT NULL,
 source_video_sha256 TEXT NOT NULL, content_sha256 TEXT, phase TEXT NOT NULL, verdict TEXT NOT NULL,
 algorithm_version TEXT NOT NULL, reason TEXT NOT NULL, matched_identifier TEXT, matcher_evidence_json TEXT NOT NULL, recorded_at TEXT NOT NULL
);
CREATE INDEX idx_duplicate_gate_profile_run ON instagram_duplicate_gate_audits(profile_id,run_id,recorded_at);
CREATE INDEX idx_duplicate_gate_attempt ON instagram_duplicate_gate_audits(attempt_id);
""")
c.execute('INSERT INTO instagram_duplicate_gate_audits VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',('old-gate',None,'profile-a','old-run','old-device','a'*64,None,'candidate','clear','temporal-v2','legacy row',None,'{}','2026-11-01T00:00:00.000Z'))
c.commit(); c.close()`, legacyDb], { stdio: 'pipe' });
      const migratedVault = new VideoVault(legacyDb);
      await migratedVault.initialize();
      const preserved = await migratedVault.getInstagramDuplicateGateAudit('old-gate');
      expect(preserved).toMatchObject({ gateId: 'old-gate', sourceVideoSha256: 'a'.repeat(64), reason: 'legacy row' });
      const nullability = execFileSync(process.platform === 'win32' ? 'python' : 'python3', [
        '-c', "import sqlite3,sys;print([r[3] for r in sqlite3.connect(sys.argv[1]).execute('pragma table_info(instagram_duplicate_gate_audits)') if r[1]=='source_video_sha256'][0])",
        legacyDb,
      ], { encoding: 'utf8' }).trim();
      expect(nullability).toBe('0');
      const blocked = await migratedVault.recordInstagramDuplicateGateAudit({
        gateId: 'new-blocked', profileId: 'profile-a', runId: 'new-run', deviceId: 'new-device',
        phase: 'candidate', verdict: 'blocked', algorithmVersion: 'temporal-v3',
        reason: 'No source bytes.', sourceLocator: 'vault-video:vid_new', matcherEvidence: {},
      });
      expect(blocked.sourceVideoSha256).toBeUndefined();
    } finally {
      try { await unlink(legacyDb); } catch {}
      try { await unlink(`${legacyDb}-wal`); } catch {}
      try { await unlink(`${legacyDb}-shm`); } catch {}
    }
  });

  it.each(['clear', 'duplicate'] as const)('rejects an unhashable %s gate verdict', async verdict => {
    await expect(vault.recordInstagramDuplicateGateAudit({
      gateId: `gate-unhashable-${verdict}`, profileId: 'profile-a', runId: 'run-4', deviceId: 'device-4',
      phase: 'candidate', verdict, algorithmVersion: 'temporal-v3', reason: 'No source fingerprint.',
      sourceLocator: 'vault-video:vid_456', matcherEvidence: {},
    })).rejects.toThrow(/requires a source video SHA-256/);
  });

  it('rejects a filesystem path as the locator for an unhashable candidate', async () => {
    await expect(vault.recordInstagramDuplicateGateAudit({
      gateId: 'gate-unhashable-path', profileId: 'profile-a', runId: 'run-5', deviceId: 'device-5',
      phase: 'candidate', verdict: 'blocked', algorithmVersion: 'temporal-v3',
      reason: 'Source bytes are unavailable.', sourceLocator: 'C:\\private\\clip.mp4', matcherEvidence: {},
    })).rejects.toThrow(/opaque identifier, not a filesystem path/);
  });

  it('adds a new video and queries it back with metadata', async () => {
    const added = await vault.addVideo({
      filePath: testVideoPath,
      fileName: 'clutch_test.mp4',
      targetProfileId: '@wexbloodsoftware1',
      uploadedVia: 'telegram',
      caption: 'Best CS2 round #cs2',
      explicitThumbBuffer: fixtureFrame(),
    });

    expect(added.videoId).toMatch(/^vid_\d+_/);
    expect(added.fileName).toBe('clutch_test.mp4');
    expect(added.targetProfileId).toBe('wexbloodsoftware1');
    expect(added.status).toBe('queued');
    expect(added.caption).toBe('Best CS2 round #cs2');

    const queried = await vault.getVideoById(added.videoId);
    expect(queried).not.toBeNull();
    expect(queried?.fileName).toBe('clutch_test.mp4');
    const python = process.platform === 'win32' ? 'python' : 'python3';
    const normalized = execFileSync(python, ['-c',
      "import sqlite3,sys;c=sqlite3.connect(sys.argv[1]);print(c.execute('select a.asset_id,a.content_family_id,v.variant_id,f.algorithm_version from media_assets a join media_variants v on v.asset_id=a.asset_id join media_fingerprints f on f.variant_id=v.variant_id where a.source_video_id=?',(sys.argv[2],)).fetchone());c.close()",
      testDbPath, added.videoId], { encoding: 'utf8' }).trim();
    expect(normalized).toContain(added.videoId);
    expect(normalized).toContain('sha256:');
    expect(normalized).toContain('temporal-dhash-phash-v2');
  });

  it('registers a transformed file as a variant in the exact source content family', async () => {
    const source = await vault.addVideo({ filePath: testVideoPath, explicitThumbBuffer: fixtureFrame() });
    const variant = await vault.registerMediaVariant(source.videoId, testVideoPath,
      { kind: 'speed', speedFactor: 1.3 }, fixtureFrame());

    expect(variant).toMatchObject({ assetId: source.videoId, contentFamilyId: `sha256:${source.fileHashSha256}`, transform: { kind: 'speed', speedFactor: 1.3 } });
    const python = process.platform === 'win32' ? 'python' : 'python3';
    const rows = execFileSync(python, ['-c',
      "import sqlite3,sys;c=sqlite3.connect(sys.argv[1]);print(c.execute('select v.content_family_id,e.verdict,e.algorithm_version from media_variants v join match_evidence e on e.candidate_id=v.variant_id where v.variant_id=?',(sys.argv[2],)).fetchone());c.close()",
      testDbPath, variant.variantId], { encoding: 'utf8' }).trim();
    expect(rows).toContain(variant.contentFamilyId);
    expect(rows).toContain('match');
    expect(rows).toContain('known-transform-lineage-v1');
  });

  it('does not classify a shared cover as a duplicate without temporal content evidence', async () => {
    // 1. Add video 1
    const vid1 = await vault.addVideo({
      filePath: testVideoPath,
      fileName: 'first_reel.mp4',
      targetProfileId: 'wexbloodsoftware1',
      explicitThumbBuffer: fixtureFrame(),
    });

    // 2. Add video 2 (same content/hash)
    const vid2 = await vault.addVideo({
      filePath: testVideoPath,
      fileName: 'duplicate_reel.mp4',
      targetProfileId: 'wexbloodsoftware1',
      explicitThumbBuffer: fixtureFrame(),
    });

    // Simulate legacy history with a cover but without content-level evidence.
    await vault.recordAccountGridVideo('wexbloodsoftware1', vid1.squareVisualHash || vid1.visualHash, 0, vid1.videoId);

    await saveCompleteInventory(vault, 'wexbloodsoftware1', 'legacy-cover-only');
    const dupCheck = await vault.checkTemporalDuplicateForProfile('wexbloodsoftware1', {
      durationSeconds: vid2.durationSeconds,
      frames: vid2.frameFingerprints,
      coverage: vid2.frameFingerprints.length >= 3 ? 'complete' : 'unavailable',
    });
    expect(dupCheck.verdict).toBe('unknown');

    // Eligibility stays blocked on unknown evidence, without mislabeling the cover as a content match.
    const eligible = await vault.getNextEligibleVideo('wexbloodsoftware1');
    expect(eligible).toBeNull();
  }, 15_000);

  it('reserves and releases videos correctly', async () => {
    const added = await vault.addVideo({
      filePath: testVideoPath,
      fileName: 'reserve_test.mp4',
      explicitThumbBuffer: fixtureFrame(),
    });

    const reserved = await vault.reserveVideo(added.videoId, 'wexbloodsoftware1');
    expect(reserved).toBeTruthy();

    const check = await vault.getVideoById(added.videoId);
    expect(check?.status).toBe('reserved');
    expect(check?.publishedToProfileId).toBe('wexbloodsoftware1');

    await vault.releaseReservation(added.videoId, reserved!);
    const afterRelease = await vault.getVideoById(added.videoId);
    expect(afterRelease?.status).toBe('queued');
  });

  it('does not allow a competing owner to release or claim a reserved video', async () => {
    const added = await vault.addVideo({ filePath: testVideoPath, explicitThumbBuffer: fixtureFrame() });
    const first = await vault.reserveVideo(added.videoId, 'profile-a', 'owner-a');
    const second = await vault.reserveVideo(added.videoId, 'profile-b', 'owner-b');
    expect(first).toBe('owner-a');
    expect(second).toBeNull();
    await vault.releaseReservation(added.videoId, 'owner-b');
    expect((await vault.getVideoById(added.videoId))?.reservationOwnerToken).toBe('owner-a');
    await vault.releaseReservation(added.videoId, 'owner-a');
    expect((await vault.getVideoById(added.videoId))?.status).toBe('queued');
  });

  it('allows exactly one concurrent reservation across independent vault instances', async () => {
    const added = await vault.addVideo({ filePath: testVideoPath, explicitThumbBuffer: fixtureFrame() });
    const otherProcessView = new VideoVault(testDbPath);
    const results = await Promise.all([
      vault.reserveVideo(added.videoId, 'profile-race', 'owner-device-a'),
      otherProcessView.reserveVideo(added.videoId, 'profile-race', 'owner-device-b'),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect((await vault.getVideoById(added.videoId))?.reservationOwnerToken).toBe(results.find(Boolean));
  });

  it('allows exactly one reservation across separate Node processes sharing the SQLite file', async () => {
    const added = await vault.addVideo({ filePath: testVideoPath, explicitThumbBuffer: fixtureFrame() });
    // Keep ESM worker bundles under the repository so bare external imports
    // resolve through the project's node_modules. The pid keeps them unique
    // across Vitest processes; only stateful fixtures belong in testRoot.
    const workerModule = path.resolve(`test-fixtures-vault-worker-${process.pid}.mjs`);
    const bundled = await build({ entryPoints: [path.resolve('src/main/video-vault.ts')], bundle: true,
      platform: 'node', format: 'esm', packages: 'external', write: false });
    await writeFile(workerModule, bundled.outputFiles[0]!.text, 'utf8');
    const worker = (owner: string) => new Promise<string>((resolve, reject) => {
      const script = `import { VideoVault } from ${JSON.stringify(pathToFileURL(workerModule).href)};
        const vault = new VideoVault(process.argv[1]);
        await vault.initialize();
        const result = await vault.reserveVideo(process.argv[2], 'profile-process-race', process.argv[3]);
        process.stdout.write(JSON.stringify({ owner: process.argv[3], result }));`;
      const child = spawn(process.execPath, ['--input-type=module', '-e', script,
        testDbPath, added.videoId, owner], { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
      child.once('error', reject);
      child.once('close', code => {
        if (code !== 0) return reject(new Error(`Reservation worker failed (${code}): ${stderr}`));
        try { resolve(JSON.parse(stdout).result as string); }
        catch { reject(new Error(`Reservation worker returned invalid output: ${stdout} ${stderr}`)); }
      });
    });

    try {
      const results = await Promise.all([worker('process-owner-a'), worker('process-owner-b')]);
      expect(results.filter(Boolean)).toHaveLength(1);
      expect((await vault.getVideoById(added.videoId))?.reservationOwnerToken).toBe(results.find(Boolean));
    } finally { await unlink(workerModule).catch(() => {}); }
  }, 30_000);

  it('requires complete profile coverage and temporal evidence before returning clear', async () => {
    const frames = [
      { atSeconds: 0.5, hash: '0000000000000000', informative: true },
      { atSeconds: 1.5, hash: '1111111111111111', informative: true },
      { atSeconds: 2.5, hash: '00000000ffffffff', informative: true },
      { atSeconds: 3.5, hash: 'ffffffff00000000', informative: true },
    ];
    const candidate = { durationSeconds: 4, frames, coverage: 'complete' as const };
    await vault.recordAccountGridVideo('profile-a', 'grid-hash', 1, 'post-a', 0, frames);
    await vault.setAccountInventoryCoverage({ profileId: 'profile-a', coverage: 'partial', inventoryRunId: 'scan-1', observedItems: 1 });
    expect((await vault.checkTemporalDuplicateForProfile('profile-a', candidate)).verdict).toBe('duplicate');

    const other = { ...candidate, frames: frames.map((frame, i) => ({ ...frame, hash: ['aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb', 'cccccccccccccccc', 'dddddddddddddddd'][i]! })) };
    await saveCompleteInventory(vault, 'profile-a', 'scan-2', [{ observationId: 'scan-2-post', platformPostId: 'post-2', surface: 'profile-reels-tab', fingerprintStatus: 'collected', frameFingerprints: frames }]);
    expect((await vault.checkTemporalDuplicateForProfile('profile-a', other)).verdict).toBe('clear');

    await saveCompleteInventory(vault, 'profile-b', 'scan-3');
    expect((await vault.checkTemporalDuplicateForProfile('profile-b', other)).verdict).toBe('clear');
  });

  it('rejects a bare complete marker and does not trust one left by older code', async () => {
    await expect(vault.setAccountInventoryCoverage({ profileId: 'forged', coverage: 'complete', inventoryRunId: 'unverified', observedItems: 0 })).rejects.toThrow(/verified profile inventory/);
    const python = process.platform === 'win32' ? 'python' : 'python3';
    execFileSync(python, ['-c', "import sqlite3,sys;c=sqlite3.connect(sys.argv[1]);c.execute('INSERT INTO account_inventory_coverage(profile_id,coverage,inventory_run_id,observed_items,completed_at,details_json) VALUES (?,?,?,?,?,?)',('forged','complete','unverified',0,'2026-11-03T00:00:00Z','{}'));c.commit()", testDbPath]);
    const frames = ['0000000000000000', '1111111111111111', 'ffffffff00000000'].map((hash, atSeconds) => ({ hash, atSeconds, informative: true }));
    expect((await vault.checkTemporalDuplicateForProfile('forged', { frames, coverage: 'complete' })).verdict).toBe('unknown');
  });

  it('propagates SQLite evidence errors instead of treating a failed history read as empty', async () => {
    await saveCompleteInventory(vault, 'read-error', 'read-error-run');
    const python = process.platform === 'win32' ? 'python' : 'python3';
    execFileSync(python, ['-c', "import sqlite3,sys;c=sqlite3.connect(sys.argv[1]);c.execute('DROP TABLE account_published_videos');c.commit()", testDbPath]);
    const frames = ['0000000000000000', '1111111111111111', 'ffffffff00000000'].map((hash, atSeconds) => ({ hash, atSeconds, informative: true }));
    await expect(vault.checkTemporalDuplicateForProfile('read-error', { frames, coverage: 'complete' })).rejects.toThrow(/account_published_videos/);
  });

  it('does not clear a profile containing legacy posts without frame evidence', async () => {
    await vault.recordAccountGridVideo('profile-legacy', '0123456789abcdef', 1, 'old-post');
    await saveCompleteInventory(vault, 'profile-legacy', 'scan-legacy');
    const result = await vault.checkTemporalDuplicateForProfile('profile-legacy', {
      frames: [0, 1, 2].map((atSeconds, index) => ({ atSeconds, hash: `${index}`.repeat(16), informative: true })),
      coverage: 'complete',
    });
    expect(result.verdict).toBe('unknown');
  });

  it('keeps thumbnail-only recap observations separate and downgrades coverage to partial', async () => {
    await saveCompleteInventory(vault, 'recap-profile', 'old-full-run');
    await vault.saveAccountThumbnailObservations({
      profileId: 'recap-profile', inventoryRunId: 'thumbnail-run',
      observations: [{ visualHash: '0123456789abcdef', gridIndex: 1, viewsCount: 120 }],
    });
    const result = await vault.checkTemporalDuplicateForProfile('recap-profile', {
      frames: [
        { atSeconds: 0.2, hash: 'aaaaaaaaaaaaaaaa', informative: true },
        { atSeconds: 1.2, hash: 'bbbbbbbbbbbbbbbb', informative: true },
        { atSeconds: 2.2, hash: 'cccccccccccccccc', informative: true },
      ],
      coverage: 'complete',
    });
    expect(result.verdict).toBe('unknown');
    expect(result.reason).toContain('not confirmed complete');
  });

  it('does not let a late thumbnail-only recap invalidate a newer full inventory', async () => {
    await vault.saveInstagramProfileInventory({
      profileId: 'recap-concurrent', deviceId: 'device-a', inventoryRunId: 'new-full-run',
      scope: 'profile-reels-and-video-posts', accountVerified: true, terminalObserved: true,
      coverage: 'complete', observedItems: 0, expectedItems: 0,
      startedAt: '2026-11-03T10:00:00.000Z', completedAt: '2026-11-03T10:10:00.000Z', observations: [],
    });
    await vault.saveAccountThumbnailObservations({
      profileId: 'recap-concurrent', inventoryRunId: 'older-thumbnail-run',
      startedAt: '2026-11-03T09:00:00.000Z',
      observations: [{ visualHash: '0123456789abcdef', gridIndex: 1, viewsCount: 120 }],
    });
    const result = await vault.checkTemporalDuplicateForProfile('recap-concurrent', {
      frames: [
        { atSeconds: 0.2, hash: 'aaaaaaaaaaaaaaaa', informative: true },
        { atSeconds: 1.2, hash: 'bbbbbbbbbbbbbbbb', informative: true },
        { atSeconds: 2.2, hash: 'cccccccccccccccc', informative: true },
      ], coverage: 'complete',
    });
    expect(result.verdict).toBe('clear');
  });

  it('does not let a slow startup partial marker overwrite a newer completed inventory', async () => {
    await vault.saveInstagramProfileInventory({
      profileId: 'startup-generation', deviceId: 'device-a', inventoryRunId: 'newer-complete',
      scope: 'profile-reels-and-video-posts', accountVerified: true, terminalObserved: true,
      coverage: 'complete', observedItems: 0, expectedItems: 0,
      startedAt: '2026-11-03T10:00:00.000Z', completedAt: '2026-11-03T10:10:00.000Z', observations: [],
    });
    await vault.setAccountInventoryCoverage({
      profileId: 'startup-generation', coverage: 'partial', inventoryRunId: 'older-startup-marker',
      observedItems: 0, startedAt: '2026-11-03T09:00:00.000Z',
      details: { reason: 'slow older startup finishing after the new inventory' },
    });
    const result = await vault.checkTemporalDuplicateForProfile('startup-generation', {
      durationSeconds: 3, frames: [0, 1, 2].map(atSeconds => ({ atSeconds, hash: `${atSeconds}`.repeat(16), informative: true })),
      coverage: 'complete',
    });
    expect(result.verdict).toBe('clear');
  });

  it('migrates legacy thumbnail uniqueness so separate posts may share a cover', async () => {
    const legacyDb = path.join(testRoot, 'legacy-vault.sqlite');
    try { await unlink(legacyDb); } catch {}
    const python = process.platform === 'win32' ? 'python' : 'python3';
    const setup = "import sqlite3,sys;c=sqlite3.connect(sys.argv[1]);c.executescript(\"CREATE TABLE videos (id INTEGER PRIMARY KEY AUTOINCREMENT,video_id TEXT UNIQUE NOT NULL,file_name TEXT NOT NULL,file_path TEXT NOT NULL,file_size_bytes INTEGER NOT NULL,file_hash_sha256 TEXT NOT NULL,duration_seconds REAL NOT NULL,duration_label TEXT NOT NULL,width INTEGER DEFAULT 1080,height INTEGER DEFAULT 1920,visual_hash TEXT,square_visual_hash TEXT,color_signature TEXT,thumbnail_base64 TEXT,target_profile_id TEXT,status TEXT DEFAULT 'queued',uploaded_via TEXT DEFAULT 'system',uploader_chat_id TEXT,caption TEXT,created_at TEXT NOT NULL,published_at TEXT,published_to_profile_id TEXT,failure_reason TEXT); CREATE TABLE account_published_videos (id INTEGER PRIMARY KEY AUTOINCREMENT,profile_id TEXT NOT NULL,video_identifier TEXT NOT NULL,grid_index INTEGER DEFAULT 0,visual_hash TEXT NOT NULL,views_count INTEGER DEFAULT 0,first_detected_at TEXT NOT NULL,last_verified_at TEXT NOT NULL,UNIQUE(profile_id,visual_hash)); INSERT INTO account_published_videos(profile_id,video_identifier,grid_index,visual_hash,views_count,first_detected_at,last_verified_at) VALUES ('p','legacy-post',1,'same-cover',0,'2026-01-01','2026-01-01');\");c.commit();c.close()";
    execFileSync(python, ['-c', setup, legacyDb], { stdio: 'pipe' });
    try {
      execFileSync(python, ['-c', "import sqlite3,sys;c=sqlite3.connect(sys.argv[1]);c.execute('INSERT INTO videos(video_id,file_name,file_path,file_size_bytes,file_hash_sha256,duration_seconds,duration_label,width,height,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',('legacy-video','legacy.mp4','/legacy.mp4',1,'a'*64,4,'0:04',1080,1920,'2026-01-01'));c.commit();c.close()", legacyDb], { stdio: 'pipe' });
      const migrated = new VideoVault(legacyDb);
      await migrated.initialize();
      expect(await migrated.getVideoById('legacy-video')).toMatchObject({
        width: 0, height: 0, rotationDegrees: null, geometrySource: 'legacy-placeholder',
      });
      await migrated.recordAccountGridVideo('p', 'same-cover', 2, 'another-post');
      const count = execFileSync(python, ['-c', "import sqlite3,sys;print(sqlite3.connect(sys.argv[1]).execute('select count(*) from account_published_videos where profile_id=?',(\"p\",)).fetchone()[0])", legacyDb], { encoding: 'utf8' }).trim();
      expect(count).toBe('2');
      const repeatMigration = new VideoVault(legacyDb);
      await repeatMigration.initialize();
      const normalizedCounts = execFileSync(python, ['-c',
        "import sqlite3,sys;c=sqlite3.connect(sys.argv[1]);print([c.execute('select count(*) from '+t).fetchone()[0] for t in ('video_vault_schema_migrations','media_content_families','media_assets','media_variants','media_fingerprints')]);c.close()",
        legacyDb], { encoding: 'utf8' }).trim();
      expect(normalizedCounts).toBe('[6, 1, 1, 1, 1]');
    } finally {
      try { await unlink(legacyDb); } catch {}
    }
  }, 30_000);

  it('serializes concurrent normalized-schema migrations on the same legacy database', async () => {
    const legacyDb = path.join(testRoot, 'concurrent-vault-migration.sqlite');
    try { await unlink(legacyDb); } catch {}
    const python = process.platform === 'win32' ? 'python' : 'python3';
    try {
      const initialized = new VideoVault(legacyDb);
      await initialized.initialize();
      const resetToLegacy = `import sqlite3,sys
c=sqlite3.connect(sys.argv[1])
c.execute('PRAGMA foreign_keys=OFF')
c.executescript('DROP TABLE media_fingerprints; DROP TABLE media_variants; DROP TABLE media_assets; DROP TABLE media_content_families; DROP TABLE match_evidence; DROP TABLE video_vault_schema_migrations;')
c.execute('ALTER TABLE publication_attempts DROP COLUMN content_family_id')
c.execute('ALTER TABLE publication_attempts DROP COLUMN submitting_worker_identity')
c.execute('ALTER TABLE publication_attempts DROP COLUMN submitting_worker_pid')
c.execute('INSERT INTO videos(video_id,file_name,file_path,file_size_bytes,file_hash_sha256,duration_seconds,duration_label,width,height,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',('legacy-concurrent','legacy.mp4','/legacy.mp4',42,'a'*64,8,'0:08',1080,1920,'2026-01-01T00:00:00.000Z'))
c.commit(); c.close()`;
      execFileSync(python, ['-c', resetToLegacy, legacyDb], { stdio: 'pipe' });

      const first = new VideoVault(legacyDb);
      const second = new VideoVault(legacyDb);
      await Promise.all([first.initialize(), second.initialize()]);

      const migrationState = execFileSync(python, ['-c',
        "import sqlite3,sys;c=sqlite3.connect(sys.argv[1]);print(c.execute('select version,name from video_vault_schema_migrations order by version').fetchall());print(c.execute('select count(*) from media_assets where source_video_id=?',('legacy-concurrent',)).fetchone()[0]);c.close()",
        legacyDb], { encoding: 'utf8' });
      expect(migrationState).toContain("[(1, 'normalized-media-identity-evidence'), (2, 'publication-attempt-content-family'), (3, 'instagram-duplicate-gate-audits'), (4, 'duplicate-gate-audit-optional-source-sha'), (5, 'publication-submitting-worker-identity'), (6, 'device-attempt-index-active-only')]");
      expect(migrationState.trim().endsWith('1')).toBe(true);
      await expect(first.getVideoById('legacy-concurrent')).resolves.toMatchObject({ videoId: 'legacy-concurrent' });
    } finally {
      try { await unlink(legacyDb); } catch {}
      try { await unlink(`${legacyDb}-wal`); } catch {}
      try { await unlink(`${legacyDb}-shm`); } catch {}
    }
  });

  it('rolls back migration DDL and version marker together after an SQL failure', async () => {
    const migrationDb = path.join(testRoot, 'vault-migration-rollback.sqlite');
    try { await unlink(migrationDb); } catch {}
    const python = process.platform === 'win32' ? 'python' : 'python3';
    const runner = new VideoVault(migrationDb) as unknown as {
      runVersionedMigrationTransaction: (migrations: Array<{ version: number; name: string; sql: string }>) => Promise<void>;
    };
    try {
      await expect(runner.runVersionedMigrationTransaction([
        { version: 1, name: 'rollback-probe', sql: 'CREATE TABLE migration_probe(id INTEGER PRIMARY KEY); INSERT INTO missing_table VALUES(1);' },
      ])).rejects.toThrow();
      const afterFailure = execFileSync(python, ['-c',
        "import sqlite3,sys;c=sqlite3.connect(sys.argv[1]);print(c.execute(\"select count(*) from sqlite_master where type='table' and name in ('video_vault_schema_migrations','migration_probe')\").fetchone()[0]);c.close()",
        migrationDb], { encoding: 'utf8' }).trim();
      expect(afterFailure).toBe('0');

      await runner.runVersionedMigrationTransaction([
        { version: 1, name: 'rollback-probe', sql: 'CREATE TABLE migration_probe(id INTEGER PRIMARY KEY);' },
      ]);
      const afterRetry = execFileSync(python, ['-c',
        "import sqlite3,sys;c=sqlite3.connect(sys.argv[1]);print(c.execute('select version,name from video_vault_schema_migrations').fetchall());print(c.execute(\"select count(*) from sqlite_master where type='table' and name='migration_probe'\").fetchone()[0]);c.close()",
        migrationDb], { encoding: 'utf8' }).trim();
      expect(afterRetry).toContain("[(1, 'rollback-probe')]");
      expect(afterRetry.trim().endsWith('1')).toBe(true);
    } finally {
      try { await unlink(migrationDb); } catch {}
      try { await unlink(`${migrationDb}-wal`); } catch {}
      try { await unlink(`${migrationDb}-shm`); } catch {}
    }
  });

  it('preserves attempts and duplicate evidence when rolling code back on a post-migration database copy', async () => {
    const migrationDb = path.join(testRoot, 'vault-safe-code-rollback.sqlite');
    const stalePreMigrationSnapshot = path.join(testRoot, 'vault-stale-pre-migration.sqlite');
    const safePostEventRollbackCopy = path.join(testRoot, 'vault-safe-post-event-rollback.sqlite');
    const python = process.platform === 'win32' ? 'python' : 'python3';
    const removeSqliteFiles = async (databasePath: string) => {
      for (const suffix of ['', '-wal', '-shm']) {
        try { await unlink(`${databasePath}${suffix}`); } catch {}
      }
    };
    for (const databasePath of [migrationDb, stalePreMigrationSnapshot, safePostEventRollbackCopy]) {
      await removeSqliteFiles(databasePath);
    }

    try {
      // Start from an isolated copy, then put only the audit table/marker back
      // to v3 so initialization exercises the real v3 -> v4 upgrade.
      await copyFile(testDbPath, migrationDb);
      execFileSync(python, ['-c', `import sqlite3,sys
c=sqlite3.connect(sys.argv[1])
c.execute('DROP INDEX IF EXISTS idx_duplicate_gate_profile_run')
c.execute('DROP INDEX IF EXISTS idx_duplicate_gate_attempt')
c.execute('ALTER TABLE instagram_duplicate_gate_audits RENAME TO instagram_duplicate_gate_audits_v4_copy')
c.execute("""CREATE TABLE instagram_duplicate_gate_audits (
 gate_id TEXT PRIMARY KEY, attempt_id TEXT, profile_id TEXT NOT NULL, run_id TEXT NOT NULL, device_id TEXT NOT NULL,
 source_video_sha256 TEXT NOT NULL, content_sha256 TEXT, phase TEXT NOT NULL CHECK(phase IN ('candidate','pre-share')),
 verdict TEXT NOT NULL CHECK(verdict IN ('duplicate','clear','unknown','blocked')), algorithm_version TEXT NOT NULL,
 reason TEXT NOT NULL, matched_identifier TEXT, matcher_evidence_json TEXT NOT NULL, recorded_at TEXT NOT NULL)""")
c.execute("INSERT INTO instagram_duplicate_gate_audits SELECT gate_id,attempt_id,profile_id,run_id,device_id,COALESCE(source_video_sha256,''),content_sha256,phase,verdict,algorithm_version,reason,matched_identifier,matcher_evidence_json,recorded_at FROM instagram_duplicate_gate_audits_v4_copy")
c.execute('DROP TABLE instagram_duplicate_gate_audits_v4_copy')
c.execute('CREATE INDEX idx_duplicate_gate_profile_run ON instagram_duplicate_gate_audits(profile_id,run_id,recorded_at)')
c.execute('CREATE INDEX idx_duplicate_gate_attempt ON instagram_duplicate_gate_audits(attempt_id)')
c.execute("INSERT INTO publication_attempts(attempt_id,run_id,device_id,profile_id,video_id,reservation_owner_token,state,created_at,updated_at,lease_expires_at,details_json) VALUES(?,?,?,?,?,?,?,?,?,?,?)",('legacy-stuck-submit','legacy-run','legacy-device','legacy-recovery-profile','legacy-stuck-video','legacy-owner','submitting','2026-11-01T00:00:00.000Z','2026-11-01T00:00:01.000Z',None,'{}'))
c.execute('DELETE FROM video_vault_schema_migrations WHERE version >= 4')
c.execute('ALTER TABLE publication_attempts DROP COLUMN submitting_worker_identity')
c.execute('ALTER TABLE publication_attempts DROP COLUMN submitting_worker_pid')
c.commit();c.close()`, migrationDb], { stdio: 'pipe' });
      // This is deliberately stale. It represents the pre-upgrade restore
      // point and must never replace the active DB after new evidence exists.
      await copyFile(migrationDb, stalePreMigrationSnapshot);

      const upgradedVault = new VideoVault(migrationDb);
      await upgradedVault.initialize();
      const migrationVersion = execFileSync(python, ['-c',
        "import sqlite3,sys;print(sqlite3.connect(sys.argv[1]).execute('select max(version) from video_vault_schema_migrations').fetchone()[0])",
        migrationDb], { encoding: 'utf8' }).trim();
      expect(migrationVersion).toBe('6');
      const legacyAttempt = execFileSync(python, ['-c',
        "import json,sqlite3,sys;row=sqlite3.connect(sys.argv[1]).execute('select state,details_json from publication_attempts where attempt_id=?',('legacy-stuck-submit',)).fetchone();print(json.dumps({'state':row[0],'details':json.loads(row[1])}))",
        migrationDb], { encoding: 'utf8' });
      expect(JSON.parse(legacyAttempt)).toMatchObject({ state: 'submitted_unknown', details: {
        legacyRecoveryReason: 'pre-v5 submitting attempt had no persisted worker identity',
      } });

      const added = await upgradedVault.addVideo({ filePath: testVideoPath, explicitThumbBuffer: fixtureFrame() });
      const profileId = 'safe-rollback-profile';
      const owner = await upgradedVault.reserveVideo(added.videoId, profileId, 'safe-rollback-owner');
      expect(owner).toBeTruthy();
      const attemptId = await upgradedVault.beginPublicationAttempt({
        runId: 'safe-rollback-run', deviceId: 'safe-rollback-device', profileId,
        videoId: added.videoId, reservationOwnerToken: owner!,
      });
      const gate = await upgradedVault.recordInstagramDuplicateGateAudit({
        gateId: 'safe-rollback-gate', attemptId, profileId, runId: 'safe-rollback-run',
        deviceId: 'safe-rollback-device', sourceVideoSha256: 'a'.repeat(64), phase: 'pre-share',
        verdict: 'unknown', algorithmVersion: 'temporal-v3',
        reason: 'Rollback fixture preserves unresolved duplicate evidence.',
        matcherEvidence: { coverage: 'partial', candidate: 'unknown' },
      });

      // Documented safe rollback is code-only: keep the upgraded database and
      // copy it after the events have been committed. Never restore the stale
      // pre-migration snapshot over the active database.
      execFileSync(python, ['-c', `import sqlite3,sys
source=sqlite3.connect(sys.argv[1]);target=sqlite3.connect(sys.argv[2])
source.backup(target);target.close();source.close()`, migrationDb, safePostEventRollbackCopy], { stdio: 'pipe' });
      const rolledBackCodeVault = new VideoVault(safePostEventRollbackCopy);
      await rolledBackCodeVault.initialize();
      const preservedAttempt = await rolledBackCodeVault.getUnresolvedPublicationAttempt(profileId);
      const preservedGate = await rolledBackCodeVault.getInstagramDuplicateGateAudit(gate.gateId);
      expect(preservedAttempt).toMatchObject({ attemptId, videoId: added.videoId, state: 'reserved' });
      expect(preservedGate).toEqual(gate);

      // Negative control: opening the old snapshot upgrades its schema, but
      // cannot recreate events written afterwards. This documents why that
      // snapshot is prohibited as a rollback restore point.
      const unsafeStaleRestore = new VideoVault(stalePreMigrationSnapshot);
      await unsafeStaleRestore.initialize();
      expect(await unsafeStaleRestore.getUnresolvedPublicationAttempt(profileId)).toBeNull();
      expect(await unsafeStaleRestore.getInstagramDuplicateGateAudit(gate.gateId)).toBeNull();
    } finally {
      for (const databasePath of [migrationDb, stalePreMigrationSnapshot, safePostEventRollbackCopy]) {
        await removeSqliteFiles(databasePath);
      }
    }
  }, 30_000);

  it('persists Photos inventory revisions and frame fingerprints by device asset ID', async () => {
    const manifest = {
      inventoryRunId: 'inventory-run-1', version: 2 as const, fingerprintAlgorithm: 'temporal-dhash-phash-v2' as const, source: 'photos-library' as const,
      coverage: 'complete' as const, authorization: 'authorized' as const, observedCount: 1,
      expectedCount: 1, libraryStable: true, fingerprintsComplete: true,
      cacheReusedCount: 1, performance: performanceFixture,
      scannedAt: new Date().toISOString(),
      assets: [{
        localIdentifier: 'photos-id-1', revisionHash: 'a'.repeat(64), creationDate: null, modificationDate: null, durationSeconds: 4,
        pixelWidth: 720, pixelHeight: 1280, mediaSubtypes: 0,
        fingerprintStatus: 'collected' as const, frameFingerprints: [
          { atSeconds: 0.5, hash: '0000000000000000', informative: true },
          { atSeconds: 1.5, hash: '1111111111111111', informative: true },
          { atSeconds: 2.5, hash: '00000000ffffffff', informative: true },
        ],
      }],
    };
    await vault.saveDeviceMediaInventory('device-a', manifest);
    const photoDetailsJson = JSON.parse(execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c',
      "import json,sqlite3,sys;print(json.dumps(sqlite3.connect(sys.argv[1]).execute('select details_json from inventory_runs where inventory_run_id=?',(sys.argv[2],)).fetchone()[0]))",
      testDbPath, manifest.inventoryRunId], { encoding: 'utf8' })) as string;
    expect(JSON.parse(photoDetailsJson)).toMatchObject({ cacheReusedCount: 1,
      performance: { stage: 'photos-inventory', durationMs: 1000, cacheClassification: 'warm', frameCount: 3 } });
    const first = (await vault.getDeviceMediaInventory('device-a'))[0]!;
    expect(first.localIdentifier).toBe('photos-id-1');
    expect(first.frameFingerprints).toHaveLength(3);
    expect(first.inventoryRunId).toBe('inventory-run-1');

    await expect(vault.saveDeviceMediaInventory('device-a', {
      ...manifest,
      inventoryRunId: 'inventory-rollback',
      observedCount: 2,
      expectedCount: 2,
      assets: [
        { ...manifest.assets[0]!, durationSeconds: 9 },
        { ...manifest.assets[0]!, localIdentifier: null as never },
      ],
    })).rejects.toThrow();
    const afterFailure = (await vault.getDeviceMediaInventory('device-a'))[0]!;
    expect(afterFailure.durationSeconds).toBe(4);
    expect(afterFailure.inventoryRunId).toBe('inventory-run-1');

    await vault.saveDeviceMediaInventory('device-b', {
      ...manifest, inventoryRunId: 'newer-photos-generation', scanStartedAt: '2026-01-01T00:00:02.000Z',
      assets: [{ ...manifest.assets[0]!, durationSeconds: 7 }],
    });
    await expect(vault.saveDeviceMediaInventory('device-b', {
      ...manifest, inventoryRunId: 'older-photos-generation', scanStartedAt: '2026-01-01T00:00:01.000Z',
      assets: [{ ...manifest.assets[0]!, durationSeconds: 6 }],
    })).rejects.toThrow();
    const latest = (await vault.getDeviceMediaInventory('device-b'))[0]!;
    expect(latest.inventoryRunId).toBe('newer-photos-generation');
    expect(latest.durationSeconds).toBe(7);

    expect(await vault.getDeviceMediaInventory('device-a')).toHaveLength(1);
    await vault.saveDeviceMediaInventory('device-a', { ...manifest, inventoryRunId: 'inventory-run-3', assets: [{ ...manifest.assets[0]!, durationSeconds: 5 }] });
    const updated = (await vault.getDeviceMediaInventory('device-a'))[0]!;
    expect(updated.durationSeconds).toBe(5);
    expect(updated.inventoryRunId).toBe('inventory-run-3');
    expect(updated.revisionHash).not.toBe(first.revisionHash);
    await vault.saveDeviceMediaInventory('device-a', {
      ...manifest,
      inventoryRunId: 'inventory-run-4',
      assets: [{ ...manifest.assets[0]!, modificationDate: '2026-11-03T12:00:00.000Z',
        fingerprintEvidence: { source: 'photos-resource-ffmpeg', sha256: 'b'.repeat(64), resourceType: 'original-video',
          verdict: 'insufficient', durationSeconds: 4, frameFingerprints: [{ atSeconds: 1, hash: '0123456789abcdef', informative: true }] } }],
    });
    const modified = (await vault.getDeviceMediaInventory('device-a'))[0]!;
    expect(modified.modificationDate).toBe('2026-11-03T12:00:00.000Z');
    expect(modified.revisionHash).not.toBe(updated.revisionHash);
    expect(modified.fingerprintEvidence).toMatchObject({ source: 'photos-resource-ffmpeg', sha256: 'b'.repeat(64) });
    expect(modified.fingerprintEvidence?.frameFingerprints).toHaveLength(1);

    await vault.saveDeviceMediaInventory('device-a', {
      ...manifest, inventoryRunId: 'inventory-empty', observedCount: 0, expectedCount: 0, assets: [],
    });
    expect(await vault.getDeviceMediaInventory('device-a')).toEqual([]);
    expect(await vault.getDeviceMediaInventory('device-b')).toHaveLength(1);
    await vault.saveDeviceMediaInventory('device-b', {
      ...manifest, inventoryRunId: 'partial-photos-generation', scanStartedAt: '2026-01-01T00:00:03.000Z',
      coverage: 'partial', observedCount: 0, expectedCount: 1, fingerprintsComplete: false, assets: [],
    });
    expect(await vault.getDeviceMediaInventory('device-b')).toEqual([]);
  });

  it('persists Instagram content evidence and uses it for same-account duplicate decisions', async () => {
    const frames = [
      { atSeconds: 0.5, hash: '0000000000000000', informative: true },
      { atSeconds: 1.5, hash: '1111111111111111', informative: true },
      { atSeconds: 2.5, hash: '00000000ffffffff', informative: true },
      { atSeconds: 3.5, hash: 'ffffffff00000000', informative: true },
    ];
    await vault.saveInstagramProfileInventory({
      profileId: '@known-reels', deviceId: 'device-known', inventoryRunId: 'instagram-run-1',
      scope: 'profile-reels-and-video-posts', accountVerified: true, terminalObserved: true,
      coverage: 'complete', observedItems: 1, expectedItems: 1, observations: [{
        observationId: 'content-derived-observation-1', platformPostId: "post-'identifier-1",
        surface: 'profile-reels-tab', fingerprintStatus: 'collected', frameFingerprints: frames,
        evidence: { accountVerified: true, endObserved: true },
      }],
    });

    const duplicate = await vault.checkTemporalDuplicateForProfile('known-reels', {
      durationSeconds: 4, frames, coverage: 'complete',
    });
    expect(duplicate.verdict).toBe('duplicate');
    expect(duplicate.matchedIdentifier).toBe("post-'identifier-1");
    expect(duplicate.inventoryRunId).toBe('instagram-run-1');
    expect(duplicate.comparisons).toMatchObject([{ identifier: "post-'identifier-1", verdict: 'match' }]);

    const differentFrames = frames.map(frame => ({ ...frame, hash: (BigInt(`0x${frame.hash}`) ^ 0xffffffffffffffffn).toString(16).padStart(16, '0') }));
    const directComparison = compareMediaIdentity(
      { durationSeconds: 4, frames: differentFrames, coverage: 'complete' },
      { frames, coverage: 'complete' },
    );
    expect(directComparison.verdict, JSON.stringify(directComparison)).toBe('different');
    const different = await vault.checkTemporalDuplicateForProfile('known-reels', {
      durationSeconds: 4, frames: differentFrames, coverage: 'complete',
    });
    expect(different.verdict).toBe('clear');
    expect(different.inventoryRunId).toBe('instagram-run-1');
    expect(different.inventoryCoverage).toBe('complete');
    expect(different.comparisons).toMatchObject([{ identifier: "post-'identifier-1", verdict: 'different' }]);
  });

  it('uses only the latest Instagram inventory run while retaining permanent publication history', async () => {
    const frames = [
      { atSeconds: 0.5, hash: '0000000000000000', informative: true },
      { atSeconds: 1.5, hash: '1111111111111111', informative: true },
      { atSeconds: 2.5, hash: '00000000ffffffff', informative: true },
    ];
    await vault.saveInstagramProfileInventory({
      profileId: 'refreshed-profile', deviceId: 'device-a', inventoryRunId: 'old-partial-run',
      scope: 'profile-reels-and-video-posts', accountVerified: true, terminalObserved: false,
      coverage: 'partial', observedItems: 1, observations: [{
        observationId: 'old-unreadable-post', platformPostId: 'old-post', surface: 'profile-reels-tab',
        fingerprintStatus: 'unavailable', frameFingerprints: [],
      }],
    });
    const candidate = { durationSeconds: 3, frames, coverage: 'complete' as const };
    expect((await vault.checkTemporalDuplicateForProfile('refreshed-profile', candidate)).verdict).toBe('unknown');

    await vault.saveInstagramProfileInventory({
      profileId: 'refreshed-profile', deviceId: 'device-a', inventoryRunId: 'new-complete-run',
      scope: 'profile-reels-and-video-posts', accountVerified: true, terminalObserved: true,
      coverage: 'complete', observedItems: 0, expectedItems: 0, observations: [],
    });
    expect((await vault.checkTemporalDuplicateForProfile('refreshed-profile', candidate)).verdict).toBe('clear');

    await vault.saveInstagramProfileInventory({
      profileId: 'refreshed-profile', deviceId: 'device-a', inventoryRunId: 'latest-partial-run',
      scope: 'profile-reels-and-video-posts', accountVerified: true, terminalObserved: false,
      coverage: 'partial', observedItems: 0, observations: [],
    });
    expect((await vault.checkTemporalDuplicateForProfile('refreshed-profile', candidate)).verdict).toBe('unknown');

    const previouslyPublished = await vault.addVideo({
      filePath: testVideoPath, fileName: 'published-before-refresh.mp4', explicitThumbBuffer: fixtureFrame(),
    });
    execFileSync(process.platform === 'win32' ? 'python' : 'python3', [
      '-c', "import sqlite3,sys;c=sqlite3.connect(sys.argv[1]);c.execute('UPDATE videos SET frame_fingerprints_json=? WHERE video_id=?',(sys.argv[2],sys.argv[3]));c.commit();c.close()",
      testDbPath, JSON.stringify(frames), previouslyPublished.videoId,
    ], { stdio: 'pipe' });
    await vault.recordAccountGridVideo('refreshed-profile', previouslyPublished.visualHash, 0, previouslyPublished.videoId, 0, frames);
    expect((await vault.checkTemporalDuplicateForProfile('refreshed-profile', candidate)).verdict).toBe('duplicate');
  }, 15000);

  it('does not let a slower stale Instagram scan replace coverage from a newer scan', async () => {
    const frames = [
      { atSeconds: 0.5, hash: '0000000000000000', informative: true },
      { atSeconds: 1.5, hash: '1111111111111111', informative: true },
      { atSeconds: 2.5, hash: '00000000ffffffff', informative: true },
    ];
    await vault.saveInstagramProfileInventory({
      profileId: 'concurrent-profile', deviceId: 'device-a', inventoryRunId: 'newer-run',
      scope: 'profile-reels-and-video-posts', accountVerified: true, terminalObserved: true,
      coverage: 'complete', observedItems: 0, expectedItems: 0,
      startedAt: '2026-11-03T10:00:00.000Z', completedAt: '2026-11-03T10:20:00.000Z', observations: [],
    });
    await vault.saveInstagramProfileInventory({
      profileId: 'concurrent-profile', deviceId: 'device-b', inventoryRunId: 'older-slow-run',
      scope: 'profile-reels-and-video-posts', accountVerified: true, terminalObserved: true,
      coverage: 'complete', observedItems: 1, expectedItems: 1,
      startedAt: '2026-11-03T09:00:00.000Z', completedAt: '2026-11-03T10:30:00.000Z', observations: [{
        observationId: 'stale-run-duplicate', platformPostId: 'stale-post', surface: 'profile-reels-tab',
        fingerprintStatus: 'collected', frameFingerprints: frames,
      }],
    });
    const result = await vault.checkTemporalDuplicateForProfile('concurrent-profile', {
      durationSeconds: 3, frames, coverage: 'complete',
    });
    expect(result.verdict).toBe('clear');
  });

  it('serializes simultaneous inventory writes from independent vault processes by scan generation', async () => {
    const otherProcessView = new VideoVault(testDbPath);
    const common = {
      profileId: 'simultaneous-inventory', scope: 'profile-reels-and-video-posts' as const,
      accountVerified: true, terminalObserved: true, coverage: 'complete' as const,
    };
    const olderWrite = vault.saveInstagramProfileInventory({
      ...common, deviceId: 'device-old', inventoryRunId: 'simultaneous-old',
      observedItems: 0, expectedItems: 0,
      startedAt: '2026-11-03T09:00:00.000Z', completedAt: '2026-11-03T09:10:00.000Z', observations: [],
    });
    const newerWrite = otherProcessView.saveInstagramProfileInventory({
      ...common, deviceId: 'device-new', inventoryRunId: 'simultaneous-new',
      observedItems: 0, expectedItems: 0,
      startedAt: '2026-11-03T10:00:00.000Z', completedAt: '2026-11-03T10:10:00.000Z', observations: [],
    });
    await Promise.all([olderWrite, newerWrite]);

    const result = await vault.checkTemporalDuplicateForProfile('simultaneous-inventory', {
      durationSeconds: 3, frames: [0, 1, 2].map(atSeconds => ({ atSeconds, hash: `${atSeconds}`.repeat(16), informative: true })),
      coverage: 'complete',
    });
    expect(result.verdict).toBe('clear');
    const activeRunId = execFileSync(process.platform === 'win32' ? 'python' : 'python3', [
      '-c', "import sqlite3,sys;print(sqlite3.connect(sys.argv[1]).execute('select inventory_run_id from account_inventory_coverage where profile_id=?',('simultaneous-inventory',)).fetchone()[0])",
      testDbPath,
    ], { encoding: 'utf8' }).trim();
    expect(activeRunId).toBe('simultaneous-new');
  });

  it('rejects complete Instagram coverage when counts or content evidence are incomplete', async () => {
    const observations = [{
      observationId: 'incomplete-post', surface: 'profile-reels-tab' as const,
      fingerprintStatus: 'unavailable' as const, frameFingerprints: [],
    }];
    await expect(vault.saveInstagramProfileInventory({
      profileId: 'incomplete-reels', deviceId: 'device-1', inventoryRunId: 'unverified-account',
      scope: 'profile-reels-and-video-posts', accountVerified: false, terminalObserved: true,
      coverage: 'complete', observedItems: 1, observations,
    })).rejects.toThrow(/verified target account/);
    await expect(vault.saveInstagramProfileInventory({
      profileId: 'incomplete-reels', deviceId: 'device-1', inventoryRunId: 'bad-run-count',
      scope: 'profile-reels-and-video-posts', accountVerified: true, terminalObserved: true,
      coverage: 'complete', observedItems: 2, observations,
    })).rejects.toThrow(/one content result for every observed post/);
    await expect(vault.saveInstagramProfileInventory({
      profileId: 'incomplete-reels', deviceId: 'device-1', inventoryRunId: 'bad-run-evidence',
      scope: 'profile-reels-and-video-posts', accountVerified: true, terminalObserved: true,
      coverage: 'complete', observedItems: 1, expectedItems: 1, observations,
    })).rejects.toThrow(/without temporal content evidence/);

    await expect(vault.saveInstagramProfileInventory({
      profileId: 'incomplete-reels', deviceId: 'device-1', inventoryRunId: 'missing-expected-count',
      scope: 'profile-reels-and-video-posts', accountVerified: true, terminalObserved: true,
      coverage: 'complete', observedItems: 0, observations: [],
    })).rejects.toThrow(/confirmed account post count/);
    await expect(vault.saveInstagramProfileInventory({
      profileId: 'incomplete-reels', deviceId: 'device-1', inventoryRunId: 'repeated-frames',
      scope: 'profile-reels-and-video-posts', accountVerified: true, terminalObserved: true,
      coverage: 'complete', observedItems: 1, expectedItems: 1, observations: [{
        observationId: 'static-post', surface: 'profile-reels-tab', fingerprintStatus: 'collected',
        frameFingerprints: [0, 1, 2].map(atSeconds => ({ atSeconds, hash: '0000000000000000', informative: true })),
      }],
    })).rejects.toThrow(/without temporal content evidence/);

    const partial = await vault.saveInstagramProfileInventory({
      profileId: 'incomplete-reels', deviceId: 'device-1', inventoryRunId: 'partial-run',
      scope: 'profile-reels-and-video-posts', accountVerified: false, terminalObserved: false,
      coverage: 'partial', observedItems: 1, observations,
    });
    expect(partial).toBeUndefined();
    const duplicate = await vault.checkTemporalDuplicateForProfile('incomplete-reels', {
      durationSeconds: 4,
      frames: [0, 1, 2].map(atSeconds => ({ atSeconds, hash: '0000000000000000', informative: true })),
      coverage: 'complete',
    });
    expect(duplicate.verdict).toBe('unknown');
  });

  it('treats legacy complete coverage without an expected count as unknown', async () => {
    await saveCompleteInventory(vault, 'legacy-count-profile', 'legacy-count-run');
    const mutate = "import sqlite3,sys;c=sqlite3.connect(sys.argv[1]);c.execute(\"UPDATE account_inventory_coverage SET details_json=json_remove(details_json, '$.expectedItems') WHERE profile_id=?\",('legacy-count-profile',));c.execute(\"UPDATE inventory_runs SET details_json=json_remove(details_json, '$.expectedItems') WHERE inventory_run_id=?\",('legacy-count-run',));c.commit();c.close()";
    execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', mutate, testDbPath], { stdio: 'pipe' });
    const candidate = {
      frames: [
        { atSeconds: 0.5, hash: '0123456789abcdef', informative: true },
        { atSeconds: 1.5, hash: 'fedcba9876543210', informative: true },
        { atSeconds: 2.5, hash: '0f0f0f0f0f0f0f0f', informative: true },
      ],
      coverage: 'complete' as const,
    };
    expect((await vault.checkTemporalDuplicateForProfile('legacy-count-profile', candidate)).verdict).toBe('unknown');
  });

  it('retains an account-verified duplicate when a later scan misses the post', async () => {
    const profileId = 'observed-profile';
    const frames = ['0123456789abcdef', 'fedcba9876543210', '0f0f0f0f0f0f0f0f']
      .map((hash, atSeconds) => ({ atSeconds, hash, informative: true }));
    await vault.saveInstagramProfileInventory({
      profileId, deviceId: 'test-device', inventoryRunId: 'observed-post',
      scope: 'profile-reels-and-video-posts', accountVerified: false, terminalObserved: false,
      coverage: 'partial', observedItems: 1, observations: [{
        observationId: 'historical-observation', platformPostId: 'verifiedPost',
        surface: 'profile-reels-tab', fingerprintStatus: 'collected', frameFingerprints: frames,
        evidence: { accountVerified: true },
      }],
    });
    await vault.setAccountInventoryCoverage({
      profileId, coverage: 'partial', inventoryRunId: 'subsequent-incomplete-scan', observedItems: 0,
    });
    const candidate = { frames, coverage: 'complete' as const };
    expect(await vault.checkTemporalDuplicateForProfile(profileId, candidate))
      .toMatchObject({ verdict: 'duplicate', matchedIdentifier: 'verifiedPost' });
    expect((await vault.checkTemporalDuplicateForProfile('different-profile', candidate)).verdict).toBe('unknown');
  });

  it('persists a completed account scan and invalidates it after an interrupted scan', async () => {
    const adapter: InstagramInventoryAdapter = {
      readProfile: async () => ({ handle: 'scan-profile', exactPostCount: 0 }),
      readPage: async () => ({ items: [], terminalObserved: true, nextCursor: null }),
      collectVideo: async () => { throw new Error('No videos in this account'); },
    };
    const input = { profileId: 'scan-profile', deviceId: 'scan-device', signal: new AbortController().signal };
    const candidate = { coverage: 'complete' as const, frames: ['0123456789abcdef', 'fedcba9876543210', '0f0f0f0f0f0f0f0f']
      .map((hash, atSeconds) => ({ atSeconds, hash, informative: true })) };
    const result = await collectAndSaveInstagramProfileInventory(vault, adapter, input);
    expect(result.coverage).toBe('complete');
    expect((await vault.checkTemporalDuplicateForProfile('scan-profile', candidate)).verdict).toBe('clear');
    let coverageDuringScan: string | undefined;
    adapter.readPage = async () => {
      coverageDuringScan = (await vault.checkTemporalDuplicateForProfile('scan-profile', candidate)).verdict;
      throw new Error('Device disconnected');
    };
    const failed = await collectAndSaveInstagramProfileInventory(vault, adapter, input);
    expect(failed.coverage).toBe('partial');
    expect(coverageDuringScan).toBe('unknown');
    expect(failed.inventoryRunId).not.toBe(result.inventoryRunId);
    expect((await vault.checkTemporalDuplicateForProfile('scan-profile', candidate)).verdict).toBe('unknown');
  });

  it('does not use an audit-only empty profile scan to authorize Share', async () => {
    const adapter: InstagramInventoryAdapter = {
      readProfile: async () => ({ handle: 'audit-profile', exactPostCount: 0 }),
      readPage: async () => ({ items: [], terminalObserved: true, nextCursor: null }),
      collectVideo: async () => { throw new Error('No videos in this account'); },
    };
    const result = await collectAndSaveInstagramProfileInventory(vault, adapter, {
      profileId: 'audit-profile', deviceId: 'audit-device', signal: new AbortController().signal, auditOnly: true,
    });
    expect(result.coverage).toBe('partial');
    expect(result.reason).toContain('cannot authorize Share');
    const frames = ['0123456789abcdef', 'fedcba9876543210', '0f0f0f0f0f0f0f0f']
      .map((hash, atSeconds) => ({ atSeconds, hash, informative: true }));
    expect((await vault.checkTemporalDuplicateForProfile('audit-profile', { frames, coverage: 'complete' })).verdict).toBe('unknown');
  });

  it('does not let a superseded Instagram scan commit over a newer generation', async () => {
    let continueFirst!: () => void;
    let firstStarted!: () => void;
    const started = new Promise<void>(resolve => { firstStarted = resolve; });
    const proceed = new Promise<void>(resolve => { continueFirst = resolve; });
    const adapter: InstagramInventoryAdapter = {
      readProfile: async () => ({ handle: 'generation-profile', exactPostCount: 0 }),
      readPage: async () => ({ items: [], terminalObserved: true, nextCursor: null }),
      collectVideo: async () => { throw new Error('No videos'); },
    };
    const slow: InstagramInventoryAdapter = { ...adapter, readProfile: async () => {
      firstStarted(); await proceed; return { handle: 'generation-profile', exactPostCount: 0 };
    } };
    const input = { profileId: 'generation-profile', deviceId: 'scan-device', signal: new AbortController().signal };
    const older = collectAndSaveInstagramProfileInventory(vault, slow, input);
    await started;
    const newer = await collectAndSaveInstagramProfileInventory(vault, adapter, input);
    expect(newer.coverage).toBe('complete');
    continueFirst();
    await expect(older).rejects.toThrow();
    const frames = ['0123456789abcdef', 'fedcba9876543210', '0f0f0f0f0f0f0f0f']
      .map((hash, atSeconds) => ({ atSeconds, hash, informative: true }));
    expect((await vault.checkTemporalDuplicateForProfile('generation-profile', { frames, coverage: 'complete' })).verdict).toBe('clear');
  }, 15_000);

  it('does not let a complete but stale Instagram snapshot authorize a current-run publication', async () => {
    const candidate = { coverage: 'complete' as const, frames: [
      { atSeconds: 0, hash: '0123456789abcdef', informative: true },
      { atSeconds: 1, hash: 'fedcba9876543210', informative: true },
      { atSeconds: 2, hash: '0f0f0f0f0f0f0f0f', informative: true },
    ] };
    await saveCompleteInventory(vault, 'stale-run-profile', 'prior-complete-run');
    expect((await vault.checkTemporalDuplicateForProfile('stale-run-profile', candidate)).verdict).toBe('clear');
    const required = await vault.checkTemporalDuplicateForProfile('stale-run-profile', candidate, {
      requiredInventoryRunId: 'current-publication-run',
    });
    expect(required).toMatchObject({
      verdict: 'unknown',
      inventoryRunId: 'prior-complete-run',
      reason: 'Latest Instagram inventory is not the complete run confirmed for this publication attempt.',
    });
  });

  it('returns unknown when an otherwise complete Instagram inventory is too old for final Share', async () => {
    const candidate = { coverage: 'complete' as const, frames: [
      { atSeconds: 0, hash: '0123456789abcdef', informative: true },
      { atSeconds: 1, hash: 'fedcba9876543210', informative: true },
      { atSeconds: 2, hash: '0f0f0f0f0f0f0f0f', informative: true },
    ] };
    const old = new Date(Date.now() - 11 * 60_000).toISOString();
    await vault.saveInstagramProfileInventory({
      profileId: 'freshness-profile', deviceId: 'test-device', inventoryRunId: 'old-complete-run',
      scope: 'profile-reels-and-video-posts', accountVerified: true, terminalObserved: true,
      coverage: 'complete', observedItems: 0, expectedItems: 0, startedAt: old, completedAt: old, observations: [],
    });
    const stale = await vault.checkTemporalDuplicateForProfile('freshness-profile', candidate, { maxInventoryAgeMs: 10 * 60_000 });
    expect(stale).toMatchObject({
      verdict: 'unknown', inventoryRunId: 'old-complete-run',
      reason: 'The latest Instagram inventory exceeded the allowed pre-Share freshness window.',
    });
    await saveCompleteInventory(vault, 'freshness-profile', 'new-complete-run');
    const fresh = await vault.checkTemporalDuplicateForProfile('freshness-profile', candidate, { maxInventoryAgeMs: 60_000 });
    expect(fresh.verdict).toBe('clear');
  });

  it('does not clear a profile when post identities are missing or repeated', async () => {
    const frames = ['0123456789abcdef', 'fedcba9876543210', '0f0f0f0f0f0f0f0f']
      .map((hash, atSeconds) => ({ atSeconds, hash, informative: true }));
    const candidate = { coverage: 'complete' as const, frames: ['aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb', 'cccccccccccccccc']
      .map((hash, atSeconds) => ({ atSeconds, hash, informative: true })) };
    const observation = { observationId: 'id-proof-one', surface: 'profile-reels-tab' as const,
      fingerprintStatus: 'collected' as const, frameFingerprints: frames };
    await saveCompleteInventory(vault, 'id-proof', 'missing-id-run', [observation]);
    expect((await vault.checkTemporalDuplicateForProfile('id-proof', candidate)).verdict).toBe('unknown');
    await saveCompleteInventory(vault, 'id-proof', 'repeated-id-run', [
      { ...observation, observationId: 'id-proof-two', platformPostId: 'same-post' },
      { ...observation, observationId: 'id-proof-three', platformPostId: 'same-post' },
    ]);
    expect((await vault.checkTemporalDuplicateForProfile('id-proof', candidate)).verdict).toBe('unknown');
  });

  it('does not overwrite stored Instagram evidence when a run or observation ID is reused', async () => {
    const frames = ['0123456789abcdef', 'fedcba9876543210', '0f0f0f0f0f0f0f0f']
      .map((hash, atSeconds) => ({ atSeconds, hash, informative: true }));
    const observation = { observationId: 'immutable-observation', platformPostId: 'original-post',
      surface: 'profile-reels-tab' as const, fingerprintStatus: 'collected' as const, frameFingerprints: frames };
    await saveCompleteInventory(vault, 'immutable-profile', 'immutable-run', [observation]);
    await expect(saveCompleteInventory(vault, 'immutable-profile', 'immutable-run', [])).rejects.toThrow();
    await expect(saveCompleteInventory(vault, 'immutable-profile', 'another-run', [
      { ...observation, platformPostId: 'replacement-post' },
    ])).rejects.toThrow();
    const result = await vault.checkTemporalDuplicateForProfile('immutable-profile', { frames, coverage: 'complete' });
    expect(result.verdict).toBe('duplicate');
    expect(result.matchedIdentifier).toBe('original-post');
  });

  it('keeps a submitted Share unresolved across restart until explicit publication verification', async () => {
    const added = await vault.addVideo({ filePath: testVideoPath, explicitThumbBuffer: fixtureFrame() });
    const owner = await vault.reserveVideo(added.videoId, 'profile-ledger', 'attempt-owner');
    const attemptId = await vault.beginPublicationAttempt({
      runId: 'run-1', deviceId: 'device-1', profileId: 'profile-ledger', videoId: added.videoId,
      reservationOwnerToken: owner!,
    });
    await vault.transitionPublicationAttempt(attemptId, owner!, ['reserved'], 'selected_verified');
    await vault.transitionPublicationAttempt(attemptId, owner!, ['selected_verified'], 'ready');
    await saveCompleteInventory(vault, 'profile-ledger', 'ledger-baseline', [], 'device-1');
    await vault.transitionPublicationAttempt(attemptId, owner!, ['ready'], 'submitting', undefined, { requiredInventoryRunId: 'ledger-baseline' });

    const newVaultInstance = new VideoVault(testDbPath);
    const unresolved = await newVaultInstance.getUnresolvedPublicationAttempt('profile-ledger');
    expect(unresolved?.attemptId).toBe(attemptId);
    expect(unresolved?.state).toBe('submitting');
    await expect(newVaultInstance.transitionPublicationAttempt(attemptId, 'wrong-owner', ['submitting'], 'submitted_unknown')).rejects.toThrow(/ownership changed/);
    await newVaultInstance.transitionPublicationAttempt(attemptId, owner!, ['submitting'], 'submitted_unknown');
    expect((await vault.getUnresolvedPublicationAttempt('profile-ledger'))?.state).toBe('submitted_unknown');
    await expect(vault.transitionPublicationAttempt(attemptId, owner!, ['submitted_unknown'], 'published_verified', { postEvidence: 'unverified bypass' }))
      .rejects.toThrow(/evidence-backed atomic finalization/);
    expect((await newVaultInstance.getUnresolvedPublicationAttempt('profile-ledger'))?.state).toBe('submitted_unknown');
  }, 30_000);

  it('preserves the submitted-unknown lock after a real Node process crashes', async () => {
    const added = await vault.addVideo({ filePath: testVideoPath, explicitThumbBuffer: fixtureFrame() });
    const owner = await vault.reserveVideo(added.videoId, 'process-crash-profile', 'process-crash-owner');
    const attemptId = await vault.beginPublicationAttempt({ runId: 'crash-run', deviceId: 'crash-device',
      profileId: 'process-crash-profile', videoId: added.videoId, reservationOwnerToken: owner! });
    await vault.transitionPublicationAttempt(attemptId, owner!, ['reserved'], 'selected_verified');
    await vault.transitionPublicationAttempt(attemptId, owner!, ['selected_verified'], 'ready');
    await saveCompleteInventory(vault, 'process-crash-profile', 'crash-baseline', [], 'crash-device');

    const workerModule = path.resolve(`test-fixtures-vault-crash-worker-${process.pid}.mjs`);
    const bundled = await build({ entryPoints: [path.resolve('src/main/video-vault.ts')], bundle: true,
      platform: 'node', format: 'esm', packages: 'external', write: false });
    await writeFile(workerModule, bundled.outputFiles[0]!.text, 'utf8');
    try {
      const code = `import { VideoVault } from ${JSON.stringify(pathToFileURL(workerModule).href)};
        const vault = new VideoVault(process.argv[1]);
        await vault.initialize();
        await vault.transitionPublicationAttempt(process.argv[2], process.argv[3], ['ready'], 'submitting', undefined, { requiredInventoryRunId: 'crash-baseline' });
        process.exit(73);`;
      const exitCode = await new Promise<number>((resolve, reject) => {
        const child = spawn(process.execPath, ['--input-type=module', '-e', code,
          testDbPath, attemptId, owner!], { cwd: process.cwd(), stdio: ['ignore', 'ignore', 'pipe'] });
        let stderr = '';
        child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
        child.once('error', reject);
        child.once('close', codeValue => {
          if (codeValue === null) return reject(new Error(`Crash worker terminated by signal: ${stderr}`));
          resolve(codeValue);
        });
      });
      expect(exitCode).toBe(73);

      // This is a separate parent-side connection after the child process has exited.
      const restartedVault = new VideoVault(testDbPath);
      const unresolved = await restartedVault.getUnresolvedPublicationAttempt('process-crash-profile');
      expect(unresolved).toMatchObject({ attemptId, state: 'submitting', reservationOwnerToken: owner });
      await expect(restartedVault.reserveVideo(added.videoId, 'process-crash-profile', 'replacement-owner')).resolves.toBeNull();
      await restartedVault.recoverExpiredPublicationAttempts(new Date(Date.now() + 48 * 60 * 60 * 1000));
      expect((await restartedVault.getUnresolvedPublicationAttempt('process-crash-profile'))?.state).toBe('submitting');
      expect((await restartedVault.getVideoById(added.videoId))?.status).toBe('reserved');
    } finally { await unlink(workerModule).catch(() => {}); }
  }, 30_000);

  it('dispatches fake Share once across a process crash and reconciles the selected variant on the same account', async () => {
    const profileId = 'share-crash-profile';
    const deviceId = 'share-crash-device';
    const sourceFrames = ['0000000000000000', '1111111111111111', '2222222222222222', '3333333333333333']
      .map((hash, index) => ({ atSeconds: index + 0.5, hash, informative: true }));
    const selectedFrames = ['ffffffffffffffff', 'eeeeeeeeeeeeeeee', 'dddddddddddddddd', 'cccccccccccccccc']
      .map((hash, index) => ({ atSeconds: index + 0.5, hash, informative: true }));
    const source = await vault.addVideo({ filePath: testVideoPath, explicitThumbBuffer: fixtureFrame() });
    const setSourceFrames = "import sqlite3,sys;c=sqlite3.connect(sys.argv[1]);c.execute('UPDATE videos SET frame_fingerprints_json=? WHERE video_id=?',(sys.argv[2],sys.argv[3]));c.commit();c.close()";
    execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', setSourceFrames,
      testDbPath, JSON.stringify(sourceFrames), source.videoId], { stdio: 'pipe' });
    const variantPath = path.join(testRoot, 'share-crash-variant.mp4');
    const workerModule = path.resolve(`test-fixtures-vault-share-crash-worker-${process.pid}.mjs`);
    const shareJournal = path.join(testRoot, 'vault-share-journal.jsonl');
    try {
      await writeFile(variantPath, Buffer.from('selected transformed variant bytes 1234567890'));
      await writeFile(shareJournal, '');
      const variant = await vault.registerMediaVariant(source.videoId, variantPath,
        { kind: 'speed', speedFactor: 1.3 }, fixtureFrame());
      const owner = await vault.reserveVideo(source.videoId, profileId, 'share-crash-owner');
      const attemptId = await vault.beginPublicationAttempt({ runId: 'share-crash-run', deviceId, profileId,
        videoId: source.videoId, reservationOwnerToken: owner! });
      await vault.transitionPublicationAttempt(attemptId, owner!, ['reserved'], 'selected_verified');
      await vault.transitionPublicationAttempt(attemptId, owner!, ['selected_verified'], 'ready');
      await saveCompleteInventory(vault, profileId, 'share-crash-baseline', [], deviceId);

      const bundled = await build({ entryPoints: [path.resolve('src/main/video-vault.ts')], bundle: true,
        platform: 'node', format: 'esm', packages: 'external', write: false });
      await writeFile(workerModule, bundled.outputFiles[0]!.text, 'utf8');
      const workerCode = `import { appendFile } from 'node:fs/promises';
        import { VideoVault } from ${JSON.stringify(pathToFileURL(workerModule).href)};
        const [dbPath, attemptId, ownerToken, profileId, deviceId, journalPath, selectedMediaJson] = process.argv.slice(1);
        const vault = new VideoVault(dbPath);
        await vault.initialize();
        const unresolved = await vault.getUnresolvedPublicationAttempt(profileId);
        if (!unresolved || unresolved.attemptId !== attemptId || unresolved.state !== 'ready') throw new Error('Attempt was not ready for Share.');
        const selectedMedia = JSON.parse(selectedMediaJson);
        await vault.transitionPublicationAttempt(attemptId, ownerToken, ['ready'], 'submitting', { selectedMedia }, { requiredInventoryRunId: 'share-crash-baseline' });
        await appendFile(journalPath, JSON.stringify({ action: 'Share', attemptId, profileId, deviceId,
          variantId: selectedMedia.variantId, contentSha256: selectedMedia.sha256,
          frameFingerprints: selectedMedia.frameFingerprints }) + '\\n');
        process.exit(73);`;
      const workerExitCode = await new Promise<number>((resolve, reject) => {
        const child = spawn(process.execPath, ['--input-type=module', '-e', workerCode, testDbPath, attemptId, owner!,
          profileId, deviceId, shareJournal, JSON.stringify({ sha256: variant.sha256, variantId: variant.variantId,
            durationSeconds: 4, frameFingerprints: selectedFrames })], { cwd: process.cwd(), stdio: ['ignore', 'ignore', 'pipe'] });
        let stderr = '';
        child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
        child.once('error', reject);
        child.once('close', code => code === null
          ? reject(new Error(`Fake Share worker terminated by signal: ${stderr}`))
          : resolve(code));
      });
      expect(workerExitCode).toBe(73);

      const restartedVault = new VideoVault(testDbPath);
      const unresolved = await restartedVault.getUnresolvedPublicationAttempt(profileId);
      expect(unresolved).toMatchObject({ attemptId, profileId, deviceId, state: 'submitting', reservationOwnerToken: owner });

      // A fresh worker process uses the same durable unresolved-attempt gate as
      // media-publish before it can call the fake Share transport. A restart
      // therefore cannot silently dispatch the same attempt a second time.
      const retryCode = `import { appendFile } from 'node:fs/promises';
        import { VideoVault } from ${JSON.stringify(pathToFileURL(workerModule).href)};
        const [dbPath, profileId, journalPath, attemptId, deviceId] = process.argv.slice(1);
        const vault = new VideoVault(dbPath);
        await vault.initialize();
        const unresolved = await vault.getUnresolvedPublicationAttempt(profileId);
        if (unresolved) process.exit(0);
        await appendFile(journalPath, JSON.stringify({ action: 'Share', attemptId, profileId, deviceId, retry: true }) + '\\n');`;
      const retryExitCode = await new Promise<number>((resolve, reject) => {
        const child = spawn(process.execPath, ['--input-type=module', '-e', retryCode,
          testDbPath, profileId, shareJournal, attemptId, deviceId], { cwd: process.cwd(), stdio: ['ignore', 'ignore', 'pipe'] });
        let stderr = '';
        child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
        child.once('error', reject);
        child.once('close', code => code === null
          ? reject(new Error(`Restarted worker terminated by signal: ${stderr}`))
          : resolve(code));
      });
      expect(retryExitCode).toBe(0);
      await expect(restartedVault.reserveVideo(source.videoId, profileId, 'share-crash-retry-owner')).resolves.toBeNull();
      await restartedVault.recoverExpiredPublicationAttempts(new Date(Date.now() + 48 * 60 * 60 * 1000));
      expect((await restartedVault.getUnresolvedPublicationAttempt(profileId))?.state).toBe('submitting');

      const later = new Date(Date.now() + 3_000).toISOString();
      await restartedVault.saveInstagramProfileInventory({
        profileId, deviceId: 'different-device', inventoryRunId: 'share-crash-wrong-device',
        scope: 'profile-reels-and-video-posts', accountVerified: true, terminalObserved: false,
        coverage: 'partial', observedItems: 1, startedAt: later, completedAt: later, observations: [{
          observationId: 'share-crash-wrong-device-post', platformPostId: 'wrong-device-post', surface: 'profile-reels-tab',
          fingerprintStatus: 'collected', frameFingerprints: selectedFrames,
        }],
      });
      await restartedVault.saveInstagramProfileInventory({
        profileId: 'other-share-crash-profile', deviceId, inventoryRunId: 'share-crash-wrong-account',
        scope: 'profile-reels-and-video-posts', accountVerified: true, terminalObserved: false,
        coverage: 'partial', observedItems: 1, startedAt: later, completedAt: later, observations: [{
          observationId: 'share-crash-wrong-account-post', platformPostId: 'wrong-account-post', surface: 'profile-reels-tab',
          fingerprintStatus: 'collected', frameFingerprints: selectedFrames,
        }],
      });
      await restartedVault.saveInstagramProfileInventory({
        profileId, deviceId, inventoryRunId: 'share-crash-reconciliation',
        scope: 'profile-reels-and-video-posts', accountVerified: true, terminalObserved: false,
        coverage: 'partial', observedItems: 2, startedAt: later, completedAt: later, observations: [{
          observationId: 'share-crash-original-content', platformPostId: 'original-looking-post', surface: 'profile-reels-tab',
          fingerprintStatus: 'collected', frameFingerprints: sourceFrames,
        }, {
          observationId: 'share-crash-selected-content', platformPostId: 'selected-variant-post', surface: 'profile-reels-tab',
          fingerprintStatus: 'collected', frameFingerprints: selectedFrames,
        }],
      });

      await expect(restartedVault.reconcileUnknownAttemptFromObservation({ attemptId, ownerToken: owner!,
        observationId: 'share-crash-wrong-device-post' })).resolves.toMatchObject({ confirmed: false });
      await expect(restartedVault.reconcileUnknownAttemptFromObservation({ attemptId, ownerToken: owner!,
        observationId: 'share-crash-wrong-account-post' })).resolves.toMatchObject({ confirmed: false });
      await expect(restartedVault.reconcileUnknownAttemptFromObservation({ attemptId, ownerToken: owner!,
        observationId: 'share-crash-original-content' })).resolves.toMatchObject({ confirmed: false });
      await expect(restartedVault.reconcileUnknownAttemptFromObservation({ attemptId, ownerToken: owner!,
        observationId: 'share-crash-selected-content' })).resolves.toMatchObject({ confirmed: true });

      const dispatched = (await readFile(shareJournal, 'utf8')).trim().split(/\r?\n/u).filter(Boolean).map(line => JSON.parse(line));
      expect(dispatched).toEqual([{ action: 'Share', attemptId, profileId, deviceId, variantId: variant.variantId,
        contentSha256: variant.sha256, frameFingerprints: selectedFrames }]);
      expect((await restartedVault.getUnresolvedPublicationAttempt(profileId))).toBeNull();
      expect((await restartedVault.getVideoById(source.videoId))?.status).toBe('published');
      expect((await restartedVault.getVideoById(source.videoId))?.publishedToProfileId).toBe(profileId);
    } finally {
      await unlink(variantPath).catch(() => {});
      await unlink(workerModule).catch(() => {});
      await unlink(shareJournal).catch(() => {});
    }
  }, 45_000);

  it('recovers only expired pre-submit attempts and releases their video reservation', async () => {
    vault = new VideoVault(testDbPath, { publicationLeaseMs: 60_000 });
    await vault.initialize();
    const added = await vault.addVideo({ filePath: testVideoPath, explicitThumbBuffer: fixtureFrame() });
    const owner = await vault.reserveVideo(added.videoId, 'lease-profile', 'lease-owner');
    const attemptId = await vault.beginPublicationAttempt({ runId: 'lease-run', deviceId: 'lease-device',
      profileId: 'lease-profile', videoId: added.videoId, reservationOwnerToken: owner! });
    await vault.transitionPublicationAttempt(attemptId, owner!, ['reserved'], 'selected_verified');
    await vault.transitionPublicationAttempt(attemptId, owner!, ['selected_verified'], 'ready');

    await vault.recoverExpiredPublicationAttempts(new Date(Date.now() + 5 * 60_000));

    expect(await vault.getUnresolvedPublicationAttempt('lease-profile')).toBeNull();
    expect((await vault.getVideoById(added.videoId))?.status).toBe('queued');
    expect(await vault.reserveVideo(added.videoId, 'lease-profile', 'replacement-owner')).toBe('replacement-owner');
    const attemptState = execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c',
      "import sqlite3,sys;print(sqlite3.connect(sys.argv[1]).execute('select state from publication_attempts where attempt_id=?',(sys.argv[2],)).fetchone()[0])",
      testDbPath, attemptId], { encoding: 'utf8' }).trim();
    expect(attemptState).toBe('failed_before_submit');
  });

  it('never expires submitting or submitted_unknown attempts', async () => {
    vault = new VideoVault(testDbPath, { publicationLeaseMs: 60_000 });
    await vault.initialize();
    const added = await vault.addVideo({ filePath: testVideoPath, explicitThumbBuffer: fixtureFrame() });
    const owner = await vault.reserveVideo(added.videoId, 'uncertain-lease-profile', 'uncertain-lease-owner');
    const attemptId = await vault.beginPublicationAttempt({ runId: 'uncertain-lease-run', deviceId: 'uncertain-lease-device',
      profileId: 'uncertain-lease-profile', videoId: added.videoId, reservationOwnerToken: owner! });
    await vault.transitionPublicationAttempt(attemptId, owner!, ['reserved'], 'selected_verified');
    await vault.transitionPublicationAttempt(attemptId, owner!, ['selected_verified'], 'ready');
    await saveCompleteInventory(vault, 'uncertain-lease-profile', 'uncertain-lease-baseline', [], 'uncertain-lease-device');
    await vault.transitionPublicationAttempt(attemptId, owner!, ['ready'], 'submitting', undefined, { requiredInventoryRunId: 'uncertain-lease-baseline' });

    await vault.recoverExpiredPublicationAttempts(new Date(Date.now() + 24 * 60 * 60 * 1000));
    expect((await vault.getUnresolvedPublicationAttempt('uncertain-lease-profile'))?.state).toBe('submitting');
    expect((await vault.getVideoById(added.videoId))?.status).toBe('reserved');

    await vault.transitionPublicationAttempt(attemptId, owner!, ['submitting'], 'submitted_unknown');
    await vault.recoverExpiredPublicationAttempts(new Date(Date.now() + 48 * 60 * 60 * 1000));
    expect((await vault.getUnresolvedPublicationAttempt('uncertain-lease-profile'))?.state).toBe('submitted_unknown');
    expect((await vault.getVideoById(added.videoId))?.status).toBe('reserved');
  });

  it('allows another profile on the same device to claim a publication attempt when a different profile holds submitted_unknown', async () => {
    const videoA = await vault.addVideo({ filePath: testVideoPath, explicitThumbBuffer: fixtureFrame() });
    const videoB = await vault.addVideo({ filePath: testVideoPath, explicitThumbBuffer: fixtureFrame() });
    const claimA = await vault.claimPublicationAttempt({
      runId: 'run-a',
      deviceId: 'iphone-7-plus',
      profileId: 'old_removed_account',
      videoId: videoA.videoId,
    });
    expect(claimA).toBeTruthy();
    await vault.transitionPublicationAttempt(claimA!.attemptId, claimA!.ownerToken, ['reserved'], 'selected_verified');
    await vault.transitionPublicationAttempt(claimA!.attemptId, claimA!.ownerToken, ['selected_verified'], 'ready');
    await saveCompleteInventory(vault, 'old_removed_account', 'inv-a', [], 'iphone-7-plus');
    await vault.transitionPublicationAttempt(
      claimA!.attemptId,
      claimA!.ownerToken,
      ['ready'],
      'submitting',
      undefined,
      { requiredInventoryRunId: 'inv-a' },
    );
    await vault.transitionPublicationAttempt(claimA!.attemptId, claimA!.ownerToken, ['submitting'], 'submitted_unknown');

    // A second account on the same device can still publish cleanly, while the old account itself stays locked.
    const blockedSameProfile = await vault.claimPublicationAttempt({
      runId: 'run-a2',
      deviceId: 'iphone-7-plus',
      profileId: 'old_removed_account',
      videoId: videoB.videoId,
    });
    expect(blockedSameProfile).toBeNull();

    const claimB = await vault.claimPublicationAttempt({
      runId: 'run-b',
      deviceId: 'iphone-7-plus',
      profileId: 'leah742621',
      videoId: videoB.videoId,
    });
    expect(claimB).toBeTruthy();
  });

  it('does not enter submitting without an atomic complete account baseline', async () => {
    const added = await vault.addVideo({ filePath: testVideoPath, explicitThumbBuffer: fixtureFrame() });
    const owner = await vault.reserveVideo(added.videoId, 'missing-baseline-profile', 'baseline-owner');
    const attemptId = await vault.beginPublicationAttempt({
      runId: 'no-baseline-run', deviceId: 'baseline-device', profileId: 'missing-baseline-profile',
      videoId: added.videoId, reservationOwnerToken: owner!,
    });
    await vault.transitionPublicationAttempt(attemptId, owner!, ['reserved'], 'selected_verified');
    await vault.transitionPublicationAttempt(attemptId, owner!, ['selected_verified'], 'ready');
    await expect(vault.transitionPublicationAttempt(attemptId, owner!, ['ready'], 'submitting')).rejects.toThrow(/requires the Instagram inventory generation/);
    await expect(vault.transitionPublicationAttempt(attemptId, owner!, ['ready'], 'submitting', undefined, { requiredInventoryRunId: 'expected-baseline' })).rejects.toThrow();
    expect((await vault.getUnresolvedPublicationAttempt('missing-baseline-profile'))?.state).toBe('ready');
    await saveCompleteInventory(vault, 'missing-baseline-profile', 'wrong-device-baseline', [], 'other-device');
    await expect(vault.transitionPublicationAttempt(attemptId, owner!, ['ready'], 'submitting', undefined, { requiredInventoryRunId: 'wrong-device-baseline' })).rejects.toThrow();
    const frames = [
      { atSeconds: 0.5, hash: '0123456789abcdef', informative: true },
      { atSeconds: 1.5, hash: 'fedcba9876543210', informative: true },
      { atSeconds: 2.5, hash: '0f0f0f0f0f0f0f0f', informative: true },
    ];
    await saveCompleteInventory(vault, 'missing-baseline-profile', 'no-stable-post-id', [{
      observationId: 'content-only', surface: 'profile-reels-tab', fingerprintStatus: 'collected', frameFingerprints: frames,
    }], 'baseline-device');
    await expect(vault.transitionPublicationAttempt(attemptId, owner!, ['ready'], 'submitting', undefined, { requiredInventoryRunId: 'no-stable-post-id' })).rejects.toThrow();
    expect((await vault.getUnresolvedPublicationAttempt('missing-baseline-profile'))?.state).toBe('ready');
  });

  it('atomically refuses Share when the checked account inventory is superseded before submitting', async () => {
    const profileId = 'superseded-share-profile';
    const deviceId = 'superseded-share-device';
    const frames = ['0123456789abcdef', 'fedcba9876543210', '0f0f0f0f0f0f0f0f']
      .map((hash, atSeconds) => ({ atSeconds, hash, informative: true }));
    const candidate = { frames, coverage: 'complete' as const };
    const added = await vault.addVideo({ filePath: testVideoPath, explicitThumbBuffer: fixtureFrame() });
    const owner = await vault.reserveVideo(added.videoId, profileId, 'superseded-owner');
    const attemptId = await vault.beginPublicationAttempt({ runId: 'superseded-run', deviceId, profileId,
      videoId: added.videoId, reservationOwnerToken: owner! });
    await vault.transitionPublicationAttempt(attemptId, owner!, ['reserved'], 'selected_verified');
    await vault.transitionPublicationAttempt(attemptId, owner!, ['selected_verified'], 'ready');
    await saveCompleteInventory(vault, profileId, 'old-clear-generation', [], deviceId);
    expect((await vault.checkTemporalDuplicateForProfile(profileId, candidate,
      { requiredInventoryRunId: 'old-clear-generation' })).verdict).toBe('clear');

    // A different connection publishes a newer complete snapshot after the
    // caller's final duplicate check but before the submitting transaction.
    const other = new VideoVault(testDbPath);
    await other.initialize();
    await saveCompleteInventory(other, profileId, 'new-duplicate-generation', [{
      observationId: 'new-duplicate-observation', platformPostId: 'new-duplicate-post',
      surface: 'profile-reels-tab', fingerprintStatus: 'collected', frameFingerprints: frames,
    }], deviceId);
    expect((await vault.checkTemporalDuplicateForProfile(profileId, candidate,
      { requiredInventoryRunId: 'new-duplicate-generation' })).verdict).toBe('duplicate');
    await expect(vault.transitionPublicationAttempt(attemptId, owner!, ['ready'], 'submitting', undefined,
      { requiredInventoryRunId: 'old-clear-generation' })).rejects.toThrow();
    expect((await vault.getUnresolvedPublicationAttempt(profileId))?.state).toBe('ready');
    const baselineCount = execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c',
      "import sqlite3,sys;print(sqlite3.connect(sys.argv[1]).execute('select count(*) from publication_baselines where attempt_id=?',(sys.argv[2],)).fetchone()[0])",
      testDbPath, attemptId], { encoding: 'utf8' }).trim();
    expect(baselineCount).toBe('0');
  });

  it('prevents a stale owner from submitting and keeps reservations after a possible Share', async () => {
    const added = await vault.addVideo({ filePath: testVideoPath, explicitThumbBuffer: fixtureFrame() });
    const owner = await vault.reserveVideo(added.videoId, 'fenced-profile', 'owner-1');
    const attemptId = await vault.beginPublicationAttempt({ runId: 'fence-run', deviceId: 'fence-device',
      profileId: 'fenced-profile', videoId: added.videoId, reservationOwnerToken: owner! });
    await vault.transitionPublicationAttempt(attemptId, owner!, ['reserved'], 'selected_verified');
    await vault.transitionPublicationAttempt(attemptId, owner!, ['selected_verified'], 'ready');
    await saveCompleteInventory(vault, 'fenced-profile', 'fence-baseline', [], 'fence-device');
    await vault.releaseReservation(added.videoId, owner!);
    expect(await vault.reserveVideo(added.videoId, 'other-profile', 'owner-2')).toBe('owner-2');
    await expect(vault.transitionPublicationAttempt(attemptId, owner!, ['ready'], 'submitting', undefined, { requiredInventoryRunId: 'fence-baseline' })).rejects.toThrow();
    expect((await vault.getVideoById(added.videoId))?.reservationOwnerToken).toBe('owner-2');
  });

  it('binds an attempt to the reserved account and treats reservation inputs as data', async () => {
    const added = await vault.addVideo({ filePath: testVideoPath, explicitThumbBuffer: fixtureFrame() });
    const owner = "owner'--";
    expect(await vault.reserveVideo(added.videoId, 'proper-profile', owner)).toBe(owner);
    expect(await vault.reserveVideo(added.videoId, 'proper-profile', owner)).toBeNull();
    await expect(vault.beginPublicationAttempt({ runId: 'account-fence', deviceId: 'fence-device',
      profileId: 'other-profile', videoId: added.videoId, reservationOwnerToken: owner })).rejects.toThrow();
    expect((await vault.getVideoById(added.videoId))?.publishedToProfileId).toBe('proper-profile');
  });

  it('serializes a release racing with the transition to submitting', async () => {
    const added = await vault.addVideo({ filePath: testVideoPath, explicitThumbBuffer: fixtureFrame() });
    const owner = await vault.reserveVideo(added.videoId, 'race-profile', 'race-owner');
    const attemptId = await vault.beginPublicationAttempt({ runId: 'race-run', deviceId: 'race-device',
      profileId: 'race-profile', videoId: added.videoId, reservationOwnerToken: owner! });
    await vault.transitionPublicationAttempt(attemptId, owner!, ['reserved'], 'selected_verified');
    await vault.transitionPublicationAttempt(attemptId, owner!, ['selected_verified'], 'ready');
    await saveCompleteInventory(vault, 'race-profile', 'race-baseline', [], 'race-device');
    const other = new VideoVault(testDbPath);
    await other.initialize();
    const [submit] = await Promise.allSettled([
      vault.transitionPublicationAttempt(attemptId, owner!, ['ready'], 'submitting', undefined, { requiredInventoryRunId: 'race-baseline' }),
      other.releaseReservation(added.videoId, owner!),
    ]);
    const video = await vault.getVideoById(added.videoId);
    const attempt = await vault.getUnresolvedPublicationAttempt('race-profile');
    if (submit.status === 'fulfilled') {
      expect(attempt?.state).toBe('submitting');
      expect(video?.reservationOwnerToken).toBe(owner);
    } else {
      expect(attempt?.state).toBe('ready');
      expect(video?.status).toBe('queued');
    }
  }, 15_000);

  it('reconciles submitted-unknown only from matching content on the verified attempt account', async () => {
    const frames = [
      { atSeconds: 0.5, hash: '0123456789abcdef', informative: true },
      { atSeconds: 1.5, hash: 'fedcba9876543210', informative: true },
      { atSeconds: 2.5, hash: '0f0f0f0f0f0f0f0f', informative: true },
      { atSeconds: 3.5, hash: 'f0f0f0f0f0f0f0f0', informative: true },
    ];
    const added = await vault.addVideo({ filePath: testVideoPath, explicitThumbBuffer: fixtureFrame() });
    const updateFrames = "import sqlite3,sys;c=sqlite3.connect(sys.argv[1]);c.execute('UPDATE videos SET frame_fingerprints_json=? WHERE video_id=?',(sys.argv[2],sys.argv[3]));c.commit();c.close()";
    execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', updateFrames, testDbPath, JSON.stringify(frames), added.videoId], { stdio: 'pipe' });
    const owner = await vault.reserveVideo(added.videoId, 'reconcile-profile', 'reconcile-owner');
    const attemptId = await vault.beginPublicationAttempt({
      runId: 'reconcile-run', deviceId: 'reconcile-device', profileId: 'reconcile-profile',
      videoId: added.videoId, reservationOwnerToken: owner!,
    });
    await vault.transitionPublicationAttempt(attemptId, owner!, ['reserved'], 'selected_verified');
    await vault.transitionPublicationAttempt(attemptId, owner!, ['selected_verified'], 'ready');
    await saveCompleteInventory(vault, 'reconcile-profile', 'reconcile-baseline', [{
      observationId: 'baseline-old-observation', platformPostId: 'old-platform-post',
      surface: 'profile-reels-tab', fingerprintStatus: 'collected', frameFingerprints: frames,
    }], 'reconcile-device');
    await vault.transitionPublicationAttempt(attemptId, owner!, ['ready'], 'submitting', {
      selectedMedia: { sha256: added.fileHashSha256, variantId: null, durationSeconds: 4, frameFingerprints: frames },
    }, { requiredInventoryRunId: 'reconcile-baseline' });
    await vault.transitionPublicationAttempt(attemptId, owner!, ['submitting'], 'submitted_unknown');

    await vault.saveInstagramProfileInventory({
      profileId: 'different-account', deviceId: 'reconcile-device', inventoryRunId: 'wrong-account-run',
      scope: 'profile-reels-and-video-posts', accountVerified: true, terminalObserved: false,
      coverage: 'partial', observedItems: 1, observations: [{
        observationId: 'same-content-wrong-account', platformPostId: 'wrong-account-post', surface: 'profile-reels-tab',
        fingerprintStatus: 'collected', frameFingerprints: frames,
      }],
    });
    const wrongAccount = await vault.reconcileUnknownAttemptFromObservation({
      attemptId, ownerToken: owner!, observationId: 'same-content-wrong-account',
    });
    expect(wrongAccount.confirmed).toBe(false);

    const later = new Date(Date.now() + 3_000).toISOString();
    await vault.saveInstagramProfileInventory({
      profileId: 'reconcile-profile', deviceId: 'other-device', inventoryRunId: 'wrong-device-run',
      scope: 'profile-reels-and-video-posts', accountVerified: true, terminalObserved: false,
      coverage: 'partial', observedItems: 1, startedAt: later, completedAt: later, observations: [{
        observationId: 'wrong-device-observation', platformPostId: 'new-other-device-post', surface: 'profile-reels-tab',
        fingerprintStatus: 'collected', frameFingerprints: frames,
      }],
    });
    expect((await vault.reconcileUnknownAttemptFromObservation({
      attemptId, ownerToken: owner!, observationId: 'wrong-device-observation',
    })).confirmed).toBe(false);
    await vault.saveInstagramProfileInventory({
      profileId: 'reconcile-profile', deviceId: 'reconcile-device', inventoryRunId: 'old-post-seen-again',
      scope: 'profile-reels-and-video-posts', accountVerified: true, terminalObserved: false,
      coverage: 'partial', observedItems: 1, startedAt: later, completedAt: later, observations: [{
        observationId: 'old-post-new-observation', platformPostId: 'old-platform-post', surface: 'profile-reels-tab',
        fingerprintStatus: 'collected', frameFingerprints: frames,
      }],
    });
    const existing = await vault.reconcileUnknownAttemptFromObservation({
      attemptId, ownerToken: owner!, observationId: 'old-post-new-observation',
    });
    expect(existing.confirmed).toBe(false);
    expect(existing.reason).toMatch(/not proven new/);

    await vault.saveInstagramProfileInventory({
      profileId: 'reconcile-profile', deviceId: 'reconcile-device', inventoryRunId: 'same-account-run',
      scope: 'profile-reels-and-video-posts', accountVerified: true, terminalObserved: false,
      coverage: 'partial', observedItems: 1, startedAt: later, completedAt: later, observations: [{
        observationId: 'verified-content-observation', platformPostId: 'verified-platform-post', surface: 'profile-reels-tab',
        fingerprintStatus: 'collected', frameFingerprints: frames,
      }],
    });
    const reconciled = await vault.reconcileUnknownAttemptFromObservation({
      attemptId, ownerToken: owner!, observationId: 'verified-content-observation',
    });
    expect(reconciled.confirmed).toBe(true);
    expect((await vault.getVideoById(added.videoId))?.status).toBe('published');
    expect(await vault.getUnresolvedPublicationAttempt('reconcile-profile')).toBeNull();
    const savedPost = execFileSync(process.platform === 'win32' ? 'python' : 'python3', [
      '-c', "import sqlite3,sys;print(sqlite3.connect(sys.argv[1]).execute('select video_identifier from account_published_videos where profile_id=?',('reconcile-profile',)).fetchone()[0])",
      testDbPath,
    ], { encoding: 'utf8' }).trim();
    expect(savedPost).toBe('verified-platform-post');
  }, 30_000);

  it('does not confirm a matching post when selected-media preview evidence is missing from the attempt', async () => {
    const frames = [
      { atSeconds: 0.5, hash: '0123456789abcdef', informative: true },
      { atSeconds: 1.5, hash: 'fedcba9876543210', informative: true },
      { atSeconds: 2.5, hash: '0f0f0f0f0f0f0f0f', informative: true },
      { atSeconds: 3.5, hash: 'f0f0f0f0f0f0f0f0', informative: true },
    ];
    const added = await vault.addVideo({ filePath: testVideoPath, explicitThumbBuffer: fixtureFrame() });
    execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c',
      "import sqlite3,sys;c=sqlite3.connect(sys.argv[1]);c.execute('UPDATE videos SET frame_fingerprints_json=? WHERE video_id=?',(sys.argv[2],sys.argv[3]));c.commit();c.close()",
      testDbPath, JSON.stringify(frames), added.videoId], { stdio: 'pipe' });
    const profileId = 'missing-selected-media-profile';
    const deviceId = 'missing-selected-media-device';
    const owner = await vault.reserveVideo(added.videoId, profileId, 'missing-selected-media-owner');
    const attemptId = await vault.beginPublicationAttempt({ runId: 'missing-selected-media-run', deviceId,
      profileId, videoId: added.videoId, reservationOwnerToken: owner! });
    await vault.transitionPublicationAttempt(attemptId, owner!, ['reserved'], 'selected_verified');
    await vault.transitionPublicationAttempt(attemptId, owner!, ['selected_verified'], 'ready');
    await saveCompleteInventory(vault, profileId, 'missing-selected-media-baseline', [], deviceId);
    await vault.transitionPublicationAttempt(attemptId, owner!, ['ready'], 'submitting', undefined,
      { requiredInventoryRunId: 'missing-selected-media-baseline' });
    await vault.transitionPublicationAttempt(attemptId, owner!, ['submitting'], 'submitted_unknown');
    const later = new Date(Date.now() + 3_000).toISOString();
    await vault.saveInstagramProfileInventory({
      profileId, deviceId, inventoryRunId: 'missing-selected-media-post-share',
      scope: 'profile-reels-and-video-posts', accountVerified: true, terminalObserved: false,
      coverage: 'partial', observedItems: 1, startedAt: later, completedAt: later,
      observations: [{ observationId: 'missing-selected-media-observation', platformPostId: 'new-matching-post',
        surface: 'profile-reels-tab', fingerprintStatus: 'collected', frameFingerprints: frames }],
    });

    const result = await vault.reconcileUnknownAttemptFromObservation({
      attemptId, ownerToken: owner!, observationId: 'missing-selected-media-observation',
    });
    expect(result).toMatchObject({ confirmed: false, reason: 'Saved selected-media evidence is missing or incomplete.' });
    expect((await vault.getUnresolvedPublicationAttempt(profileId))?.state).toBe('submitted_unknown');
    expect((await vault.getVideoById(added.videoId))?.status).toBe('reserved');
  });

  it('keeps an unknown attempt reserved after a database failure post-Share and never dispatches Share twice', async () => {
    const frames = [
      { atSeconds: 0.5, hash: '0123456789abcdef', informative: true },
      { atSeconds: 1.5, hash: 'fedcba9876543210', informative: true },
      { atSeconds: 2.5, hash: '0f0f0f0f0f0f0f0f', informative: true },
      { atSeconds: 3.5, hash: 'f0f0f0f0f0f0f0f0', informative: true },
    ];
    const profileId = 'share-db-failure-profile';
    const deviceId = 'share-db-failure-device';
    const added = await vault.addVideo({ filePath: testVideoPath, explicitThumbBuffer: fixtureFrame() });
    const updateFrames = "import sqlite3,sys;c=sqlite3.connect(sys.argv[1]);c.execute('UPDATE videos SET frame_fingerprints_json=? WHERE video_id=?',(sys.argv[2],sys.argv[3]));c.commit();c.close()";
    execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', updateFrames,
      testDbPath, JSON.stringify(frames), added.videoId], { stdio: 'pipe' });
    const owner = await vault.reserveVideo(added.videoId, profileId, 'share-db-failure-owner');
    expect(owner).toBeTruthy();

    let shareCommandCount = 0;
    const dispatchFakeShare = async (videoId: string, reservationOwnerToken: string, attemptDeviceId = deviceId) => {
      const attemptId = await vault.beginPublicationAttempt({
        runId: `share-db-run-${shareCommandCount + 1}`, deviceId: attemptDeviceId, profileId, videoId, reservationOwnerToken,
      });
      await vault.transitionPublicationAttempt(attemptId, reservationOwnerToken, ['reserved'], 'selected_verified');
      await vault.transitionPublicationAttempt(attemptId, reservationOwnerToken, ['selected_verified'], 'ready');
      await vault.transitionPublicationAttempt(attemptId, reservationOwnerToken, ['ready'], 'submitting', {
        selectedMedia: { sha256: (await vault.getVideoById(videoId))!.fileHashSha256,
          variantId: null, durationSeconds: 4, frameFingerprints: frames },
      }, { requiredInventoryRunId: 'share-db-baseline' });
      shareCommandCount += 1;
      await vault.transitionPublicationAttempt(attemptId, reservationOwnerToken, ['submitting'], 'submitted_unknown', {
        reason: 'Fake Share command returned, but publication history persistence will fail.',
      });
      return attemptId;
    };

    await saveCompleteInventory(vault, profileId, 'share-db-baseline', [], deviceId);
    const attemptId = await dispatchFakeShare(added.videoId, owner!);
    // Model a verified post discovered after the single Share command.
    const later = new Date(Date.now() + 3_000).toISOString();
    await vault.saveInstagramProfileInventory({
      profileId, deviceId, inventoryRunId: 'share-db-post-share', scope: 'profile-reels-and-video-posts',
      accountVerified: true, terminalObserved: false, coverage: 'partial', observedItems: 1,
      startedAt: later, completedAt: later, observations: [{
        observationId: 'share-db-verified-observation', platformPostId: 'share-db-platform-post',
        surface: 'profile-reels-tab', fingerprintStatus: 'collected', frameFingerprints: frames,
      }],
    });

    execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c',
      "import sqlite3,sys;c=sqlite3.connect(sys.argv[1]);c.execute(\"CREATE TRIGGER fail_history_after_share BEFORE INSERT ON account_published_videos BEGIN SELECT RAISE(ABORT,'forced post-Share history write failure'); END\");c.commit();c.close()",
      testDbPath], { stdio: 'pipe' });
    await expect(vault.reconcileUnknownAttemptFromObservation({
      attemptId, ownerToken: owner!, observationId: 'share-db-verified-observation',
    })).rejects.toThrow(/forced post-Share history write failure/);

    const unresolved = await vault.getUnresolvedPublicationAttempt(profileId);
    expect(unresolved).toMatchObject({ attemptId, state: 'submitted_unknown' });
    expect(await vault.getVideoById(added.videoId)).toMatchObject({ status: 'reserved', reservationOwnerToken: owner });
    expect(shareCommandCount).toBe(1);

    const retryVideoPath = path.join(testRoot, 'second-queued-video.mp4');
    await writeFile(retryVideoPath, Buffer.from('second unique queued video bytes 9876543210'));
    const retryVideo = await vault.addVideo({ filePath: retryVideoPath, explicitThumbBuffer: fixtureFrame() });
    const retryOwner = await vault.reserveVideo(retryVideo.videoId, profileId, 'share-db-retry-owner');
    expect(retryOwner).toBeTruthy();
    await expect(dispatchFakeShare(retryVideo.videoId, retryOwner!, 'share-db-retry-device'))
      .rejects.toThrow(/publication_attempts\.profile_id/u);
    expect(shareCommandCount).toBe(1);
    await vault.releaseReservation(retryVideo.videoId, retryOwner!);

    execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c',
      "import sqlite3,sys;c=sqlite3.connect(sys.argv[1]);c.execute('DROP TRIGGER fail_history_after_share');c.commit();c.close()",
      testDbPath], { stdio: 'pipe' });
    const recovered = await vault.reconcileUnknownAttemptFromObservation({
      attemptId, ownerToken: owner!, observationId: 'share-db-verified-observation',
    });
    expect(recovered.confirmed).toBe(true);
    expect((await vault.getVideoById(added.videoId))?.status).toBe('published');
    expect(await vault.getUnresolvedPublicationAttempt(profileId)).toBeNull();
    expect(shareCommandCount).toBe(1);
  }, 30_000);

  it('retains selected variant evidence after a crash and confirms the variant rather than the original', async () => {
    const sourceFrames = ['0000000000000000', '1111111111111111', '2222222222222222', '3333333333333333']
      .map((hash, index) => ({ atSeconds: index + 0.5, hash, informative: true }));
    const selectedFrames = ['ffffffffffffffff', 'eeeeeeeeeeeeeeee', 'dddddddddddddddd', 'cccccccccccccccc']
      .map((hash, index) => ({ atSeconds: index + 0.5, hash, informative: true }));
    expect(compareMediaIdentity(
      { durationSeconds: 4, frames: sourceFrames, coverage: 'complete' },
      { durationSeconds: 4, frames: selectedFrames, coverage: 'complete' },
    ).verdict).not.toBe('match');

    const source = await vault.addVideo({ filePath: testVideoPath, explicitThumbBuffer: fixtureFrame() });
    const variantPath = path.join(testRoot, 'synthetic-vault-variant.mp4');
    try {
      await writeFile(variantPath, Buffer.from('different transformed variant bytes 1234567890'));
      const variant = await vault.registerMediaVariant(source.videoId, variantPath,
        { kind: 'speed', speedFactor: 1.3 }, fixtureFrame());
      const updateFrames = "import sqlite3,sys;c=sqlite3.connect(sys.argv[1]);c.execute('UPDATE videos SET frame_fingerprints_json=? WHERE video_id=?',(sys.argv[2],sys.argv[3]));c.commit();c.close()";
      execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', updateFrames,
        testDbPath, JSON.stringify(sourceFrames), source.videoId], { stdio: 'pipe' });
      expect(await vault.isRegisteredPublicationVariant(source.videoId, variant.variantId, variant.sha256)).toBe(true);
      expect(await vault.isRegisteredPublicationVariant(source.videoId, variant.variantId, '0'.repeat(64))).toBe(false);

      const owner = await vault.reserveVideo(source.videoId, 'variant-crash-profile', 'variant-crash-owner');
      const attemptId = await vault.beginPublicationAttempt({ runId: 'variant-crash-run', deviceId: 'variant-device',
        profileId: 'variant-crash-profile', videoId: source.videoId, reservationOwnerToken: owner! });
      await vault.transitionPublicationAttempt(attemptId, owner!, ['reserved'], 'selected_verified');
      await vault.transitionPublicationAttempt(attemptId, owner!, ['selected_verified'], 'ready');
      await saveCompleteInventory(vault, 'variant-crash-profile', 'variant-baseline', [], 'variant-device');
      await vault.transitionPublicationAttempt(attemptId, owner!, ['ready'], 'submitting', {
        selectedMedia: { sha256: variant.sha256, variantId: variant.variantId, mediaPath: variantPath,
          fileSizeBytes: (await stat(variantPath)).size,
          durationSeconds: 4, frameFingerprints: selectedFrames },
      }, { requiredInventoryRunId: 'variant-baseline' });
      await vault.transitionPublicationAttempt(attemptId, owner!, ['submitting'], 'submitted_unknown', {
        reason: 'WDA disconnected after Share',
      });
      const storedDetails = execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c',
        "import sqlite3,sys;print(sqlite3.connect(sys.argv[1]).execute('select details_json from publication_attempts where attempt_id=?',(sys.argv[2],)).fetchone()[0])",
        testDbPath, attemptId], { encoding: 'utf8' });
      expect(JSON.parse(storedDetails).selectedMedia.sha256).toBe(variant.sha256);

      const later = new Date(Date.now() + 3_000).toISOString();
      await vault.saveInstagramProfileInventory({
        profileId: 'variant-crash-profile', deviceId: 'variant-device', inventoryRunId: 'variant-post-share',
        scope: 'profile-reels-and-video-posts', accountVerified: true, terminalObserved: false,
        coverage: 'partial', observedItems: 2, startedAt: later, completedAt: later, observations: [{
          observationId: 'original-looking-observation', platformPostId: 'other-post', surface: 'profile-reels-tab',
          fingerprintStatus: 'collected', frameFingerprints: sourceFrames,
        }, {
          observationId: 'variant-observation', platformPostId: 'variant-post', surface: 'profile-reels-tab',
          fingerprintStatus: 'collected', frameFingerprints: selectedFrames,
        }],
      });
      const restarted = new VideoVault(testDbPath);
      const wrongContent = await restarted.reconcileUnknownAttemptFromObservation({
        attemptId, ownerToken: owner!, observationId: 'original-looking-observation',
      });
      expect(wrongContent.confirmed).toBe(false);
      const result = await restarted.reconcileUnknownAttemptFromObservation({
        attemptId, ownerToken: owner!, observationId: 'variant-observation',
      });
      expect(result.confirmed).toBe(true);
      expect((await restarted.getVideoById(source.videoId))?.status).toBe('published');
      expect(await restarted.getPendingPublicationProjectionEvents()).toMatchObject([{
        eventId: `publication:${attemptId}`,
        attemptId,
        profileId: 'variant-crash-profile',
        mediaPath: variantPath,
        sha256: variant.sha256,
        fileSizeBytes: (await stat(variantPath)).size,
        applied: { 'media-history': false, cooldown: false, 'session-action': false },
      }]);
      const finalizedAttemptDetails = execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c',
        "import sqlite3,sys;print(sqlite3.connect(sys.argv[1]).execute('select details_json from publication_attempts where attempt_id=?',(sys.argv[2],)).fetchone()[0])",
        testDbPath, attemptId], { encoding: 'utf8' });
      const finalizedDetails = JSON.parse(finalizedAttemptDetails);
      expect(finalizedDetails.selectedMedia).toMatchObject({ sha256: variant.sha256, variantId: variant.variantId,
        durationSeconds: 4, frameFingerprints: selectedFrames });
      expect(finalizedDetails.reconciliationObservationId).toBe('variant-observation');
      const persistedFrames = execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c',
        "import sqlite3,sys;print(sqlite3.connect(sys.argv[1]).execute('select frame_fingerprints_json from account_published_videos where profile_id=? and video_identifier=?',(sys.argv[2],sys.argv[3])).fetchone()[0])",
        testDbPath, 'variant-crash-profile', 'variant-post'], { encoding: 'utf8' });
      expect(JSON.parse(persistedFrames)).toEqual(selectedFrames);
    } finally {
      await unlink(variantPath).catch(() => {});
    }
  }, 30_000);

  it('serializes active attempts for the same Instagram account across devices', async () => {
    const firstVideo = await vault.addVideo({ filePath: testVideoPath, explicitThumbBuffer: fixtureFrame() });
    const secondVideo = await vault.addVideo({ filePath: testVideoPath, explicitThumbBuffer: fixtureFrame() });
    const firstOwner = await vault.reserveVideo(firstVideo.videoId, 'one-profile', 'device-owner-1');
    const secondOwner = await vault.reserveVideo(secondVideo.videoId, 'one-profile', 'device-owner-2');
    const attempts = await Promise.allSettled([
      vault.beginPublicationAttempt({ runId: 'r1', deviceId: 'device-1', profileId: 'one-profile', videoId: firstVideo.videoId, reservationOwnerToken: firstOwner! }),
      vault.beginPublicationAttempt({ runId: 'r2', deviceId: 'device-2', profileId: 'one-profile', videoId: secondVideo.videoId, reservationOwnerToken: secondOwner! }),
    ]);
    expect(attempts.filter(attempt => attempt.status === 'fulfilled')).toHaveLength(1);
    expect(attempts.filter(attempt => attempt.status === 'rejected')).toHaveLength(1);
  });

  it('atomically claims a queued video and serializes attempts for one profile across Node processes', async () => {
    const firstVideo = await vault.addVideo({ filePath: testVideoPath, explicitThumbBuffer: fixtureFrame() });
    const secondVideo = await vault.addVideo({ filePath: testVideoPath, explicitThumbBuffer: fixtureFrame() });
    const workerModule = path.resolve(`test-fixtures-vault-profile-race-worker-${process.pid}.mjs`);
    const bundled = await build({ entryPoints: [path.resolve('src/main/video-vault.ts')], bundle: true,
      platform: 'node', format: 'esm', packages: 'external', write: false });
    await writeFile(workerModule, bundled.outputFiles[0]!.text, 'utf8');
    const worker = (videoId: string, deviceId: string) => new Promise<{
      outcome: 'created' | 'rejected'; attemptId?: string;
    }>((resolve, reject) => {
      const script = `import { VideoVault } from ${JSON.stringify(pathToFileURL(workerModule).href)};
        const vault = new VideoVault(process.argv[1]);
        await vault.initialize();
        const [videoId, deviceId] = process.argv.slice(2);
        const claim = await vault.claimPublicationAttempt({ runId: deviceId, deviceId,
          profileId: 'one-process-profile', videoId });
        process.stdout.write(JSON.stringify(claim ? { outcome: 'created', attemptId: claim.attemptId } : { outcome: 'rejected' }));`;
      const child = spawn(process.execPath, ['--input-type=module', '-e', script,
        testDbPath, videoId, deviceId], { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
      child.once('error', reject);
      child.once('close', code => {
        if (code !== 0) return reject(new Error(`Profile attempt worker failed (${code}): ${stderr}`));
        try { resolve(JSON.parse(stdout) as { outcome: 'created' | 'rejected'; attemptId?: string }); }
        catch { reject(new Error(`Profile attempt worker returned invalid output: ${stdout} ${stderr}`)); }
      });
    });

    try {
      const results = await Promise.all([
        worker(firstVideo.videoId, 'profile-process-device-a'),
        worker(secondVideo.videoId, 'profile-process-device-b'),
      ]);
      expect(results.filter(result => result.outcome === 'created')).toHaveLength(1);
      expect(results.filter(result => result.outcome === 'rejected')).toHaveLength(1);
      const active = await vault.getUnresolvedPublicationAttempt('one-process-profile');
      expect(active?.attemptId).toBe(results.find(result => result.outcome === 'created')?.attemptId);
      const sourceStatuses = [(await vault.getVideoById(firstVideo.videoId))?.status,
        (await vault.getVideoById(secondVideo.videoId))?.status];
      expect(sourceStatuses.filter(status => status === 'reserved')).toHaveLength(1);
      expect(sourceStatuses.filter(status => status === 'queued')).toHaveLength(1);
    } finally { await unlink(workerModule).catch(() => {}); }
  }, 30_000);

  it('refuses finalization from a free-form claim without saved content evidence', async () => {
    const added = await vault.addVideo({ filePath: testVideoPath, explicitThumbBuffer: fixtureFrame() });
    const owner = await vault.reserveVideo(added.videoId, 'atomic-profile', 'atomic-owner');
    const attemptId = await vault.beginPublicationAttempt({
      runId: 'atomic-run', deviceId: 'device-atomic', profileId: 'atomic-profile', videoId: added.videoId,
      reservationOwnerToken: owner!,
    });
    await vault.transitionPublicationAttempt(attemptId, owner!, ['reserved'], 'selected_verified');
    await vault.transitionPublicationAttempt(attemptId, owner!, ['selected_verified'], 'ready');
    await saveCompleteInventory(vault, 'atomic-profile', 'atomic-baseline', [], 'device-atomic');
    await vault.transitionPublicationAttempt(attemptId, owner!, ['ready'], 'submitting', undefined, { requiredInventoryRunId: 'atomic-baseline' });
    await expect(vault.finalizeVerifiedPublication({
      attemptId, ownerToken: owner!, observationId: '',
    })).rejects.toThrow(/saved post-content observation/);
    expect((await vault.getVideoById(added.videoId))?.status).toBe('reserved');
    expect((await vault.getUnresolvedPublicationAttempt('atomic-profile'))?.state).toBe('submitting');
  });

  it('defers external reconciliation while the submitting process is alive, then allows its owner to finalize', async () => {
    const frames = [
      { atSeconds: 0.5, hash: '0123456789abcdef', informative: true },
      { atSeconds: 1.5, hash: 'fedcba9876543210', informative: true },
      { atSeconds: 2.5, hash: '0f0f0f0f0f0f0f0f', informative: true },
      { atSeconds: 3.5, hash: 'f0f0f0f0f0f0f0f0', informative: true },
    ];
    const deviceId = 'live-worker-device';
    const profileId = 'live-worker-profile';
    const added = await vault.addVideo({ filePath: testVideoPath, explicitThumbBuffer: fixtureFrame() });
    execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c',
      "import sqlite3,sys;c=sqlite3.connect(sys.argv[1]);c.execute('UPDATE videos SET frame_fingerprints_json=? WHERE video_id=?',(sys.argv[2],sys.argv[3]));c.commit();c.close()",
      testDbPath, JSON.stringify(frames), added.videoId], { stdio: 'pipe' });
    const owner = await vault.reserveVideo(added.videoId, profileId, 'live-worker-owner');
    const attemptId = await vault.beginPublicationAttempt({ runId: 'live-worker-run', deviceId, profileId,
      videoId: added.videoId, reservationOwnerToken: owner! });
    await vault.transitionPublicationAttempt(attemptId, owner!, ['reserved'], 'selected_verified');
    await vault.transitionPublicationAttempt(attemptId, owner!, ['selected_verified'], 'ready');
    await saveCompleteInventory(vault, profileId, 'live-worker-baseline', [], deviceId);
    await vault.transitionPublicationAttempt(attemptId, owner!, ['ready'], 'submitting', {
      selectedMedia: { sha256: added.fileHashSha256, variantId: null, durationSeconds: 4, frameFingerprints: frames },
    }, { requiredInventoryRunId: 'live-worker-baseline' });

    const later = new Date(Date.now() + 3_000).toISOString();
    await vault.saveInstagramProfileInventory({
      profileId, deviceId, inventoryRunId: 'live-worker-post-share', scope: 'profile-reels-and-video-posts',
      accountVerified: true, terminalObserved: false, coverage: 'partial', observedItems: 1,
      startedAt: later, completedAt: later, observations: [{
        observationId: 'live-worker-new-post', platformPostId: 'live-worker-platform-post',
        surface: 'profile-reels-tab', fingerprintStatus: 'collected', frameFingerprints: frames,
      }],
    });

    const externalReconciliation = await vault.reconcileUnknownAttemptFromObservation({
      attemptId, ownerToken: owner!, observationId: 'live-worker-new-post',
    });
    expect(externalReconciliation).toMatchObject({ confirmed: false, reason: expect.stringMatching(/still alive/u) });
    expect((await vault.getUnresolvedPublicationAttempt(profileId))?.state).toBe('submitting');
    expect((await vault.getVideoById(added.videoId))?.status).toBe('reserved');

    await vault.finalizeVerifiedPublication({ attemptId, ownerToken: owner!, observationId: 'live-worker-new-post' });
    expect((await vault.getUnresolvedPublicationAttempt(profileId))).toBeNull();
    expect((await vault.getVideoById(added.videoId))?.status).toBe('published');
  });

  it('finalizes the isolated fixture from a new leading post bound to the same attempt and count', async () => {
    const savedEdition = process.env.LOCAL_IPHONE_EDITION;
    const savedOptIn = process.env.LOCAL_IPHONE_PUBLICATION_TEST;
    const savedDeviceKey = process.env.LOCAL_IPHONE_DEVICE_KEY;
    process.env.LOCAL_IPHONE_EDITION = '1';
    process.env.LOCAL_IPHONE_PUBLICATION_TEST = '1';
    process.env.LOCAL_IPHONE_DEVICE_KEY = 'iphone-7-plus';
    try {
      const profileId = 'wexblood3';
      const deviceId = 'fixture-device';
      const frames = [
        { atSeconds: 0.5, hash: '0123456789abcdef', informative: true },
        { atSeconds: 1.5, hash: 'fedcba9876543210', informative: true },
        { atSeconds: 2.5, hash: '0f0f0f0f0f0f0f0f', informative: true },
        { atSeconds: 3.5, hash: 'f0f0f0f0f0f0f0f0', informative: true },
      ];
      const added = await vault.addVideo({ filePath: testVideoPath, fileName: 'local-publication-test.mp4', explicitThumbBuffer: fixtureFrame() });
      const claim = await vault.claimPublicationAttempt({ runId: 'local-fixture-run', deviceId, profileId, videoId: added.videoId });
      expect(claim).toBeTruthy();
      const { attemptId, ownerToken } = claim!;
      await vault.transitionPublicationAttempt(attemptId, ownerToken, ['reserved'], 'selected_verified');
      await vault.transitionPublicationAttempt(attemptId, ownerToken, ['selected_verified'], 'ready');
      await vault.transitionPublicationAttempt(attemptId, ownerToken, ['ready'], 'submitting', {
        selectedMedia: { sha256: added.fileHashSha256, durationSeconds: 4, frameFingerprints: frames },
      }, { localBaseline: { profileId, deviceId, exactPostCount: 9, capturedAt: new Date().toISOString() } });
      const later = new Date(Date.now() + 3_000).toISOString();
      const save = (id: string, postId: string, exactPostCount: number) => vault.saveInstagramProfileInventory({
        profileId, deviceId, inventoryRunId: id, scope: 'profile-reels-and-video-posts', accountVerified: true,
        terminalObserved: false, coverage: 'partial', observedItems: 1, startedAt: later, completedAt: later,
        details: { localPublicationAttemptId: attemptId, exactPostCount },
        observations: [{ observationId: id, platformPostId: postId, surface: 'post-share', fingerprintStatus: 'collected', frameFingerprints: frames }],
      });
      await save('fixture-wrong-count', 'new-first', 9);
      await expect(vault.finalizeVerifiedPublication({ attemptId, ownerToken, observationId: 'fixture-wrong-count' })).rejects.toThrow(/expected increase/);
      await save('fixture-new-post', 'new-first', 10);
      await vault.finalizeVerifiedPublication({ attemptId, ownerToken, observationId: 'fixture-new-post' });
      expect((await vault.getVideoById(added.videoId))?.status).toBe('published');
    } finally {
      if (savedEdition === undefined) delete process.env.LOCAL_IPHONE_EDITION;
      else process.env.LOCAL_IPHONE_EDITION = savedEdition;
      if (savedOptIn === undefined) delete process.env.LOCAL_IPHONE_PUBLICATION_TEST;
      else process.env.LOCAL_IPHONE_PUBLICATION_TEST = savedOptIn;
      if (savedDeviceKey === undefined) delete process.env.LOCAL_IPHONE_DEVICE_KEY;
      else process.env.LOCAL_IPHONE_DEVICE_KEY = savedDeviceKey;
    }
  });

  it('accepts a fresh local account baseline only for its own reserved publication', async () => {
    const savedEdition = process.env.LOCAL_IPHONE_EDITION;
    const added = await vault.addVideo({ filePath: testVideoPath, fileName: 'normal-video.mp4', explicitThumbBuffer: fixtureFrame() });
    const claim = await vault.claimPublicationAttempt({ runId: 'local-run', deviceId: 'phone', profileId: 'account', videoId: added.videoId });
    const { attemptId, ownerToken } = claim!;
    await vault.transitionPublicationAttempt(attemptId, ownerToken, ['reserved'], 'selected_verified');
    await vault.transitionPublicationAttempt(attemptId, ownerToken, ['selected_verified'], 'ready');
    const baseline = { profileId: 'account', deviceId: 'phone', exactPostCount: 9, capturedAt: new Date().toISOString() };
    try {
      delete process.env.LOCAL_IPHONE_EDITION;
      await expect(vault.transitionPublicationAttempt(attemptId, ownerToken, ['ready'], 'submitting', undefined,
        { localAccountBaseline: baseline })).rejects.toThrow();
      process.env.LOCAL_IPHONE_EDITION = '1';
      await expect(vault.transitionPublicationAttempt(attemptId, ownerToken, ['ready'], 'submitting', undefined,
        { localAccountBaseline: { ...baseline, profileId: 'other' } })).rejects.toThrow();
      await vault.transitionPublicationAttempt(attemptId, ownerToken, ['ready'], 'submitting', undefined,
        { localAccountBaseline: baseline });
      expect((await vault.getUnresolvedPublicationAttempt('account'))?.state).toBe('submitting');
    } finally {
      if (savedEdition === undefined) delete process.env.LOCAL_IPHONE_EDITION;
      else process.env.LOCAL_IPHONE_EDITION = savedEdition;
    }
  });

  it('rolls back verified state if the reserved video ownership was lost', async () => {
    const frames = [
      { atSeconds: 0.5, hash: '0123456789abcdef', informative: true },
      { atSeconds: 1.5, hash: 'fedcba9876543210', informative: true },
      { atSeconds: 2.5, hash: '0f0f0f0f0f0f0f0f', informative: true },
      { atSeconds: 3.5, hash: 'f0f0f0f0f0f0f0f0', informative: true },
    ];
    const added = await vault.addVideo({ filePath: testVideoPath, explicitThumbBuffer: fixtureFrame() });
    const updateFrames = "import sqlite3,sys;c=sqlite3.connect(sys.argv[1]);c.execute('UPDATE videos SET frame_fingerprints_json=? WHERE video_id=?',(sys.argv[2],sys.argv[3]));c.commit();c.close()";
    execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', updateFrames, testDbPath, JSON.stringify(frames), added.videoId], { stdio: 'pipe' });
    const owner = await vault.reserveVideo(added.videoId, 'rollback-profile', 'rollback-owner');
    const attemptId = await vault.beginPublicationAttempt({
      runId: 'rollback-run', deviceId: 'device-rollback', profileId: 'rollback-profile', videoId: added.videoId,
      reservationOwnerToken: owner!,
    });
    await vault.transitionPublicationAttempt(attemptId, owner!, ['reserved'], 'selected_verified');
    await vault.transitionPublicationAttempt(attemptId, owner!, ['selected_verified'], 'ready');
    await saveCompleteInventory(vault, 'rollback-profile', 'rollback-baseline', [], 'device-rollback');
    await vault.transitionPublicationAttempt(attemptId, owner!, ['ready'], 'submitting', {
      selectedMedia: { sha256: added.fileHashSha256, variantId: null, durationSeconds: 4, frameFingerprints: frames },
    }, { requiredInventoryRunId: 'rollback-baseline' });
    const later = new Date(Date.now() + 3_000).toISOString();
    await vault.saveInstagramProfileInventory({
      profileId: 'rollback-profile', deviceId: 'device-rollback', inventoryRunId: 'rollback-new-post',
      scope: 'profile-reels-and-video-posts', accountVerified: true, terminalObserved: false,
      coverage: 'partial', observedItems: 1, startedAt: later, completedAt: later, observations: [{
        observationId: 'rollback-observation', platformPostId: 'rollback-post', surface: 'profile-reels-tab',
        fingerprintStatus: 'collected', frameFingerprints: frames,
      }],
    });
    await vault.releaseReservation(added.videoId, owner!);
    expect((await vault.getVideoById(added.videoId))?.reservationOwnerToken).toBe(owner);
    // Simulate external database corruption, not a normal reservation release.
    const corruptOwnership = "import sqlite3,sys;c=sqlite3.connect(sys.argv[1]);c.execute('UPDATE videos SET reservation_owner_token=? WHERE video_id=?',('external-owner',sys.argv[2]));c.commit();c.close()";
    execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', corruptOwnership, testDbPath, added.videoId], { stdio: 'pipe' });
    await expect(vault.finalizeVerifiedPublication({
      attemptId, ownerToken: owner!, observationId: 'rollback-observation',
    })).rejects.toThrow(/lost ownership/);
    expect((await vault.getUnresolvedPublicationAttempt('rollback-profile'))?.state).toBe('submitting');
  });

  it('persists, queries, and updates pairwise and per-asset records in match_evidence idempotently', async () => {
    const runId = 'photos-run-abc';
    const queueGen = 'd'.repeat(64);
    const records: MatchEvidenceRecord[] = [
      {
        evidenceId: `photos-pair:${runId}:video-1:asset-1`,
        sourceType: 'queued-video',
        sourceId: 'video-1',
        candidateType: 'photos-asset',
        candidateId: 'asset-1',
        verdict: 'match',
        algorithmVersion: 'temporal-dhash-phash-v2',
        scoresJson: { score: 1 },
        evidenceJson: { photosRunId: runId, queueGenerationSha256: queueGen, reason: 'exact hash' },
      },
      {
        evidenceId: `photos-pair:${runId}:video-1:asset-2`,
        sourceType: 'queued-video',
        sourceId: 'video-1',
        candidateType: 'photos-asset',
        candidateId: 'asset-2',
        verdict: 'different',
        algorithmVersion: 'temporal-dhash-phash-v2',
        scoresJson: { score: 0 },
        evidenceJson: { photosRunId: runId, queueGenerationSha256: queueGen, reason: 'frames distinct' },
      },
      {
        evidenceId: `photos-asset:${runId}:${queueGen}:asset-1`,
        sourceType: 'photos-asset',
        sourceId: 'asset-1',
        candidateType: 'startup-queue',
        candidateId: queueGen,
        verdict: 'match',
        algorithmVersion: 'temporal-dhash-phash-v2',
        scoresJson: { pairwiseCount: 1 },
        evidenceJson: { photosRunId: runId, queueGenerationSha256: queueGen, matchedVideoId: 'video-1' },
      },
      {
        evidenceId: `photos-asset:${runId}:${queueGen}:asset-2`,
        sourceType: 'photos-asset',
        sourceId: 'asset-2',
        candidateType: 'startup-queue',
        candidateId: queueGen,
        verdict: 'different',
        algorithmVersion: 'temporal-dhash-phash-v2',
        scoresJson: { pairwiseCount: 1 },
        evidenceJson: { photosRunId: runId, queueGenerationSha256: queueGen, reason: 'unmatched on device' },
      },
    ];

    await vault.recordMatchEvidence(records);

    // Query all evidence for this photos run
    const photosEvidence = await vault.getPhotosQueueMatchEvidence(runId);
    expect(photosEvidence).toHaveLength(4);

    // Filter by queue generation
    const genFiltered = await vault.getPhotosQueueMatchEvidence(runId, queueGen);
    expect(genFiltered).toHaveLength(4);

    const nonExistentGen = await vault.getPhotosQueueMatchEvidence(runId, 'non-existent-gen');
    expect(nonExistentGen).toHaveLength(0);

    // Query by specific filters
    const matchedOnly = await vault.getMatchEvidence({ verdict: 'match' });
    expect(matchedOnly.length).toBeGreaterThanOrEqual(2);

    const asset1Pair = await vault.getMatchEvidence({ candidateId: 'asset-1', candidateType: 'photos-asset' });
    expect(asset1Pair).toHaveLength(1);
    expect(asset1Pair[0]!.verdict).toBe('match');

    // Idempotent update/replay
    const updatedRecords: MatchEvidenceRecord[] = [
      {
        ...records[0]!,
        scoresJson: { score: 1, updated: true },
      },
    ];
    await vault.recordMatchEvidence(updatedRecords);
    const afterReplay = await vault.getPhotosQueueMatchEvidence(runId);
    expect(afterReplay).toHaveLength(4);
    const updatedAsset1 = afterReplay.find(r => r.evidenceId === records[0]!.evidenceId);
    expect(updatedAsset1?.scoresJson).toContain('"updated":true');
  });

  it('persists two queue generations for the same photosRunId independently and isolates queries by generation', async () => {
    const runId = 'photos-run-multi-gen';
    const gen1 = '1'.repeat(64);
    const gen2 = '2'.repeat(64);

    const gen1Records: MatchEvidenceRecord[] = [
      {
        evidenceId: `photos-pair:${runId}:${gen1}:video-1:asset-1`,
        sourceType: 'queued-video',
        sourceId: 'video-1',
        candidateType: 'photos-asset',
        candidateId: 'asset-1',
        verdict: 'match',
        algorithmVersion: 'temporal-dhash-phash-v3',
        scoresJson: { score: 1 },
        evidenceJson: { photosRunId: runId, queueGenerationSha256: gen1, reason: 'gen1 match' },
      },
      {
        evidenceId: `photos-asset:${runId}:${gen1}:asset-1`,
        sourceType: 'photos-asset',
        sourceId: 'asset-1',
        candidateType: 'startup-queue',
        candidateId: gen1,
        verdict: 'match',
        algorithmVersion: 'temporal-dhash-phash-v3',
        scoresJson: { pairwiseCount: 1 },
        evidenceJson: { photosRunId: runId, queueGenerationSha256: gen1, matchedVideoId: 'video-1' },
      },
    ];

    const gen2Records: MatchEvidenceRecord[] = [
      {
        evidenceId: `photos-pair:${runId}:${gen2}:video-1:asset-1`,
        sourceType: 'queued-video',
        sourceId: 'video-1',
        candidateType: 'photos-asset',
        candidateId: 'asset-1',
        verdict: 'different',
        algorithmVersion: 'temporal-dhash-phash-v3',
        scoresJson: { score: 0 },
        evidenceJson: { photosRunId: runId, queueGenerationSha256: gen2, reason: 'gen2 different' },
      },
      {
        evidenceId: `photos-asset:${runId}:${gen2}:asset-1`,
        sourceType: 'photos-asset',
        sourceId: 'asset-1',
        candidateType: 'startup-queue',
        candidateId: gen2,
        verdict: 'different',
        algorithmVersion: 'temporal-dhash-phash-v3',
        scoresJson: { pairwiseCount: 1 },
        evidenceJson: { photosRunId: runId, queueGenerationSha256: gen2 },
      },
    ];

    // Record both generations for the same photos run
    await vault.recordMatchEvidence(gen1Records);
    await vault.recordMatchEvidence(gen2Records);

    // Verify all 4 records coexist without overwriting each other
    const allForPhotosRun = await vault.getPhotosQueueMatchEvidence(runId);
    expect(allForPhotosRun).toHaveLength(4);

    // Query generation 1 strictly
    const gen1Only = await vault.getPhotosQueueMatchEvidence(runId, gen1);
    expect(gen1Only).toHaveLength(2);
    expect(gen1Only.every(r => r.evidenceId.includes(gen1))).toBe(true);
    expect(gen1Only.find(r => r.sourceType === 'queued-video')?.verdict).toBe('match');

    // Query generation 2 strictly
    const gen2Only = await vault.getPhotosQueueMatchEvidence(runId, gen2);
    expect(gen2Only).toHaveLength(2);
    expect(gen2Only.every(r => r.evidenceId.includes(gen2))).toBe(true);
    expect(gen2Only.find(r => r.sourceType === 'queued-video')?.verdict).toBe('different');

    // Backward-compatible query for legacy records without generation in evidence_id
    const legacyRecords: MatchEvidenceRecord[] = [
      {
        evidenceId: `photos-pair:${runId}:video-legacy:asset-legacy`,
        sourceType: 'queued-video',
        sourceId: 'video-legacy',
        candidateType: 'photos-asset',
        candidateId: 'asset-legacy',
        verdict: 'match',
        algorithmVersion: 'temporal-dhash-phash-v2',
        scoresJson: { score: 1 },
        evidenceJson: { photosRunId: runId, queueGenerationSha256: gen1, reason: 'legacy exact' },
      },
    ];
    await vault.recordMatchEvidence(legacyRecords);
    const gen1WithLegacy = await vault.getPhotosQueueMatchEvidence(runId, gen1);
    expect(gen1WithLegacy).toHaveLength(3);
    expect(gen1WithLegacy.some(r => r.evidenceId.includes('video-legacy'))).toBe(true);

    const gen2StillIsolated = await vault.getPhotosQueueMatchEvidence(runId, gen2);
    expect(gen2StillIsolated).toHaveLength(2);
  });
});
