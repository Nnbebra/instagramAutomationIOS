export interface ActiveAppInfo {
  bundleId?: string;
  name?: string;
  pid?: number;
}

export interface ActivationResult {
  previousBundleId: string;
  targetBundleId: string;
  activated: boolean;
}

export interface ActiveAppDriver {
  sessionId?: string;
  executeScript?(command: string, args: unknown[]): Promise<unknown>;
  activateApp?(bundleId: string): Promise<unknown>;
  waitUntil(
    condition: () => Promise<boolean>,
    options: { timeout: number; timeoutMsg: string },
  ): Promise<unknown>;
}

export async function activeAppInfo(driver: ActiveAppDriver): Promise<ActiveAppInfo> {
  try {
    if (typeof driver.executeScript === 'function') {
      const value = await driver.executeScript('mobile: activeAppInfo', []);
      return value && typeof value === 'object' ? (value as ActiveAppInfo) : {};
    }
  } catch {}
  return {};
}

/** Wait for transient system overlays to clear before allowing a device gesture. */
export async function waitForInstagramForeground(driver: ActiveAppDriver, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  do {
    if ((await activeAppInfo(driver)).bundleId === 'com.burbn.instagram') return;
    if (Date.now() >= deadline) break;
    await new Promise(resolve => setTimeout(resolve, 500));
  } while (Date.now() < deadline);
  throw new Error('Instagram is not foregrounded; no device gesture was sent.');
}

export async function activateAppBundle(
  driver: ActiveAppDriver,
  targetBundleId: string,
  udid?: string,
): Promise<void> {
  // Check if target app is already active in foreground
  const current = await activeAppInfo(driver);
  if (current.bundleId === targetBundleId) {
    return;
  }

  // 1. Try Appium native activateApp first (smooth foreground switch without restarting)
  try {
    if (typeof driver.activateApp === 'function') {
      await driver.activateApp(targetBundleId);
      return;
    }
  } catch {}

  // The local edition must use its owned Appium session, never a legacy device ID.
  if (process.env.LOCAL_IPHONE_EDITION === '1') {
    if (typeof driver.executeScript !== 'function') throw new Error('Local iPhone activation requires Appium.');
    await driver.executeScript('mobile: activateApp', [{ bundleId: targetBundleId }]);
    return;
  }

  // 2. Fallback to tidevice launch only if native activateApp is unavailable or failed
  try {
    if (!process.env.VITEST && process.env.NODE_ENV !== 'test') {
      const targetUdid = udid?.trim() || process.env.DEVICE_UDID || '28524b0cfd99874281c1f9cc998870c9f4137c2c';
      const { execSync } = await import('node:child_process');
      const tideviceCmd = process.platform === 'win32' ? 'py -m tidevice' : 'tidevice';
      execSync(`${tideviceCmd} -u ${targetUdid} launch ${targetBundleId}`, {
        windowsHide: true,
        timeout: 8_000,
      });
    }
  } catch {}
}

export async function terminateAppBundle(
  driver: ActiveAppDriver,
  targetBundleId: string,
  udid?: string,
): Promise<boolean> {
  // 1. Try Appium executeScript mobile: terminateApp
  try {
    if (typeof driver.executeScript === 'function') {
      await driver.executeScript('mobile: terminateApp', [{ bundleId: targetBundleId }]);
      return true;
    }
  } catch {}

  // 2. Try native driver.terminateApp if exposed
  try {
    const driverWithTerm = driver as unknown as { terminateApp?: (bundleId: string) => Promise<boolean> };
    if (typeof driverWithTerm.terminateApp === 'function') {
      await driverWithTerm.terminateApp(targetBundleId);
      return true;
    }
  } catch {}

  if (process.env.LOCAL_IPHONE_EDITION === '1') return false;

  // 3. Fallback to tidevice kill on Windows/Linux if running in live environment
  try {
    if (!process.env.VITEST && process.env.NODE_ENV !== 'test') {
      const targetUdid = udid?.trim() || process.env.DEVICE_UDID || '28524b0cfd99874281c1f9cc998870c9f4137c2c';
      const { execSync } = await import('node:child_process');
      const tideviceCmd = process.platform === 'win32' ? 'py -m tidevice' : 'tidevice';
      execSync(`${tideviceCmd} -u ${targetUdid} kill ${targetBundleId}`, {
        windowsHide: true,
        timeout: 8_000,
      });
      return true;
    }
  } catch {}

  return false;
}

export async function clearDevicePasteboard(driver: ActiveAppDriver): Promise<void> {
  try {
    const caps = (driver as any)?.capabilities || {};
    const isRealDevice = Boolean(caps.udid || caps.realDevice || caps['appium:udid']);
    if (isRealDevice) {
      return; // Apple prohibits mobile: setPasteboard on physical iOS devices
    }
    if (typeof driver.executeScript === 'function') {
      await driver.executeScript('mobile: setPasteboard', [{ content: '' }]);
    }
  } catch {}
}

export async function ensureTargetApp(
  driver: ActiveAppDriver,
  targetBundleId: string,
): Promise<ActivationResult> {
  const before = await activeAppInfo(driver);
  const previousBundleId = before.bundleId ?? 'unknown';
  if (previousBundleId === targetBundleId) {
    return { previousBundleId, targetBundleId, activated: false };
  }

  await activateAppBundle(driver, targetBundleId);

  try {
    await driver.waitUntil(
      async () => {
        const info = await activeAppInfo(driver);
        return info.bundleId === targetBundleId || (process.env.LOCAL_IPHONE_EDITION !== '1' && !info.bundleId);
      },
      {
        timeout: 5_000,
        timeoutMsg: `Target app launch check timeout: ${targetBundleId}`,
      },
    );
  } catch (error) {
    if (process.env.LOCAL_IPHONE_EDITION === '1') throw error;
    // Best-effort check for the legacy edition.
  }
  return { previousBundleId, targetBundleId, activated: true };
}
