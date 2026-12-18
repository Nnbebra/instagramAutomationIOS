import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultEnduranceRuntimeConfig, loadEnduranceRuntimeConfig } from './endurance-config.js';

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0)) {
    if (!directory.startsWith(os.tmpdir())) throw new Error('Refusing non-temporary cleanup');
    await rm(directory, { recursive: true, force: true });
  }
});

describe('runtime-config.json', () => {
  it('loads validated endurance probabilities and duration range', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'endurance-config-'));
    directories.push(directory);
    const filePath = path.join(directory, 'runtime-config.json');
    await writeFile(filePath, JSON.stringify(defaultEnduranceRuntimeConfig));
    await expect(loadEnduranceRuntimeConfig(filePath)).resolves.toEqual(defaultEnduranceRuntimeConfig);
  });

  it('falls back to safe defaults when the optional file is absent', async () => {
    await expect(loadEnduranceRuntimeConfig(path.join(os.tmpdir(), 'missing-endurance-config.json')))
      .resolves.toEqual(defaultEnduranceRuntimeConfig);
  });
});
