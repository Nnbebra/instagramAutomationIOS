import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { normalizeRunConfig } from './config.js';
import { RunStore } from './run-store.js';

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

describe('RunStore', () => {
  it('serializes concurrent renderer settings writes', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'instagram-flow-store-'));
    directories.push(directory);
    const store = new RunStore(directory);
    await store.initialize();

    await Promise.all([
      store.saveSettings(normalizeRunConfig({ validationSessionSeconds: 120 })),
      store.saveSettings(normalizeRunConfig({ validationSessionSeconds: 0 })),
    ]);

    const saved = JSON.parse(await readFile(path.join(directory, 'app-config.json'), 'utf8')) as {
      settings: { validationSessionSeconds: number };
    };
    expect(saved.settings.validationSessionSeconds).toBe(0);
  });
});
