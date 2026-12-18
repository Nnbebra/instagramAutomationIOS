import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearDevicePasteboard,
  ensureTargetApp,
  waitForInstagramForeground,
  terminateAppBundle,
  type ActiveAppDriver,
} from './target-app-activator.js';

function driverWithApps(apps: string[]): ActiveAppDriver {
  let index = 0;
  const executeScript = vi.fn(async (command: string) => {
    if (command === 'mobile: activeAppInfo') return { bundleId: apps[Math.min(index, apps.length - 1)] };
    if (command === 'mobile: activateApp') index += 1;
    return null;
  });
  return {
    executeScript,
    waitUntil: async condition => {
      if (!(await condition())) throw new Error('condition was not met');
    },
  };
}

afterEach(() => vi.unstubAllEnvs());

describe('ensureTargetApp', () => {
  it('waits for a transient foreground interruption and fails closed if it persists', async () => {
    const executeScript = vi.fn().mockResolvedValueOnce({ bundleId: 'com.apple.springboard' })
      .mockResolvedValueOnce({ bundleId: 'com.burbn.instagram' });
    const driver = { executeScript, waitUntil: vi.fn() } as unknown as ActiveAppDriver;
    await expect(waitForInstagramForeground(driver, 1500)).resolves.toBeUndefined();
    expect(executeScript).toHaveBeenCalledTimes(2);
    executeScript.mockResolvedValue({ bundleId: 'com.apple.springboard' });
    await expect(waitForInstagramForeground(driver, 0)).rejects.toThrow('no device gesture was sent');
  });
  it('does not relaunch an already active target app', async () => {
    const driver = driverWithApps(['com.burbn.instagram']);
    const result = await ensureTargetApp(driver, 'com.burbn.instagram');
    expect(result.activated).toBe(false);
  });

  it('activates Instagram from SpringBoard', async () => {
    const driver = driverWithApps(['com.apple.springboard', 'com.burbn.instagram']);
    const result = await ensureTargetApp(driver, 'com.burbn.instagram');
    expect(result).toMatchObject({
      previousBundleId: 'com.apple.springboard',
      targetBundleId: 'com.burbn.instagram',
      activated: true,
    });
  });

  it('activates through the local Appium session without a legacy device fallback', async () => {
    vi.stubEnv('LOCAL_IPHONE_EDITION', '1');
    const driver = driverWithApps(['com.apple.springboard', 'com.burbn.instagram']);
    const result = await ensureTargetApp(driver, 'com.burbn.instagram');
    expect(result.activated).toBe(true);
    expect(driver.executeScript).toHaveBeenCalledWith('mobile: activateApp', [{ bundleId: 'com.burbn.instagram' }]);
  });

  it('fails closed when local activation fails or cannot be verified', async () => {
    vi.stubEnv('LOCAL_IPHONE_EDITION', '1');
    const driver = { executeScript: vi.fn(async (command: string) => {
      if (command === 'mobile: activateApp') throw new Error('local activation failed');
      return {};
    }), waitUntil: vi.fn() } as unknown as ActiveAppDriver;
    await expect(ensureTargetApp(driver, 'com.burbn.instagram')).rejects.toThrow('local activation failed');
    const noInfo = { executeScript: vi.fn(async () => ({})), waitUntil: vi.fn(async (condition: () => Promise<boolean>) => { if (!(await condition())) throw new Error('unverified'); }) } as unknown as ActiveAppDriver;
    await expect(ensureTargetApp(noInfo, 'com.burbn.instagram')).rejects.toThrow('unverified');
  });

  it('never falls back to a different device when local termination fails', async () => {
    vi.stubEnv('LOCAL_IPHONE_EDITION', '1');
    const driver = { executeScript: vi.fn().mockRejectedValue(new Error('failed')), waitUntil: vi.fn() } as unknown as ActiveAppDriver;
    expect(await terminateAppBundle(driver, 'com.burbn.instagram')).toBe(false);
  });

  it('terminates app bundle cleanly using mobile: terminateApp', async () => {
    const executeScript = vi.fn().mockResolvedValue(true);
    const driver = { executeScript, waitUntil: vi.fn() } as unknown as ActiveAppDriver;
    const ok = await terminateAppBundle(driver, 'com.burbn.instagram');
    expect(ok).toBe(true);
    expect(executeScript).toHaveBeenCalledWith('mobile: terminateApp', [{ bundleId: 'com.burbn.instagram' }]);
  });

  it('clears device pasteboard using mobile: setPasteboard', async () => {
    const executeScript = vi.fn().mockResolvedValue(true);
    const driver = { executeScript, waitUntil: vi.fn() } as unknown as ActiveAppDriver;
    await clearDevicePasteboard(driver);
    expect(executeScript).toHaveBeenCalledWith('mobile: setPasteboard', [{ content: '' }]);
  });
});
