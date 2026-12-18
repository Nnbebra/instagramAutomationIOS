import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, writeFile, stat, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pruneOldArtifacts } from './artifact-sweeper.js';

describe('artifact-sweeper', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), 'sweeper-test-'));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  it('prunes expired files and protects databases and json configs', async () => {
    const oldPng = path.join(tempDir, 'old_screenshot.png');
    const freshPng = path.join(tempDir, 'fresh_screenshot.png');
    const dbFile = path.join(tempDir, 'data.sqlite');
    const configFile = path.join(tempDir, 'config.json');

    await writeFile(oldPng, 'old image bytes');
    await writeFile(freshPng, 'fresh image bytes');
    await writeFile(dbFile, 'sqlite data');
    await writeFile(configFile, '{"key": "value"}');
    const oldTime = new Date(Date.now() - 2 * 60 * 60 * 1000);
    await utimes(oldPng, oldTime, oldTime);

    const result = await pruneOldArtifacts([tempDir], 1, 100);

    expect(result.deletedCount).toBe(1);
    expect(result.freedBytes).toBeGreaterThan(0);

    // Protected files must remain intact
    const dbExists = await stat(dbFile).then(() => true).catch(() => false);
    const configExists = await stat(configFile).then(() => true).catch(() => false);

    expect(dbExists).toBe(true);
    expect(configExists).toBe(true);
    expect(await stat(freshPng).then(() => true).catch(() => false)).toBe(true);
  });
});
