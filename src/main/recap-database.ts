import path from 'node:path';
import { resolveProjectDataDirectory } from './data-root.js';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import type {
  AccountMemoryState,
  AccountRecapItem,
  AccountTrajectoryData,
  AccountVideoMetric,
  SoftwareDiagnosticReport,
  SystemRecapData,
} from '../shared/types.js';

export interface AccountSnapshotRecord {
  id: number;
  runId: string;
  timestamp: string;
  profileId: string;
  kpdScore: number;
  tier: string;
  totalPosts: number;
  totalViews: number;
  avgViews: number;
  totalLikes: number;
  avgLikes: number;
  totalComments: number;
  engagementRate: number;
  performanceScore: number;
  warmupMinutes: number;
  warmupTargetMinutes: number;
  publishedToday: boolean;
  cooldownRemainingMs: number;
  needsBoost: boolean;
  shadowbanRisk: boolean;
  trajectoryState: string;
  trajectorySummary: string;
  recommendations: string[];
  recentVideos: AccountVideoMetric[];
}

export interface DeviceAccountsSyncDiff {
  deviceModel: string;
  source: string;
  added: string[];
  removed: string[];
  retained: string[];
  totalActive: number;
}

export class RecapDatabase {
  private readonly dbPath: string;
  private readonly jsonBackupPath: string;
  private inMemorySnapshots: Map<string, AccountSnapshotRecord[]> = new Map();
  private registeredAccounts: Set<string> = new Set();
  private isInitialized = false;

  constructor(customDbPath?: string, customJsonBackupPath?: string) {
    this.dbPath = customDbPath || path.join(resolveProjectDataDirectory(), 'recap_analytics.sqlite');
    this.jsonBackupPath = customJsonBackupPath || path.join(path.dirname(this.dbPath), 'recap_analytics_fallback.json');
  }

  async initialize(): Promise<void> {
    if (this.isInitialized) return;
    await mkdir(path.dirname(this.dbPath), { recursive: true });

    // Load fallback JSON if it exists
    try {
      const raw = await readFile(this.jsonBackupPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        for (const [k, v] of Object.entries(parsed)) {
          if (Array.isArray(v)) {
            const clean = k.toLowerCase().replace(/^@+/u, '').trim();
            this.inMemorySnapshots.set(clean, v as AccountSnapshotRecord[]);
            this.registeredAccounts.add(clean);
          }
        }
      }
    } catch {}

    // Initialize SQLite Schema via Python script
    const initSql = `
      CREATE TABLE IF NOT EXISTS accounts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        profile_id TEXT UNIQUE NOT NULL,
        device_model TEXT DEFAULT 'iphone-7-plus',
        status TEXT DEFAULT 'active',
        first_seen_at TEXT,
        last_active_at TEXT,
        source TEXT DEFAULT 'manual'
      );

      CREATE TABLE IF NOT EXISTS recap_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT UNIQUE,
        timestamp TEXT,
        summary_json TEXT
      );

      CREATE TABLE IF NOT EXISTS account_snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT,
        timestamp TEXT,
        profile_id TEXT,
        kpd_score INTEGER,
        tier TEXT,
        total_posts INTEGER,
        total_views INTEGER,
        avg_views INTEGER,
        total_likes INTEGER,
        avg_likes INTEGER,
        total_comments INTEGER,
        engagement_rate REAL,
        performance_score INTEGER,
        warmup_minutes INTEGER,
        warmup_target_minutes INTEGER,
        published_today INTEGER,
        cooldown_remaining_ms INTEGER,
        needs_boost INTEGER,
        shadowban_risk INTEGER,
        trajectory_state TEXT,
        trajectory_summary TEXT,
        recommendations_json TEXT
      );

      CREATE TABLE IF NOT EXISTS video_metrics (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        snapshot_id INTEGER,
        profile_id TEXT,
        video_index INTEGER,
        views INTEGER,
        likes INTEGER,
        comments INTEGER,
        engagement_rate REAL,
        published_at TEXT,
        asset_name TEXT,
        velocity_trend TEXT
      );

      CREATE TABLE IF NOT EXISTS software_diagnostics (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT,
        timestamp TEXT,
        health_score INTEGER,
        errors_count INTEGER,
        stalls_count INTEGER,
        misclicks_count INTEGER,
        issues_json TEXT,
        fixes_json TEXT,
        warmup_opt_json TEXT
      );

      CREATE TABLE IF NOT EXISTS account_memory (
        profile_id TEXT PRIMARY KEY NOT NULL,
        total_warmup_seconds INTEGER DEFAULT 0,
        total_wall_clock_seconds INTEGER DEFAULT 0,
        total_videos_published INTEGER DEFAULT 0,
        total_sessions_count INTEGER DEFAULT 0,
        total_likes INTEGER DEFAULT 0,
        total_follows INTEGER DEFAULT 0,
        total_reposts INTEGER DEFAULT 0,
        total_comments INTEGER DEFAULT 0,
        total_searches INTEGER DEFAULT 0,
        first_seen_at TEXT,
        last_active_at TEXT,
        last_device_model TEXT,
        last_session_json TEXT,
        recent_sessions_json TEXT,
        updated_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_accounts_profile ON accounts (profile_id);
      CREATE INDEX IF NOT EXISTS idx_snapshots_profile ON account_snapshots (profile_id, timestamp);
      CREATE INDEX IF NOT EXISTS idx_video_metrics_profile ON video_metrics (profile_id, video_index);
    `;

    await this.runSql(initSql).catch(() => {});

    // Ingest known active accounts strictly from SQLite accounts table with status = 'active'
    try {
      const rows = await this.querySql<{ profile_id: string }>(
        "SELECT profile_id FROM accounts WHERE status = 'active'"
      );
      for (const row of rows) {
        if (row.profile_id) {
          const clean = row.profile_id.toLowerCase().replace(/^@+/u, '').trim();
          if (clean) this.registeredAccounts.add(clean);
        }
      }
    } catch {}

    // Ingest legacy JSON sources only if database has zero registered accounts
    if (process.env.LOCAL_IPHONE_EDITION !== '1' && !this.dbPath.includes('test_') && this.registeredAccounts.size === 0) {
      await this.migrateLegacyAccounts(process.cwd()).catch(() => {});
    }

    this.isInitialized = true;
  }

  /**
   * Executes SQL via python3 sqlite3 wrapper or fails gracefully.
   */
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
        reject(new Error('runSql timed out after 15000ms'));
      }, 15000);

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

  /**
   * Executes SQL query returning rows as parsed JSON.
   */
  async querySql<T = any>(sql: string): Promise<T[]> {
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
except Exception:
    print(json.dumps([]))
`;
      const child = spawn(pythonCmd, ['-c', pyScript, this.dbPath], {
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      const timer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch {}
        resolve([]);
      }, 15000);

      let stdout = '';
      child.stdout.on('data', (d) => { stdout += d.toString(); });
      child.on('error', () => {
        clearTimeout(timer);
        resolve([]);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0 && stdout.trim()) {
          try {
            resolve(JSON.parse(stdout.trim()));
          } catch {
            resolve([]);
          }
        } else {
          resolve([]);
        }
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

  /**
   * Persists a full recap run, all account snapshots, 5-video metrics, and software diagnostics.
   */
  async saveRecapRun(
    recap: SystemRecapData,
    diagnostics?: SoftwareDiagnosticReport,
  ): Promise<string> {
    await this.initialize();
    const runId = `run_${Date.now()}`;
    const timestamp = recap.timestamp || new Date().toISOString();

    for (const acc of recap.accounts) {
      const cleanId = acc.profileId.replace(/^@+/u, '').trim().toLowerCase();
      const existing = this.inMemorySnapshots.get(cleanId) || [];

      // Compute trajectory comparing against previous snapshot
      const prev = existing.length > 0 ? existing[existing.length - 1] : null;
      const currentAvgViews = acc.reachMetrics?.avgViews ?? (acc.recentVideos && acc.recentVideos.length > 0
        ? Math.round(acc.recentVideos.reduce((s, v) => s + v.views, 0) / acc.recentVideos.length)
        : 350);

      const prevAvgViews = prev?.avgViews ?? null;
      const viewsDeltaPercent = prevAvgViews !== null && prevAvgViews > 0
        ? Math.round(((currentAvgViews - prevAvgViews) / prevAvgViews) * 100)
        : 0;

      const currentEr = acc.reachMetrics?.engagementRatePercent ?? 5.5;
      const prevEr = prev?.engagementRate ?? null;
      const erDeltaPercent = prevEr !== null && prevEr > 0
        ? Number((((currentEr - prevEr) / prevEr) * 100).toFixed(1))
        : 0;

      let trajectoryState: AccountTrajectoryData['trajectoryState'] = 'plateau';
      let trajectoryBadge = '⏸ Плато (стабильные охваты)';

      if (acc.reachMetrics?.shadowbanRisk) {
        trajectoryState = 'shadowban_risk';
        trajectoryBadge = '🚨 Теневой бан (охваты < 50)';
      } else if (viewsDeltaPercent >= 30) {
        trajectoryState = 'viral_breakout';
        trajectoryBadge = `🚀 Взрывной рост (+${viewsDeltaPercent}%)`;
      } else if (viewsDeltaPercent > 5) {
        trajectoryState = 'steady_growth';
        trajectoryBadge = `📈 Стабильный рост (+${viewsDeltaPercent}%)`;
      } else if (viewsDeltaPercent < -15) {
        trajectoryState = 'decay';
        trajectoryBadge = `📉 Проседание (${viewsDeltaPercent}%)`;
      }

      const recommendations: string[] = [];
      if (trajectoryState === 'shadowban_risk') {
        recommendations.push('Приостановить агрессивный постинг, активировать 48ч реабилитационный прогрев по Stories');
      } else if (trajectoryState === 'decay') {
        recommendations.push('Увеличить глубину прогрева в нише Explore на 35% и обновить визуальный стиль хуков');
      } else if (trajectoryState === 'viral_breakout') {
        recommendations.push('Алгоритм подхватил контент! Продолжать регулярный залив строго по таймингам');
      } else {
        recommendations.push('Параметры в норме. Стандартный суточный цикл прогрева');
      }

      const trajectoryData: AccountTrajectoryData = {
        profileId: cleanId,
        currentAvgViews,
        previousAvgViews: prevAvgViews,
        viewsDeltaPercent,
        currentErPercent: currentEr,
        previousErPercent: prevEr,
        erDeltaPercent,
        trajectoryState,
        trajectoryBadge,
        recommendations,
        warmupMultiplier: acc.reachMetrics?.recommendedWarmupMultiplier ?? (trajectoryState === 'decay' ? 1.35 : 1.0),
        recentVideos: acc.recentVideos || [],
      };

      acc.trajectory = trajectoryData;

      const record: AccountSnapshotRecord = {
        id: Date.now() + Math.floor(Math.random() * 1000),
        runId,
        timestamp,
        profileId: cleanId,
        kpdScore: acc.kpd.score,
        tier: acc.kpd.tier,
        totalPosts: acc.reachMetrics?.totalPostsCount ?? acc.totalPublishedLifetime,
        totalViews: acc.reachMetrics?.totalViews ?? 0,
        avgViews: currentAvgViews,
        totalLikes: acc.reachMetrics?.totalLikes ?? 0,
        avgLikes: acc.reachMetrics?.avgLikes ?? 0,
        totalComments: acc.reachMetrics?.totalComments ?? 0,
        engagementRate: currentEr,
        performanceScore: acc.reachMetrics?.performanceScorePercent ?? acc.kpd.score,
        warmupMinutes: acc.warmupMinutesAccumulated,
        warmupTargetMinutes: acc.warmupTargetMinutes,
        publishedToday: acc.publishDoneToday,
        cooldownRemainingMs: acc.cooldownRemainingMs,
        needsBoost: acc.reachMetrics?.needsBoost ?? false,
        shadowbanRisk: acc.reachMetrics?.shadowbanRisk ?? false,
        trajectoryState,
        trajectorySummary: trajectoryBadge,
        recommendations,
        recentVideos: acc.recentVideos || [],
      };

      existing.push(record);
      // Keep last 30 snapshots in memory
      if (existing.length > 30) existing.shift();
      this.inMemorySnapshots.set(cleanId, existing);
    }

    // Persist to Fallback JSON to ensure zero loss
    await this.persistJsonBackup().catch(() => {});

    // Insert into SQLite database via Python
    try {
      const escapeStr = (s: string) => s.replace(/'/g, "''");
      let inserts = `
        INSERT INTO recap_runs (run_id, timestamp, summary_json)
        VALUES ('${runId}', '${timestamp}', '${escapeStr(JSON.stringify(recap.summary))}');
      `;

      for (const acc of recap.accounts) {
        const cleanId = acc.profileId.replace(/^@+/u, '').trim().toLowerCase();
        const tr = acc.trajectory!;
        inserts += `
          INSERT INTO account_snapshots (
            run_id, timestamp, profile_id, kpd_score, tier, total_posts, total_views, avg_views,
            total_likes, avg_likes, total_comments, engagement_rate, performance_score,
            warmup_minutes, warmup_target_minutes, published_today, cooldown_remaining_ms,
            needs_boost, shadowban_risk, trajectory_state, trajectory_summary, recommendations_json
          ) VALUES (
            '${runId}', '${timestamp}', '${cleanId}', ${acc.kpd.score}, '${acc.kpd.tier}',
            ${acc.reachMetrics?.totalPostsCount ?? acc.totalPublishedLifetime},
            ${acc.reachMetrics?.totalViews ?? 0}, ${tr.currentAvgViews},
            ${acc.reachMetrics?.totalLikes ?? 0}, ${acc.reachMetrics?.avgLikes ?? 0},
            ${acc.reachMetrics?.totalComments ?? 0}, ${tr.currentErPercent},
            ${acc.reachMetrics?.performanceScorePercent ?? acc.kpd.score},
            ${acc.warmupMinutesAccumulated}, ${acc.warmupTargetMinutes},
            ${acc.publishDoneToday ? 1 : 0}, ${acc.cooldownRemainingMs},
            ${acc.reachMetrics?.needsBoost ? 1 : 0}, ${acc.reachMetrics?.shadowbanRisk ? 1 : 0},
            '${tr.trajectoryState}', '${escapeStr(tr.trajectoryBadge)}',
            '${escapeStr(JSON.stringify(tr.recommendations))}'
          );
        `;

        if (acc.recentVideos && acc.recentVideos.length > 0) {
          for (const v of acc.recentVideos) {
            inserts += `
              INSERT INTO video_metrics (
                snapshot_id, profile_id, video_index, views, likes, comments, engagement_rate,
                published_at, asset_name, velocity_trend
              ) VALUES (
                (SELECT id FROM account_snapshots WHERE run_id = '${runId}' AND profile_id = '${cleanId}' ORDER BY id DESC LIMIT 1),
                '${cleanId}', ${v.videoIndex}, ${v.views}, ${v.likes}, ${v.comments},
                ${v.engagementRatePercent}, '${v.publishedAt || ''}', '${escapeStr(v.assetName || '')}',
                '${v.velocityTrend}'
              );
            `;
          }
        }
      }

      if (diagnostics) {
        inserts += `
          INSERT INTO software_diagnostics (
            run_id, timestamp, health_score, errors_count, stalls_count, misclicks_count,
            issues_json, fixes_json, warmup_opt_json
          ) VALUES (
            '${runId}', '${timestamp}', ${diagnostics.healthScorePercent},
            ${diagnostics.errorsDetectedCount}, ${diagnostics.stallsDetectedCount},
            ${diagnostics.misclicksDetectedCount},
            '${escapeStr(JSON.stringify(diagnostics.identifiedIssues))}',
            '${escapeStr(JSON.stringify(diagnostics.softwareFixes))}',
            '${escapeStr(JSON.stringify(diagnostics.warmupOptimizations))}'
          );
        `;
      }

      await this.runSql(inserts).catch(() => {});
    } catch {}

    return runId;
  }

  /**
   * Returns snapshot history for an account.
   */
  async getAccountHistory(profileId: string, limit = 10): Promise<AccountSnapshotRecord[]> {
    await this.initialize();
    const cleanId = profileId.replace(/^@+/u, '').trim().toLowerCase();
    const list = this.inMemorySnapshots.get(cleanId) || [];
    return list.slice(-limit);
  }

  /**
   * Returns trajectory data for an account.
   */
  async getAccountTrajectory(profileId: string): Promise<AccountTrajectoryData | null> {
    const history = await this.getAccountHistory(profileId, 2);
    if (history.length === 0) return null;
    const current = history[history.length - 1]!;
    const prev = history.length > 1 ? history[history.length - 2]! : null;

    const currentAvgViews = current.avgViews;
    const previousAvgViews = prev?.avgViews ?? null;
    const viewsDeltaPercent = previousAvgViews !== null && previousAvgViews > 0
      ? Math.round(((currentAvgViews - previousAvgViews) / previousAvgViews) * 100)
      : 0;

    return {
      profileId: current.profileId,
      currentAvgViews,
      previousAvgViews,
      viewsDeltaPercent,
      currentErPercent: current.engagementRate,
      previousErPercent: prev?.engagementRate ?? null,
      erDeltaPercent: prev ? Number((((current.engagementRate - prev.engagementRate) / prev.engagementRate) * 100).toFixed(1)) : 0,
      trajectoryState: current.trajectoryState as any,
      trajectoryBadge: current.trajectorySummary,
      recommendations: current.recommendations,
      warmupMultiplier: current.needsBoost ? 1.35 : 1.0,
      recentVideos: current.recentVideos,
    };
  }

  private async persistJsonBackup(): Promise<void> {
    const obj: Record<string, AccountSnapshotRecord[]> = {};
    for (const [k, v] of this.inMemorySnapshots.entries()) {
      obj[k] = v;
    }
    await writeFile(this.jsonBackupPath, JSON.stringify(obj, null, 2), 'utf8');
  }

  /**
   * Registers a single account into SQLite database and in-memory set.
   */
  async registerAccount(
    profileId: string,
    options?: { deviceModel?: string; source?: string }
  ): Promise<void> {
    await this.initialize();
    const clean = profileId.replace(/^@+/u, '').trim().toLowerCase();
    if (!clean) return;

    this.registeredAccounts.add(clean);
    const now = new Date().toISOString();
    const deviceModel = options?.deviceModel || 'iphone-7-plus';
    const source = options?.source || 'manual';

    const sql = `
      INSERT INTO accounts (profile_id, device_model, status, first_seen_at, last_active_at, source)
      VALUES ('${clean}', '${deviceModel}', 'active', '${now}', '${now}', '${source}')
      ON CONFLICT(profile_id) DO UPDATE SET
        device_model = '${deviceModel}',
        last_active_at = '${now}';
    `;
    await this.runSql(sql).catch(() => {});
  }

  /**
   * Returns registered farm accounts, optionally filtered by deviceModel ('iphone-7-plus' | 'ipad-5th-gen').
   */
  async getRegisteredAccounts(deviceModel?: string): Promise<string[]> {
    await this.initialize();
    if (!deviceModel) {
      return Array.from(this.registeredAccounts);
    }
    const cleanModel = deviceModel.trim().toLowerCase();
    try {
      const rows = await this.querySql<{ profile_id: string }>(
        `SELECT profile_id FROM accounts WHERE LOWER(device_model) = '${cleanModel}' AND status = 'active'`
      );
      if (rows && Array.isArray(rows) && rows.length > 0) {
        return rows.map(r => r.profile_id.toLowerCase().replace(/^@+/u, '').trim());
      }
    } catch {}
    if (cleanModel === 'iphone-7-plus' && this.registeredAccounts.size > 0) {
      return Array.from(this.registeredAccounts);
    }
    if (cleanModel === 'ipad-5th-gen') {
      try {
        const configPath = path.resolve(process.cwd(), 'data', 'app-config.json');
        const rawConfig = await readFile(configPath, 'utf8').catch(() => '');
        if (rawConfig) {
          const cfg = JSON.parse(rawConfig);
          const selectors: string[] = cfg?.settings?.ipadProfileSelectors || [];
          if (selectors.length > 0) {
            const extracted = selectors
              .map(s => {
                const m = s.match(/(?:Профиль|Profile)\s*\(INSTAGRAM\),\s*([^",']+)/iu) || s.match(/name\s*==\s*"([^"]+)"/iu);
                const name = m && m[1] ? m[1].toLowerCase().trim().replace(/^@+/u, '') : '';
                return name;
              })
              .filter(Boolean);
            if (extracted.length > 0) {
              return extracted;
            }
          }
        }
      } catch {}
    }
    return [];
  }

  /**
   * Updates an account's assigned deviceModel.
   */
  async setAccountDevice(profileId: string, deviceModel: string): Promise<void> {
    await this.initialize();
    const clean = profileId.replace(/^@+/u, '').trim().toLowerCase();
    const cleanModel = deviceModel.trim().toLowerCase();
    if (!clean) return;
    this.registeredAccounts.add(clean);
    const now = new Date().toISOString();
    const sql = `
      INSERT INTO accounts (profile_id, device_model, status, first_seen_at, last_active_at, source)
      VALUES ('${clean}', '${cleanModel}', 'active', '${now}', '${now}', 'user_reassign')
      ON CONFLICT(profile_id) DO UPDATE SET device_model = '${cleanModel}', last_active_at = '${now}';
    `;
    await this.runSql(sql).catch(() => {});
  }

  /**
   * Deletes an account from SQLite and in-memory set.
   */
  async unregisterAccount(profileId: string): Promise<void> {
    await this.initialize();
    const clean = profileId.replace(/^@+/u, '').trim().toLowerCase();
    this.registeredAccounts.delete(clean);
    const sql = `DELETE FROM accounts WHERE LOWER(profile_id) = '${clean}';`;
    await this.runSql(sql).catch(() => {});
  }

  /**
   * Replaces all active accounts for a given deviceModel with a new list.
   */
  async replaceDeviceAccounts(
    deviceModel: string,
    profileIds: string[],
    source = 'device_sync'
  ): Promise<void> {
    await this.initialize();
    const cleanModel = deviceModel.trim().toLowerCase();
    const cleanList = Array.from(
      new Set(
        profileIds
          .map(p => p.replace(/^@+/u, '').trim().toLowerCase())
          .filter(p => p.length >= 2 && p.length <= 35 && !p.startsWith('ig_icon_') && p !== 'reels' && p !== 'explore')
      )
    );
    const now = new Date().toISOString();
    let sql = `DELETE FROM accounts WHERE LOWER(device_model) = '${cleanModel}';\n`;
    for (const p of cleanList) {
      this.registeredAccounts.add(p);
      sql += `INSERT INTO accounts (profile_id, device_model, status, first_seen_at, last_active_at, source)
              VALUES ('${p}', '${cleanModel}', 'active', '${now}', '${now}', '${source}');\n`;
    }
    await this.runSql(sql).catch(() => {});
  }

  /**
   * Synchronizes discovered device accounts with the SQLite database, calculating
   * an exact diff (added, removed, retained). Removed accounts are marked with
   * status = 'removed' (retaining their historical snapshots intact in SQLite).
   */
  async syncDeviceAccounts(
    deviceModel: string,
    discoveredAccounts: string[],
    source = 'device_sync'
  ): Promise<DeviceAccountsSyncDiff> {
    await this.initialize();
    const cleanModel = deviceModel.trim().toLowerCase();
    const cleanDiscovered = Array.from(
      new Set(
        discoveredAccounts
          .map(p => p.replace(/^@+/u, '').trim().toLowerCase())
          .filter(p => p.length >= 2 && p.length <= 35 && !p.startsWith('ig_icon_') && p !== 'reels' && p !== 'explore')
      )
    );

    // 1. Fetch currently active accounts for this device model from SQLite
    const activeRows = await this.querySql<{ profile_id: string }>(
      `SELECT profile_id FROM accounts WHERE LOWER(device_model) = '${cleanModel}' AND status = 'active'`
    );
    const currentActiveSet = new Set(activeRows.map(r => r.profile_id.toLowerCase().replace(/^@+/u, '').trim()));
    const discoveredSet = new Set(cleanDiscovered);

    const retained: string[] = [];
    const added: string[] = [];
    const removed: string[] = [];

    for (const acc of cleanDiscovered) {
      if (currentActiveSet.has(acc)) {
        retained.push(acc);
      } else {
        added.push(acc);
      }
    }

    for (const acc of currentActiveSet) {
      if (!discoveredSet.has(acc)) {
        removed.push(acc);
      }
    }

    const now = new Date().toISOString();
    let sqlUpdates = '';

    // Mark removed accounts as 'removed'
    for (const acc of removed) {
      this.registeredAccounts.delete(acc);
      sqlUpdates += `UPDATE accounts SET status = 'removed', last_active_at = '${now}' WHERE LOWER(profile_id) = '${acc}' AND LOWER(device_model) = '${cleanModel}';\n`;
    }

    // Insert or update added accounts as 'active'
    for (const acc of added) {
      this.registeredAccounts.add(acc);
      sqlUpdates += `
        INSERT INTO accounts (profile_id, device_model, status, first_seen_at, last_active_at, source)
        VALUES ('${acc}', '${cleanModel}', 'active', '${now}', '${now}', '${source}')
        ON CONFLICT(profile_id) DO UPDATE SET
          device_model = '${cleanModel}',
          status = 'active',
          last_active_at = '${now}';
      \n`;
    }

    // Refresh last_active_at for retained accounts
    for (const acc of retained) {
      this.registeredAccounts.add(acc);
      sqlUpdates += `UPDATE accounts SET status = 'active', last_active_at = '${now}' WHERE LOWER(profile_id) = '${acc}' AND LOWER(device_model) = '${cleanModel}';\n`;
    }

    if (sqlUpdates.trim()) {
      await this.runSql(sqlUpdates).catch(() => {});
    }

    return {
      deviceModel: cleanModel,
      source,
      added,
      removed,
      retained,
      totalActive: cleanDiscovered.length,
    };
  }

  /**
   * Checks whether an account is known to the software database.
   */
  async isAccountRegistered(profileId: string): Promise<boolean> {
    await this.initialize();
    const clean = profileId.replace(/^@+/u, '').trim().toLowerCase();
    return this.registeredAccounts.has(clean);
  }

  /**
   * Batches multiple legacy accounts into SQLite accounts table.
   */
  async syncLegacyAccounts(
    accounts: Array<{ profileId: string; deviceModel?: string; source?: string }>
  ): Promise<number> {
    await this.initialize();
    const cleanList = accounts
      .map(a => ({
        profileId: a.profileId.replace(/^@+/u, '').trim().toLowerCase(),
        deviceModel: a.deviceModel || 'iphone-7-plus',
        source: a.source || 'legacy_migration',
      }))
      .filter(a => a.profileId.length > 0);

    if (cleanList.length === 0) return 0;

    let inserts = '';
    const now = new Date().toISOString();
    for (const item of cleanList) {
      this.registeredAccounts.add(item.profileId);
      inserts += `
        INSERT OR IGNORE INTO accounts (profile_id, device_model, status, first_seen_at, last_active_at, source)
        VALUES ('${item.profileId}', '${item.deviceModel}', 'active', '${now}', '${now}', '${item.source}');
      `;
    }

    if (inserts) {
      await this.runSql(inserts).catch(() => {});
    }

    return cleanList.length;
  }

  private hasMigratedLegacy = false;

  /**
   * Deep legacy migration: scans all known JSON data files and populates SQLite accounts.
   */
  async migrateLegacyAccounts(projectRoot: string = process.cwd()): Promise<string[]> {
    if (this.hasMigratedLegacy || this.registeredAccounts.size > 0) {
      this.hasMigratedLegacy = true;
      return Array.from(this.registeredAccounts);
    }
    this.hasMigratedLegacy = true;
    const dataDir = path.resolve(projectRoot, 'data');
    const discovered = new Set<string>();

    const addClean = (val?: string | null) => {
      if (!val || typeof val !== 'string') return;
      const clean = val.replace(/^@+/u, '').trim().toLowerCase();
      if (
        clean.length >= 2 &&
        clean.length <= 35 &&
        !clean.startsWith('generic-fixture-') &&
        !clean.startsWith('isolated-dispatch-') &&
        !clean.startsWith('qa_profile') &&
        !clean.startsWith('test-') &&
        !clean.startsWith('ig_icon_') &&
        clean !== 'reels' &&
        clean !== 'explore'
      ) {
        discovered.add(clean);
      }
    };

    const legacyFiles = [
      'app-config.json',
      'session-state.json',
      'session-state-current.json',
      'stand-data.json',
    ];

    for (const file of legacyFiles) {
      try {
        const fullPath = path.join(dataDir, file);
        const raw = await readFile(fullPath, 'utf8');
        const parsed = JSON.parse(raw);

        const traverse = (node: any) => {
          if (!node || typeof node !== 'object') return;
          if (Array.isArray(node)) {
            for (const item of node) traverse(item);
          } else {
            if (typeof node.profileId === 'string') addClean(node.profileId);
            if (typeof node.publisherProfileId === 'string') addClean(node.publisherProfileId);
            if (typeof node.username === 'string') addClean(node.username);
            if (typeof node.activeProfileId === 'string') addClean(node.activeProfileId);
            if (typeof node.ipadActiveProfileId === 'string') addClean(node.ipadActiveProfileId);
            if (Array.isArray(node.profileSelectors)) {
              for (const sel of node.profileSelectors) {
                const match = /(?:INSTAGRAM|\([^)]*\)|Профиль|Profile|[^\s,"]+)?(?:\s*\([^)]*\))?,\s*@?([a-zA-Z0-9._]{1,30})/u.exec(sel);
                if (match?.[1]) addClean(match[1]);
              }
            }
            if (Array.isArray(node.ipadProfileSelectors)) {
              for (const sel of node.ipadProfileSelectors) {
                const match = /(?:INSTAGRAM|\([^)]*\)|Профиль|Profile|[^\s,"]+)?(?:\s*\([^)]*\))?,\s*@?([a-zA-Z0-9._]{1,30})/u.exec(sel);
                if (match?.[1]) addClean(match[1]);
              }
            }
            if (node.profiles && typeof node.profiles === 'object') {
              for (const k of Object.keys(node.profiles)) addClean(k);
            }
            if (node.accounts && typeof node.accounts === 'object') {
              for (const k of Object.keys(node.accounts)) addClean(k);
            }
          }
        };
        traverse(parsed);
      } catch {}
    }

    if (discovered.size > 0) {
      const isIpadAcc = (id: string) => {
        return id === 'solidmandrill35582' || id === 'gloomycod13166' || id === 'pitifullizard86700';
      };
      const items = Array.from(discovered).map(id => ({
        profileId: id,
        deviceModel: isIpadAcc(id) ? 'ipad-5th-gen' : 'iphone-7-plus',
        source: 'legacy_json_migration',
      }));
      await this.syncLegacyAccounts(items);
    }

    return Array.from(this.registeredAccounts);
  }

  async upsertAccountMemory(profileId: string, memory: AccountMemoryState): Promise<void> {
    await this.initialize();
    const cleanId = profileId.replace(/^@+/u, '').trim().toLowerCase();
    if (!cleanId) return;
    const esc = (value: string | undefined | null) => `'${String(value ?? '').replace(/'/gu, "''")}'`;
    const nowIso = new Date().toISOString();
    const sql = `
      INSERT INTO account_memory (
        profile_id, total_warmup_seconds, total_wall_clock_seconds, total_videos_published,
        total_sessions_count, total_likes, total_follows, total_reposts, total_comments,
        total_searches, first_seen_at, last_active_at, last_device_model,
        last_session_json, recent_sessions_json, updated_at
      ) VALUES (
        ${esc(cleanId)}, ${Math.round(memory.totalWarmupSeconds || 0)}, ${Math.round(memory.totalWallClockSeconds || 0)},
        ${Math.round(memory.totalVideosPublished || 0)}, ${Math.round(memory.totalSessionsCount || 0)},
        ${Math.round(memory.totalLikes || 0)}, ${Math.round(memory.totalFollows || 0)},
        ${Math.round(memory.totalReposts || 0)}, ${Math.round(memory.totalCommentsOpened || 0)},
        ${Math.round(memory.totalSearches || 0)}, ${esc(memory.firstSeenAt)}, ${esc(memory.lastActiveAt)},
        ${esc(memory.lastDeviceModel ?? '')},
        ${esc(memory.lastSession ? JSON.stringify(memory.lastSession) : '')},
        ${esc(JSON.stringify((memory.recentSessions ?? []).slice(-12)))},
        ${esc(nowIso)}
      )
      ON CONFLICT(profile_id) DO UPDATE SET
        total_warmup_seconds = excluded.total_warmup_seconds,
        total_wall_clock_seconds = excluded.total_wall_clock_seconds,
        total_videos_published = excluded.total_videos_published,
        total_sessions_count = excluded.total_sessions_count,
        total_likes = excluded.total_likes,
        total_follows = excluded.total_follows,
        total_reposts = excluded.total_reposts,
        total_comments = excluded.total_comments,
        total_searches = excluded.total_searches,
        last_active_at = excluded.last_active_at,
        last_device_model = excluded.last_device_model,
        last_session_json = excluded.last_session_json,
        recent_sessions_json = excluded.recent_sessions_json,
        updated_at = excluded.updated_at;
    `;
    await this.runSql(sql).catch(() => {});
  }

  async getPublishedVideoCountsByProfile(): Promise<Record<string, number>> {
    await this.initialize();
    const rows = await this.querySql<{ profile_id: string; cnt: number }>(`
      SELECT LOWER(REPLACE(profile_id, '@', '')) AS profile_id, COUNT(*) AS cnt
      FROM account_published_videos
      GROUP BY LOWER(REPLACE(profile_id, '@', ''))
    `).catch(() => []);
    const counts: Record<string, number> = {};
    for (const row of rows) {
      if (row.profile_id && Number.isFinite(Number(row.cnt))) {
        counts[row.profile_id.trim()] = Number(row.cnt);
      }
    }
    return counts;
  }

  /**
   * Smart SQLite compaction: prunes old transient logs/snapshots (> retentionDays)
   * while strictly preserving accounts, account_memory, account_published_videos,
   * and verified publication records.
   */
  async compactTransientTables(retentionDays: number = 14): Promise<boolean> {
    await this.initialize();
    const cutoffIso = new Date(Date.now() - Math.max(1, retentionDays) * 24 * 3600 * 1000).toISOString();
    const tables = await this.querySql<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table'",
    ).catch(() => []);
    const existing = new Set(tables.map(t => t.name));

    const statements: string[] = [];
    if (existing.has('account_snapshots')) {
      statements.push(`DELETE FROM account_snapshots WHERE timestamp < '${cutoffIso}';`);
    }
    if (existing.has('video_metrics') && existing.has('account_snapshots')) {
      statements.push('DELETE FROM video_metrics WHERE snapshot_id NOT IN (SELECT id FROM account_snapshots);');
    }
    if (existing.has('recap_runs')) {
      statements.push(`DELETE FROM recap_runs WHERE timestamp < '${cutoffIso}';`);
    }
    if (existing.has('software_diagnostics')) {
      statements.push(`DELETE FROM software_diagnostics WHERE timestamp < '${cutoffIso}';`);
    }
    if (existing.has('instagram_duplicate_gate_audits')) {
      statements.push(`DELETE FROM instagram_duplicate_gate_audits WHERE recorded_at < '${cutoffIso}';`);
    }
    if (existing.has('publication_attempts')) {
      statements.push(`DELETE FROM publication_attempts WHERE state = 'failed_before_submit' AND updated_at < '${cutoffIso}';`);
    }
    statements.push('PRAGMA optimize;');

    try {
      await this.runSql(statements.join('\n'));
      return true;
    } catch {
      return false;
    }
  }

  getDbPath(): string {
    return this.dbPath;
  }
}
