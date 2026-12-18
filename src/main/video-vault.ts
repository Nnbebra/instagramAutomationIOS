import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isLocalPublicationFixture, type LocalPublicationBaseline } from './local-publication-test.js';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { spawn } from 'node:child_process';
import { resolveProjectDataDirectory } from './data-root.js';
import type { DuplicateGateAuditSummary } from '../shared/types.js';
import {
  extractVideoVisualFingerprint,
  type VideoVisualFingerprint,
} from './video-visual-fingerprint.js';
import { compareMediaIdentity, type MediaIdentityInput, type TimedFrameFingerprint } from './media-identity.js';
import type { PhotoLibraryAssetManifestEntry, PhotoLibraryInventoryManifest } from './device-media-inventory.js';
import type { InstagramPickerTile, InstagramPickerCoverage } from './instagram-picker-inventory.js';

export type VideoStatus = 'queued' | 'reserved' | 'published' | 'failed' | 'blacklisted';

export interface VideoVaultRecord {
  id: number;
  videoId: string;
  contentFamilyId?: string;
  fileName: string;
  filePath: string;
  fileSizeBytes: number;
  fileHashSha256: string;
  durationSeconds: number;
  durationLabel: string;
  width: number;
  height: number;
  rotationDegrees: number | null;
  geometrySource: 'ffmpeg' | 'unavailable' | 'legacy-placeholder';
  visualHash: string;
  squareVisualHash: string;
  colorSignature: number[];
  thumbnailBase64?: string;
  frameFingerprints: TimedFrameFingerprint[];
  targetProfileId?: string;
  status: VideoStatus;
  uploadedVia: string;
  uploaderChatId?: string;
  caption?: string;
  createdAt: string;
  publishedAt?: string;
  publishedToProfileId?: string;
  failureReason?: string;
  reservationOwnerToken?: string;
}

export interface AccountPublishedVideoRecord {
  id: number;
  profileId: string;
  videoIdentifier: string;
  gridIndex: number;
  visualHash: string;
  viewsCount: number;
  firstDetectedAt: string;
  lastVerifiedAt: string;
  frameFingerprints: TimedFrameFingerprint[];
}

export type InventoryCoverage = 'complete' | 'partial' | 'failed';
export type PublicationAttemptState = 'reserved' | 'selected_verified' | 'ready' | 'submitting' | 'submitted_unknown' | 'published_verified' | 'failed_before_submit' | 'blocked';

const DEFAULT_PUBLICATION_LEASE_MS = 30 * 60 * 1000;
const MAX_PUBLICATION_LEASE_MS = 2 * 60 * 60 * 1000;

async function processIdentity(pid: number): Promise<string | null> {
  if (!Number.isSafeInteger(pid) || pid <= 0) return null;
  if (process.platform === 'linux') {
    try {
      const stat = await readFile(`/proc/${pid}/stat`, 'utf8');
      const closeParen = stat.lastIndexOf(')');
      const fieldsAfterCommand = stat.slice(closeParen + 2).trim().split(/\s+/u);
      const startTicks = fieldsAfterCommand[19]; // proc field 22 (starttime), after fields 1-2
      return startTicks ? `linux-start:${startTicks}` : null;
    } catch {
      return null;
    }
  }
  // On platforms without a portable process-start token, retain the PID as a
  // conservative identity. A reused live PID may delay reconciliation, but
  // can never release an attempt while a process with that PID is running.
  return `pid:${pid}`;
}

async function isRecordedProcessAlive(pid: number | null, identity: string | null): Promise<boolean | null> {
  if (!pid || !identity) return null;
  if (process.platform === 'linux' && identity.startsWith('linux-start:')) {
    const currentIdentity = await processIdentity(pid);
    if (currentIdentity !== null) return currentIdentity === identity;
    // /proc can be hidden by container/security settings. Fall back to kill(0)
    // so an unreadable live process is treated as active, never as safely dead.
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

export interface PublicationAttempt {
  attemptId: string;
  runId: string;
  deviceId: string;
  profileId: string;
  videoId: string;
  reservationOwnerToken: string;
  state: PublicationAttemptState;
  createdAt: string;
  updatedAt: string;
  details: Record<string, unknown>;
}

export interface StoredDeviceMediaRecord {
  deviceId: string;
  localIdentifier: string;
  revisionHash: string;
  modificationDate: string | null;
  durationSeconds: number;
  pixelWidth: number;
  pixelHeight: number;
  fingerprintStatus: 'not-collected' | 'collected' | 'failed';
  fingerprintEvidence?: PhotoLibraryAssetManifestEntry['fingerprintEvidence'];
  frameFingerprints: TimedFrameFingerprint[];
  inventoryRunId: string;
  observedAt: string;
}

export interface InstagramContentObservation {
  /** Stable platform ID when exposed; otherwise a stable observation key derived from captured content and account context. */
  observationId: string;
  platformPostId?: string | null;
  surface: 'profile-reels-tab' | 'profile-video-grid' | 'archive' | 'post-share';
  fingerprintStatus: 'collected' | 'ambiguous' | 'unavailable' | 'failed';
  frameFingerprints: TimedFrameFingerprint[];
  observedAt?: string;
  evidence?: Record<string, unknown>;
}

export interface NewVideoInput {
  filePath: string;
  fileName?: string;
  targetProfileId?: string;
  uploadedVia?: 'telegram' | 'filesystem' | 'web' | 'cli';
  uploaderChatId?: string;
  caption?: string;
  explicitThumbBuffer?: Buffer;
}

export interface MediaVariantRegistration {
  variantId: string;
  assetId: string;
  contentFamilyId: string;
  sha256: string;
  transform: Record<string, unknown>;
}

export type DuplicateGatePhase = 'candidate' | 'pre-share';
export type DuplicateGateVerdict = 'duplicate' | 'clear' | 'unknown' | 'blocked';

export interface InstagramDuplicateGateAuditInput {
  gateId: string;
  attemptId?: string;
  profileId: string;
  runId: string;
  deviceId: string;
  sourceVideoSha256?: string | null;
  contentSha256?: string;
  sourceLocator?: string;
  phase: DuplicateGatePhase;
  verdict: DuplicateGateVerdict;
  algorithmVersion: string;
  reason: string;
  matchedIdentifier?: string;
  matcherEvidence: unknown;
}

export interface InstagramDuplicateGateAudit extends InstagramDuplicateGateAuditInput {
  recordedAt: string;
}

export type PublicationProjectionName = 'media-history' | 'cooldown' | 'session-action';
export interface PublicationProjectionEvent {
  eventId: string;
  attemptId: string;
  profileId: string;
  mediaPath: string;
  mediaName: string;
  sha256: string;
  fileSizeBytes: number;
  publishedAt: string;
  applied: Record<PublicationProjectionName, boolean>;
}

export interface MatchEvidenceRecord {
  evidenceId: string;
  sourceType: string;
  sourceId: string;
  candidateType: string;
  candidateId: string;
  verdict: 'match' | 'different' | 'ambiguous' | 'unavailable';
  algorithmVersion: string;
  scoresJson: string | Record<string, unknown>;
  evidenceJson: string | Record<string, unknown>;
  createdAt?: string;
}

// Leave headroom beyond SQLite's 15 s busy timeout so Python can report the
// actual lock/query error instead of the parent killing it at the same instant.
const SQLITE_BRIDGE_WATCHDOG_MS = 30_000;

export class VideoVault {
  private readonly dbPath: string;
  private readonly publicationLeaseMs: number;
  private isInitialized = false;

  constructor(customDbPath?: string, options: { publicationLeaseMs?: number } = {}) {
    this.dbPath = customDbPath || path.join(resolveProjectDataDirectory(), 'recap_analytics.sqlite');
    const requestedLease = options.publicationLeaseMs ?? DEFAULT_PUBLICATION_LEASE_MS;
    this.publicationLeaseMs = Math.min(MAX_PUBLICATION_LEASE_MS, Math.max(1_000, requestedLease));
  }

  /** Current pre-submit lease duration, exposed so callers can schedule heartbeats safely. */
  getPublicationLeaseDurationMs(): number {
    return this.publicationLeaseMs;
  }

  async initialize(): Promise<void> {
    if (this.isInitialized) return;
    await mkdir(path.dirname(this.dbPath), { recursive: true });

    const schemaSql = `
      CREATE TABLE IF NOT EXISTS videos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        video_id TEXT UNIQUE NOT NULL,
        file_name TEXT NOT NULL,
        file_path TEXT NOT NULL,
        file_size_bytes INTEGER NOT NULL,
        file_hash_sha256 TEXT NOT NULL,
        duration_seconds REAL NOT NULL,
        duration_label TEXT NOT NULL,
        width INTEGER DEFAULT 0,
        height INTEGER DEFAULT 0,
        rotation_degrees INTEGER,
        geometry_source TEXT NOT NULL DEFAULT 'legacy-placeholder',
        visual_hash TEXT,
        square_visual_hash TEXT,
        color_signature TEXT,
        thumbnail_base64 TEXT,
        frame_fingerprints_json TEXT,
        target_profile_id TEXT,
        status TEXT DEFAULT 'queued',
        uploaded_via TEXT DEFAULT 'system',
        uploader_chat_id TEXT,
        caption TEXT,
        created_at TEXT NOT NULL,
        published_at TEXT,
        published_to_profile_id TEXT,
        failure_reason TEXT
        ,reservation_owner_token TEXT
        ,reservation_expires_at TEXT
      );

      CREATE TABLE IF NOT EXISTS account_published_videos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        profile_id TEXT NOT NULL,
        video_identifier TEXT NOT NULL,
        grid_index INTEGER DEFAULT 0,
        visual_hash TEXT NOT NULL,
        views_count INTEGER DEFAULT 0,
        first_detected_at TEXT NOT NULL,
        last_verified_at TEXT NOT NULL,
        frame_fingerprints_json TEXT,
        UNIQUE(profile_id, video_identifier)
      );

      CREATE TABLE IF NOT EXISTS account_inventory_coverage (
        profile_id TEXT PRIMARY KEY,
        coverage TEXT NOT NULL,
        inventory_run_id TEXT NOT NULL,
        observed_items INTEGER NOT NULL DEFAULT 0,
        completed_at TEXT NOT NULL,
        details_json TEXT
      );

      CREATE TABLE IF NOT EXISTS account_thumbnail_observations (
        observation_id TEXT PRIMARY KEY,
        profile_id TEXT NOT NULL,
        inventory_run_id TEXT NOT NULL,
        surface TEXT NOT NULL,
        grid_index INTEGER NOT NULL,
        visual_hash TEXT NOT NULL,
        views_count INTEGER NOT NULL DEFAULT 0,
        observed_at TEXT NOT NULL,
        provenance TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_account_thumbnail_run
        ON account_thumbnail_observations(profile_id, inventory_run_id);

      CREATE TABLE IF NOT EXISTS instagram_content_observations (
        observation_id TEXT PRIMARY KEY,
        profile_id TEXT NOT NULL,
        platform_post_id TEXT,
        surface TEXT NOT NULL,
        fingerprint_status TEXT NOT NULL,
        frame_fingerprints_json TEXT NOT NULL,
        inventory_run_id TEXT NOT NULL,
        observed_at TEXT NOT NULL,
        evidence_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_instagram_content_profile
        ON instagram_content_observations(profile_id, observed_at);
      CREATE INDEX IF NOT EXISTS idx_instagram_content_platform_id
        ON instagram_content_observations(profile_id, platform_post_id);

      CREATE TABLE IF NOT EXISTS inventory_runs (
        inventory_run_id TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        device_id TEXT NOT NULL,
        coverage TEXT NOT NULL,
        observed_items INTEGER NOT NULL,
        started_at TEXT NOT NULL,
        completed_at TEXT NOT NULL,
        details_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS device_media (
        device_id TEXT NOT NULL,
        local_identifier TEXT NOT NULL,
        revision_hash TEXT NOT NULL,
        creation_date TEXT,
        modification_date TEXT,
        duration_seconds REAL NOT NULL,
        pixel_width INTEGER NOT NULL,
        pixel_height INTEGER NOT NULL,
        media_subtypes INTEGER NOT NULL,
        fingerprint_status TEXT NOT NULL,
        fingerprint_error TEXT,
        fingerprint_evidence_json TEXT,
        frame_fingerprints_json TEXT NOT NULL,
        inventory_run_id TEXT NOT NULL,
        observed_at TEXT NOT NULL,
        PRIMARY KEY(device_id, local_identifier)
      );

      CREATE TABLE IF NOT EXISTS publication_attempts (
        attempt_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        device_id TEXT NOT NULL,
        profile_id TEXT NOT NULL,
        video_id TEXT NOT NULL,
        reservation_owner_token TEXT NOT NULL,
        state TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        lease_expires_at TEXT,
        details_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS publication_projection_outbox (
        event_id TEXT PRIMARY KEY,
        attempt_id TEXT NOT NULL UNIQUE,
        payload_json TEXT NOT NULL,
        media_history_applied INTEGER NOT NULL DEFAULT 0,
        cooldown_applied INTEGER NOT NULL DEFAULT 0,
        session_action_applied INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        FOREIGN KEY(attempt_id) REFERENCES publication_attempts(attempt_id)
      );
      CREATE INDEX IF NOT EXISTS idx_publication_projection_pending
        ON publication_projection_outbox(media_history_applied,cooldown_applied,session_action_applied,created_at);
      CREATE TABLE IF NOT EXISTS publication_baselines (
        attempt_id TEXT PRIMARY KEY,
        profile_id TEXT NOT NULL,
        inventory_run_id TEXT NOT NULL,
        captured_at TEXT NOT NULL,
        post_count INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS publication_baseline_posts (
        attempt_id TEXT NOT NULL,
        platform_post_id TEXT NOT NULL,
        PRIMARY KEY(attempt_id, platform_post_id)
      );
      DROP INDEX IF EXISTS idx_publication_attempt_active;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_publication_attempt_active_profile
        ON publication_attempts(profile_id)
        WHERE state IN ('reserved','selected_verified','ready','submitting','submitted_unknown');
      CREATE UNIQUE INDEX IF NOT EXISTS idx_publication_attempt_active_device
        ON publication_attempts(device_id)
        WHERE state IN ('reserved','selected_verified','ready','submitting');

      CREATE INDEX IF NOT EXISTS idx_videos_status ON videos(status);
      CREATE INDEX IF NOT EXISTS idx_videos_target ON videos(target_profile_id);
      CREATE INDEX IF NOT EXISTS idx_account_pub_prof ON account_published_videos(profile_id);
    `;

    await this.runSql(schemaSql);
    // Idempotent migration for installations created before temporal samples.
    const videoColumns = await this.querySql<{ name: string }>('PRAGMA table_info(videos);');
    if (!videoColumns.some(column => column.name === 'frame_fingerprints_json')) {
      await this.runSql('ALTER TABLE videos ADD COLUMN frame_fingerprints_json TEXT;');
    }
    if (!videoColumns.some(column => column.name === 'reservation_owner_token')) {
      await this.runSql('ALTER TABLE videos ADD COLUMN reservation_owner_token TEXT;');
    }
    if (!videoColumns.some(column => column.name === 'reservation_expires_at')) {
      await this.runSql('ALTER TABLE videos ADD COLUMN reservation_expires_at TEXT;');
    }
    const attemptColumns = await this.querySql<{ name: string }>('PRAGMA table_info(publication_attempts);');
    if (!attemptColumns.some(column => column.name === 'lease_expires_at')) {
      await this.runSql('ALTER TABLE publication_attempts ADD COLUMN lease_expires_at TEXT;');
    }
    await this.runSql(`UPDATE publication_attempts SET lease_expires_at=strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+30 minutes')
      WHERE lease_expires_at IS NULL AND state IN ('reserved','selected_verified','ready');`);
    await this.runSql(`UPDATE videos SET reservation_expires_at=(SELECT a.lease_expires_at FROM publication_attempts a
      WHERE a.video_id=videos.video_id AND a.reservation_owner_token=videos.reservation_owner_token
        AND a.state IN ('reserved','selected_verified','ready') LIMIT 1)
      WHERE status='reserved' AND reservation_expires_at IS NULL AND EXISTS (
        SELECT 1 FROM publication_attempts a WHERE a.video_id=videos.video_id
          AND a.reservation_owner_token=videos.reservation_owner_token AND a.state IN ('reserved','selected_verified','ready'));`);
    await this.runSql(`UPDATE videos SET reservation_expires_at=strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+30 minutes')
      WHERE status='reserved' AND reservation_expires_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM publication_attempts a WHERE a.video_id=videos.video_id
          AND a.reservation_owner_token=videos.reservation_owner_token);`);
    if (!videoColumns.some(column => column.name === 'rotation_degrees')) {
      await this.runSql('ALTER TABLE videos ADD COLUMN rotation_degrees INTEGER;');
    }
    if (!videoColumns.some(column => column.name === 'geometry_source')) {
      await this.runSql("ALTER TABLE videos ADD COLUMN geometry_source TEXT NOT NULL DEFAULT 'legacy-placeholder';");
    }
    const deviceMediaColumns = await this.querySql<{ name: string }>('PRAGMA table_info(device_media);');
    if (!deviceMediaColumns.some(column => column.name === 'modification_date')) {
      await this.runSql('ALTER TABLE device_media ADD COLUMN modification_date TEXT;');
    }
    if (!deviceMediaColumns.some(column => column.name === 'fingerprint_evidence_json')) {
      try {
        await this.runSql('ALTER TABLE device_media ADD COLUMN fingerprint_evidence_json TEXT;');
      } catch (error) {
        const refreshed = await this.querySqlChecked<{ name: string }>('PRAGMA table_info(device_media);', []);
        if (!refreshed.some(column => column.name === 'fingerprint_evidence_json')) throw error;
      }
    }
    const postColumns = await this.querySql<{ name: string }>('PRAGMA table_info(account_published_videos);');
    if (!postColumns.some(column => column.name === 'frame_fingerprints_json')) {
      await this.runSql('ALTER TABLE account_published_videos ADD COLUMN frame_fingerprints_json TEXT;');
    }
    // Older databases used (profile_id, visual_hash) as a uniqueness key.
    // A cover image is not a post identity: two distinct Reels can share one.
    // Rebuild only that legacy table shape, preserving every existing row.
    const postIndexes = await this.querySql<{ name: string; unique: number }>('PRAGMA index_list(account_published_videos);');
    let legacyVisualHashUnique = false;
    for (const index of postIndexes.filter(item => item.unique)) {
      const columns = await this.querySql<{ name: string }>(`PRAGMA index_info('${index.name.replace(/'/g, "''")}');`);
      if (columns.map(column => column.name).join(',') === 'profile_id,visual_hash') legacyVisualHashUnique = true;
    }
    if (legacyVisualHashUnique) {
      await this.runSql(`
        BEGIN IMMEDIATE;
        CREATE TABLE account_published_videos_v2 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          profile_id TEXT NOT NULL,
          video_identifier TEXT NOT NULL,
          grid_index INTEGER DEFAULT 0,
          visual_hash TEXT NOT NULL,
          views_count INTEGER DEFAULT 0,
          first_detected_at TEXT NOT NULL,
          last_verified_at TEXT NOT NULL,
          frame_fingerprints_json TEXT,
          UNIQUE(profile_id, video_identifier)
        );
        INSERT INTO account_published_videos_v2 SELECT id, profile_id, video_identifier, grid_index, visual_hash,
          views_count, first_detected_at, last_verified_at, frame_fingerprints_json FROM account_published_videos;
        DROP TABLE account_published_videos;
        ALTER TABLE account_published_videos_v2 RENAME TO account_published_videos;
        CREATE INDEX IF NOT EXISTS idx_account_pub_prof ON account_published_videos(profile_id);
        COMMIT;
      `);
    }

    await this.applyNormalizedMediaSchemaMigration();
    this.isInitialized = true;
  }

  /** Adds versioned identity/evidence schema under one SQLite writer lock. */
  private async applyNormalizedMediaSchemaMigration(): Promise<void> {
    await this.runVersionedMigrationTransaction([
      { version: 1, name: 'normalized-media-identity-evidence', sql: `
      CREATE TABLE IF NOT EXISTS media_content_families (
        content_family_id TEXT PRIMARY KEY,
        canonical_sha256 TEXT,
        verification_status TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS media_assets (
        asset_id TEXT PRIMARY KEY,
        source_video_id TEXT NOT NULL UNIQUE,
        content_family_id TEXT NOT NULL,
        revision TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        sha256_verified INTEGER NOT NULL DEFAULT 0,
        original_path TEXT NOT NULL,
        file_name TEXT NOT NULL,
        file_size_bytes INTEGER NOT NULL,
        duration_seconds REAL NOT NULL,
        width INTEGER NOT NULL,
        height INTEGER NOT NULL,
        rotation_degrees INTEGER,
        decode_status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY(content_family_id) REFERENCES media_content_families(content_family_id)
      );
      CREATE INDEX IF NOT EXISTS idx_media_assets_family ON media_assets(content_family_id);
      CREATE TABLE IF NOT EXISTS media_variants (
        variant_id TEXT PRIMARY KEY,
        asset_id TEXT NOT NULL,
        content_family_id TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        transformation_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY(asset_id) REFERENCES media_assets(asset_id),
        FOREIGN KEY(content_family_id) REFERENCES media_content_families(content_family_id)
      );
      CREATE INDEX IF NOT EXISTS idx_media_variants_family ON media_variants(content_family_id);
      CREATE TABLE IF NOT EXISTS media_fingerprints (
        fingerprint_id TEXT PRIMARY KEY,
        variant_id TEXT NOT NULL,
        algorithm_version TEXT NOT NULL,
        visual_hash TEXT,
        square_visual_hash TEXT,
        frame_fingerprints_json TEXT NOT NULL,
        quality_json TEXT NOT NULL,
        provenance_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY(variant_id) REFERENCES media_variants(variant_id)
      );
      CREATE INDEX IF NOT EXISTS idx_media_fingerprints_variant ON media_fingerprints(variant_id, algorithm_version);
      CREATE TABLE IF NOT EXISTS match_evidence (
        evidence_id TEXT PRIMARY KEY,
        source_type TEXT NOT NULL,
        source_id TEXT NOT NULL,
        candidate_type TEXT NOT NULL,
        candidate_id TEXT NOT NULL,
        verdict TEXT NOT NULL CHECK(verdict IN ('match','different','ambiguous','unavailable')),
        algorithm_version TEXT NOT NULL,
        scores_json TEXT NOT NULL,
        evidence_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      INSERT OR IGNORE INTO media_content_families(content_family_id,canonical_sha256,verification_status,created_at)
        SELECT 'legacy-unverified:'||video_id,NULL,'legacy-unverified',created_at
        FROM videos WHERE length(trim(file_hash_sha256))=64;
      INSERT OR IGNORE INTO media_assets(asset_id,source_video_id,content_family_id,revision,sha256,sha256_verified,original_path,file_name,
        file_size_bytes,duration_seconds,width,height,rotation_degrees,decode_status,created_at,updated_at)
        SELECT video_id,video_id,'legacy-unverified:'||video_id,'legacy:'||video_id,lower(file_hash_sha256),0,file_path,file_name,
          file_size_bytes,duration_seconds,COALESCE(width,0),COALESCE(height,0),rotation_degrees,
          CASE WHEN geometry_source='ffmpeg' THEN 'metadata-collected' ELSE 'legacy-unavailable' END,created_at,created_at
        FROM videos WHERE length(trim(file_hash_sha256))=64;
      INSERT OR IGNORE INTO media_variants(variant_id,asset_id,content_family_id,sha256,transformation_json,created_at)
        SELECT 'source:'||video_id,video_id,'legacy-unverified:'||video_id,lower(file_hash_sha256),
          '{"kind":"source","legacy":true}',created_at
        FROM videos WHERE length(trim(file_hash_sha256))=64;
      INSERT OR IGNORE INTO media_fingerprints(fingerprint_id,variant_id,algorithm_version,visual_hash,square_visual_hash,
        frame_fingerprints_json,quality_json,provenance_json,created_at)
        SELECT 'fingerprint:source:'||video_id||':temporal-v2','source:'||video_id,'temporal-dhash-phash-v2',visual_hash,
          square_visual_hash,COALESCE(frame_fingerprints_json,'[]'),
          json_object('legacy',1,'frameCount',COALESCE(json_array_length(frame_fingerprints_json),0)),
          json_object('source','VideoVault legacy video row','geometrySource',geometry_source),created_at
        FROM videos WHERE length(trim(file_hash_sha256))=64;
    ` },
      { version: 2, name: 'publication-attempt-content-family', sql: `
        ALTER TABLE publication_attempts ADD COLUMN content_family_id TEXT;
        UPDATE publication_attempts SET content_family_id=(
          SELECT a.content_family_id FROM media_assets a WHERE a.source_video_id=publication_attempts.video_id LIMIT 1
        ) WHERE content_family_id IS NULL;
      ` },
      { version: 3, name: 'instagram-duplicate-gate-audits', sql: `
        CREATE TABLE IF NOT EXISTS instagram_duplicate_gate_audits (
          gate_id TEXT PRIMARY KEY,
          attempt_id TEXT,
          profile_id TEXT NOT NULL,
          run_id TEXT NOT NULL,
          device_id TEXT NOT NULL,
          source_video_sha256 TEXT NOT NULL,
          content_sha256 TEXT,
          phase TEXT NOT NULL CHECK(phase IN ('candidate','pre-share')),
          verdict TEXT NOT NULL CHECK(verdict IN ('duplicate','clear','unknown','blocked')),
          algorithm_version TEXT NOT NULL,
          reason TEXT NOT NULL,
          matched_identifier TEXT,
          matcher_evidence_json TEXT NOT NULL,
          recorded_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_duplicate_gate_profile_run
          ON instagram_duplicate_gate_audits(profile_id, run_id, recorded_at);
        CREATE INDEX IF NOT EXISTS idx_duplicate_gate_attempt
          ON instagram_duplicate_gate_audits(attempt_id);
      ` },
      { version: 4, name: 'duplicate-gate-audit-optional-source-sha', sql: `
        CREATE TABLE instagram_duplicate_gate_audits_v4 (
          gate_id TEXT PRIMARY KEY,
          attempt_id TEXT,
          profile_id TEXT NOT NULL,
          run_id TEXT NOT NULL,
          device_id TEXT NOT NULL,
          source_video_sha256 TEXT,
          source_locator TEXT,
          content_sha256 TEXT,
          phase TEXT NOT NULL CHECK(phase IN ('candidate','pre-share')),
          verdict TEXT NOT NULL CHECK(verdict IN ('duplicate','clear','unknown','blocked')),
          algorithm_version TEXT NOT NULL,
          reason TEXT NOT NULL,
          matched_identifier TEXT,
          matcher_evidence_json TEXT NOT NULL,
          recorded_at TEXT NOT NULL
        );
        INSERT INTO instagram_duplicate_gate_audits_v4 (
          gate_id, attempt_id, profile_id, run_id, device_id, source_video_sha256, content_sha256,
          phase, verdict, algorithm_version, reason, matched_identifier, matcher_evidence_json, recorded_at
        ) SELECT gate_id, attempt_id, profile_id, run_id, device_id, source_video_sha256, content_sha256,
          phase, verdict, algorithm_version, reason, matched_identifier, matcher_evidence_json, recorded_at
          FROM instagram_duplicate_gate_audits;
        DROP TABLE instagram_duplicate_gate_audits;
        ALTER TABLE instagram_duplicate_gate_audits_v4 RENAME TO instagram_duplicate_gate_audits;
        CREATE INDEX idx_duplicate_gate_profile_run
          ON instagram_duplicate_gate_audits(profile_id, run_id, recorded_at);
        CREATE INDEX idx_duplicate_gate_attempt
          ON instagram_duplicate_gate_audits(attempt_id);
      ` },
      { version: 5, name: 'publication-submitting-worker-identity', sql: `
        ALTER TABLE publication_attempts ADD COLUMN submitting_worker_pid INTEGER;
        ALTER TABLE publication_attempts ADD COLUMN submitting_worker_identity TEXT;
        UPDATE publication_attempts SET state='submitted_unknown',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),
          lease_expires_at=NULL,details_json=json_patch(COALESCE(details_json,'{}'),
            json_object('legacyRecoveryReason','pre-v5 submitting attempt had no persisted worker identity'))
          WHERE state='submitting' AND submitting_worker_pid IS NULL AND submitting_worker_identity IS NULL;
      ` },
      { version: 6, name: 'device-attempt-index-active-only', sql: `
        DROP INDEX IF EXISTS idx_publication_attempt_active_device;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_publication_attempt_active_device
          ON publication_attempts(device_id)
          WHERE state IN ('reserved','selected_verified','ready','submitting');
      ` },
    ]);
  }

  /** Persist one duplicate-gate observation. Replays of gateId are idempotent. */
  async recordInstagramDuplicateGateAudit(input: InstagramDuplicateGateAuditInput): Promise<InstagramDuplicateGateAudit> {
    await this.initialize();
    const normalized = normalizeDuplicateGateAuditInput(input);
    const evidenceJson = serializeAuditEvidence(normalized.matcherEvidence);
    const recordedAt = new Date().toISOString();
    const changes = await this.runSqlWithChanges(`
      INSERT OR IGNORE INTO instagram_duplicate_gate_audits (
        gate_id, attempt_id, profile_id, run_id, device_id, source_video_sha256, source_locator, content_sha256,
        phase, verdict, algorithm_version, reason, matched_identifier, matcher_evidence_json, recorded_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
    `, [
      normalized.gateId, normalized.attemptId ?? null, normalized.profileId, normalized.runId, normalized.deviceId,
      normalized.sourceVideoSha256 ?? null, normalized.sourceLocator ?? null, normalized.contentSha256 ?? null, normalized.phase, normalized.verdict,
      normalized.algorithmVersion, normalized.reason, normalized.matchedIdentifier ?? null, evidenceJson, recordedAt,
    ]);
    const persisted = await this.getInstagramDuplicateGateAudit(normalized.gateId);
    if (!persisted) throw new Error(`Duplicate gate audit ${normalized.gateId} was not persisted.`);
    if (changes === 0 && !sameDuplicateGateAuditInput(persisted, normalized, evidenceJson)) {
      throw new Error(`Duplicate gateId ${normalized.gateId} was already recorded with different audit data.`);
    }
    return persisted;
  }

  /** Read a durable duplicate-gate observation by its idempotency key. */
  async getInstagramDuplicateGateAudit(gateId: string): Promise<InstagramDuplicateGateAudit | null> {
    await this.initialize();
    const rows = await this.querySqlChecked<any>(`
      SELECT gate_id, attempt_id, profile_id, run_id, device_id, source_video_sha256, source_locator, content_sha256,
        phase, verdict, algorithm_version, reason, matched_identifier, matcher_evidence_json, recorded_at
      FROM instagram_duplicate_gate_audits WHERE gate_id=?;
    `, [gateId]);
    const row = rows[0];
    if (!row) return null;
    let matcherEvidence: unknown;
    try { matcherEvidence = JSON.parse(row.matcher_evidence_json); }
    catch { throw new Error(`Duplicate gate audit ${gateId} contains invalid matcher evidence JSON.`); }
    return {
      gateId: row.gate_id,
      attemptId: row.attempt_id ?? undefined,
      profileId: row.profile_id,
      runId: row.run_id,
      deviceId: row.device_id,
      sourceVideoSha256: row.source_video_sha256 ?? undefined,
      sourceLocator: row.source_locator ?? undefined,
      contentSha256: row.content_sha256 ?? undefined,
      phase: row.phase as DuplicateGatePhase,
      verdict: row.verdict as DuplicateGateVerdict,
      algorithmVersion: row.algorithm_version,
      reason: row.reason,
      matchedIdentifier: row.matched_identifier ?? undefined,
      matcherEvidence,
      recordedAt: row.recorded_at,
    };
  }

  /** Read a capped, hash-free summary of recent duplicate-gate decisions. */
  async listRecentInstagramDuplicateGateAudits(options: { limit?: number; profileId?: string } = {}): Promise<DuplicateGateAuditSummary[]> {
    await this.initialize();
    const requestedLimit = options.limit ?? 20;
    if (!Number.isSafeInteger(requestedLimit) || requestedLimit < 1) {
      throw new Error('Duplicate-gate audit limit must be a positive integer.');
    }
    const limit = Math.min(requestedLimit, 50);
    const profileId = options.profileId?.replace(/^@+/u, '').trim().toLowerCase();
    if (options.profileId !== undefined && !profileId) throw new Error('A non-empty profileId is required when filtering audit history.');
    const rows = await this.querySqlChecked<any>(`
      SELECT gate_id, attempt_id, profile_id, run_id, device_id, phase, verdict, algorithm_version,
        reason, matched_identifier, matcher_evidence_json, recorded_at
      FROM instagram_duplicate_gate_audits
      ${profileId ? 'WHERE profile_id=?' : ''}
      ORDER BY recorded_at DESC, rowid DESC
      LIMIT ?;
    `, profileId ? [profileId, limit] : [limit]);
    return rows.map(row => ({
      gateId: String(row.gate_id),
      ...(row.attempt_id ? { attemptId: String(row.attempt_id) } : {}),
      profileId: String(row.profile_id),
      runId: String(row.run_id),
      deviceId: String(row.device_id),
      phase: row.phase as DuplicateGatePhase,
      verdict: row.verdict as DuplicateGateVerdict,
      algorithmVersion: String(row.algorithm_version),
      reason: String(row.reason),
      ...(row.matched_identifier ? { matchedIdentifier: String(row.matched_identifier) } : {}),
      recordedAt: String(row.recorded_at),
      matcher: summarizeDuplicateMatcherEvidence(row.matcher_evidence_json),
    }));
  }

  /** Persist pairwise or asset-level match evidence records into match_evidence. Replays are idempotent. */
  async recordMatchEvidence(records: MatchEvidenceRecord[]): Promise<void> {
    if (records.length === 0) return;
    await this.initialize();
    const now = new Date().toISOString();
    const steps = records.map(record => ({
      sql: `INSERT OR REPLACE INTO match_evidence (
        evidence_id, source_type, source_id, candidate_type, candidate_id, verdict,
        algorithm_version, scores_json, evidence_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
      params: [
        record.evidenceId,
        record.sourceType,
        record.sourceId,
        record.candidateType,
        record.candidateId,
        record.verdict,
        record.algorithmVersion,
        typeof record.scoresJson === 'string' ? record.scoresJson : JSON.stringify(record.scoresJson ?? {}),
        typeof record.evidenceJson === 'string' ? record.evidenceJson : JSON.stringify(record.evidenceJson ?? {}),
        record.createdAt || now,
      ],
    }));
    await this.runSqlTransaction(steps);
  }

  /** Query match_evidence records by source, candidate or verdict. */
  async getMatchEvidence(filter: {
    sourceType?: string;
    sourceId?: string;
    candidateType?: string;
    candidateId?: string;
    verdict?: 'match' | 'different' | 'ambiguous' | 'unavailable';
  } = {}): Promise<MatchEvidenceRecord[]> {
    await this.initialize();
    const conditions: string[] = [];
    const params: unknown[] = [];
    if (filter.sourceType) {
      conditions.push('source_type = ?');
      params.push(filter.sourceType);
    }
    if (filter.sourceId) {
      conditions.push('source_id = ?');
      params.push(filter.sourceId);
    }
    if (filter.candidateType) {
      conditions.push('candidate_type = ?');
      params.push(filter.candidateType);
    }
    if (filter.candidateId) {
      conditions.push('candidate_id = ?');
      params.push(filter.candidateId);
    }
    if (filter.verdict) {
      conditions.push('verdict = ?');
      params.push(filter.verdict);
    }
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = await this.querySqlChecked<{
      evidence_id: string;
      source_type: string;
      source_id: string;
      candidate_type: string;
      candidate_id: string;
      verdict: 'match' | 'different' | 'ambiguous' | 'unavailable';
      algorithm_version: string;
      scores_json: string;
      evidence_json: string;
      created_at: string;
    }>(`
      SELECT evidence_id, source_type, source_id, candidate_type, candidate_id,
             verdict, algorithm_version, scores_json, evidence_json, created_at
      FROM match_evidence
      ${whereClause}
      ORDER BY created_at ASC;
    `, params);

    return rows.map(row => ({
      evidenceId: row.evidence_id,
      sourceType: row.source_type,
      sourceId: row.source_id,
      candidateType: row.candidate_type,
      candidateId: row.candidate_id,
      verdict: row.verdict,
      algorithmVersion: row.algorithm_version,
      scoresJson: row.scores_json,
      evidenceJson: row.evidence_json,
      createdAt: row.created_at,
    }));
  }

  /** Query all pairwise and asset-level match evidence associated with a Photos inventory run. */
  async getPhotosQueueMatchEvidence(photosRunId: string, queueGenerationSha256?: string): Promise<MatchEvidenceRecord[]> {
    await this.initialize();
    const rows = await this.querySqlChecked<{
      evidence_id: string;
      source_type: string;
      source_id: string;
      candidate_type: string;
      candidate_id: string;
      verdict: 'match' | 'different' | 'ambiguous' | 'unavailable';
      algorithm_version: string;
      scores_json: string;
      evidence_json: string;
      created_at: string;
    }>(`
      SELECT evidence_id, source_type, source_id, candidate_type, candidate_id,
             verdict, algorithm_version, scores_json, evidence_json, created_at
      FROM match_evidence
      WHERE evidence_id LIKE ? OR evidence_id LIKE ?
      ORDER BY created_at ASC;
    `, [`photos-pair:${photosRunId}:%`, `photos-asset:${photosRunId}:%`]);

    let results = rows.map(row => ({
      evidenceId: row.evidence_id,
      sourceType: row.source_type,
      sourceId: row.source_id,
      candidateType: row.candidate_type,
      candidateId: row.candidate_id,
      verdict: row.verdict,
      algorithmVersion: row.algorithm_version,
      scoresJson: row.scores_json,
      evidenceJson: row.evidence_json,
      createdAt: row.created_at,
    }));

    if (queueGenerationSha256) {
      results = results.filter(r => {
        if (
          r.evidenceId.startsWith(`photos-pair:${photosRunId}:${queueGenerationSha256}:`) ||
          r.evidenceId.startsWith(`photos-asset:${photosRunId}:${queueGenerationSha256}:`)
        ) {
          return true;
        }
        try {
          const ev = typeof r.evidenceJson === 'string' ? JSON.parse(r.evidenceJson) : r.evidenceJson;
          if (ev?.queueGenerationSha256 === queueGenerationSha256) {
            return true;
          }
        } catch {
          return false;
        }
        if (r.candidateType === 'startup-queue' && r.candidateId === queueGenerationSha256) {
          return true;
        }
        return false;
      });
    }
    return results;
  }

  /**
   * Adds or registers a video in the vault with its visual fingerprint and metadata.
   */
  async addVideo(input: NewVideoInput): Promise<VideoVaultRecord> {
    await this.initialize();

    const fp: VideoVisualFingerprint = await extractVideoVisualFingerprint(
      input.filePath,
      input.explicitThumbBuffer,
    );

    const now = new Date().toISOString();
    const videoId = `vid_${Date.now()}_${fp.sha256.slice(0, 8)}`;
    const cleanProfileId = input.targetProfileId
      ? input.targetProfileId.replace(/^@+/u, '').trim().toLowerCase()
      : null;

    const colorSigJson = JSON.stringify(fp.dominantColors ?? []);
    const cleanFileName = input.fileName || fp.fileName;
    const contentFamilyId = `sha256:${fp.sha256.toLowerCase()}`;
    const variantId = `source:${videoId}`;
    const insertedSteps = [
      {
        sql: `
      INSERT INTO videos (
        video_id, file_name, file_path, file_size_bytes, file_hash_sha256,
        duration_seconds, duration_label, width, height, visual_hash,
        square_visual_hash, color_signature, thumbnail_base64, frame_fingerprints_json, target_profile_id,
        status, uploaded_via, uploader_chat_id, caption, created_at, rotation_degrees, geometry_source
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?
      );
    `,
        params: [videoId, cleanFileName, fp.filePath, fp.fileSizeBytes, fp.sha256, fp.durationSeconds, fp.durationLabel,
          fp.width, fp.height, fp.visualHash, fp.squareVisualHash, colorSigJson, fp.thumbnailBase64 ?? null,
          JSON.stringify(fp.frames), cleanProfileId, input.uploadedVia || 'system', input.uploaderChatId ?? null,
          input.caption ?? null, now, fp.rotationDegrees, fp.width > 0 && fp.height > 0 ? 'ffmpeg' : 'unavailable'],
        expectedChanges: 1,
      },
      {
        sql: `INSERT OR IGNORE INTO media_content_families(content_family_id,canonical_sha256,verification_status,created_at) VALUES(?,?,'verified',?);`,
        params: [contentFamilyId, fp.sha256.toLowerCase(), now],
      },
      {
        sql: `INSERT INTO media_assets(asset_id,source_video_id,content_family_id,revision,sha256,sha256_verified,original_path,file_name,
          file_size_bytes,duration_seconds,width,height,rotation_degrees,decode_status,created_at,updated_at)
          VALUES(?,?,?,?,?,1,?,?,?,?,?,?,?,?,?,?);`,
        params: [videoId, videoId, contentFamilyId, fp.sha256.toLowerCase(), fp.sha256.toLowerCase(), fp.filePath,
          cleanFileName, fp.fileSizeBytes, fp.durationSeconds, fp.width, fp.height, fp.rotationDegrees,
          fp.width > 0 && fp.height > 0 ? 'metadata-collected' : 'decode-unavailable', now, now],
      },
      {
        sql: `INSERT INTO media_variants(variant_id,asset_id,content_family_id,sha256,transformation_json,created_at)
          VALUES(?,?,?,?,?,?);`,
        params: [variantId, videoId, contentFamilyId, fp.sha256.toLowerCase(), JSON.stringify({ kind: 'source' }), now],
      },
      {
        sql: `INSERT INTO media_fingerprints(fingerprint_id,variant_id,algorithm_version,visual_hash,square_visual_hash,
          frame_fingerprints_json,quality_json,provenance_json,created_at) VALUES(?,?,?,?,?,?,?,?,?);`,
        params: [`fingerprint:${variantId}:temporal-v2`, variantId, 'temporal-dhash-phash-v2', fp.visualHash,
          fp.squareVisualHash, JSON.stringify(fp.frames), JSON.stringify({ frameCount: fp.frames.length,
            informativeFrameCount: fp.frames.filter(frame => frame.informative).length }),
          JSON.stringify({ sourcePath: fp.filePath, sourceSha256: fp.sha256, metadataSource: 'ffprobe' }), now],
      },
    ];
    await this.runSqlTransaction(insertedSteps);

    return {
      id: 0,
      videoId,
      fileName: cleanFileName,
      filePath: fp.filePath,
      fileSizeBytes: fp.fileSizeBytes,
      fileHashSha256: fp.sha256,
      durationSeconds: fp.durationSeconds,
      durationLabel: fp.durationLabel,
      width: fp.width,
      height: fp.height,
      rotationDegrees: fp.rotationDegrees,
      geometrySource: fp.width > 0 && fp.height > 0 ? 'ffmpeg' : 'unavailable',
      visualHash: fp.visualHash,
      squareVisualHash: fp.squareVisualHash,
      colorSignature: fp.dominantColors,
      thumbnailBase64: fp.thumbnailBase64,
      frameFingerprints: fp.frames,
      targetProfileId: cleanProfileId ?? undefined,
      status: 'queued',
      uploadedVia: input.uploadedVia || 'system',
      uploaderChatId: input.uploaderChatId,
      caption: input.caption,
      createdAt: now,
    };
  }

  /** Persist a deterministic transformation as a revision linked to its exact source family. */
  async registerMediaVariant(
    sourceVideoId: string,
    variantPath: string,
    transform: Record<string, unknown>,
    explicitThumbBuffer?: Buffer,
  ): Promise<MediaVariantRegistration> {
    await this.initialize();
    const sources = await this.querySqlChecked<{ asset_id: string; content_family_id: string }>(
      'SELECT asset_id,content_family_id FROM media_assets WHERE source_video_id=? LIMIT 1;',
      [sourceVideoId],
    );
    const source = sources[0];
    if (!source) throw new Error(`Cannot register a transformed variant without source asset ${sourceVideoId}.`);

    const fingerprint = await extractVideoVisualFingerprint(variantPath, explicitThumbBuffer);
    const variantId = `variant:${sourceVideoId}:${fingerprint.sha256.toLowerCase()}`;
    const now = new Date().toISOString();
    const transformJson = JSON.stringify(transform);
    await this.runSqlTransaction([
      {
        sql: `INSERT OR IGNORE INTO media_variants(variant_id,asset_id,content_family_id,sha256,transformation_json,created_at)
          VALUES(?,?,?,?,?,?);`,
        params: [variantId, source.asset_id, source.content_family_id, fingerprint.sha256.toLowerCase(), transformJson, now],
      },
      {
        sql: `INSERT OR IGNORE INTO media_fingerprints(fingerprint_id,variant_id,algorithm_version,visual_hash,square_visual_hash,
          frame_fingerprints_json,quality_json,provenance_json,created_at) VALUES(?,?,?,?,?,?,?,?,?);`,
        params: [`fingerprint:${variantId}:temporal-v2`, variantId, 'temporal-dhash-phash-v2', fingerprint.visualHash,
          fingerprint.squareVisualHash, JSON.stringify(fingerprint.frames), JSON.stringify({ frameCount: fingerprint.frames.length,
            informativeFrameCount: fingerprint.frames.filter(frame => frame.informative).length }),
          JSON.stringify({ sourceVideoId, variantPath: fingerprint.filePath, sha256: fingerprint.sha256, transform }), now],
      },
      {
        sql: `INSERT OR IGNORE INTO match_evidence(evidence_id,source_type,source_id,candidate_type,candidate_id,verdict,
          algorithm_version,scores_json,evidence_json,created_at) VALUES(?,?,?,?,?,'match',?,?,?,?);`,
        params: [`lineage:${sourceVideoId}:${fingerprint.sha256.toLowerCase()}`, 'media-asset', sourceVideoId,
          'media-variant', variantId, 'known-transform-lineage-v1',
          JSON.stringify({ sourceAssetId: source.asset_id }),
          JSON.stringify({ basis: 'controlled-transform-of-reserved-source', transform, variantSha256: fingerprint.sha256 }), now],
      },
    ]);
    return { variantId, assetId: source.asset_id, contentFamilyId: source.content_family_id,
      sha256: fingerprint.sha256.toLowerCase(), transform };
  }

  /** The selected bytes must belong to the reserved source's recorded family. */
  async isRegisteredPublicationVariant(sourceVideoId: string, variantId: string, sha256: string): Promise<boolean> {
    await this.initialize();
    const rows = await this.querySqlChecked<{ variant_id: string }>(`
      SELECT mv.variant_id FROM media_variants mv
      JOIN media_assets ma ON ma.asset_id=mv.asset_id AND ma.content_family_id=mv.content_family_id
      WHERE ma.source_video_id=? AND mv.variant_id=? AND mv.sha256=? LIMIT 1;
    `, [sourceVideoId, variantId, sha256.toLowerCase()]);
    return rows.length === 1;
  }

  /**
   * Retrieves videos from the vault, optionally filtered by status and target account.
   */
  async getVideos(options?: {
    status?: VideoStatus;
    profileId?: string;
    limit?: number;
  }): Promise<VideoVaultRecord[]> {
    await this.initialize();
    const conditions: string[] = [];

    if (options?.status) {
      conditions.push(`status = '${options.status}'`);
    }
    if (options?.profileId) {
      const clean = options.profileId.replace(/^@+/u, '').trim().toLowerCase();
      conditions.push(`(target_profile_id = '${clean}' OR target_profile_id IS NULL OR target_profile_id = 'any' OR target_profile_id = '')`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const limitClause = options?.limit ? `LIMIT ${options.limit}` : '';
    const sql = `SELECT * FROM videos ${whereClause} ORDER BY created_at ASC ${limitClause};`;

    const rows = await this.querySql<any>(sql);
    return rows.map(r => this.mapVideoRow(r));
  }

  /**
   * Returns a single video by its unique videoId.
   */
  async getVideoById(videoId: string): Promise<VideoVaultRecord | null> {
    await this.initialize();
    const rows = await this.querySql<any>(`SELECT * FROM videos WHERE video_id = '${videoId.replace(/'/g, "''")}' LIMIT 1;`);
    return rows.length > 0 ? this.mapVideoRow(rows[0]) : null;
  }

  async matchesLastPublished(profileId: string, videoId: string): Promise<boolean> {
    return (await this.findLastPublishedMatches(profileId, [videoId])).includes(videoId);
  }

  async findLastPublishedMatches(profileId: string, videoIds: string[]): Promise<string[]> {
    if (videoIds.length === 0) return [];
    await this.initialize();
    const rows = await this.querySqlChecked<{ video_id: string }>(`
      SELECT DISTINCT candidate.video_id
      FROM (
        SELECT pa.video_id, pa.content_family_id, v.file_hash_sha256
        FROM publication_attempts pa JOIN videos v ON v.video_id=pa.video_id
        WHERE pa.profile_id=? AND pa.state='published_verified'
        ORDER BY pa.updated_at DESC, pa.rowid DESC LIMIT 1
      ) last JOIN (
        SELECT v.video_id, v.file_hash_sha256, a.content_family_id
        FROM videos v LEFT JOIN media_assets a ON a.source_video_id=v.video_id
        WHERE v.video_id IN (SELECT value FROM json_each(?))
      ) candidate ON last.video_id = candidate.video_id
        OR last.file_hash_sha256 = candidate.file_hash_sha256
        OR (last.content_family_id IS NOT NULL AND last.content_family_id = candidate.content_family_id);
    `, [profileId.replace(/^@+/u, '').trim().toLowerCase(), JSON.stringify(videoIds)]);
    return rows.map(row => row.video_id);
  }

  async checkTemporalDuplicateForProfile(
    profileId: string,
    candidate: MediaIdentityInput,
    options: { requiredInventoryRunId?: string; maxInventoryAgeMs?: number } = {},
  ): Promise<{ verdict: 'duplicate' | 'clear' | 'unknown'; matchedIdentifier?: string; evidence?: ReturnType<typeof compareMediaIdentity>;
    comparisons?: Array<{ identifier: string; verdict: ReturnType<typeof compareMediaIdentity>['verdict']; evidence?: ReturnType<typeof compareMediaIdentity>; reason?: string }>;
    inventoryRunId?: string; inventoryCoverage?: string | null; inventoryObservedItems?: number; reason: string }> {
    await this.initialize();
    const clean = profileId.replace(/^@+/u, '').trim().toLowerCase();
    if (compareMediaIdentity(candidate, { ...candidate, sha256: undefined }).verdict !== 'match') {
      return { verdict: 'unknown', reason: 'The candidate does not have sufficient distinct temporal content evidence.' };
    }
    // Read coverage, run metadata and all evidence in one SQLite statement so
    // an error or a concurrent inventory write cannot produce a partial view.
    const snapshots = await this.querySqlChecked<any>(`
      SELECT c.coverage, c.inventory_run_id, c.observed_items, c.details_json AS coverage_details,
        r.source AS run_source, r.coverage AS run_coverage, r.observed_items AS run_items,
        r.details_json AS run_details, r.completed_at AS inventory_completed_at,
        (SELECT json_group_array(json_object('video_identifier', video_identifier,
          'frame_fingerprints_json', frame_fingerprints_json))
          FROM account_published_videos WHERE profile_id = p.profile_id) AS published_json,
        (SELECT json_group_array(json_object('observation_id', observation_id, 'platform_post_id', platform_post_id,
          'fingerprint_status', fingerprint_status, 'frame_fingerprints_json', frame_fingerprints_json))
          FROM instagram_content_observations WHERE profile_id = p.profile_id
          AND inventory_run_id = c.inventory_run_id) AS observations_json,
        (SELECT json_group_array(json_object('platform_post_id', platform_post_id, 'frame_fingerprints_json', frame_fingerprints_json))
          FROM (
            SELECT DISTINCT o.platform_post_id, o.frame_fingerprints_json
            FROM instagram_content_observations o
            JOIN inventory_runs prior ON prior.inventory_run_id=o.inventory_run_id
            WHERE o.profile_id=p.profile_id AND o.inventory_run_id IS NOT c.inventory_run_id
              AND prior.source='instagram-profile-content' AND o.fingerprint_status='collected'
              AND json_extract(o.evidence_json,'$.accountVerified')=1
              AND length(trim(o.platform_post_id))>0
          )) AS historical_json
      FROM (SELECT ? AS profile_id) p
      LEFT JOIN account_inventory_coverage c ON c.profile_id = p.profile_id
      LEFT JOIN inventory_runs r ON r.inventory_run_id = c.inventory_run_id;
    `, [clean]);
    const snapshot = snapshots[0];
    if (!snapshot) return { verdict: 'unknown', reason: 'Instagram inventory snapshot is unavailable.' };
    if (options.requiredInventoryRunId && snapshot.inventory_run_id !== options.requiredInventoryRunId) {
      return {
        verdict: 'unknown',
        inventoryRunId: typeof snapshot.inventory_run_id === 'string' ? snapshot.inventory_run_id : undefined,
        inventoryCoverage: typeof snapshot.coverage === 'string' ? snapshot.coverage : null,
        inventoryObservedItems: Number.isSafeInteger(snapshot.observed_items) ? snapshot.observed_items as number : undefined,
        reason: 'Latest Instagram inventory is not the complete run confirmed for this publication attempt.',
      };
    }
    if (options.maxInventoryAgeMs !== undefined) {
      if (!Number.isSafeInteger(options.maxInventoryAgeMs) || options.maxInventoryAgeMs <= 0) {
        return { verdict: 'unknown', inventoryRunId: typeof snapshot.inventory_run_id === 'string' ? snapshot.inventory_run_id : undefined,
          inventoryCoverage: typeof snapshot.coverage === 'string' ? snapshot.coverage : null,
          reason: 'A valid maximum Instagram inventory age is required for this publication check.' };
      }
      const completedAtMs = Date.parse(String(snapshot.inventory_completed_at ?? ''));
      const ageMs = Date.now() - completedAtMs;
      if (!Number.isFinite(completedAtMs) || ageMs < 0 || ageMs > options.maxInventoryAgeMs) {
        return { verdict: 'unknown', inventoryRunId: typeof snapshot.inventory_run_id === 'string' ? snapshot.inventory_run_id : undefined,
          inventoryCoverage: typeof snapshot.coverage === 'string' ? snapshot.coverage : null,
          reason: 'The latest Instagram inventory exceeded the allowed pre-Share freshness window.' };
      }
    }
    let rows: any[]; let observations: any[]; let historical: any[]; let coverageDetails: any; let runDetails: any;
    try {
      rows = JSON.parse(snapshot.published_json); observations = JSON.parse(snapshot.observations_json);
      historical = JSON.parse(snapshot.historical_json);
      coverageDetails = JSON.parse(snapshot.coverage_details ?? '{}'); runDetails = JSON.parse(snapshot.run_details ?? '{}');
      if (!Array.isArray(rows) || !Array.isArray(observations) || !Array.isArray(historical)) throw new Error('Invalid evidence snapshot');
    } catch {
      return { verdict: 'unknown', reason: 'Instagram inventory evidence is malformed.' };
    }
    const completeInventory = snapshot.coverage === 'complete' && snapshot.run_coverage === 'complete'
      && snapshot.run_source === 'instagram-profile-content' && coverageDetails.profileId === clean && runDetails.profileId === clean
      && coverageDetails.accountVerified === true && coverageDetails.terminalObserved === true
      && coverageDetails.scope === 'profile-reels-and-video-posts'
      && runDetails.accountVerified === true && runDetails.terminalObserved === true
      && runDetails.scope === 'profile-reels-and-video-posts'
      && snapshot.observed_items === observations.length && snapshot.run_items === observations.length
      && coverageDetails.contentEvidenceItems === observations.length && runDetails.contentEvidenceItems === observations.length
      && Number.isSafeInteger(coverageDetails.expectedItems) && coverageDetails.expectedItems === observations.length
      && Number.isSafeInteger(runDetails.expectedItems) && runDetails.expectedItems === observations.length
      && observations.every(item => typeof item.platform_post_id === 'string' && item.platform_post_id.trim().length > 0)
      && new Set(observations.map(item => item.platform_post_id)).size === observations.length;
    const inventoryEvidence = {
      inventoryRunId: typeof snapshot.inventory_run_id === 'string' ? snapshot.inventory_run_id : undefined,
      inventoryCoverage: typeof snapshot.coverage === 'string' ? snapshot.coverage : null,
      inventoryObservedItems: Number.isSafeInteger(snapshot.observed_items) ? snapshot.observed_items as number : undefined,
    };
    const comparisons: Array<{ identifier: string; verdict: ReturnType<typeof compareMediaIdentity>['verdict'];
      evidence?: ReturnType<typeof compareMediaIdentity>; reason?: string }> = [];
    let unknownLegacyEvidence = false;
    for (const row of [...rows, ...observations]) {
      const identifier = row.video_identifier ?? row.platform_post_id ?? row.observation_id ?? 'unidentified-history-item';
      const frames = parseFrameFingerprints(row.frame_fingerprints_json);
      if ((row.fingerprint_status && row.fingerprint_status !== 'collected') || frames.length < 3) {
        unknownLegacyEvidence = true;
        comparisons.push({ identifier, verdict: 'unavailable', reason: 'History item lacks three collected temporal frames.' });
        continue;
      }
      const result = compareMediaIdentity(candidate, { frames, coverage: 'complete' });
      comparisons.push({ identifier, verdict: result.verdict, evidence: result, reason: result.reason });
      if (result.verdict === 'match') {
        return { ...inventoryEvidence, verdict: 'duplicate', matchedIdentifier: identifier, evidence: result,
          comparisons, reason: 'Content matches a previously observed post on this profile.' };
      }
      if (result.verdict !== 'different') unknownLegacyEvidence = true;
    }
    // Retain positive evidence from earlier scans, even when the post is no
    // longer visible or the latest scan failed before reaching its tile.
    for (const row of historical) {
      const identifier = row.platform_post_id ?? 'unidentified-historical-post';
      const frames = parseFrameFingerprints(row.frame_fingerprints_json);
      const result = compareMediaIdentity(candidate, { frames, coverage: 'complete' });
      comparisons.push({ identifier, verdict: result.verdict, evidence: result, reason: result.reason });
      if (result.verdict === 'match') {
        return { ...inventoryEvidence, verdict: 'duplicate', matchedIdentifier: identifier, evidence: result, comparisons,
          reason: 'Content matches a historically verified post on this profile.' };
      }
      if (result.verdict !== 'different') unknownLegacyEvidence = true;
    }
    if (!completeInventory || unknownLegacyEvidence) {
      return { ...inventoryEvidence, verdict: 'unknown', comparisons,
        reason: !completeInventory ? 'Latest Instagram profile inventory is not confirmed complete.' : 'One or more published-history records or posts in the latest inventory lack sufficient temporal evidence.' };
    }
    return { ...inventoryEvidence, verdict: 'clear', comparisons,
      reason: 'Complete profile inventory and all observed posts have sufficient evidence.' };
  }

  async setAccountInventoryCoverage(input: {
    profileId: string;
    coverage: InventoryCoverage;
    inventoryRunId: string;
    observedItems: number;
    startedAt?: string;
    details?: Record<string, unknown>;
  }): Promise<void> {
    await this.initialize();
    if (input.coverage === 'complete') {
      throw new Error('Complete Instagram coverage must be saved with verified profile inventory and content observations');
    }
    const clean = input.profileId.replace(/^@+/u, '').trim().toLowerCase();
    const now = new Date().toISOString();
    const startedAt = input.startedAt ?? now;
    if (!Number.isFinite(Date.parse(startedAt)) || Date.parse(startedAt) > Date.parse(now)) {
      throw new Error('Account inventory coverage startedAt must be a valid time no later than persistence time');
    }
    const details = JSON.stringify({ ...(input.details ?? {}), startedAt });
    await this.runSqlTransaction([{
      sql: `
        INSERT INTO account_inventory_coverage (profile_id, coverage, inventory_run_id, observed_items, completed_at, details_json)
        VALUES (?,?,?,?,?,?)
        ON CONFLICT(profile_id) DO UPDATE SET coverage=excluded.coverage, inventory_run_id=excluded.inventory_run_id,
          observed_items=excluded.observed_items, completed_at=excluded.completed_at, details_json=excluded.details_json
        WHERE COALESCE(julianday(json_extract(excluded.details_json,'$.startedAt')),0) >=
          COALESCE(julianday(json_extract(account_inventory_coverage.details_json,'$.startedAt')),julianday(account_inventory_coverage.completed_at),0);
      `,
      params: [clean, input.coverage, input.inventoryRunId, Math.max(0, Math.floor(input.observedItems)), now, details],
    }]);
  }

  async saveInstagramProfileInventory(input: {
    profileId: string;
    deviceId: string;
    inventoryRunId: string;
    scope: 'profile-reels-and-video-posts';
    accountVerified: boolean;
    terminalObserved: boolean;
    coverage: InventoryCoverage;
    observedItems: number;
    expectedItems?: number | null;
    startedAt?: string;
    completedAt?: string;
    details?: Record<string, unknown>;
    /** Require the in-progress marker still to be current when committing this run. */
    startedMarkerId?: string;
    observations: InstagramContentObservation[];
  }): Promise<void> {
    await this.initialize();
    const profileId = input.profileId.replace(/^@+/u, '').trim().toLowerCase();
    if (!profileId) throw new Error('Instagram inventory requires a normalized account handle');
    if (!input.deviceId.trim() || !input.inventoryRunId.trim()) throw new Error('Instagram inventory requires device and run identity');
    if (input.coverage === 'complete') {
      if (input.scope !== 'profile-reels-and-video-posts' || !input.accountVerified || !input.terminalObserved) {
        throw new Error('Complete Instagram inventory requires the verified target account, full video-post scope, and observed terminal state');
      }
      if (input.observedItems !== input.observations.length) {
        throw new Error('Complete Instagram inventory count must include one content result for every observed post');
      }
      if (!Number.isSafeInteger(input.expectedItems) || input.expectedItems !== input.observedItems) {
        throw new Error('Complete Instagram inventory count does not match the confirmed account post count');
      }
      const unverified = input.observations.filter(item =>
        item.fingerprintStatus !== 'collected' || compareMediaIdentity(
          { frames: item.frameFingerprints, coverage: 'complete' },
          { frames: item.frameFingerprints, coverage: 'complete' },
        ).verdict !== 'match',
      );
      if (unverified.length > 0) {
        throw new Error(`Complete Instagram inventory contains ${unverified.length} post(s) without temporal content evidence`);
      }
      if (new Set(input.observations.map(item => item.observationId)).size !== input.observations.length) {
        throw new Error('Complete Instagram inventory contains repeated observation IDs instead of unique post evidence');
      }
    }
    const now = new Date().toISOString();
    const startedAt = input.startedAt ?? now;
    const completedAt = input.completedAt ?? now;
    if (!Number.isFinite(Date.parse(startedAt)) || !Number.isFinite(Date.parse(completedAt)) || Date.parse(completedAt) < Date.parse(startedAt)) {
      throw new Error('Instagram inventory timestamps must be valid and completedAt cannot precede startedAt');
    }
    const details = JSON.stringify({
      ...(input.details ?? {}),
      profileId,
      startedAt,
      completedAt,
      scope: input.scope,
      accountVerified: input.accountVerified,
      terminalObserved: input.terminalObserved,
      expectedItems: input.expectedItems ?? null,
      contentEvidenceItems: input.observations.filter(item => item.fingerprintStatus === 'collected' && item.frameFingerprints.filter(frame => frame.informative).length >= 3).length,
      unavailableItems: input.observations.filter(item => item.fingerprintStatus !== 'collected').length,
    });
    const runId = input.inventoryRunId;
    const statements: Array<{ sql: string; params?: unknown[]; expectedChanges?: number }> = [{
      sql: `
      INSERT INTO inventory_runs (inventory_run_id, source, device_id, coverage, observed_items, started_at, completed_at, details_json)
      VALUES (?, 'instagram-profile-content', ?, ?, ?, ?, ?, ?);
      `,
      params: [runId, input.deviceId, input.coverage, Math.max(0, Math.floor(input.observedItems)), startedAt, completedAt, details],
    }];

    for (const item of input.observations) {
      if (!item.observationId.trim()) throw new Error('Instagram content observation requires an observation ID');
      const frames = JSON.stringify(item.frameFingerprints);
      const evidence = JSON.stringify(item.evidence ?? {});
      statements.push({
        sql: `
        INSERT INTO instagram_content_observations (observation_id, profile_id, platform_post_id, surface, fingerprint_status, frame_fingerprints_json, inventory_run_id, observed_at, evidence_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);
        `,
        params: [item.observationId, profileId, item.platformPostId ?? null, item.surface, item.fingerprintStatus, frames, runId, item.observedAt ?? completedAt, evidence],
      });
    }
    const coverageDetails = JSON.stringify({
      ...(input.details ?? {}),
      profileId,
      startedAt,
      completedAt,
      scope: input.scope,
      accountVerified: input.accountVerified,
      terminalObserved: input.terminalObserved,
      expectedItems: input.expectedItems ?? null,
      contentEvidenceItems: input.observations.filter(item => item.fingerprintStatus === 'collected' && item.frameFingerprints.filter(frame => frame.informative).length >= 3).length,
    });
    if (input.startedMarkerId) statements.push({
      sql: `UPDATE account_inventory_coverage SET coverage=?,inventory_run_id=?,observed_items=?,completed_at=?,details_json=?
        WHERE profile_id=? AND inventory_run_id=?;`,
      params: [input.coverage, runId, Math.max(0, Math.floor(input.observedItems)), completedAt, coverageDetails, profileId, input.startedMarkerId],
      expectedChanges: 1,
    });
    else statements.push({
      sql: `
      INSERT INTO account_inventory_coverage(profile_id,coverage,inventory_run_id,observed_items,completed_at,details_json)
      VALUES (?,?,?,?,?,?)
      ON CONFLICT(profile_id) DO UPDATE SET coverage=excluded.coverage,inventory_run_id=excluded.inventory_run_id,
        observed_items=excluded.observed_items,completed_at=excluded.completed_at,details_json=excluded.details_json
      WHERE COALESCE(julianday(json_extract(excluded.details_json,'$.startedAt')),0) >=
        COALESCE(julianday(json_extract(account_inventory_coverage.details_json,'$.startedAt')),julianday(account_inventory_coverage.completed_at),0);
      `,
      params: [profileId, input.coverage, runId, Math.max(0, Math.floor(input.observedItems)), completedAt, coverageDetails],
    });
    await this.runSqlTransaction(statements);
  }

  async saveDeviceMediaInventory(deviceId: string, manifest: PhotoLibraryInventoryManifest): Promise<void> {
    await this.initialize();
    const now = new Date().toISOString();
    const details = JSON.stringify({
      authorization: manifest.authorization,
      scannedAt: manifest.scannedAt,
      expectedCount: manifest.expectedCount,
      cacheReusedCount: manifest.cacheReusedCount ?? null,
      libraryStable: manifest.libraryStable,
      enumerationEvidence: manifest.enumerationEvidence ?? null,
      fingerprintsComplete: manifest.fingerprintsComplete,
      performance: manifest.performance ?? null,
    });
    const scanStartedAt = manifest.scanStartedAt ?? manifest.scannedAt;
    const statements: Array<{ sql: string; params?: unknown[]; expectedChanges?: number }> = [{
      sql: `
      INSERT INTO inventory_runs (inventory_run_id, source, device_id, coverage, observed_items, started_at, completed_at, details_json)
      SELECT ?, 'photos-library', ?, ?, ?, ?, ?, ?
      WHERE NOT EXISTS (
        SELECT 1 FROM inventory_runs
        WHERE source='photos-library' AND device_id=?
          AND (julianday(started_at)>julianday(?) OR (?=1 AND julianday(started_at)=julianday(?)))
      );
    `, params: [manifest.inventoryRunId, deviceId, manifest.coverage, manifest.observedCount, scanStartedAt, now, details,
      deviceId, scanStartedAt, manifest.scanStartedAt ? 1 : 0, scanStartedAt],
      expectedChanges: 1 }];
    for (const asset of manifest.assets) {
      const revisionHash = createHash('sha256').update(JSON.stringify({
        fingerprintAlgorithm: manifest.fingerprintAlgorithm,
        localIdentifier: asset.localIdentifier,
        photosRevisionHash: asset.revisionHash,
        creationDate: asset.creationDate,
        modificationDate: asset.modificationDate,
        durationSeconds: asset.durationSeconds,
        pixelWidth: asset.pixelWidth,
        pixelHeight: asset.pixelHeight,
        mediaSubtypes: asset.mediaSubtypes,
        fingerprintEvidence: asset.fingerprintEvidence ?? null,
        frameFingerprints: asset.frameFingerprints,
      })).digest('hex');
      statements.push({ sql: `
        INSERT INTO device_media (device_id, local_identifier, revision_hash, creation_date, modification_date, duration_seconds, pixel_width, pixel_height, media_subtypes, fingerprint_status, fingerprint_error, fingerprint_evidence_json, frame_fingerprints_json, inventory_run_id, observed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(device_id, local_identifier) DO UPDATE SET revision_hash=excluded.revision_hash, creation_date=excluded.creation_date, modification_date=excluded.modification_date,
          duration_seconds=excluded.duration_seconds, pixel_width=excluded.pixel_width, pixel_height=excluded.pixel_height,
          media_subtypes=excluded.media_subtypes, fingerprint_status=excluded.fingerprint_status, fingerprint_error=excluded.fingerprint_error,
          fingerprint_evidence_json=excluded.fingerprint_evidence_json,
          frame_fingerprints_json=excluded.frame_fingerprints_json, inventory_run_id=excluded.inventory_run_id, observed_at=excluded.observed_at;
      `, params: [deviceId, asset.localIdentifier, revisionHash, asset.creationDate, asset.modificationDate,
        asset.durationSeconds, asset.pixelWidth, asset.pixelHeight, asset.mediaSubtypes, asset.fingerprintStatus,
        asset.fingerprintError ?? null, asset.fingerprintEvidence ? JSON.stringify(asset.fingerprintEvidence) : null,
        JSON.stringify(asset.frameFingerprints), manifest.inventoryRunId, now] });
    }
    await this.runSqlTransaction(statements);
  }

  /** Persist the exact device/account-scoped picker pass that bounded a publish candidate. */
  async saveInstagramPickerInventory(input: {
    deviceId: string;
    profileId: string;
    accountVerified: boolean;
    inventory: InstagramPickerCoverage;
  }): Promise<{ inventoryRunId: string; generationSha256: string }> {
    await this.initialize();
    const deviceId = input.deviceId.trim();
    const profileId = input.profileId.replace(/^@+/u, '').trim().toLowerCase();
    if (!deviceId || !profileId) throw new Error('Instagram picker inventory requires device and verified profile identity');
    const startedAt = new Date().toISOString();
    const inventoryRunId = randomUUID();
    const tileEvidence = input.inventory.tiles.map(tile => ({
      ordinal: tile.ordinal, kind: tile.kind, name: tile.name, label: tile.label,
      durationSeconds: tile.durationSeconds, creationDay: tile.creationDay,
      fullyVisible: tile.fullyVisible, selectable: tile.selectable ?? null,
      x: tile.x, y: tile.y, width: tile.width, height: tile.height,
      identityOutcome: tile.identityOutcome ?? (tile.kind === 'video'
        ? { verdict: 'unknown', reason: 'video-preview-not-collected' }
        : { verdict: 'not-applicable', reason: 'photo-tile' }),
    }));
    const snapshot = {
      profileId,
      accountVerified: input.accountVerified,
      coverage: input.inventory.coverage === 'complete' && input.accountVerified ? 'complete' : 'partial',
      scope: input.inventory.scope ?? null,
      boundaryVerified: input.inventory.boundaryVerified ?? false,
      boundaryVideoOrdinal: input.inventory.boundaryVideoOrdinal ?? null,
      reason: input.inventory.reason,
      tiles: tileEvidence,
    };
    const generationSha256 = createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
    const completedAt = new Date().toISOString();
    await this.runSqlTransaction([{
      sql: `INSERT INTO inventory_runs(inventory_run_id,source,device_id,coverage,observed_items,started_at,completed_at,details_json)
        VALUES (?,'instagram-picker',?,?,?,?,?,?);`,
      params: [inventoryRunId, deviceId, snapshot.coverage, tileEvidence.length, startedAt, completedAt,
        JSON.stringify({ ...snapshot, generationSha256, performance: input.inventory.performance ?? null })],
      expectedChanges: 1,
    }]);
    return { inventoryRunId, generationSha256 };
  }

  async getDeviceMediaInventory(deviceId: string): Promise<StoredDeviceMediaRecord[]> {
    await this.initialize();
    const rows = await this.querySqlChecked<any>(`
      SELECT d.* FROM device_media d
      WHERE d.device_id = ? AND d.inventory_run_id = (
        SELECT r.inventory_run_id FROM inventory_runs r
        WHERE r.source='photos-library' AND r.device_id=?
        ORDER BY julianday(r.started_at) DESC, r.rowid DESC LIMIT 1
      )
      ORDER BY d.local_identifier;`, [deviceId, deviceId]);
    return rows.map(row => ({
      deviceId: row.device_id,
      localIdentifier: row.local_identifier,
      revisionHash: row.revision_hash,
      modificationDate: row.modification_date ?? null,
      durationSeconds: row.duration_seconds,
      pixelWidth: row.pixel_width,
      pixelHeight: row.pixel_height,
      fingerprintStatus: row.fingerprint_status,
      fingerprintEvidence: row.fingerprint_evidence_json ? JSON.parse(row.fingerprint_evidence_json) : undefined,
      frameFingerprints: parseFrameFingerprints(row.frame_fingerprints_json),
      inventoryRunId: row.inventory_run_id,
      observedAt: row.observed_at,
    }));
  }

  /**
   * Picks the next eligible video for publication on a specific profile.
   * STRICT POLICY:
   * 1. Status must be 'queued'.
   * 2. Target profile must match or be generic ('any' / null).
   * 3. Requires a complete account inventory and temporal content evidence.
   */
  async getNextEligibleVideo(profileId: string): Promise<VideoVaultRecord | null> {
    await this.initialize();
    const queuedVideos = await this.getVideos({ status: 'queued', profileId });

    for (const vid of queuedVideos) {
      const result = await this.checkTemporalDuplicateForProfile(profileId, {
        sha256: vid.fileHashSha256,
        durationSeconds: vid.durationSeconds,
        frames: vid.frameFingerprints,
        coverage: vid.frameFingerprints.length >= 3 ? 'complete' : 'unavailable',
      });
      if (result.verdict === 'clear') return vid;
    }

    return null;
  }

  /**
   * Temporarily marks a video as reserved for publication by a specific device/account.
   */
  async reserveVideo(videoId: string, profileId: string, ownerToken: string = randomUUID()): Promise<string | null> {
    await this.initialize();
    await this.recoverExpiredPublicationAttempts();
    const clean = profileId.replace(/^@+/u, '').trim().toLowerCase();
    const now = new Date();
    const leaseExpiresAt = new Date(now.getTime() + this.publicationLeaseMs).toISOString();
    const changed = await this.runSqlWithChanges(`
      UPDATE videos SET status='reserved', published_to_profile_id=?, reservation_owner_token=?, reservation_expires_at=?
      WHERE video_id=? AND status='queued';`, [clean, ownerToken, leaseExpiresAt, videoId]);
    return changed === 1 ? ownerToken : null;
  }

  async beginPublicationAttempt(input: {
    runId: string;
    deviceId: string;
    profileId: string;
    videoId: string;
    reservationOwnerToken: string;
    details?: Record<string, unknown>;
  }): Promise<string> {
    await this.initialize();
    const attemptId = randomUUID();
    const now = new Date().toISOString();
    const leaseExpiresAt = new Date(Date.parse(now) + this.publicationLeaseMs).toISOString();
    const profileId = input.profileId.replace(/^@+/u, '').trim().toLowerCase();
    if (!profileId || !input.deviceId.trim() || !input.runId.trim() || !input.reservationOwnerToken.trim()) {
      throw new Error('Publication attempt requires profile, device, run and reservation owner');
    }
    const inserted = await this.runSqlWithChanges(`
      INSERT INTO publication_attempts (attempt_id, run_id, device_id, profile_id, video_id, content_family_id, reservation_owner_token, state, created_at, updated_at, lease_expires_at, details_json)
      SELECT ?, ?, ?, ?, ?, (SELECT content_family_id FROM media_assets WHERE source_video_id=? LIMIT 1), ?, 'reserved', ?, ?, ?, ?
      WHERE EXISTS (SELECT 1 FROM videos WHERE video_id=? AND status='reserved'
        AND reservation_owner_token=? AND published_to_profile_id=? AND reservation_expires_at>?);
    `, [attemptId, input.runId, input.deviceId, profileId, input.videoId, input.videoId, input.reservationOwnerToken,
      now, now, leaseExpiresAt, JSON.stringify(input.details ?? {}), input.videoId, input.reservationOwnerToken, profileId, now]);
    if (inserted !== 1) throw new Error('Video reservation is no longer owned by this publication attempt');
    return attemptId;
  }

  /** Atomically reserves a queued source and creates its active publication attempt. */
  async claimPublicationAttempt(input: {
    runId: string;
    deviceId: string;
    profileId: string;
    videoId: string;
    details?: Record<string, unknown>;
  }): Promise<{ attemptId: string; ownerToken: string } | null> {
    await this.initialize();
    await this.recoverExpiredPublicationAttempts();
    const profileId = input.profileId.replace(/^@+/u, '').trim().toLowerCase();
    if (!profileId || !input.deviceId.trim() || !input.runId.trim() || !input.videoId.trim()) {
      throw new Error('Publication claim requires profile, device, run and source video');
    }
    const now = new Date().toISOString();
    const ownerToken = randomUUID();
    const attemptId = randomUUID();
    const leaseExpiresAt = new Date(Date.parse(now) + this.publicationLeaseMs).toISOString();
    try {
      await this.runSqlTransaction([
        {
          sql: `UPDATE videos SET status='reserved',published_to_profile_id=?,reservation_owner_token=?,reservation_expires_at=?
            WHERE video_id=? AND status='queued';`,
          params: [profileId, ownerToken, leaseExpiresAt, input.videoId],
          expectedChanges: 1,
        },
        {
          sql: `INSERT INTO publication_attempts (attempt_id,run_id,device_id,profile_id,video_id,content_family_id,
              reservation_owner_token,state,created_at,updated_at,lease_expires_at,details_json)
            SELECT ?,?,?,?,?,(SELECT content_family_id FROM media_assets WHERE source_video_id=? LIMIT 1),?,
              'reserved',?,?,?,?
            WHERE EXISTS (SELECT 1 FROM videos WHERE video_id=? AND status='reserved'
              AND reservation_owner_token=? AND published_to_profile_id=? AND reservation_expires_at>?);`,
          params: [attemptId, input.runId, input.deviceId, profileId, input.videoId, input.videoId, ownerToken,
            now, now, leaseExpiresAt, JSON.stringify(input.details ?? {}), input.videoId, ownerToken, profileId, now],
          expectedChanges: 1,
        },
      ]);
      return { attemptId, ownerToken };
    } catch (error) {
      const message = String(error);
      if (/changed 0 rows, expected 1|UNIQUE constraint failed: publication_attempts\.(?:profile_id|device_id)/iu.test(message)) {
        return null;
      }
      throw error;
    }
  }

  async transitionPublicationAttempt(
    attemptId: string,
    ownerToken: string,
    expectedStates: PublicationAttemptState[],
    nextState: PublicationAttemptState,
    details?: Record<string, unknown>,
    options?: { requiredInventoryRunId: string } | { localBaseline: LocalPublicationBaseline } | { localAccountBaseline: LocalPublicationBaseline },
  ): Promise<void> {
    await this.initialize();
    if (nextState === 'published_verified') {
      throw new Error('Publication can only become published_verified through evidence-backed atomic finalization');
    }
    if (!isAllowedPublicationTransition(expectedStates, nextState)) throw new Error(`Invalid publication attempt transition to ${nextState}`);
    const now = new Date().toISOString();
    if (nextState === 'submitting') {
      const workerIdentity = await processIdentity(process.pid);
      if (!workerIdentity) throw new Error('Could not identify the process that owns this Share attempt.');
      const localAccount = options && 'localAccountBaseline' in options ? options.localAccountBaseline : undefined;
      const local = localAccount ?? (options && 'localBaseline' in options ? options.localBaseline : undefined);
      const requiredInventoryRunId = options && 'requiredInventoryRunId' in options ? options.requiredInventoryRunId.trim() : undefined;
      if (!requiredInventoryRunId && !local) throw new Error('Submitting requires the Instagram inventory generation checked for this attempt.');
      if (local && (!(localAccount ? process.env.LOCAL_IPHONE_EDITION === '1' : isLocalPublicationFixture(local.profileId, 'local-publication-test.mp4'))
        || !local.deviceId || !Number.isSafeInteger(local.exactPostCount) || local.exactPostCount < 0
        || !(Date.parse(local.capturedAt) <= Date.parse(now) && Date.parse(local.capturedAt) >= Date.parse(now) - 30 * 60_000))) {
        throw new Error('Invalid baseline for the isolated local publication test.');
      }
      // Capture the verified account's entire known post-ID set in the same
      // transaction that records the intent to press Share. Without stable IDs
      // the presence of a matching post later cannot prove it is new.
      await this.runSqlTransaction([
        local ? {
          sql: `INSERT INTO publication_baselines(attempt_id,profile_id,inventory_run_id,captured_at,post_count)
            SELECT a.attempt_id,a.profile_id,'local-post-count',?,? FROM publication_attempts a
            JOIN videos v ON v.video_id=a.video_id
            WHERE a.attempt_id=? AND a.reservation_owner_token=? AND a.state='ready' AND a.profile_id=? AND a.device_id=?
              AND (?=1 OR v.file_name='local-publication-test.mp4') AND v.status='reserved'
              AND v.reservation_owner_token=a.reservation_owner_token AND v.published_to_profile_id=a.profile_id;`,
          params: [now, local.exactPostCount, attemptId, ownerToken, local.profileId, local.deviceId, localAccount ? 1 : 0], expectedChanges: 1,
        } : {
          sql: `INSERT INTO publication_baselines(attempt_id,profile_id,inventory_run_id,captured_at,post_count)
            SELECT a.attempt_id,a.profile_id,c.inventory_run_id,?,c.observed_items
            FROM publication_attempts a JOIN account_inventory_coverage c ON c.profile_id=a.profile_id
            JOIN inventory_runs r ON r.inventory_run_id=c.inventory_run_id
            WHERE a.attempt_id=? AND a.reservation_owner_token=? AND a.state='ready' AND c.inventory_run_id=?
              AND EXISTS (SELECT 1 FROM videos v WHERE v.video_id=a.video_id AND v.status='reserved'
                AND v.reservation_owner_token=a.reservation_owner_token AND v.published_to_profile_id=a.profile_id)
              AND c.coverage='complete' AND r.coverage='complete' AND r.source='instagram-profile-content'
              AND r.device_id=a.device_id
              AND json_extract(c.details_json,'$.profileId')=a.profile_id AND json_extract(r.details_json,'$.profileId')=a.profile_id
              AND json_extract(c.details_json,'$.accountVerified')=1 AND json_extract(r.details_json,'$.accountVerified')=1
              AND json_extract(c.details_json,'$.terminalObserved')=1 AND json_extract(r.details_json,'$.terminalObserved')=1
              AND json_extract(c.details_json,'$.scope')='profile-reels-and-video-posts'
              AND json_extract(r.details_json,'$.scope')='profile-reels-and-video-posts'
              AND json_type(c.details_json,'$.expectedItems')='integer' AND json_extract(c.details_json,'$.expectedItems')=c.observed_items
              AND json_type(r.details_json,'$.expectedItems')='integer' AND json_extract(r.details_json,'$.expectedItems')=c.observed_items
              AND json_extract(c.details_json,'$.contentEvidenceItems')=c.observed_items
              AND json_extract(r.details_json,'$.contentEvidenceItems')=c.observed_items
              AND r.observed_items=c.observed_items
              AND (SELECT COUNT(*) FROM instagram_content_observations o WHERE o.inventory_run_id=c.inventory_run_id AND o.profile_id=a.profile_id)=c.observed_items
              AND (SELECT COUNT(DISTINCT o.platform_post_id) FROM instagram_content_observations o WHERE o.inventory_run_id=c.inventory_run_id AND o.profile_id=a.profile_id AND length(trim(o.platform_post_id))>0 AND o.fingerprint_status='collected')=c.observed_items;`,
          params: [now, attemptId, ownerToken, requiredInventoryRunId], expectedChanges: 1,
        },
        ...(!local ? [{
          sql: `INSERT INTO publication_baseline_posts(attempt_id,platform_post_id)
            SELECT b.attempt_id,o.platform_post_id FROM publication_baselines b
            JOIN instagram_content_observations o ON o.inventory_run_id=b.inventory_run_id AND o.profile_id=b.profile_id
            WHERE b.attempt_id=?;`,
          params: [attemptId],
        }] : []),
        {
          sql: `UPDATE publication_attempts SET state='submitting',updated_at=?,lease_expires_at=NULL,
              submitting_worker_pid=?,submitting_worker_identity=?,
              details_json=json_patch(COALESCE(details_json,'{}'),?)
            WHERE attempt_id=? AND reservation_owner_token=? AND state='ready' AND lease_expires_at>?;`,
          params: [now, process.pid, workerIdentity, JSON.stringify(details ?? {}), attemptId, ownerToken, now], expectedChanges: 1,
        },
      ]);
      return;
    }
    const nextLeaseExpiresAt = ['reserved', 'selected_verified', 'ready'].includes(nextState)
      ? new Date(Date.parse(now) + this.publicationLeaseMs).toISOString() : null;
    const releaseWorkerIdentity = nextState === 'submitted_unknown'
      ? ',submitting_worker_pid=NULL,submitting_worker_identity=NULL' : '';
    await this.runSqlTransaction([
      {
        sql: `UPDATE publication_attempts SET state=?,updated_at=?,lease_expires_at=?${releaseWorkerIdentity},
            details_json=json_patch(COALESCE(details_json,'{}'),?)
          WHERE attempt_id=? AND reservation_owner_token=? AND state IN (${expectedStates.map(() => '?').join(',')})
            AND (state NOT IN ('reserved','selected_verified','ready') OR lease_expires_at>?);`,
        params: [nextState, now, nextLeaseExpiresAt, JSON.stringify(details ?? {}), attemptId, ownerToken, ...expectedStates, now],
        expectedChanges: 1,
      },
      {
        sql: `UPDATE videos SET reservation_expires_at=? WHERE video_id=(SELECT video_id FROM publication_attempts WHERE attempt_id=?)
          AND status='reserved' AND reservation_owner_token=?;`,
        params: [nextLeaseExpiresAt, attemptId, ownerToken], expectedChanges: 1,
      },
    ]);
  }

  /** Renews a pre-submit lease only while the caller still owns an unexpired attempt. */
  async heartbeatPublicationAttempt(attemptId: string, ownerToken: string): Promise<void> {
    await this.initialize();
    const now = new Date().toISOString();
    const leaseExpiresAt = new Date(Date.parse(now) + this.publicationLeaseMs).toISOString();
    await this.runSqlTransaction([
      {
        sql: `UPDATE publication_attempts SET updated_at=?,lease_expires_at=?
          WHERE attempt_id=? AND reservation_owner_token=? AND state IN ('reserved','selected_verified','ready')
            AND lease_expires_at>?;`,
        params: [now, leaseExpiresAt, attemptId, ownerToken, now], expectedChanges: 1,
      },
      {
        sql: `UPDATE videos SET reservation_expires_at=? WHERE video_id=(SELECT video_id FROM publication_attempts WHERE attempt_id=?)
          AND status='reserved' AND reservation_owner_token=?;`,
        params: [leaseExpiresAt, attemptId, ownerToken], expectedChanges: 1,
      },
    ]);
  }

  /**
   * Recovers only expired pre-submit work. Once Share may have been sent,
   * submitting/submitted_unknown remain locked for explicit reconciliation.
   */
  async recoverExpiredPublicationAttempts(now = new Date()): Promise<void> {
    await this.initialize();
    const nowIso = now.toISOString();
    await this.runSqlTransaction([
      {
        sql: `UPDATE videos SET status='queued',published_to_profile_id=NULL,reservation_owner_token=NULL,reservation_expires_at=NULL
          WHERE status='reserved' AND (
            (reservation_expires_at IS NOT NULL AND reservation_expires_at<=?)
            OR EXISTS (SELECT 1 FROM publication_attempts a WHERE a.video_id=videos.video_id
              AND a.reservation_owner_token=videos.reservation_owner_token
              AND a.state IN ('reserved','selected_verified','ready') AND a.lease_expires_at IS NOT NULL AND a.lease_expires_at<=?)
          )
            AND NOT EXISTS (SELECT 1 FROM publication_attempts a WHERE a.video_id=videos.video_id
              AND a.reservation_owner_token=videos.reservation_owner_token
              AND a.state IN ('submitting','submitted_unknown'));`,
        params: [nowIso, nowIso],
      },
      {
        sql: `UPDATE publication_attempts SET state='failed_before_submit',updated_at=?,lease_expires_at=NULL
          WHERE state IN ('reserved','selected_verified','ready') AND lease_expires_at IS NOT NULL AND lease_expires_at<=?;`,
        params: [nowIso, nowIso],
      },
    ]);
  }

  /** Atomically commits an already verified publication and its durable history row. */
  async finalizeVerifiedPublication(input: {
    attemptId: string;
    ownerToken: string;
    observationId: string;
  }): Promise<void> {
    const observationId = input.observationId;
    if (typeof observationId !== 'string' || !observationId.trim()) {
      throw new Error('Publication finalization requires a saved post-content observation and pre-Share baseline');
    }
    const result = await this.reconcileUnknownAttemptFromObservationInternal({
      attemptId: input.attemptId, ownerToken: input.ownerToken, observationId,
    }, true);
    if (!result.confirmed) throw new Error(`Publication finalization was not verified: ${result.reason}`);
  }

  /**
   * Reconciles an uncertain post-Share attempt only when a content observation
   * captured on the same verified account matches the exact reserved source.
   * A partial crawl can prove a duplicate, but never prove that no post exists.
   */
  async reconcileUnknownAttemptFromObservation(input: {
    attemptId: string;
    ownerToken: string;
    observationId: string;
  }): Promise<{ confirmed: boolean; reason: string }> {
    return this.reconcileUnknownAttemptFromObservationInternal(input, false);
  }

  private async reconcileUnknownAttemptFromObservationInternal(input: {
    attemptId: string;
    ownerToken: string;
    observationId: string;
  }, allowCurrentWorker: boolean): Promise<{ confirmed: boolean; reason: string }> {
    await this.initialize();
    const attemptRows = await this.querySqlChecked<any>(`
      SELECT a.profile_id, a.device_id, a.video_id, a.state, a.reservation_owner_token,
             a.submitting_worker_pid,a.submitting_worker_identity,
             a.details_json, v.file_hash_sha256, v.file_size_bytes, v.file_name, v.file_path,
             v.duration_seconds, v.frame_fingerprints_json
      FROM publication_attempts a JOIN videos v ON v.video_id=a.video_id
      WHERE a.attempt_id=? LIMIT 1;
    `, [input.attemptId]);
    const attempt = attemptRows[0];
    if (!attempt || attempt.reservation_owner_token !== input.ownerToken) {
      return { confirmed: false, reason: 'Attempt or reservation owner was not found.' };
    }
    if (attempt.state !== 'submitted_unknown' && attempt.state !== 'submitting') {
      return { confirmed: false, reason: `Attempt state ${attempt.state} is not submitting or submitted_unknown.` };
    }
    if (attempt.state === 'submitting') {
      const workerPid = Number.isSafeInteger(attempt.submitting_worker_pid)
        ? Number(attempt.submitting_worker_pid) : null;
      const workerIdentity = typeof attempt.submitting_worker_identity === 'string'
        ? attempt.submitting_worker_identity : null;
      const workerAlive = await isRecordedProcessAlive(workerPid, workerIdentity);
      if (workerAlive === null) {
        return { confirmed: false, reason: 'The submitting worker identity is missing; the attempt remains locked for safe recovery.' };
      }
      if (workerAlive) {
        const currentIdentity = allowCurrentWorker && workerPid === process.pid
          ? await processIdentity(process.pid) : null;
        if (!allowCurrentWorker || workerPid !== process.pid || currentIdentity !== workerIdentity) {
          return { confirmed: false, reason: 'The submitting worker is still alive; reconciliation is deferred until it relinquishes the device.' };
        }
      }
    }
    const profileId = String(attempt.profile_id).replace(/^@+/u, '').trim().toLowerCase();
    const observationRows = await this.querySqlChecked<any>(`
      SELECT o.platform_post_id, o.fingerprint_status, o.frame_fingerprints_json, o.observed_at,
             r.details_json, r.started_at, b.captured_at, b.inventory_run_id AS baseline_kind, b.post_count AS baseline_post_count, o.surface,
             EXISTS (SELECT 1 FROM publication_baseline_posts bp WHERE bp.attempt_id=b.attempt_id AND bp.platform_post_id=o.platform_post_id) AS existed_before
      FROM instagram_content_observations o
      JOIN inventory_runs r ON r.inventory_run_id=o.inventory_run_id
      LEFT JOIN publication_baselines b ON b.attempt_id=? AND b.profile_id=o.profile_id
      WHERE o.observation_id=? AND o.profile_id=?
        AND r.device_id=? LIMIT 1;
    `, [input.attemptId, input.observationId, profileId, String(attempt.device_id)]);
    const observation = observationRows[0];
    if (!observation || observation.fingerprint_status !== 'collected') {
      return { confirmed: false, reason: 'No collected content evidence exists for that observation on the attempt account.' };
    }
    let runDetails: Record<string, unknown> = {};
    try { runDetails = JSON.parse(String(observation.details_json ?? '{}')); } catch {}
    if (runDetails.accountVerified !== true) {
      return { confirmed: false, reason: 'The account identity for the observed post was not verified.' };
    }
    if (observation.baseline_kind === 'local-post-count'
      && (observation.surface !== 'post-share' || runDetails.localPublicationAttemptId !== input.attemptId
        || runDetails.exactPostCount !== Number(observation.baseline_post_count) + 1)) {
      return { confirmed: false, reason: 'The local post observation did not confirm the expected increase for this Share attempt.' };
    }
    if (typeof observation.platform_post_id !== 'string' || !observation.platform_post_id.trim()
      || !observation.captured_at || observation.existed_before
      || !Number.isFinite(Date.parse(observation.captured_at)) || !Number.isFinite(Date.parse(observation.started_at)) || !Number.isFinite(Date.parse(observation.observed_at))
      || Date.parse(observation.started_at) <= Date.parse(observation.captured_at)
      || Date.parse(observation.observed_at) < Date.parse(observation.started_at)) {
      return { confirmed: false, reason: 'The post is not proven new relative to the pre-Share account baseline.' };
    }
    let selectedFrames: TimedFrameFingerprint[] = [];
    let observedFrames: TimedFrameFingerprint[] = [];
    try { observedFrames = JSON.parse(String(observation.frame_fingerprints_json ?? '[]')); } catch {}
    let attemptDetails: Record<string, unknown> = {};
    let selectedMedia: unknown;
    try {
      const details = JSON.parse(String(attempt.details_json ?? '{}')) as unknown;
      if (!details || typeof details !== 'object' || Array.isArray(details)) {
        return { confirmed: false, reason: 'Saved publication attempt details are malformed.' };
      }
      attemptDetails = details as Record<string, unknown>;
      selectedMedia = attemptDetails.selectedMedia;
    } catch {
      return { confirmed: false, reason: 'Saved selected-media evidence is malformed.' };
    }
    if (!selectedMedia || typeof selectedMedia !== 'object' || Array.isArray(selectedMedia)) {
      return { confirmed: false, reason: 'Saved selected-media evidence is missing or incomplete.' };
    }
    const selected = selectedMedia as Record<string, unknown>;
    if (typeof selected.sha256 !== 'string' || !/^[a-f0-9]{64}$/iu.test(selected.sha256)
      || typeof selected.durationSeconds !== 'number' || !Number.isFinite(selected.durationSeconds) || selected.durationSeconds <= 0
      || !Array.isArray(selected.frameFingerprints)
      || (selected.variantId != null && (typeof selected.variantId !== 'string' || !selected.variantId.trim()))) {
      return { confirmed: false, reason: 'Saved selected-media evidence is incomplete.' };
    }
    const variantId = typeof selected.variantId === 'string' ? selected.variantId : null;
    const linked = variantId
      ? await this.isRegisteredPublicationVariant(String(attempt.video_id), variantId, selected.sha256)
      : selected.sha256.toLowerCase() === String(attempt.file_hash_sha256).toLowerCase();
    if (!linked) return { confirmed: false, reason: 'Selected media is not bound to the reserved source family.' };
    selectedFrames = parseFrameFingerprints(JSON.stringify(selected.frameFingerprints));
    if (selectedFrames.length !== selected.frameFingerprints.length
      || compareMediaIdentity({ frames: selectedFrames, durationSeconds: selected.durationSeconds, coverage: 'complete' },
        { frames: selectedFrames, durationSeconds: selected.durationSeconds, coverage: 'complete' }).verdict !== 'match') {
      return { confirmed: false, reason: 'Saved selected-media frames are insufficient for content confirmation.' };
    }
    const comparison = compareMediaIdentity(
      { durationSeconds: selected.durationSeconds, frames: selectedFrames, coverage: 'complete' },
      { frames: observedFrames, coverage: 'complete' },
    );
    if (comparison.verdict !== 'match') {
      return { confirmed: false, reason: `Observed post does not prove the selected source: ${comparison.reason}` };
    }

    const postIdentifier = String(observation.platform_post_id || input.observationId);
    const now = new Date().toISOString();
    const submittedAt = typeof attemptDetails.submittingAt === 'string' && Number.isFinite(Date.parse(attemptDetails.submittingAt))
      ? attemptDetails.submittingAt
      : (typeof attemptDetails.readyAt === 'string' && Number.isFinite(Date.parse(attemptDetails.readyAt))
        ? attemptDetails.readyAt
        : (typeof attempt.created_at === 'string' && Number.isFinite(Date.parse(attempt.created_at))
          ? attempt.created_at
          : now));
    const evidenceDetails = JSON.stringify({
      ...attemptDetails,
      reconciledAt: now,
      reconciliationObservationId: input.observationId,
      profileId,
      comparison,
    });
    const exactFrames = String(observation.frame_fingerprints_json);
    const mediaPath = typeof selected.mediaPath === 'string' && selected.mediaPath.trim()
      ? selected.mediaPath
      : String(attempt.file_path);
    const mediaName = path.basename(mediaPath) || String(attempt.file_name);
    const publicationEventId = `publication:${input.attemptId}`;
    const publicationEvent: Omit<PublicationProjectionEvent, 'eventId' | 'attemptId' | 'applied'> = {
      profileId,
      mediaPath,
      mediaName,
      sha256: typeof selected.sha256 === 'string' ? selected.sha256.toLowerCase() : String(attempt.file_hash_sha256).toLowerCase(),
      fileSizeBytes: Number.isFinite(Number(selected.fileSizeBytes)) ? Number(selected.fileSizeBytes) : Number(attempt.file_size_bytes),
      publishedAt: submittedAt,
    };
    try {
      await this.runSqlTransaction([
      {
        sql: `UPDATE publication_attempts SET state=?,updated_at=?,details_json=?,
            submitting_worker_pid=NULL,submitting_worker_identity=NULL
          WHERE attempt_id=? AND reservation_owner_token=? AND state IN ('submitting','submitted_unknown')
            AND profile_id=?
            AND EXISTS (SELECT 1 FROM instagram_content_observations o JOIN inventory_runs r ON r.inventory_run_id=o.inventory_run_id
              JOIN publication_baselines b ON b.attempt_id=? AND b.profile_id=o.profile_id
              WHERE o.observation_id=? AND o.profile_id=? AND r.device_id=?
                AND o.fingerprint_status='collected' AND o.frame_fingerprints_json=?
                AND o.platform_post_id=?
                AND julianday(r.started_at)>julianday(b.captured_at) AND julianday(o.observed_at)>=julianday(r.started_at)
                AND NOT EXISTS (SELECT 1 FROM publication_baseline_posts bp WHERE bp.attempt_id=b.attempt_id AND bp.platform_post_id=o.platform_post_id)
                AND json_extract(r.details_json,'$.accountVerified')=1
                AND (b.inventory_run_id<>'local-post-count' OR (o.surface='post-share'
                  AND json_extract(r.details_json,'$.localPublicationAttemptId')=b.attempt_id
                  AND json_extract(r.details_json,'$.exactPostCount')=b.post_count+1)));`,
        params: ['published_verified', now, evidenceDetails, input.attemptId, input.ownerToken, profileId,
          input.attemptId, input.observationId, profileId, String(attempt.device_id), exactFrames, postIdentifier],
        expectedChanges: 1,
      },
      {
        sql: `UPDATE videos SET status='published',published_at=?,published_to_profile_id=?,reservation_owner_token=NULL
          WHERE video_id=(SELECT video_id FROM publication_attempts WHERE attempt_id=?)
            AND status='reserved' AND reservation_owner_token=?;`,
        params: [submittedAt, profileId, input.attemptId, input.ownerToken],
        expectedChanges: 1,
      },
      {
        sql: `INSERT INTO account_published_videos(profile_id,video_identifier,grid_index,visual_hash,views_count,first_detected_at,last_verified_at,frame_fingerprints_json)
          SELECT ?,?,0,COALESCE(v.square_visual_hash,v.visual_hash,''),0,?,?,?
          FROM videos v WHERE v.video_id=(SELECT video_id FROM publication_attempts WHERE attempt_id=?)
          ON CONFLICT(profile_id,video_identifier) DO UPDATE SET last_verified_at=excluded.last_verified_at,
            frame_fingerprints_json=excluded.frame_fingerprints_json;`,
        params: [profileId, postIdentifier, now, now, exactFrames, input.attemptId],
        expectedChanges: 1,
      },
      {
        sql: `INSERT OR IGNORE INTO publication_projection_outbox(
          event_id,attempt_id,payload_json,created_at
        ) VALUES(?,?,?,?);`,
        params: [publicationEventId, input.attemptId, JSON.stringify(publicationEvent), now],
      },
      ]);
    } catch (error) {
      const current = await this.querySqlChecked<{ status: string; reservation_owner_token: string | null }>(`
        SELECT status, reservation_owner_token FROM videos WHERE video_id=(
          SELECT video_id FROM publication_attempts WHERE attempt_id=?
        ) LIMIT 1;
      `, [input.attemptId]);
      if (current[0]?.status !== 'reserved' || current[0]?.reservation_owner_token !== input.ownerToken) {
        throw new Error('Publication finalization lost ownership of the reserved video.', { cause: error });
      }
      throw error;
    }
    return { confirmed: true, reason: `Selected source matched verified-account post ${postIdentifier}.` };
  }

  async getUnresolvedPublicationAttempt(profileId: string): Promise<PublicationAttempt | null> {
    await this.initialize();
    await this.recoverExpiredPublicationAttempts();
    const normalizedProfileId = profileId.replace(/^@+/u, '').trim().toLowerCase();
    const rows = await this.querySqlChecked<any>(`SELECT * FROM publication_attempts WHERE profile_id=? AND state IN ('reserved','selected_verified','ready','submitting','submitted_unknown') ORDER BY created_at LIMIT 1;`, [normalizedProfileId]);
    if (!rows[0]) return null;
    let details: Record<string, unknown> = {};
    try { details = JSON.parse(rows[0].details_json); } catch {}
    return { ...rows[0], attemptId: rows[0].attempt_id, runId: rows[0].run_id, deviceId: rows[0].device_id,
      profileId: rows[0].profile_id, videoId: rows[0].video_id, contentFamilyId: rows[0].content_family_id ?? undefined,
      reservationOwnerToken: rows[0].reservation_owner_token, state: rows[0].state,
      createdAt: rows[0].created_at, updatedAt: rows[0].updated_at, details };
  }

  /** Read the durable pre-Share baseline bound to an attempt, if any. */
  async getLocalPublicationBaseline(attemptId: string): Promise<{
    attemptId: string;
    profileId: string;
    inventoryRunId: string;
    capturedAt: string;
    postCount: number;
  } | null> {
    await this.initialize();
    const rows = await this.querySqlChecked<any>(
      `SELECT attempt_id, profile_id, inventory_run_id, captured_at, post_count FROM publication_baselines WHERE attempt_id=? LIMIT 1;`,
      [attemptId],
    );
    if (!rows[0]) return null;
    return {
      attemptId: String(rows[0].attempt_id),
      profileId: String(rows[0].profile_id),
      inventoryRunId: String(rows[0].inventory_run_id),
      capturedAt: String(rows[0].captured_at),
      postCount: Number(rows[0].post_count),
    };
  }

  async getPendingPublicationProjectionEvents(): Promise<PublicationProjectionEvent[]> {
    await this.initialize();
    const rows = await this.querySqlChecked<any>(`
      SELECT event_id,attempt_id,payload_json,media_history_applied,cooldown_applied,session_action_applied
      FROM publication_projection_outbox
      WHERE media_history_applied=0 OR cooldown_applied=0 OR session_action_applied=0
      ORDER BY created_at,event_id;
    `, []);
    return rows.map(row => {
      const payload = JSON.parse(String(row.payload_json)) as Omit<PublicationProjectionEvent, 'eventId' | 'attemptId' | 'applied'>;
      return {
        ...payload,
        eventId: String(row.event_id),
        attemptId: String(row.attempt_id),
        applied: {
          'media-history': Number(row.media_history_applied) === 1,
          cooldown: Number(row.cooldown_applied) === 1,
          'session-action': Number(row.session_action_applied) === 1,
        },
      };
    });
  }

  async markPublicationProjectionApplied(eventId: string, projection: PublicationProjectionName): Promise<void> {
    await this.initialize();
    const column = projection === 'media-history' ? 'media_history_applied'
      : projection === 'cooldown' ? 'cooldown_applied' : 'session_action_applied';
    const result = await this.runSqlWithChanges(`
      UPDATE publication_projection_outbox SET ${column}=1 WHERE event_id=?;
    `, [eventId]);
    if (result !== 1) throw new Error(`Publication projection event ${eventId} was not found.`);
  }

  /**
   * Releases a reserved video back to 'queued' state (e.g. if a run was aborted).
   */
  async releaseReservation(videoId: string, ownerToken: string): Promise<void> {
    await this.initialize();
    await this.runSqlWithChanges(`
      UPDATE videos
      SET status = 'queued', published_to_profile_id = NULL, reservation_owner_token = NULL
      WHERE video_id = ? AND status = 'reserved'
        AND reservation_owner_token = ?
        AND NOT EXISTS (SELECT 1 FROM publication_attempts a WHERE a.video_id=videos.video_id
          AND a.reservation_owner_token=videos.reservation_owner_token AND a.state IN ('submitting','submitted_unknown'));
    `, [videoId, ownerToken]);
  }

  /**
   * Records a content-verified account video; thumbnail hashes are auxiliary only.
   */
  async recordAccountGridVideo(
    profileId: string,
    visualHash: string,
    gridIndex: number = 0,
    identifier?: string,
    viewsCount: number = 0,
    frameFingerprints: TimedFrameFingerprint[] = [],
  ): Promise<void> {
    await this.initialize();
    const clean = profileId.replace(/^@+/u, '').trim().toLowerCase();
    const now = new Date().toISOString();
    const vidId = identifier || `grid_${gridIndex}_${visualHash.slice(0, 8)}`;

    const sql = `
      INSERT INTO account_published_videos (
        profile_id, video_identifier, grid_index, visual_hash, views_count, first_detected_at, last_verified_at, frame_fingerprints_json
      ) VALUES (
        '${clean.replace(/'/g, "''")}', '${vidId.replace(/'/g, "''")}', ${gridIndex}, '${visualHash}', ${viewsCount}, '${now}', '${now}', '${JSON.stringify(frameFingerprints).replace(/'/g, "''")}'
      )
      ON CONFLICT(profile_id, video_identifier) DO UPDATE SET
        visual_hash = excluded.visual_hash,
        grid_index = ${gridIndex},
        views_count = MAX(views_count, ${viewsCount}),
        last_verified_at = '${now}',
        frame_fingerprints_json = CASE WHEN length(excluded.frame_fingerprints_json) > 2 THEN excluded.frame_fingerprints_json ELSE account_published_videos.frame_fingerprints_json END;
    `;

    await this.runSql(sql);
  }

  /** Stores profile-grid thumbnails as weak observations, never as post identity. */
  async saveAccountThumbnailObservations(input: {
    profileId: string;
    inventoryRunId: string;
    startedAt?: string;
    observations: Array<{ visualHash: string; gridIndex: number; viewsCount?: number }>;
  }): Promise<void> {
    await this.initialize();
    const profileId = input.profileId.replace(/^@+/u, '').trim().toLowerCase();
    const runId = input.inventoryRunId.replace(/'/g, "''");
    const now = new Date().toISOString();
    const startedAt = input.startedAt ?? now;
    if (!Number.isFinite(Date.parse(startedAt)) || Date.parse(startedAt) > Date.parse(now)) {
      throw new Error('Thumbnail inventory startedAt must be a valid time no later than persistence time');
    }
    const statements = input.observations.map(observation => {
      const observationId = randomUUID();
      const visualHash = observation.visualHash.replace(/'/g, "''");
      return `INSERT INTO account_thumbnail_observations(observation_id,profile_id,inventory_run_id,surface,grid_index,visual_hash,views_count,observed_at,provenance) VALUES ('${observationId}','${profileId.replace(/'/g, "''")}','${runId}','profile-grid',${Math.max(0, Math.floor(observation.gridIndex))},'${visualHash}',${Math.max(0, Math.floor(observation.viewsCount ?? 0))},'${now}','grid-thumbnail-only');`;
    });
    statements.push(`
      INSERT INTO account_inventory_coverage(profile_id,coverage,inventory_run_id,observed_items,completed_at,details_json)
      VALUES ('${profileId.replace(/'/g, "''")}','partial','${runId}',${input.observations.length},'${now}','{"startedAt":"${startedAt}","reason":"Profile grid thumbnails do not prove Reel content or full-history coverage"}')
      ON CONFLICT(profile_id) DO UPDATE SET coverage='partial',inventory_run_id=excluded.inventory_run_id,observed_items=excluded.observed_items,completed_at=excluded.completed_at,details_json=excluded.details_json
      WHERE COALESCE(julianday(json_extract(excluded.details_json,'$.startedAt')),0) >=
        COALESCE(julianday(json_extract(account_inventory_coverage.details_json,'$.startedAt')),julianday(account_inventory_coverage.completed_at),0);
    `);
    await this.runSql(statements.join('\n'));
  }

  /**
   * Synchronizes videos from a disk directory (e.g. queue folder) into the database vault.
   * Any video files not already in the DB are analyzed and registered.
   */
  async syncFromDirectory(dirPath: string): Promise<number> {
    await this.initialize();
    const resolvedDir = path.resolve(dirPath);
    const entries = await readdir(resolvedDir, { withFileTypes: true });
    const videoFiles = entries.filter(
      e => e.isFile() && /\.(mp4|mov|m4v)$/i.test(e.name),
    );
    const diskPaths = new Set(videoFiles.map(file => path.join(resolvedDir, file.name).toLowerCase()));

    // Retire queued DB entries whose source files inside dirPath were removed or replaced on disk,
    // so stale filenames from previous queues are never picked for publishing.
    const queuedInDb = await this.querySqlChecked<{ video_id: string; file_path: string }>(
      `SELECT video_id, file_path FROM videos WHERE status = 'queued';`,
      [],
    );
    for (const row of queuedInDb) {
      const resolvedRowPath = path.resolve(row.file_path);
      const inSyncedDir = resolvedRowPath.toLowerCase().startsWith(resolvedDir.toLowerCase() + path.sep);
      if (inSyncedDir && !diskPaths.has(resolvedRowPath.toLowerCase())) {
        await this.runSqlWithChanges(
          `UPDATE videos SET status='failed', failure_reason='Source file removed from queue directory' WHERE video_id=? AND status='queued';`,
          [row.video_id],
        );
      }
    }

    let imported = 0;
    for (const file of videoFiles) {
      const fullPath = path.join(resolvedDir, file.name);
      const fileStat = await stat(fullPath);
      const currentHash = await hashFileStreaming(fullPath);
      const existing = await this.querySql<any>(
        `SELECT video_id, file_size_bytes, file_hash_sha256, status FROM videos WHERE file_path = '${fullPath.replace(/'/g, "''")}' ORDER BY created_at DESC LIMIT 1;`,
      );
      if (existing.length === 0) {
        await this.addVideo({ filePath: fullPath, fileName: file.name, uploadedVia: 'filesystem' });
        imported += 1;
        continue;
      }
      if (Number(existing[0].file_size_bytes) !== fileStat.size || existing[0].file_hash_sha256 !== currentHash) {
        // Never reuse an old approval after the bytes at its path changed.
        // Retire only queued records; reserved/published records remain as history.
        if (existing[0].status === 'queued') {
          await this.runSql(`UPDATE videos SET status='failed', failure_reason='Source file revision changed; re-inventory required' WHERE video_id='${String(existing[0].video_id).replace(/'/g, "''")}' AND status='queued';`);
        }
        await this.addVideo({ filePath: fullPath, fileName: file.name, uploadedVia: 'filesystem' });
        imported += 1;
      }
    }
    return imported;
  }

  private mapVideoRow(r: any): VideoVaultRecord {
    let colorSig: number[] = [];
    try {
      if (r.color_signature) colorSig = JSON.parse(r.color_signature);
    } catch {}

    const geometrySource = (r.geometry_source ?? 'legacy-placeholder') as VideoVaultRecord['geometrySource'];
    return {
      id: r.id,
      videoId: r.video_id,
      fileName: r.file_name,
      filePath: r.file_path,
      fileSizeBytes: r.file_size_bytes,
      fileHashSha256: r.file_hash_sha256,
      durationSeconds: r.duration_seconds,
      durationLabel: r.duration_label,
      width: geometrySource === 'legacy-placeholder' ? 0 : (r.width ?? 0),
      height: geometrySource === 'legacy-placeholder' ? 0 : (r.height ?? 0),
      rotationDegrees: r.rotation_degrees ?? null,
      geometrySource,
      visualHash: r.visual_hash,
      squareVisualHash: r.square_visual_hash,
      colorSignature: colorSig,
      thumbnailBase64: r.thumbnail_base64 ?? undefined,
      frameFingerprints: parseFrameFingerprints(r.frame_fingerprints_json),
      targetProfileId: r.target_profile_id ?? undefined,
      status: r.status as VideoStatus,
      uploadedVia: r.uploaded_via,
      uploaderChatId: r.uploader_chat_id ?? undefined,
      caption: r.caption ?? undefined,
      createdAt: r.created_at,
      publishedAt: r.published_at ?? undefined,
      publishedToProfileId: r.published_to_profile_id ?? undefined,
      failureReason: r.failure_reason ?? undefined,
      reservationOwnerToken: r.reservation_owner_token ?? undefined,
    };
  }

  private async runVersionedMigrationTransaction(
    migrations: Array<{ version: number; name: string; sql: string }>,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const pythonCmd = process.platform === 'win32' ? 'python' : 'python3';
      const pyScript = `import sqlite3, sys, json
conn = sqlite3.connect(sys.argv[1], timeout=30.0)
conn.execute("PRAGMA busy_timeout = 30000")
try:
    conn.execute("BEGIN IMMEDIATE")
    conn.execute("CREATE TABLE IF NOT EXISTS video_vault_schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)")
    current = int(conn.execute("SELECT COALESCE(MAX(version),0) FROM video_vault_schema_migrations").fetchone()[0])
    migrations = json.loads(sys.stdin.read())
    latest = max((int(migration["version"]) for migration in migrations), default=0)
    if current > latest:
        raise RuntimeError(f"VideoVault schema {current} is newer than this application supports.")
    for migration in migrations:
        version = int(migration["version"])
        if current >= version:
            continue
        pending = ""
        for line in migration["sql"].splitlines():
            pending += line + "\\n"
            if sqlite3.complete_statement(pending):
                statement = pending.strip()
                pending = ""
                if statement:
                    conn.execute(statement)
        if pending.strip():
            raise RuntimeError(f"Incomplete SQL in VideoVault migration {version}.")
        conn.execute("INSERT INTO video_vault_schema_migrations(version,name,applied_at) VALUES(?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))", (version, migration["name"]))
        current = version
    conn.commit()
except Exception:
    conn.rollback()
    raise
finally:
    conn.close()
print("OK")
`;
      const child = spawn(pythonCmd, ['-c', pyScript, this.dbPath], { stdio: ['pipe', 'pipe', 'pipe'] });
      const timer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch {}
        reject(new Error('VideoVault versioned migration timed out after 60000ms'));
      }, 60_000);
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', data => { stdout += data.toString(); });
      child.stderr.on('data', data => { stderr += data.toString(); });
      child.on('error', error => { clearTimeout(timer); reject(error); });
      child.on('close', code => {
        clearTimeout(timer);
        if (code !== 0) reject(new Error(stderr.trim() || `SQLite migration exited with code ${code}`));
        else if (stdout.trim() !== 'OK') reject(new Error('VideoVault migration transaction did not confirm commit'));
        else resolve();
      });
      child.stdin.end(JSON.stringify(migrations));
    });
  }

  private async runSql(sql: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const pythonCmd = process.platform === 'win32' ? 'python' : 'python3';
      const pyScript = `import sqlite3, sys
conn = sqlite3.connect(sys.argv[1], timeout=15.0)
cur = conn.cursor()
cur.execute("PRAGMA busy_timeout = 15000;")
sql = sys.stdin.read()
cur.executescript(sql)
conn.commit()
conn.close()
print("OK")
`;
      const child = spawn(pythonCmd, ['-c', pyScript, this.dbPath], {
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      const timer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch {}
        reject(new Error(`VideoVault runSql timed out after ${SQLITE_BRIDGE_WATCHDOG_MS}ms`));
      }, SQLITE_BRIDGE_WATCHDOG_MS);

      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => { stdout += d.toString(); });
      child.stderr.on('data', (d) => { stderr += d.toString(); });

      child.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) resolve(stdout.trim());
        else reject(new Error(stderr.trim() || `Python sqlite3 exited with code ${code}`));
      });

      try {
        child.stdin.write(sql);
        child.stdin.end();
      } catch (err) {
        clearTimeout(timer);
        reject(err);
      }
    });
  }

  private async runSqlWithChanges(sql: string, params: unknown[] = []): Promise<number> {
    return new Promise((resolve, reject) => {
      const pythonCmd = process.platform === 'win32' ? 'python' : 'python3';
      const pyScript = `import sqlite3, sys, json
conn = sqlite3.connect(sys.argv[1], timeout=15.0)
cur = conn.cursor()
cur.execute("PRAGMA busy_timeout = 15000;")
request = json.loads(sys.stdin.read())
cur.execute(request['sql'], request['params'])
conn.commit()
print(cur.execute("SELECT changes()").fetchone()[0])
conn.close()
`;
      const child = spawn(pythonCmd, ['-c', pyScript, this.dbPath], { stdio: ['pipe', 'pipe', 'pipe'] });
      const timer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch {}
        reject(new Error(`VideoVault conditional SQL timed out after ${SQLITE_BRIDGE_WATCHDOG_MS}ms`));
      }, SQLITE_BRIDGE_WATCHDOG_MS);
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', data => { stdout += data.toString(); });
      child.stderr.on('data', data => { stderr += data.toString(); });
      child.on('error', error => { clearTimeout(timer); reject(error); });
      child.on('close', code => {
        clearTimeout(timer);
        if (code !== 0) { reject(new Error(stderr.trim() || `Python sqlite3 exited with code ${code}`)); return; }
        const changes = Number(stdout.trim());
        if (!Number.isInteger(changes)) { reject(new Error('VideoVault did not return a valid affected-row count')); return; }
        resolve(changes);
      });
      child.stdin.end(JSON.stringify({ sql, params }));
    });
  }

  private async runSqlTransaction(steps: Array<{ sql: string; expectedChanges?: number; params?: unknown[] }>): Promise<void> {
    return new Promise((resolve, reject) => {
      const pythonCmd = process.platform === 'win32' ? 'python' : 'python3';
      const pyScript = `import sqlite3, sys, json
conn = sqlite3.connect(sys.argv[1], timeout=15.0)
conn.execute("PRAGMA busy_timeout = 15000")
try:
    conn.execute("BEGIN IMMEDIATE")
    for index, step in enumerate(json.loads(sys.stdin.read())):
        cur = conn.execute(step["sql"], step.get("params", []))
        if "expectedChanges" in step and cur.rowcount != step["expectedChanges"]:
            raise RuntimeError(f"Publication attempt state or ownership changed concurrently; SQLite transaction step {index} changed {cur.rowcount} rows, expected {step['expectedChanges']}")
    conn.commit()
except Exception:
    conn.rollback()
    raise
finally:
    conn.close()
print("OK")
`;
      const child = spawn(pythonCmd, ['-c', pyScript, this.dbPath], { stdio: ['pipe', 'pipe', 'pipe'] });
      const timer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch {}
        reject(new Error(`VideoVault publication transaction timed out after ${SQLITE_BRIDGE_WATCHDOG_MS}ms`));
      }, SQLITE_BRIDGE_WATCHDOG_MS);
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', data => { stdout += data.toString(); });
      child.stderr.on('data', data => { stderr += data.toString(); });
      child.on('error', error => { clearTimeout(timer); reject(error); });
      child.on('close', code => {
        clearTimeout(timer);
        if (code !== 0) reject(new Error(stderr.trim() || `SQLite transaction exited with code ${code}`));
        else if (stdout.trim() !== 'OK') reject(new Error('VideoVault publication transaction did not confirm commit'));
        else resolve();
      });
      child.stdin.end(JSON.stringify(steps));
    });
  }

  private async querySqlChecked<T = any>(sql: string, params: unknown[]): Promise<T[]> {
    return new Promise((resolve, reject) => {
      const pythonCmd = process.platform === 'win32' ? 'python' : 'python3';
      const pyScript = `import sqlite3, sys, json
request = json.loads(sys.stdin.read())
conn = sqlite3.connect(sys.argv[1], timeout=15.0)
conn.row_factory = sqlite3.Row
try:
    rows = conn.execute(request['sql'], request['params']).fetchall()
    print(json.dumps([dict(row) for row in rows]))
finally:
    conn.close()
`;
      const child = spawn(pythonCmd, ['-c', pyScript, this.dbPath], { stdio: ['pipe', 'pipe', 'pipe'] });
      const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} reject(new Error(`VideoVault evidence query timed out after ${SQLITE_BRIDGE_WATCHDOG_MS}ms`)); }, SQLITE_BRIDGE_WATCHDOG_MS);
      let stdout = ''; let stderr = '';
      child.stdout.on('data', data => { stdout += data.toString(); });
      child.stderr.on('data', data => { stderr += data.toString(); });
      child.on('error', error => { clearTimeout(timer); reject(error); });
      child.on('close', code => {
        clearTimeout(timer);
        if (code !== 0) { reject(new Error(stderr.trim() || `SQLite evidence query exited with code ${code}`)); return; }
        try { resolve(JSON.parse(stdout) as T[]); } catch { reject(new Error('SQLite evidence query returned invalid JSON')); }
      });
      child.stdin.end(JSON.stringify({ sql, params }));
    });
  }

  private async querySql<T = any>(sql: string): Promise<T[]> {
    return new Promise((resolve) => {
      const pythonCmd = process.platform === 'win32' ? 'python' : 'python3';
      const pyScript = `import sqlite3, sys, json
try:
    conn = sqlite3.connect(sys.argv[1], timeout=15.0)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()
    cur.execute("PRAGMA busy_timeout = 15000;")
    sql = sys.stdin.read()
    cur.execute(sql)
    rows = [dict(r) for r in cur.fetchall()]
    conn.close()
    print(json.dumps(rows))
except Exception as e:
    sys.stderr.write(str(e))
    print("[]")
`;
      const child = spawn(pythonCmd, ['-c', pyScript, this.dbPath], {
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      const timer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch {}
        resolve([]);
      }, SQLITE_BRIDGE_WATCHDOG_MS);

      let stdout = '';
      child.stdout.on('data', (d) => { stdout += d.toString(); });
      child.on('close', () => {
        clearTimeout(timer);
        try {
          const parsed = JSON.parse(stdout.trim() || '[]');
          resolve(Array.isArray(parsed) ? parsed : []);
        } catch {
          resolve([]);
        }
      });
      child.on('error', () => {
        clearTimeout(timer);
        resolve([]);
      });

      try {
        child.stdin.write(sql);
        child.stdin.end();
      } catch {
        clearTimeout(timer);
        resolve([]);
      }
    });
  }
}

async function hashFileStreaming(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(filePath);
    stream.on('data', chunk => hash.update(chunk));
    stream.once('error', reject);
    stream.once('end', resolve);
  });
  return hash.digest('hex');
}

function normalizeDuplicateGateAuditInput(input: InstagramDuplicateGateAuditInput): InstagramDuplicateGateAuditInput {
  const required = [input.gateId, input.profileId, input.runId, input.deviceId, input.algorithmVersion, input.reason];
  if (required.some(value => typeof value !== 'string' || value.trim().length === 0)) {
    throw new Error('Duplicate gate audit requires non-empty gate, profile, run, device, algorithm, and reason fields.');
  }
  const sourceVideoSha256 = input.sourceVideoSha256?.trim().toLowerCase() || undefined;
  const contentSha256 = input.contentSha256?.trim().toLowerCase();
  const sourceLocator = input.sourceLocator?.trim();
  if (sourceVideoSha256 && !/^[a-f0-9]{64}$/u.test(sourceVideoSha256)
    || (contentSha256 !== undefined && !/^[a-f0-9]{64}$/u.test(contentSha256))) {
    throw new Error('Duplicate gate audit SHA-256 values must be 64 hexadecimal characters.');
  }
  if (!['candidate', 'pre-share'].includes(input.phase)) throw new Error(`Invalid duplicate gate phase: ${input.phase}`);
  if (!['duplicate', 'clear', 'unknown', 'blocked'].includes(input.verdict)) throw new Error(`Invalid duplicate gate verdict: ${input.verdict}`);
  if (!sourceVideoSha256 && (input.phase !== 'candidate' || input.verdict !== 'blocked')) {
    throw new Error('Duplicate gate audit requires a source video SHA-256 unless a candidate is explicitly blocked.');
  }
  if (!sourceVideoSha256 && (!input.reason.trim() || !sourceLocator)) {
    throw new Error('An unhashable blocked candidate requires an explicit reason and source locator.');
  }
  if (sourceLocator && (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u.test(sourceLocator) || /^[A-Za-z]:/u.test(sourceLocator))) {
    throw new Error('Duplicate gate source locator must be an opaque identifier, not a filesystem path.');
  }
  return {
    ...input,
    gateId: input.gateId.trim(),
    attemptId: input.attemptId?.trim() || undefined,
    profileId: input.profileId.replace(/^@+/u, '').trim().toLowerCase(),
    runId: input.runId.trim(),
    deviceId: input.deviceId.trim(),
    sourceVideoSha256,
    contentSha256,
    sourceLocator,
    algorithmVersion: input.algorithmVersion.trim(),
    reason: input.reason.trim(),
    matchedIdentifier: input.matchedIdentifier?.trim() || undefined,
  };
}

function serializeAuditEvidence(value: unknown): string {
  const serialized = JSON.stringify(value ?? null, (_key, current: unknown) => {
    if (!current || typeof current !== 'object' || Array.isArray(current)) return current;
    return Object.fromEntries(Object.entries(current as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)));
  });
  if (typeof serialized !== 'string') throw new Error('Duplicate gate matcher evidence must be JSON serializable.');
  return serialized;
}

function summarizeDuplicateMatcherEvidence(raw: unknown): DuplicateGateAuditSummary['matcher'] {
  let evidence: Record<string, unknown> = {};
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) as unknown : raw;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) evidence = parsed as Record<string, unknown>;
  } catch { /* Preserve the decision row even if legacy matcher evidence is malformed. */ }
  const comparisons = Array.isArray(evidence.comparisons) ? evidence.comparisons : [];
  const outcomes = comparisons.map(value => value && typeof value === 'object'
    ? (value as Record<string, unknown>).verdict : undefined);
  return {
    ...(typeof evidence.inventoryCoverage === 'string' ? { inventoryCoverage: evidence.inventoryCoverage } : {}),
    ...(Number.isSafeInteger(evidence.inventoryObservedItems) ? { inventoryObservedItems: evidence.inventoryObservedItems as number } : {}),
    ...(Number.isSafeInteger(evidence.frameCount) ? { candidateFrames: evidence.frameCount as number } : {}),
    ...(Number.isSafeInteger(evidence.informativeFrameCount) ? { informativeCandidateFrames: evidence.informativeFrameCount as number } : {}),
    comparedItems: outcomes.length,
    matches: outcomes.filter(value => value === 'match').length,
    different: outcomes.filter(value => value === 'different').length,
    unavailable: outcomes.filter(value => value === 'unavailable').length,
    ambiguous: outcomes.filter(value => value === 'ambiguous').length,
  };
}

function sameDuplicateGateAuditInput(
  persisted: InstagramDuplicateGateAudit,
  input: InstagramDuplicateGateAuditInput,
  evidenceJson: string,
): boolean {
  return persisted.gateId === input.gateId
    && persisted.attemptId === input.attemptId
    && persisted.profileId === input.profileId
    && persisted.runId === input.runId
    && persisted.deviceId === input.deviceId
    && persisted.sourceVideoSha256 === input.sourceVideoSha256
    && persisted.sourceLocator === input.sourceLocator
    && persisted.contentSha256 === input.contentSha256
    && persisted.phase === input.phase
    && persisted.verdict === input.verdict
    && persisted.algorithmVersion === input.algorithmVersion
    && persisted.reason === input.reason
    && persisted.matchedIdentifier === input.matchedIdentifier
    && serializeAuditEvidence(persisted.matcherEvidence) === evidenceJson;
}

function parseFrameFingerprints(value: unknown): TimedFrameFingerprint[] {
  if (typeof value !== 'string') return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((frame): frame is TimedFrameFingerprint =>
      Boolean(frame)
      && typeof frame === 'object'
      && Number.isFinite((frame as TimedFrameFingerprint).atSeconds)
      && typeof (frame as TimedFrameFingerprint).hash === 'string'
      && typeof (frame as TimedFrameFingerprint).informative === 'boolean',
    );
  } catch {
    return [];
  }
}

function isAllowedPublicationTransition(expected: PublicationAttemptState[], next: PublicationAttemptState): boolean {
  const allowed: Record<PublicationAttemptState, PublicationAttemptState[]> = {
    reserved: ['selected_verified', 'failed_before_submit', 'blocked'],
    selected_verified: ['ready', 'failed_before_submit', 'blocked'],
    ready: ['submitting', 'failed_before_submit', 'blocked'],
    submitting: ['submitted_unknown'],
    submitted_unknown: [],
    published_verified: [],
    failed_before_submit: [],
    blocked: [],
  };
  return expected.some(state => allowed[state].includes(next));
}
