import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionStateStore } from './session-state.js';
import { createSvgDispatchAdapter, runIsolatedEventDispatch } from './isolated-event-dispatch.js';

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

describe('isolated UI event dispatcher', () => {
  it('dispatches both local events, increments counters and always resets flags', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'isolated-dispatch-'));
    directories.push(directory);
    const store = new SessionStateStore(path.join(directory, 'session-state.json'));
    await store.initialize();
    await store.ensure('isolated-client', '2026-08-12', {
      warmupTargetSeconds: 60,
      plannedPublishMinute: null,
    });
    const adapter = createSvgDispatchAdapter(directory);
    const report = await runIsolatedEventDispatch({
      profileId: 'isolated-client',
      artifactsDirectory: directory,
      flags: {
        eventDispatchEnabled: true,
        clickProbabilityOverride: 1,
        allowMediaDispatchConfirm: true,
        autoCommitDispatch: true,
      },
      adapter,
      recordAction: (action, targetId) => store.recordAction('isolated-client', action, targetId),
    });

    expect(adapter.clicks).toEqual(['~isolated-like-button', '~isolated-media-confirm']);
    expect(report.dispatched).toEqual(['LIKE', 'MEDIA_DISPATCH']);
    expect(report.counters.likesCount).toBe(1);
    expect(report.counters.videosPublishedCount).toBe(1);
    expect(report.finalFlags).toEqual({
      eventDispatchEnabled: false,
      clickProbabilityOverride: 0,
      allowMediaDispatchConfirm: false,
      autoCommitDispatch: false,
    });
    expect(await readFile(path.join(directory, 'event-dispatcher.log'), 'utf8'))
      .toContain('flags reset');
  });
});
