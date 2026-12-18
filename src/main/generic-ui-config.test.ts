import { describe, expect, it } from 'vitest';
import { genericUiDriverSchema } from './generic-ui-config.js';

const fixture = {
  enabled: true,
  fixtureMode: true,
  bundleId: 'com.himaksim.DispatchFixture',
  actionSequence: ['INPUT_PAYLOAD', 'ACTION_TRIGGER_A'],
  actions: {
    INPUT_PAYLOAD: {
      selector: '~fixture-input',
      command: 'input',
      inputValue: 'fixture-payload',
      verification: {
        mode: 'attribute-equals',
        attribute: 'value',
        expected: 'fixture-payload',
        timeoutMs: 5_000,
      },
    },
    ACTION_TRIGGER_A: {
      selector: '~fixture-action-trigger-a',
      command: 'click',
      verification: {
        mode: 'attribute-equals',
        selector: '~fixture-action-state',
        attribute: 'value',
        expected: 'triggered',
        timeoutMs: 5_000,
      },
      counter: 'likesCount',
    },
  },
};

describe('generic UI driver config', () => {
  it('accepts a complete fixture action graph', () => {
    expect(genericUiDriverSchema.parse(fixture).bundleId).toBe('com.himaksim.DispatchFixture');
  });

  it('rejects sequence entries without action definitions', () => {
    expect(() => genericUiDriverSchema.parse({ ...fixture, actionSequence: ['MISSING'] }))
      .toThrow(/Unknown action id/u);
  });
});
