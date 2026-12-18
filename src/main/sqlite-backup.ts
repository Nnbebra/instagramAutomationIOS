import { spawn } from 'node:child_process';
import { copyFile, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const MIGRATION_MARKER = '.legacy-sqlite-migration.json';

interface LegacyMigrationMarker {
  version: 1;
  state: 'in-progress' | 'complete';
  sourceDirectory: string;
  targetDirectory: string;
}

/**
 * Moves the old cwd-based Recap/Vault database into Electron's persistent
 * userData root with SQLite's online backup API. The source is retained as a
 * rollback copy. Conflicting roots fail closed instead of silently selecting
 * an empty or stale database.
 */
export async function migrateLegacySqliteDataDirectory(
  sourceDirectory: string,
  targetDirectory: string,
): Promise<'same-directory' | 'already-migrated' | 'no-legacy-database' | 'migrated'> {
  const source = path.resolve(sourceDirectory);
  const target = path.resolve(targetDirectory);
  if (source.toLowerCase() === target.toLowerCase()) return 'same-directory';
  await mkdir(target, { recursive: true });

  const sourceDb = path.join(source, 'recap_analytics.sqlite');
  const targetDb = path.join(target, 'recap_analytics.sqlite');
  const sourceFallback = path.join(source, 'recap_analytics_fallback.json');
  const targetFallback = path.join(target, 'recap_analytics_fallback.json');
  const sourceDbExists = await pathExists(sourceDb);
  const targetDbExists = await pathExists(targetDb);
  const sourceFallbackExists = await pathExists(sourceFallback);
  const targetFallbackExists = await pathExists(targetFallback);
  const markerPath = path.join(target, MIGRATION_MARKER);
  let marker: LegacyMigrationMarker | null = null;
  try {
    marker = JSON.parse(await readFile(markerPath, 'utf8')) as LegacyMigrationMarker;
  } catch {}

  const markerMatches = marker?.version === 1 && marker.sourceDirectory === source && marker.targetDirectory === target;
  const trustedMarker = markerMatches && (marker?.state === 'complete' || marker?.state === 'in-progress');
  if (markerMatches && marker?.state === 'complete'
    && (!sourceDbExists || targetDbExists)
    && (!sourceFallbackExists || targetFallbackExists)) {
    return 'already-migrated';
  }
  if (!trustedMarker) {
    if ((sourceDbExists || sourceFallbackExists) && (targetDbExists || targetFallbackExists)) {
      throw new Error(`Legacy and userData Recap data both exist. Resolve the data-root conflict before startup: ${source} <> ${target}`);
    }
  }

  if (!sourceDbExists && !sourceFallbackExists) return 'no-legacy-database';

  const migrationState: LegacyMigrationMarker = {
    version: 1,
    state: 'in-progress',
    sourceDirectory: source,
    targetDirectory: target,
  };
  await writeFile(markerPath, `${JSON.stringify(migrationState, null, 2)}\n`, 'utf8');

  const tempDb = path.join(target, `.recap_analytics.migration-${randomUUID()}.sqlite`);
  try {
    if (sourceDbExists && (!targetDbExists || marker?.state === 'in-progress')) {
      await sqliteOnlineBackup(sourceDb, tempDb);
      // A prior interrupted migration may have left a valid but uncommitted
      // target. The in-progress marker proves it is safe to replace from source.
      await rm(targetDb, { force: true });
      await rename(tempDb, targetDb);
    }

    if (sourceFallbackExists && (!targetFallbackExists || marker?.state === 'in-progress')) {
      const tempFallback = `${targetFallback}.${randomUUID()}.tmp`;
      await copyFile(sourceFallback, tempFallback);
      if (marker?.state === 'in-progress') await rm(targetFallback, { force: true });
      await rename(tempFallback, targetFallback);
    }

    await writeFile(markerPath, `${JSON.stringify({ ...migrationState, state: 'complete' }, null, 2)}\n`, 'utf8');
    return 'migrated';
  } catch (error) {
    await rm(tempDb, { force: true }).catch(() => {});
    throw error;
  }
}

async function pathExists(filePath: string): Promise<boolean> {
  try { await stat(filePath); return true; } catch { return false; }
}

async function sqliteOnlineBackup(sourcePath: string, destinationPath: string): Promise<void> {
  const python = process.platform === 'win32' ? 'python' : 'python3';
  const script = [
    'import sqlite3, sys',
    'source = sqlite3.connect(sys.argv[1], timeout=30.0)',
    'target = sqlite3.connect(sys.argv[2], timeout=30.0)',
    'source.backup(target)',
    'check = target.execute("PRAGMA integrity_check").fetchone()[0]',
    'target.close()',
    'source.close()',
    'if check != "ok": raise RuntimeError("SQLite backup integrity check failed: " + str(check))',
  ].join('\n');

  await new Promise<void>((resolve, reject) => {
    const child = spawn(python, ['-c', script, sourcePath, destinationPath], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk.toString(); });
    child.once('error', reject);
    child.once('close', code => code === 0
      ? resolve()
      : reject(new Error(`SQLite online backup failed (exit ${code}): ${stderr.trim() || 'no details'}`)));
  });
}
