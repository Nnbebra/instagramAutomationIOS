import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { refreshInstagramInventoryAndCheckCandidate } from './instagram-publication-refresh.js';
import { VideoVault } from './video-vault.js';
const mocks = vi.hoisted(() => ({ ensure: vi.fn(), detect: vi.fn(), preflight: vi.fn(), feed: vi.fn(), publish: vi.fn(), switcher: vi.fn(), cooldown: vi.fn() }));
vi.mock('./scenarios/account-switcher.js', () => ({ ensureActiveProfile: mocks.ensure, detectActiveInstagramProfile: mocks.detect, runAccountSwitcherScenario: mocks.switcher }));
vi.mock('./standalone-publication-preflight.js', () => ({ prepareStandalonePublication: mocks.preflight }));
vi.mock('./scenarios/instagram-feed.js', () => ({ runInstagramFeedScenario: mocks.feed }));
vi.mock('./scenarios/media-publish.js', () => ({ runMediaPublishScenario: mocks.publish }));
vi.mock('./account-cooldown-manager.js', () => ({ getAccountCooldownManager: () => ({ checkCooldown: mocks.cooldown }) }));
import { profilesToSelectors } from '../shared/profile-utils.js';
import { runSequentialAccountMatrix, shouldRunSequentialMatrix } from './sequential-account-runner.js';

describe('sequential publication startup', () => {
  it('routes even a single account through publication preflight when publication mode is selected', () => {
    expect(shouldRunSequentialMatrix({ operationMode: 'warmup-publish', sequentialAccountMode: false, profileSelectors: ['one'] })).toBe(true);
    expect(shouldRunSequentialMatrix({ operationMode: 'pure-warmup', sequentialAccountMode: false, profileSelectors: ['one'] })).toBe(false);
  });
  afterEach(() => { vi.useRealTimers(); vi.resetAllMocks(); });
  it('audits every selected account before feed and binds each feed to its selected account', async () => {
    vi.useFakeTimers();
    let active = '';
    const events: string[] = [];
    mocks.ensure.mockImplementation(async (_context, profile) => { active = profile; events.push(`select:${profile}`); return 1; });
    mocks.detect.mockImplementation(async () => active);
    mocks.preflight.mockImplementation(async publicationContext => { events.push(`inventory:${publicationContext.targetProfileId}`); });
    mocks.cooldown.mockReturnValue({ onCooldown: true, message: 'cooldown' });
    mocks.feed.mockImplementation(async publicationContext => { events.push(`warmup:${publicationContext.config.activeProfileId}`); vi.advanceTimersByTime(2_000); return 1; });
    const context = { runId: 'run', signal: new AbortController().signal, random: () => 0.5, log: vi.fn(),
      preWarmupBarrier: async () => { events.push('device-inventory-barrier'); },
      config: { operationMode: 'warmup-publish', profileSelectors: profilesToSelectors(['first', 'second']),
        activeProfileId: 'first', sessionTimeoutMinutes: 0, sessionJitterSeconds: 0 } } as never;
    await runSequentialAccountMatrix(context);
    expect(mocks.preflight.mock.calls.map(call => call[0].targetProfileId)).toEqual(['first', 'second']);
    expect(mocks.preflight.mock.invocationCallOrder[1]).toBeLessThan(mocks.feed.mock.invocationCallOrder[0]!);
    expect(mocks.feed.mock.calls.map(call => call[0].config.activeProfileId)).toEqual(['first', 'second']);
    expect(events.indexOf('device-inventory-barrier')).toBeGreaterThan(events.indexOf('inventory:second'));
    expect(events.indexOf('device-inventory-barrier')).toBeLessThan(events.indexOf('warmup:first'));
    expect(mocks.switcher).not.toHaveBeenCalled();
  });
  it('uses only the active account when single-profile mode has other saved selectors', async () => {
    vi.useFakeTimers();
    mocks.ensure.mockResolvedValue(1);
    mocks.detect.mockResolvedValue('second');
    mocks.cooldown.mockReturnValue({ onCooldown: true, message: 'cooldown' });
    mocks.feed.mockImplementation(async () => { vi.advanceTimersByTime(2_000); return 1; });
    await runSequentialAccountMatrix({ runId: 'run', signal: new AbortController().signal, random: () => 0.5, log: vi.fn(),
      config: { operationMode: 'warmup-publish', profileMode: 'single', profileSelectors: profilesToSelectors(['first', 'second']),
        activeProfileId: 'second', sessionTimeoutMinutes: 0, sessionJitterSeconds: 0 } } as never);
    expect(mocks.preflight.mock.calls.map(call => call[0].targetProfileId)).toEqual(['second']);
    expect(mocks.feed).toHaveBeenCalledTimes(1);
  });
  it('does not repeat an uncertain Share within one visit', async () => {
    vi.useFakeTimers();
    mocks.ensure.mockResolvedValue(1);
    mocks.detect.mockResolvedValue('first');
    mocks.cooldown.mockReturnValue({ onCooldown: false });
    mocks.feed.mockImplementation(async () => { vi.advanceTimersByTime(30_000); return 1; });
    mocks.publish.mockResolvedValue({ status: 'submitted_unknown', steps: 0, reason: 'unconfirmed' });
    await runSequentialAccountMatrix({ runId: 'run', signal: new AbortController().signal, random: () => 0.5, log: vi.fn(),
      config: { operationMode: 'warmup-publish', profileSelectors: profilesToSelectors(['first']), activeProfileId: 'first',
        sessionTimeoutMinutes: 1, sessionJitterSeconds: 0 } } as never);
    expect(mocks.feed).toHaveBeenCalledTimes(2);
    expect(mocks.publish).toHaveBeenCalledTimes(1);
  });
  it('passes the per-account fresh-history callback from the actual publication preflight into the real duplicate gate', async () => {
    vi.useFakeTimers();
    const root = await mkdtemp(path.join(tmpdir(), 'sequential-publication-gate-'));
    try {
      const vault = new VideoVault(path.join(root, 'vault.sqlite'));
      await vault.initialize();
      let inventorySequence = 0;
      mocks.ensure.mockResolvedValue(1);
      mocks.detect.mockResolvedValue('first');
      mocks.cooldown.mockReturnValue({ onCooldown: false });
      mocks.feed.mockImplementation(async () => { vi.advanceTimersByTime(30_000); return 1; });
      mocks.preflight.mockImplementation(async publicationContext => {
        // Match the real preflight contract: it installs the callback on the
        // same per-account context that is subsequently sent to media-publish.
        publicationContext.refreshInstagramProfileInventory = async (profileId: string) => {
          const inventoryRunId = `sequential-fresh-${++inventorySequence}`;
          await vault.saveInstagramProfileInventory({
            profileId,
            deviceId: 'test-ipad',
            inventoryRunId,
            scope: 'profile-reels-and-video-posts',
            accountVerified: true,
            terminalObserved: true,
            coverage: 'complete',
            observedItems: 0,
            expectedItems: 0,
            observations: [],
          });
          return { profileId, inventoryRunId };
        };
      });
      const candidate = {
        sha256: 'a'.repeat(64),
        durationSeconds: 3,
        coverage: 'complete' as const,
        frames: [
          { atSeconds: 0, hash: '0000000000000000', informative: true },
          { atSeconds: 1, hash: '1111111111111111', informative: true },
          { atSeconds: 2, hash: 'ffffffffffffffff', informative: true },
        ],
      };
      let gateResult: Awaited<ReturnType<typeof refreshInstagramInventoryAndCheckCandidate>> | undefined;
      mocks.publish.mockImplementation(async publicationContext => {
        gateResult = await refreshInstagramInventoryAndCheckCandidate({
          videoVault: publicationContext.videoVault,
          refreshProfileInventory: publicationContext.refreshInstagramProfileInventory,
          profileId: 'first',
          runId: publicationContext.runId,
          deviceId: 'test-ipad',
          attemptId: 'attempt-sequential',
          sourceVideoSha256: 'b'.repeat(64),
          sourceLocator: 'video-source',
          candidate,
        });
        return { status: 'dry_run_ready', steps: 0 };
      });

      await runSequentialAccountMatrix({ runId: 'run-sequential', signal: new AbortController().signal,
        random: () => 0.5, log: vi.fn(), videoVault: vault,
        config: { operationMode: 'warmup-publish', profileSelectors: profilesToSelectors(['first']),
          activeProfileId: 'first', sessionTimeoutMinutes: 1, sessionJitterSeconds: 0 } } as never);

      expect(mocks.preflight).toHaveBeenCalledTimes(2);
      const publicationContext = mocks.publish.mock.calls[0]?.[0];
      expect(publicationContext?.refreshInstagramProfileInventory).toBeTypeOf('function');
      expect(gateResult).toMatchObject({ inventoryRunId: 'sequential-fresh-1', duplicateCheck: { verdict: 'clear' } });
      const python = process.platform === 'win32' ? 'python' : 'python3';
      const audits = JSON.parse(execFileSync(python, ['-c',
        "import json,sqlite3,sys;print(json.dumps(sqlite3.connect(sys.argv[1]).execute('select run_id,device_id,phase,verdict from instagram_duplicate_gate_audits').fetchall()))",
        path.join(root, 'vault.sqlite'),
      ], { encoding: 'utf8' })) as string[][];
      expect(audits).toEqual([['run-sequential', 'test-ipad', 'candidate', 'clear']]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  it('stops before preflight and feed when account selection is refused or mismatched', async () => {
    const context = { runId: 'run', signal: new AbortController().signal, random: () => 0.5, log: vi.fn(),
      config: { operationMode: 'warmup-publish', profileSelectors: profilesToSelectors(['first']),
        activeProfileId: 'first', sessionTimeoutMinutes: 0, sessionJitterSeconds: 0 } } as never;
    mocks.ensure.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
    await expect(runSequentialAccountMatrix(context)).rejects.toThrow(/Cannot select/);
    mocks.detect.mockResolvedValue('different');
    await expect(runSequentialAccountMatrix(context)).rejects.toThrow(/observed @different/);
    expect(mocks.preflight).not.toHaveBeenCalled();
    expect(mocks.feed).not.toHaveBeenCalled();
  });
});
