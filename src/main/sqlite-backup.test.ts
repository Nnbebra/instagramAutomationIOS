import { afterEach, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { RecapDatabase } from './recap-database.js';
import { migrateLegacySqliteDataDirectory } from './sqlite-backup.js';

describe('legacy SQLite data-root migration', () => {
  let root = '';

  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
    root = '';
  });

  it('backs up the live SQLite contents, retains source and resumes idempotently', async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'trafic-data-root-'));
    const source = path.join(root, 'legacy-data');
    const target = path.join(root, 'user-data', 'data');
    await mkdir(source, { recursive: true });
    const sourceDb = new RecapDatabase(path.join(source, 'recap_analytics.sqlite'));
    await sourceDb.initialize();
    await sourceDb.registerAccount('migration-proof', { deviceModel: 'ipad-5th-gen', source: 'migration-test' });
    await writeFile(path.join(source, 'recap_analytics_fallback.json'), '{"migration-proof":[]}\n');

    await expect(migrateLegacySqliteDataDirectory(source, target)).resolves.toBe('migrated');
    const targetDb = new RecapDatabase(path.join(target, 'recap_analytics.sqlite'));
    await targetDb.initialize();
    await expect(targetDb.getRegisteredAccounts('ipad-5th-gen')).resolves.toContain('migration-proof');
    await expect(migrateLegacySqliteDataDirectory(source, target)).resolves.toBe('already-migrated');

    const { access } = await import('node:fs/promises');
    await expect(access(path.join(source, 'recap_analytics.sqlite'))).resolves.toBeUndefined();
    await expect(access(path.join(target, 'recap_analytics_fallback.json'))).resolves.toBeUndefined();
    await rm(path.join(target, 'recap_analytics.sqlite'));
    await expect(migrateLegacySqliteDataDirectory(source, target)).resolves.toBe('migrated');
    const recoveredDb = new RecapDatabase(path.join(target, 'recap_analytics.sqlite'));
    await recoveredDb.initialize();
    await expect(recoveredDb.getRegisteredAccounts('ipad-5th-gen')).resolves.toContain('migration-proof');
  }, 20_000);

  it('refuses to choose silently when both roots have a database and no migration marker', async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'trafic-data-conflict-'));
    const source = path.join(root, 'legacy-data');
    const target = path.join(root, 'user-data', 'data');
    await mkdir(source, { recursive: true });
    await mkdir(target, { recursive: true });
    const sourceDb = new RecapDatabase(path.join(source, 'recap_analytics.sqlite'));
    const targetDb = new RecapDatabase(path.join(target, 'recap_analytics.sqlite'));
    await sourceDb.initialize();
    await targetDb.initialize();
    await expect(migrateLegacySqliteDataDirectory(source, target)).rejects.toThrow(/both exist/);
  });

  it('moves the legacy JSON fallback when the SQLite database is absent', async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'trafic-fallback-migration-'));
    const source = path.join(root, 'legacy-data');
    const target = path.join(root, 'user-data', 'data');
    await mkdir(source, { recursive: true });
    await writeFile(path.join(source, 'recap_analytics_fallback.json'), '{"old-account":[]}\n');
    await expect(migrateLegacySqliteDataDirectory(source, target)).resolves.toBe('migrated');
    const migrated = await import('node:fs/promises').then(fs => fs.readFile(path.join(target, 'recap_analytics_fallback.json'), 'utf8'));
    expect(migrated).toContain('old-account');
  });

  it('includes committed WAL contents while the legacy SQLite connection remains open', async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'trafic-wal-migration-'));
    const source = path.join(root, 'legacy-data');
    const target = path.join(root, 'user-data', 'data');
    await mkdir(source, { recursive: true });
    const sourceDb = path.join(source, 'recap_analytics.sqlite');
    const python = process.platform === 'win32' ? 'python' : 'python3';
    const holderScript = [
      'import sqlite3, sys',
      'conn = sqlite3.connect(sys.argv[1], timeout=30.0)',
      'conn.execute("PRAGMA journal_mode=WAL")',
      'conn.execute("CREATE TABLE wal_proof(value TEXT NOT NULL)")',
      'conn.execute("INSERT INTO wal_proof VALUES (\\\'committed-in-wal\\\')")',
      'conn.commit()',
      'print("READY", flush=True)',
      'sys.stdin.read()',
      'conn.close()',
    ].join('\n');
    const holder = spawn(python, ['-c', holderScript, sourceDb], { stdio: ['pipe', 'pipe', 'pipe'] });
    let readyOutput = '';
    let startupError = '';
    holder.stdout.on('data', chunk => { readyOutput += chunk.toString(); });
    holder.stderr.on('data', chunk => { startupError += chunk.toString(); });
    await Promise.race([
      new Promise<void>((resolve, reject) => {
        const checkReady = (): void => readyOutput.includes('READY') ? resolve() : undefined;
        holder.stdout.on('data', checkReady);
        holder.once('error', reject);
        holder.once('close', code => code === 0 ? reject(new Error('WAL database process exited before ready')) : reject(new Error(startupError)));
      }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`WAL database setup timed out: ${startupError}`)), 10_000)),
    ]);

    try {
      await expect(migrateLegacySqliteDataDirectory(source, target)).resolves.toBe('migrated');
    } finally {
      holder.stdin.end();
      await once(holder, 'close');
    }

    const readScript = 'import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); print(c.execute("SELECT value FROM wal_proof").fetchone()[0]); c.close()';
    const reader = spawn(python, ['-c', readScript, path.join(target, 'recap_analytics.sqlite')], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    reader.stdout.on('data', chunk => { stdout += chunk.toString(); });
    reader.stderr.on('data', chunk => { stderr += chunk.toString(); });
    const [exitCode] = await once(reader, 'close') as [number | null];
    expect(exitCode, stderr).toBe(0);
    expect(stdout.trim()).toBe('committed-in-wal');
  }, 20_000);
});
