import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { GenericEventExecutorConfig } from '../shared/types.js';
import { ActionExecutor } from './generic-event-executor.js';
import type { ScenarioContext } from './scenarios/context.js';

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

describe('ActionExecutor', () => {
  it('executes triggerAlpha and submissionHook against generic accessibility nodes', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'generic-event-executor-'));
    directories.push(directory);
    const calls: string[] = [];
    const state = new Map<string, { value: string; visible: boolean }>([
      ['~generic-selector-a', { value: 'idle', visible: true }],
      ['~generic-selector-b', { value: 'idle', visible: true }],
      ['~generic-submission-state', { value: 'visible', visible: true }],
    ]);
    let confirmClicks = 0;
    const driver = {
      executeScript: async (_command: string, args: unknown[]) => { calls.push(`activate:${JSON.stringify(args)}`); },
      getPageSource: async () => JSON.stringify([...state]),
      saveScreenshot: async (filePath: string) => { await writeFile(filePath, 'fixture'); return true; },
      getWindowSize: async () => ({ width: 390, height: 844 }),
      performActions: async () => undefined,
      releaseActions: async () => undefined,
      waitUntil: async (condition: () => Promise<boolean>) => {
        if (!(await condition())) throw new Error('condition failed');
        return true;
      },
      $: async (selector: string) => ({
        waitForDisplayed: async () => true,
        isExisting: async () => state.has(selector),
        isDisplayed: async () => state.get(selector)?.visible ?? false,
        getAttribute: async (attribute: string) => {
          if (attribute === 'value') return state.get(selector)?.value ?? null;
          if (attribute === 'visible') return String(state.get(selector)?.visible ?? false);
          return null;
        },
        clearValue: async () => undefined,
        setValue: async (value: string) => { state.set(selector, { value, visible: true }); },
        click: async () => {
          calls.push(`click:${selector}`);
          if (selector === '~generic-selector-a') {
            state.set(selector, { value: 'selected', visible: true });
          }
          if (selector === '~generic-selector-b') {
            confirmClicks += 1;
            if (confirmClicks === 2) {
              state.set('~generic-submission-state', { value: 'hidden', visible: false });
            }
          }
        },
      }),
    } as unknown as ScenarioContext['driver'];
    const config: GenericEventExecutorConfig = {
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
            timeoutMs: 1_000,
          },
        },
        submissionHook: {
          id: 'ui-node-02',
          selectorId: 'SelectorB',
          action: 'confirm-chain',
          pauseAfterMs: 0,
          verification: {
            protocol: 'visibility-hidden',
            selectorId: 'SubmissionState',
            timeoutMs: 1_000,
          },
        },
      },
    };
    const successes: string[] = [];
    const results = await new ActionExecutor({
      driver,
      config,
      artifactsDirectory: directory,
      onExecutionSuccess: hookId => { successes.push(hookId); },
    }).runWarmup();

    expect(results.map(result => result.hookId)).toEqual(['triggerAlpha', 'submissionHook']);
    expect(results.every(result => result.verified)).toBe(true);
    expect(successes).toEqual(['triggerAlpha', 'submissionHook']);
    expect(calls.filter(call => call === 'click:~generic-selector-b')).toHaveLength(2);
    expect(await readFile(path.join(directory, 'generic-event-executor.log'), 'utf8'))
      .toContain('warmup passed successCount=2');
  });
});
