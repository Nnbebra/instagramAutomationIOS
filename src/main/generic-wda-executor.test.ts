import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { GenericUiDriverConfig } from '../shared/types.js';
import { executeGenericUiSequence } from './generic-wda-executor.js';
import type { ScenarioContext } from './scenarios/context.js';

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

describe('generic WDA executor', () => {
  it('executes config-defined input and click then verifies target attributes', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'generic-wda-'));
    directories.push(directory);
    const state = new Map<string, string>([
      ['~fixture-input', ''],
      ['~fixture-action-state', 'idle'],
    ]);
    const calls: string[] = [];
    const driver = {
      executeScript: async (_command: string, args: unknown[]) => { calls.push(`activate:${JSON.stringify(args)}`); },
      getPageSource: async () => JSON.stringify([...state]),
      saveScreenshot: async (filePath: string) => { await writeFile(filePath, 'fixture'); return true; },
      getWindowSize: async () => ({ width: 414, height: 736 }),
      performActions: async () => undefined,
      releaseActions: async () => undefined,
      waitUntil: async (condition: () => Promise<boolean>) => {
        if (!(await condition())) throw new Error('condition failed');
        return true;
      },
      $: async (selector: string) => ({
        waitForDisplayed: async () => true,
        isExisting: async () => true,
        isDisplayed: async () => true,
        getAttribute: async () => state.get(selector) ?? null,
        clearValue: async () => { state.set(selector, ''); },
        setValue: async (value: string) => { calls.push(`input:${selector}`); state.set(selector, value); },
        click: async () => {
          calls.push(`click:${selector}`);
          if (selector === '~fixture-action-trigger-a') state.set('~fixture-action-state', 'triggered');
        },
      }),
    } as unknown as ScenarioContext['driver'];
    const config: GenericUiDriverConfig = {
      enabled: true,
      fixtureMode: true,
      bundleId: 'com.himaksim.DispatchFixture',
      actionSequence: ['INPUT_PAYLOAD', 'ACTION_TRIGGER_A'],
      actions: {
        INPUT_PAYLOAD: {
          selector: '~fixture-input',
          command: 'input',
          inputValue: 'fixture-payload',
          verification: { mode: 'attribute-equals', attribute: 'value', expected: 'fixture-payload', timeoutMs: 1_000 },
        },
        ACTION_TRIGGER_A: {
          selector: '~fixture-action-trigger-a',
          command: 'click',
          verification: {
            mode: 'attribute-equals',
            selector: '~fixture-action-state',
            attribute: 'value',
            expected: 'triggered',
            timeoutMs: 1_000,
          },
          counter: 'likesCount',
        },
      },
    };
    const verified: string[] = [];
    const results = await executeGenericUiSequence({
      driver,
      config,
      artifactsDirectory: directory,
      onVerified: actionId => { verified.push(actionId); },
    });

    expect(results.map(result => result.actionId)).toEqual(['INPUT_PAYLOAD', 'ACTION_TRIGGER_A']);
    expect(results.every(result => result.verified)).toBe(true);
    expect(verified).toEqual(['INPUT_PAYLOAD', 'ACTION_TRIGGER_A']);
    expect(calls).toContain('click:~fixture-action-trigger-a');
  });
});
