import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VideoVault } from './video-vault.js';
import type { TimedFrameFingerprint } from './media-identity.js';
import { observeLocalPublication, reconcileLocalPublicationAttempt } from './local-publication-proof.js';
import type { ScenarioContext } from './scenarios/context.js';

const mockAdapter = {
  readProfile: vi.fn(),
  readPage: vi.fn(),
  collectVideo: vi.fn(),
};

vi.mock('./instagram-wda-inventory.js', () => ({
  createInstagramWdaInventoryAdapter: () => mockAdapter,
}));

function makeFrames(): TimedFrameFingerprint[] {
  return [
    { atSeconds: 1, hash: '0f0f0f0f0f0f0f0f', pHash: '1111111111111111', squarePHash: '1111111111111111', informative: true },
    { atSeconds: 5, hash: 'f0f0f0f0f0f0f0f0', pHash: '2222222222222222', squarePHash: '2222222222222222', informative: true },
    { atSeconds: 9, hash: '00ff00ff00ff00ff', pHash: '4444444444444444', squarePHash: '4444444444444444', informative: true },
    { atSeconds: 13, hash: 'ff00ff00ff00ff00', pHash: '8888888888888888', squarePHash: '8888888888888888', informative: true },
  ];
}

function makeFakeDriver() {
  return {
    waitUntil: async (
      fn: () => Promise<boolean>,
      opts: { timeout?: number; interval?: number; timeoutMsg?: string },
    ) => {
      const deadline = Date.now() + (opts.timeout ?? 1_000);
      while (Date.now() < deadline) {
        if (await fn()) return true;
        await new Promise(r => setTimeout(r, opts.interval ?? 10));
      }
      throw new Error(opts.timeoutMsg ?? 'waitUntil timeout');
    },
  };
}

describe('local-publication-proof', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    vi.clearAllMocks();
    for (const dir of tempDirs.splice(0)) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  async function setupSubmittedUnknownVault() {
    process.env.FFMPEG_PATH = path.resolve('node_modules/ffmpeg-static/ffmpeg.exe');
    process.env.LOCAL_IPHONE_EDITION = '1';
    const dir = await mkdtemp(path.join(os.tmpdir(), 'local-proof-'));
    tempDirs.push(dir);
    const dbPath = path.join(dir, 'recap.sqlite');
    const videoPath = path.join(dir, 'synthetic-proof-fixture.mp4');
    execFileSync(process.env.FFMPEG_PATH, [
      '-y', '-f', 'lavfi', '-i', 'testsrc=duration=3:size=160x160:rate=10',
      '-pix_fmt', 'yuv420p', '-c:v', 'libx264', videoPath,
    ], { stdio: 'ignore' });
    const vault = new VideoVault(dbPath);
    await vault.initialize();

    const added = await vault.addVideo({ filePath: videoPath, targetProfileId: 'wexblood3' });
    const frames = added.frameFingerprints;
    const ownerToken = (await vault.reserveVideo(added.videoId, 'wexblood3', 'owner-3117'))!;
    const attemptId = await vault.beginPublicationAttempt({
      runId: 'run-1',
      deviceId: 'dev-1',
      profileId: 'wexblood3',
      videoId: added.videoId,
      reservationOwnerToken: ownerToken,
    });
    await vault.transitionPublicationAttempt(attemptId, ownerToken, ['reserved'], 'selected_verified', {
      selectedMedia: {
        sha256: added.fileHashSha256,
        mediaPath: videoPath,
        fileSizeBytes: added.fileSizeBytes,
        durationSeconds: added.durationSeconds,
        frameFingerprints: frames,
      },
    });
    await vault.transitionPublicationAttempt(attemptId, ownerToken, ['selected_verified'], 'ready');
    await vault.transitionPublicationAttempt(attemptId, ownerToken, ['ready'], 'submitting', undefined, {
      localAccountBaseline: {
        profileId: 'wexblood3',
        deviceId: 'dev-1',
        exactPostCount: 10,
        capturedAt: new Date(Date.now() - 120_000).toISOString(),
      },
    });
    await vault.transitionPublicationAttempt(attemptId, ownerToken, ['submitting'], 'submitted_unknown', {
      unresolvedAt: new Date().toISOString(),
      reason: 'Run ended before profile content verification completed.',
    });

    return { dbPath, vault, videoId: added.videoId, attemptId, ownerToken, frames };
  }

  it('confirms delayed appearance in observeLocalPublication across multiple polls', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'local-proof-obs-'));
    tempDirs.push(dir);
    const vault = new VideoVault(path.join(dir, 'recap.sqlite'));
    await vault.initialize();
    const frames = makeFrames();

    let countCalls = 0;
    mockAdapter.readProfile.mockImplementation(async () => {
      countCalls += 1;
      return {
        handle: 'wexblood3',
        exactPostCount: countCalls >= 3 ? 11 : 10,
      };
    });
    mockAdapter.readPage.mockResolvedValue({
      items: [{ postId: 'REEL_DELAYED_1', kind: 'video' }],
    });
    mockAdapter.collectVideo.mockResolvedValue({
      accountHandle: 'wexblood3',
      postId: 'REEL_DELAYED_1',
      durationSeconds: 15,
      frames,
    });

    const context = {
      signal: new AbortController().signal,
      driver: makeFakeDriver(),
      videoVault: vault,
      log: vi.fn(),
    } as unknown as ScenarioContext;

    const obsId = await observeLocalPublication(
      context,
      { profileId: 'wexblood3', deviceId: 'dev-1', exactPostCount: 10, capturedAt: new Date(Date.now() - 1000).toISOString() },
      'attempt-delayed',
      { sha256: 'a'.repeat(64), durationSeconds: 15, frames, coverage: 'complete' },
      { timeoutMs: 2_000, intervalMs: 10 },
    );
    expect(obsId).toBeTruthy();
    expect(countCalls).toBeGreaterThanOrEqual(3);
  });

  it('triggers pull-to-refresh when the profile post count stays stale after Share', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'local-proof-refresh-'));
    tempDirs.push(dir);
    const vault = new VideoVault(path.join(dir, 'recap.sqlite'));
    await vault.initialize();
    const frames = makeFrames();

    let refreshed = false;
    const performActions = vi.fn(async () => {
      refreshed = true;
    });
    const releaseActions = vi.fn(async () => {});
    const getWindowSize = vi.fn(async () => ({ width: 414, height: 736 }));

    mockAdapter.readProfile.mockImplementation(async () => ({
      handle: 'wexblood67',
      exactPostCount: refreshed ? 11 : 10,
    }));
    mockAdapter.readPage.mockResolvedValue({
      items: [{ postId: 'REEL_REFRESHED_1', kind: 'video' }],
    });
    mockAdapter.collectVideo.mockResolvedValue({
      accountHandle: 'wexblood67',
      postId: 'REEL_REFRESHED_1',
      durationSeconds: 15,
      frames,
    });

    const context = {
      signal: new AbortController().signal,
      driver: { ...makeFakeDriver(), performActions, releaseActions, getWindowSize },
      videoVault: vault,
      log: vi.fn(),
    } as unknown as ScenarioContext;

    const obsId = await observeLocalPublication(
      context,
      { profileId: 'wexblood67', deviceId: 'dev-1', exactPostCount: 10, capturedAt: new Date(Date.now() - 1000).toISOString() },
      'attempt-refresh',
      { sha256: 'b'.repeat(64), durationSeconds: 15, frames, coverage: 'complete' },
      { timeoutMs: 2_000, intervalMs: 10 },
    );
    expect(obsId).toBeTruthy();
    expect(performActions).toHaveBeenCalledTimes(1);
    expect(releaseActions).toHaveBeenCalledTimes(1);
  });

  it('reconciles a persisted submitted_unknown attempt after restart when the post appears', async () => {
    const { dbPath, attemptId, frames } = await setupSubmittedUnknownVault();
    const restartedVault = new VideoVault(dbPath);
    await restartedVault.initialize();

    mockAdapter.readProfile.mockResolvedValue({ handle: 'wexblood3', exactPostCount: 11 });
    mockAdapter.readPage.mockResolvedValue({ items: [{ postId: 'REEL_LATE_3117', kind: 'video' }] });
    mockAdapter.collectVideo.mockResolvedValue({
      accountHandle: 'wexblood3',
      postId: 'REEL_LATE_3117',
      durationSeconds: 10,
      frames,
    });

    const context = {
      signal: new AbortController().signal,
      driver: makeFakeDriver(),
      videoVault: restartedVault,
      log: vi.fn(),
    } as unknown as ScenarioContext;

    const result = await reconcileLocalPublicationAttempt(context, 'wexblood3');
    expect(result.attempted).toBe(true);
    expect(result.confirmed).toBe(true);
    expect(result.attemptId).toBe(attemptId);
    expect(result.postId).toBe('REEL_LATE_3117');
    expect(await restartedVault.getUnresolvedPublicationAttempt('wexblood3')).toBeNull();
  });

  it('keeps reservation locked and Share blocked when post-Share outcome remains unknown', async () => {
    const { dbPath, attemptId } = await setupSubmittedUnknownVault();
    const restartedVault = new VideoVault(dbPath);
    await restartedVault.initialize();

    mockAdapter.readProfile.mockResolvedValue({ handle: 'wexblood3', exactPostCount: 10 });

    const context = {
      signal: new AbortController().signal,
      driver: makeFakeDriver(),
      videoVault: restartedVault,
      log: vi.fn(),
    } as unknown as ScenarioContext;

    const result = await reconcileLocalPublicationAttempt(context, 'wexblood3');
    expect(result.attempted).toBe(true);
    expect(result.confirmed).toBe(false);
    const stillLocked = await restartedVault.getUnresolvedPublicationAttempt('wexblood3');
    expect(stillLocked?.attemptId).toBe(attemptId);
    expect(stillLocked?.state).toBe('submitted_unknown');
  });

  it('dismisses a post-Share Meta Verified promo partial modal sheet before reading profile', async () => {
    const { dbPath, attemptId, frames } = await setupSubmittedUnknownVault();
    const restartedVault = new VideoVault(dbPath);
    await restartedVault.initialize();

    let sheetVisible = true;
    const sheetXml = `<AppiumAUT><XCUIElementTypeOther name="ig-partial-modal-sheet-view-controller-content" enabled="true" visible="true" x="0" y="372" width="414" height="764"/><XCUIElementTypeButton name="Get started" enabled="true" visible="true" x="16" y="661" width="382" height="42"/></AppiumAUT>`;
    const cleanXml = `<AppiumAUT><XCUIElementTypeButton name="profile-tab" enabled="true" visible="true" x="331" y="688" width="83" height="48"/></AppiumAUT>`;
    const performActions = vi.fn(async () => { sheetVisible = false; });
    const releaseActions = vi.fn(async () => {});
    const getWindowSize = vi.fn(async () => ({ width: 414, height: 736 }));
    const getPageSource = vi.fn(async () => (sheetVisible ? sheetXml : cleanXml));

    mockAdapter.readProfile.mockImplementation(async () => {
      if (sheetVisible) throw new Error('Instagram own-profile tab is not uniquely visible.');
      return { handle: 'wexblood3', exactPostCount: 11 };
    });
    mockAdapter.readPage.mockResolvedValue({ items: [{ postId: 'REEL_AFTER_PROMO', kind: 'video' }] });
    mockAdapter.collectVideo.mockResolvedValue({
      accountHandle: 'wexblood3',
      postId: 'REEL_AFTER_PROMO',
      durationSeconds: 10,
      frames,
    });

    const context = {
      signal: new AbortController().signal,
      driver: { ...makeFakeDriver(), performActions, releaseActions, getWindowSize, getPageSource },
      videoVault: restartedVault,
      log: vi.fn(),
    } as unknown as ScenarioContext;

    const result = await reconcileLocalPublicationAttempt(context, 'wexblood3');
    expect(result.confirmed).toBe(true);
    expect(result.attemptId).toBe(attemptId);
    expect(result.postId).toBe('REEL_AFTER_PROMO');
    expect(performActions).toHaveBeenCalledTimes(1);
    expect(await restartedVault.getUnresolvedPublicationAttempt('wexblood3')).toBeNull();
  });
});
