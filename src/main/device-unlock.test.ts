import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Driver } from './scenarios/context.js';
import { dismissSystemAlertSafely, ensureDeviceUnlocked } from './device-unlock.js';

afterEach(() => vi.unstubAllGlobals());

describe('ensureDeviceUnlocked', () => {
  it('uses the configured iPad WDA endpoint and labels the device correctly', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      json: async () => ({ value: false }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const driver = {
      capabilities: { 'appium:webDriverAgentUrl': 'http://127.0.0.1:8100' },
      isLocked: async () => true,
      $: async () => ({ isExisting: async () => false }),
    } as unknown as Driver;
    const messages: string[] = [];

    await expect(ensureDeviceUnlocked(driver, {
      wdaUrl: 'http://192.168.1.39:8100',
      deviceLabel: 'iPad',
      log: (_level, message) => messages.push(message),
    })).resolves.toBe(true);

    expect(fetchMock).toHaveBeenCalledWith(
      'http://192.168.1.39:8100/wda/locked',
      expect.objectContaining({ method: 'GET' }),
    );
    expect(messages.join('\n')).toContain('iPad');
    expect(messages.join('\n')).not.toContain('Телефон');
  });

  it('unlocks a passcode-free Home-button iPhone via direct /wda/unlock before falling back to double Home press', async () => {
    let unlockCalled = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/wda/unlock') && init?.method === 'POST') {
        unlockCalled = true;
        return { json: async () => ({ value: null }) };
      }
      if (url.endsWith('/wda/locked')) {
        return { json: async () => ({ value: !unlockCalled }) };
      }
      if (url.endsWith('/status')) {
        return { json: async () => ({ value: { sessionId: 'wda-sess-1' } }) };
      }
      return { json: async () => ({ value: null }) };
    });
    vi.stubGlobal('fetch', fetchMock);
    const driver = {
      capabilities: { 'appium:webDriverAgentUrl': 'http://127.0.0.1:8100' },
      isLocked: async () => !unlockCalled,
      $: async () => ({ isExisting: async () => false }),
    } as unknown as Driver;

    await expect(ensureDeviceUnlocked(driver, {
      wdaUrl: 'http://127.0.0.1:8100',
      deviceLabel: 'iPhone',
      passcode: '',
    })).resolves.toBe(true);

    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:8100/wda/unlock',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('falls back to mobile: unlock and double Home press when direct WDA unlock leaves passcode-free iPhone locked', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('direct WDA down')));
    let homePresses = 0;
    let locked = true;
    const executeScript = vi.fn(async (script: string, args?: Array<{ name?: string }>) => {
      if (script === 'mobile: pressButton' && args?.[0]?.name === 'home') {
        homePresses += 1;
        if (homePresses >= 2) locked = false;
      }
    });
    const driver = {
      capabilities: {},
      isLocked: async () => locked,
      executeScript,
      getWindowSize: async () => ({ width: 414, height: 736 }),
      $: async () => ({ isExisting: async () => false }),
    } as unknown as Driver;

    await expect(ensureDeviceUnlocked(driver, {
      deviceLabel: 'iPhone',
      passcode: '',
    })).resolves.toBe(true);
    expect(executeScript).toHaveBeenCalledWith('mobile: unlock', []);
    expect(homePresses).toBe(2);
  });

  it('wakes an unlocked but pitch-black asleep display when all XML elements have visible="false"', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    const executeScript = vi.fn().mockResolvedValue(undefined);
    const driver = {
      capabilities: {},
      isLocked: async () => false,
      getPageSource: async () => '<XCUIElementTypeApplication bundleId="com.apple.springboard"><XCUIElementTypeWindow visible="false"/></XCUIElementTypeApplication>',
      executeScript,
      $: async () => ({ isExisting: async () => false }),
    } as unknown as Driver;

    await expect(ensureDeviceUnlocked(driver, { deviceLabel: 'iPhone', passcode: '' })).resolves.toBe(true);
    expect(executeScript).toHaveBeenCalledWith('mobile: pressButton', [{ name: 'home' }]);
  });
});

describe('dismissSystemAlertSafely', () => {
  it('clicks Close/Закрыть on iOS Low Battery alert and never clicks Low Power Mode or acceptAlert', async () => {
    const lowPowerClick = vi.fn().mockResolvedValue(undefined);
    const closeClick = vi.fn().mockResolvedValue(undefined);
    const acceptAlert = vi.fn().mockResolvedValue(undefined);

    const driver = {
      isAlertOpen: async () => true,
      getAlertText: async () => 'Низкий уровень заряда. Осталось 20% заряда аккумулятора.',
      $$: async () => [
        {
          isDisplayed: async () => true,
          getAttribute: async (attr: string) => (attr === 'label' ? 'Режим энергосбережения' : null),
          click: lowPowerClick,
        },
        {
          isDisplayed: async () => true,
          getAttribute: async (attr: string) => (attr === 'label' ? 'Закрыть' : null),
          click: closeClick,
        },
      ],
      $: async () => ({ isDisplayed: async () => false }),
      acceptAlert,
      dismissAlert: vi.fn().mockResolvedValue(undefined),
    } as unknown as Driver;

    const result = await dismissSystemAlertSafely(driver);
    expect(result).toMatchObject({ dismissed: true, buttonLabel: 'Закрыть' });
    expect(closeClick).toHaveBeenCalledTimes(1);
    expect(lowPowerClick).not.toHaveBeenCalled();
    expect(acceptAlert).not.toHaveBeenCalled();
  });

  it('never calls acceptAlert fallback for English Low Battery alerts when no button list is exposed', async () => {
    const acceptAlert = vi.fn().mockResolvedValue(undefined);
    const dismissAlert = vi.fn().mockResolvedValue(undefined);
    const driver = {
      isAlertOpen: async () => true,
      getAlertText: async () => 'Low Battery. 10% of battery remaining',
      $$: async () => [],
      $: async () => ({ isDisplayed: async () => false }),
      acceptAlert,
      dismissAlert,
    } as unknown as Driver;

    const result = await dismissSystemAlertSafely(driver, { allowAcceptFallback: true });
    expect(result).toMatchObject({ dismissed: true, buttonLabel: 'dismissAlert' });
    expect(dismissAlert).toHaveBeenCalledTimes(1);
    expect(acceptAlert).not.toHaveBeenCalled();
  });
});
