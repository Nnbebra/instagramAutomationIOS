import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  collect: vi.fn(), requireComplete: vi.fn(), adapter: vi.fn(), detect: vi.fn(), activeApp: vi.fn(),
  tapPostBack: vi.fn(), verifiedProfile: vi.fn(() => false),
}));
vi.mock('./instagram-profile-inventory.js', () => ({
  collectAndSaveInstagramProfileInventory: mocks.collect, requireCompleteInstagramProfileInventory: mocks.requireComplete,
}));
vi.mock('./instagram-wda-inventory.js', () => ({
  createInstagramWdaInventoryAdapter: mocks.adapter,
  isScrolledOwnProfileSurface: () => false,
  isVerifiedInstagramProfileSurface: mocks.verifiedProfile,
  tapInstagramPostBack: mocks.tapPostBack,
}));
vi.mock('./scenarios/account-switcher.js', () => ({ detectActiveInstagramProfile: mocks.detect }));
vi.mock('./target-app-activator.js', () => ({ activeAppInfo: mocks.activeApp }));
import { prepareDirectInstagramHistory } from './direct-instagram-preflight.js';
import { resolvePreflightDeviceId } from './preflight-device-id.js';

describe('standalone Instagram history preflight', () => {
  beforeEach(() => { vi.resetAllMocks(); });
  afterEach(() => vi.unstubAllEnvs());
  it('accepts the namespaced Appium device ID and rejects conflicting device identity', () => {
    expect(resolvePreflightDeviceId({ driver: { capabilities: { 'appium:udid': 'ipad' } }, config: {} } as never)).toBe('ipad');
    expect(() => resolvePreflightDeviceId({ driver: { capabilities: { 'appium:udid': 'ipad' } }, config: { deviceUdid: 'phone' } } as never)).toThrow(/differ/);
    expect(resolvePreflightDeviceId({ driver: { capabilities: { 'appium:udid': 'ipad' } }, config: { deviceModel: 'ipad-5th-gen', deviceUdid: 'phone' } } as never)).toBe('ipad');
    expect(() => resolvePreflightDeviceId({ driver: { capabilities: { udid: 'ipad', 'appium:udid': 'phone' } }, config: {} } as never)).toThrow(/conflicting/);
    expect(() => resolvePreflightDeviceId({ driver: { capabilities: {} }, config: { deviceUdid: 'phone' } } as never)).toThrow(/verified device ID/);
  });
  it('stamps only a complete current account inventory after reconciliation', async () => {
    mocks.collect.mockResolvedValue({ coverage: 'complete', inventoryRunId: 'fresh', observations: [{ observationId: 'post-1' }] });
    const vault = { getUnresolvedPublicationAttempt: vi.fn().mockResolvedValue({ attemptId: 'attempt', state: 'submitted_unknown', reservationOwnerToken: 'owner' }),
      reconcileUnknownAttemptFromObservation: vi.fn().mockResolvedValue({ confirmed: true }) };
    const context = { runId: 'run', driver: { capabilities: { udid: 'device' } }, config: { deviceUdid: 'device' },
      videoVault: vault, signal: new AbortController().signal } as never;
    await prepareDirectInstagramHistory(context, '@Profile');
    expect(vault.reconcileUnknownAttemptFromObservation).toHaveBeenCalledWith({ attemptId: 'attempt', ownerToken: 'owner', observationId: 'post-1' });
    expect((context as any)._freshInstagramInventoryRuns.profile).toEqual({ runId: 'run', inventoryRunId: 'fresh' });
    expect(mocks.collect.mock.calls[0]![2]).toMatchObject({ profileId: 'profile', deviceId: 'device' });
    await expect((context as any).refreshInstagramProfileInventory('@PROFILE'))
      .resolves.toEqual({ profileId: 'profile', inventoryRunId: 'fresh' });
    expect(mocks.collect).toHaveBeenCalledTimes(2);
  });
  it('removes an old stamp when the new inventory is incomplete', async () => {
    mocks.collect.mockResolvedValue({ coverage: 'partial', inventoryRunId: 'partial', observations: [] });
    mocks.requireComplete.mockImplementation(() => { throw new Error('partial inventory'); });
    const context = { runId: 'new-run', driver: { capabilities: { udid: 'device' } }, config: { deviceUdid: 'device' },
      videoVault: {}, signal: new AbortController().signal,
      _freshInstagramInventoryRuns: { profile: { runId: 'old-run', inventoryRunId: 'old' } } } as never;
    await expect(prepareDirectInstagramHistory(context, 'profile')).rejects.toThrow('partial inventory');
    expect((context as any)._freshInstagramInventoryRuns.profile).toBeUndefined();
  });
  it('unlocks and retries instead of misreporting account change when device locks during foreground recovery', async () => {
    mocks.collect
      .mockResolvedValueOnce({ coverage: 'partial', reason: 'requires Instagram foreground', inventoryRunId: 'p1', observations: [] })
      .mockResolvedValueOnce({ coverage: 'complete', inventoryRunId: 'ok', observations: [] });
    let locked = false;
    let activeBundle = 'com.iphone11local.wda.xctrunner';
    mocks.activeApp.mockImplementation(async () => ({ bundleId: activeBundle }));
    mocks.detect
      .mockImplementationOnce(async () => { locked = true; return null; })
      .mockResolvedValueOnce('profile');
    const driver = {
      capabilities: { udid: 'device' },
      executeScript: vi.fn(async (cmd: string, args: unknown[]) => {
        if (cmd === 'mobile: isLocked') return locked;
        if (cmd === 'mobile: unlock') { locked = false; return undefined; }
        if (cmd === 'mobile: activateApp') {
          activeBundle = (args[0] as { bundleId: string }).bundleId;
          return undefined;
        }
        return undefined;
      }),
      waitUntil: vi.fn(async (cond: () => Promise<boolean>) => {
        if (!(await cond())) throw new Error('waitUntil timed out');
        return true;
      }),
      getPageSource: vi.fn(async () => '<AppiumAUT/>'),
    };
    const context = { runId: 'run', driver, config: { deviceUdid: 'device' },
      videoVault: { getUnresolvedPublicationAttempt: vi.fn().mockResolvedValue(null) },
      signal: new AbortController().signal, log: vi.fn() } as never;
    await prepareDirectInstagramHistory(context, '@Profile');
    expect(driver.executeScript).toHaveBeenCalledWith('mobile: unlock', []);
    expect(mocks.collect).toHaveBeenCalledTimes(2);
  });
  it.each(['profile', 'different'])('scopes a local page retry to the existing cursor and recovered @%s', async account => {
    vi.stubEnv('LOCAL_IPHONE_EDITION', '1');
    const surface = 'profile-reels-tab';
    const result = { items: [{ postId: 'post', kind: 'video' }], terminalObserved: false, nextCursor: 'next' };
    const readPage = vi.fn().mockRejectedValueOnce(new Error('foreground changed to com.apple.springboard')).mockResolvedValueOnce(result);
    mocks.adapter.mockReturnValue({ readPage });
    mocks.detect.mockResolvedValue(account);
    mocks.activeApp.mockResolvedValueOnce({ bundleId: 'com.apple.springboard' }).mockResolvedValue({ bundleId: 'com.burbn.instagram' });
    const driver = { capabilities: { udid: 'device' }, executeScript: vi.fn().mockResolvedValue(false),
      waitUntil: vi.fn(async (check: () => Promise<boolean>) => { expect(await check()).toBe(true); }),
      getPageSource: vi.fn().mockResolvedValue('<AppiumAUT/>') };
    const context = { runId: 'run', driver, config: { deviceUdid: 'device' },
      videoVault: { getUnresolvedPublicationAttempt: vi.fn().mockResolvedValue(null) },
      signal: new AbortController().signal, log: vi.fn() } as never;
    mocks.collect.mockImplementation(async (_vault, adapter, options) => {
      expect(await adapter.readPage(surface, 'previous', options.signal, true)).toEqual(result);
      return { coverage: 'complete', inventoryRunId: 'same-scan', observations: [] };
    });
    if (account === 'profile') {
      await prepareDirectInstagramHistory(context, 'profile');
      expect(readPage.mock.calls[0]).toEqual(readPage.mock.calls[1]);
      expect(readPage).toHaveBeenCalledTimes(2);
    } else {
      await expect(prepareDirectInstagramHistory(context, 'profile')).rejects.toThrow(/Expected @profile after inventory recovery/);
      expect(readPage).toHaveBeenCalledTimes(1);
    }
    expect(mocks.collect).toHaveBeenCalledTimes(1);
    expect(driver.executeScript).toHaveBeenCalledWith('mobile: activateApp', [{ bundleId: 'com.burbn.instagram' }]);
  });
  it('recovers from an opened Reel only when foreground and exact author match, then retries same cursor', async () => {
    vi.stubEnv('LOCAL_IPHONE_EDITION', '1');
    const reelXml = (author: string) => `<XCUIElementTypeApplication name="Instagram" visible="true" x="0" y="0" width="414" height="896">
      <XCUIElementTypeButton name="back-button" visible="true" enabled="true" x="16" y="48" width="24" height="24"/>
      <XCUIElementTypeCell name="sundial-viewer-video-cell" visible="true" x="0" y="0" width="414" height="896">
        <XCUIElementTypeOther name="Reel by @${author}" visible="true" x="0" y="0" width="414" height="896">
          <XCUIElementTypeOther name="Video progress: 25%" visible="true" x="0" y="800" width="414" height="4"/>
        </XCUIElementTypeOther>
      </XCUIElementTypeCell>
    </XCUIElementTypeApplication>`;
    const result = { items: [{ postId: 'post-1', kind: 'video' }], terminalObserved: false, nextCursor: 'next' };
    const readPage = vi.fn().mockRejectedValueOnce(new Error('foreground changed to com.apple.springboard')).mockResolvedValueOnce(result);
    const readProfile = vi.fn().mockResolvedValue({ handle: 'wexblood3', exactPostCount: 9 });
    mocks.adapter.mockReturnValue({ readPage, readProfile });
    mocks.activeApp.mockResolvedValue({ bundleId: 'com.burbn.instagram' });
    mocks.verifiedProfile.mockReturnValue(true);
    mocks.tapPostBack.mockResolvedValue(undefined);
    const driver = { capabilities: { udid: 'device' }, executeScript: vi.fn().mockResolvedValue(false),
      waitUntil: vi.fn(async (check: () => Promise<boolean>) => { expect(await check()).toBe(true); }),
      getPageSource: vi.fn().mockResolvedValue(reelXml('wexblood3')) };
    const context = { runId: 'run', driver, config: { deviceUdid: 'device' },
      videoVault: { getUnresolvedPublicationAttempt: vi.fn().mockResolvedValue(null) },
      signal: new AbortController().signal, log: vi.fn() } as never;
    mocks.collect.mockImplementation(async (_vault, adapter, options) => {
      expect(await adapter.readPage('profile-reels-tab', 'cur-1', options.signal, true)).toEqual(result);
      return { coverage: 'complete', inventoryRunId: 'same-scan', observations: [] };
    });
    await prepareDirectInstagramHistory(context, 'wexblood3');
    expect(mocks.tapPostBack).toHaveBeenCalledTimes(1);
    expect(mocks.detect).not.toHaveBeenCalled();
    expect(readProfile).toHaveBeenCalledTimes(1);
    expect(readPage).toHaveBeenCalledTimes(2);
    expect(readPage.mock.calls[0]).toEqual(readPage.mock.calls[1]);
  });
  it('refuses Back tap when an opened post belongs to a different author', async () => {
    vi.stubEnv('LOCAL_IPHONE_EDITION', '1');
    const wrongReelXml = `<XCUIElementTypeApplication name="Instagram" visible="true" x="0" y="0" width="414" height="896">
      <XCUIElementTypeButton name="back-button" visible="true" enabled="true" x="16" y="48" width="24" height="24"/>
      <XCUIElementTypeCell name="sundial-viewer-video-cell" visible="true" x="0" y="0" width="414" height="896">
        <XCUIElementTypeOther name="Reel by @other_user" visible="true" x="0" y="0" width="414" height="896">
          <XCUIElementTypeOther name="Video progress: 25%" visible="true" x="0" y="800" width="414" height="4"/>
        </XCUIElementTypeOther>
      </XCUIElementTypeCell>
    </XCUIElementTypeApplication>`;
    const readPage = vi.fn().mockRejectedValueOnce(new Error('requires Instagram foreground'));
    mocks.adapter.mockReturnValue({ readPage });
    mocks.activeApp.mockResolvedValue({ bundleId: 'com.burbn.instagram' });
    const driver = { capabilities: { udid: 'device' }, executeScript: vi.fn().mockResolvedValue(false),
      waitUntil: vi.fn(async (check: () => Promise<boolean>) => { expect(await check()).toBe(true); }),
      getPageSource: vi.fn().mockResolvedValue(wrongReelXml) };
    const context = { runId: 'run', driver, config: { deviceUdid: 'device' },
      videoVault: { getUnresolvedPublicationAttempt: vi.fn().mockResolvedValue(null) },
      signal: new AbortController().signal, log: vi.fn() } as never;
    mocks.collect.mockImplementation(async (_vault, adapter, options) => {
      await adapter.readPage('profile-reels-tab', 'cur-1', options.signal, true);
      return { coverage: 'complete', inventoryRunId: 'same-scan', observations: [] };
    });
    await expect(prepareDirectInstagramHistory(context, 'wexblood3')).rejects.toThrow(/Expected @wexblood3 after inventory recovery, observed @other_user/);
    expect(mocks.tapPostBack).not.toHaveBeenCalled();
    expect(mocks.detect).not.toHaveBeenCalled();
    expect(readPage).toHaveBeenCalledTimes(1);
  });
  it('propagates ambiguous Back control failure without guessing or retrying cursor', async () => {
    vi.stubEnv('LOCAL_IPHONE_EDITION', '1');
    const ambiguousGridXml = `<XCUIElementTypeApplication name="Instagram" visible="true" x="0" y="0" width="414" height="896">
      <XCUIElementTypeCell name="media-cell" visible="true" x="0" y="100" width="414" height="500">
        <XCUIElementTypeButton name="feed-item-header-user-button" label="wexblood3" visible="true" x="12" y="110" width="120" height="30"/>
        <XCUIElementTypeButton name="send-button" visible="true" x="80" y="570" width="30" height="30"/>
      </XCUIElementTypeCell>
    </XCUIElementTypeApplication>`;
    const readPage = vi.fn().mockRejectedValueOnce(new Error('requires Instagram foreground'));
    mocks.adapter.mockReturnValue({ readPage });
    mocks.activeApp.mockResolvedValue({ bundleId: 'com.burbn.instagram' });
    mocks.tapPostBack.mockRejectedValueOnce(new Error('The opened post back button is not confirmed.'));
    const driver = { capabilities: { udid: 'device' }, executeScript: vi.fn().mockResolvedValue(false),
      waitUntil: vi.fn(async (check: () => Promise<boolean>) => { expect(await check()).toBe(true); }),
      getPageSource: vi.fn().mockResolvedValue(ambiguousGridXml) };
    const context = { runId: 'run', driver, config: { deviceUdid: 'device' },
      videoVault: { getUnresolvedPublicationAttempt: vi.fn().mockResolvedValue(null) },
      signal: new AbortController().signal, log: vi.fn() } as never;
    mocks.collect.mockImplementation(async (_vault, adapter, options) => {
      await adapter.readPage('profile-video-grid', 'cur-2', options.signal, true);
      return { coverage: 'complete', inventoryRunId: 'same-scan', observations: [] };
    });
    await expect(prepareDirectInstagramHistory(context, 'wexblood3')).rejects.toThrow(/The opened post back button is not confirmed/);
    expect(mocks.tapPostBack).toHaveBeenCalledTimes(1);
    expect(readPage).toHaveBeenCalledTimes(1);
  });
  it.each([
    { label: 'locked', isLockedResult: true, shouldRecover: true },
    { label: 'unlocked', isLockedResult: false, shouldRecover: false },
    { label: 'unknown', isLockedResult: new Error('wda lock check failed'), shouldRecover: false },
  ])('handles trusted-frame timeout when device lock check is $label', async ({ isLockedResult, shouldRecover }) => {
    vi.stubEnv('LOCAL_IPHONE_EDITION', '1');
    const frameError = new Error('Fast iPad frame streamer did not provide a fresh frame within the retry budget.');
    const result = { items: [{ postId: 'post-1', kind: 'video' }], terminalObserved: false, nextCursor: 'next' };
    const readPage = vi.fn().mockRejectedValueOnce(frameError).mockResolvedValueOnce(result);
    mocks.adapter.mockReturnValue({ readPage });
    mocks.detect.mockResolvedValue('wexblood3');
    mocks.activeApp.mockResolvedValue({ bundleId: 'com.burbn.instagram' });
    let locked = isLockedResult === true;
    const driver = {
      capabilities: { udid: 'device' },
      executeScript: vi.fn(async (cmd: string) => {
        if (cmd === 'mobile: isLocked') {
          if (isLockedResult instanceof Error) throw isLockedResult;
          return locked;
        }
        if (cmd === 'mobile: unlock') { locked = false; return undefined; }
        return undefined;
      }),
      waitUntil: vi.fn(async (check: () => Promise<boolean>) => { expect(await check()).toBe(true); }),
      getPageSource: vi.fn().mockResolvedValue('<AppiumAUT/>'),
    };
    const context = { runId: 'run', driver, config: { deviceUdid: 'device' },
      videoVault: { getUnresolvedPublicationAttempt: vi.fn().mockResolvedValue(null) },
      signal: new AbortController().signal, log: vi.fn() } as never;
    mocks.collect.mockImplementation(async (_vault, adapter, options) => {
      expect(await adapter.readPage('profile-reels-tab', 'cur-1', options.signal, true)).toEqual(result);
      return { coverage: 'complete', inventoryRunId: 'same-scan', observations: [] };
    });
    if (shouldRecover) {
      await prepareDirectInstagramHistory(context, 'wexblood3');
      expect(driver.executeScript).toHaveBeenCalledWith('mobile: unlock', []);
      expect(readPage).toHaveBeenCalledTimes(2);
      expect(readPage.mock.calls[0]).toEqual(readPage.mock.calls[1]);
    } else {
      await expect(prepareDirectInstagramHistory(context, 'wexblood3')).rejects.toThrow(frameError.message);
      expect(driver.executeScript).not.toHaveBeenCalledWith('mobile: unlock', []);
      expect(readPage).toHaveBeenCalledTimes(1);
    }
  });
  it('propagates cancellation during locked-frame recovery without unlocking or retrying', async () => {
    vi.stubEnv('LOCAL_IPHONE_EDITION', '1');
    const controller = new AbortController();
    const frameError = new Error('Fast iPad frame streamer did not provide a fresh frame within the retry budget.');
    const readPage = vi.fn().mockImplementationOnce(async () => {
      controller.abort(new Error('cancelled'));
      throw frameError;
    });
    mocks.adapter.mockReturnValue({ readPage });
    const driver = { capabilities: { udid: 'device' }, executeScript: vi.fn(), waitUntil: vi.fn(), getPageSource: vi.fn() };
    const context = { runId: 'run', driver, config: { deviceUdid: 'device' },
      videoVault: { getUnresolvedPublicationAttempt: vi.fn().mockResolvedValue(null) },
      signal: controller.signal, log: vi.fn() } as never;
    mocks.collect.mockImplementation(async (_vault, adapter, options) => {
      await adapter.readPage('profile-reels-tab', 'cur-1', options.signal, true);
      return { coverage: 'complete', inventoryRunId: 'same-scan', observations: [] };
    });
    await expect(prepareDirectInstagramHistory(context, 'wexblood3')).rejects.toThrow(/cancelled/);
    expect(driver.executeScript).not.toHaveBeenCalled();
    expect(readPage).toHaveBeenCalledTimes(1);
  });
});
