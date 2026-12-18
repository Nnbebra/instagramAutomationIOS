import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { genericEventExecutorSchema, loadGenericEventExecutorConfig } from './generic-event-config.js';

const directories: string[] = [];

afterEach(async () => {
  delete process.env.GENERIC_TARGET_PACKAGE_ID;
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

const fixture = {
  enabled: true,
  targetPackageId: 'com.generic.test.app',
  warmup: { cycles: 1, hooks: ['triggerAlpha', 'submissionHook'] },
  selectors: {
    SelectorA: { selector: '~generic-selector-a' },
    SelectorB: { selector: '~generic-selector-b' },
    SubmissionState: { selector: '~generic-submission-state' },
  },
  hooks: {
    triggerAlpha: {
      id: 'ui-node-01',
      selectorId: 'SelectorA',
      action: 'touch-event',
      verification: {
        protocol: 'attribute-changed',
        selectorId: 'SelectorA',
        attribute: 'value',
        timeoutMs: 5_000,
      },
    },
    submissionHook: {
      id: 'ui-node-02',
      selectorId: 'SelectorB',
      action: 'confirm-chain',
      verification: {
        protocol: 'visibility-hidden',
        selectorId: 'SubmissionState',
        timeoutMs: 5_000,
      },
    },
  },
};

describe('generic event executor config', () => {
  it('accepts the generic target app example', () => {
    expect(genericEventExecutorSchema.parse(fixture).targetPackageId).toBe('com.generic.test.app');
  });

  it('rejects unknown selector ids', () => {
    expect(() => genericEventExecutorSchema.parse({
      ...fixture,
      hooks: {
        ...fixture.hooks,
        triggerAlpha: { ...fixture.hooks.triggerAlpha, selectorId: 'MissingSelector' },
      },
    })).toThrow(/Unknown selector id/u);
  });

  it('allows targetPackageId override from environment', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'generic-event-config-'));
    directories.push(directory);
    const filePath = path.join(directory, 'runtime-config.json');
    await writeFile(filePath, JSON.stringify({ genericEventExecutor: fixture }), 'utf8');
    process.env.GENERIC_TARGET_PACKAGE_ID = 'com.override.fixture';

    await expect(loadGenericEventExecutorConfig(filePath))
      .resolves.toMatchObject({ targetPackageId: 'com.override.fixture' });
  });
});
