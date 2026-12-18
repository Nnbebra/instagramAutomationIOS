import { describe, expect, it, vi } from 'vitest';
import { normalizeRunConfig } from './config.js';
import type { ScenarioContext } from './scenarios/context.js';
import { UiWatchdogTimeoutError, withUiWatchdog } from './ui-watchdog.js';

function contextWithDriver(executeScript: ReturnType<typeof vi.fn>): ScenarioContext {
  return {
    driver: { executeScript } as unknown as ScenarioContext['driver'],
    config: normalizeRunConfig(null),
    runId: 'watchdog-test',
    screenshotsDirectory: '',
    signal: new AbortController().signal,
    random: () => 0.5,
    log: vi.fn(),
  };
}

describe('UI watchdog', () => {
  it('returns a responsive WDA operation without recovery', async () => {
    const executeScript = vi.fn().mockResolvedValue(undefined);
    await expect(withUiWatchdog(
      contextWithDriver(executeScript),
      'responsive action',
      async () => 'ok',
      10,
    )).resolves.toBe('ok');
    expect(executeScript).not.toHaveBeenCalled();
  });

  it('terminates and reactivates Instagram after a command timeout', async () => {
    const executeScript = vi.fn().mockResolvedValue(undefined);
    const context = contextWithDriver(executeScript);
    await expect(withUiWatchdog(
      context,
      'stuck swipe',
      () => new Promise<never>(() => undefined),
      5,
    )).rejects.toBeInstanceOf(UiWatchdogTimeoutError);
    expect(executeScript).toHaveBeenNthCalledWith(1, 'mobile: terminateApp', [{ bundleId: 'com.burbn.instagram' }]);
    expect(executeScript).toHaveBeenNthCalledWith(2, 'mobile: activateApp', [{ bundleId: 'com.burbn.instagram' }]);
  });
});
