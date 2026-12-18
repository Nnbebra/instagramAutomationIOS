import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  openControlCenter,
  closeControlCenter,
  setIosScreenBrightness,
  enableIosDeviceEcoMode,
  restoreIosDeviceNormalMode,
  sleepAndLockIosDevice,
  getIosEcoState,
  resetIosEcoStateForTest,
  directWdaLock,
} from './ios-device-eco-service.js';
import type { Driver } from './scenarios/context.js';

describe('ios-device-eco-service', () => {
  let mockDriver: any;
  let actionsPerformed: any[];

  beforeEach(() => {
    resetIosEcoStateForTest();
    actionsPerformed = [];

    mockDriver = {
      getWindowSize: vi.fn().mockResolvedValue({ width: 414, height: 736 }),
      performActions: vi.fn().mockImplementation(async (acts: any[]) => {
        actionsPerformed.push(...acts);
      }),
      releaseActions: vi.fn().mockResolvedValue(undefined),
      executeScript: vi.fn().mockResolvedValue(undefined),
      $: vi.fn().mockResolvedValue({
        isExisting: vi.fn().mockResolvedValue(false),
        isDisplayed: vi.fn().mockResolvedValue(false),
        adjustToNormalizedSliderPosition: vi.fn().mockResolvedValue(undefined),
        setValue: vi.fn().mockResolvedValue(undefined),
      }),
      lock: vi.fn().mockResolvedValue(undefined),
    };
  });

  describe('openControlCenter and closeControlCenter', () => {
    it('uses bottom-up gesture for iPhone 7 Plus / Home button models', async () => {
      const ok = await openControlCenter(mockDriver as Driver, { deviceModel: 'iphone-7-plus' });
      expect(ok).toBe(true);
      expect(mockDriver.performActions).toHaveBeenCalled();

      const lastCall = actionsPerformed[0];
      expect(lastCall.id).toBe('open_cc_phone');
      // Starts near bottom (height - 2) and moves to height * 0.45
      const moves = lastCall.actions.filter((a: any) => a.type === 'pointerMove');
      expect(moves[0].y).toBe(734);
      expect(moves[1].y).toBe(Math.round(736 * 0.45));
    });

    it('uses top-right corner swipe for iPhone 11 Pro Max (414x896 Face ID) instead of bottom Home Indicator', async () => {
      mockDriver.getWindowSize.mockResolvedValue({ width: 414, height: 896 });
      const ok = await openControlCenter(mockDriver as Driver, { deviceModel: 'iphone-7-plus' });
      expect(ok).toBe(true);

      const lastCall = actionsPerformed[0];
      expect(lastCall.id).toBe('open_cc_faceid_phone');
      const moves = lastCall.actions.filter((a: any) => a.type === 'pointerMove');
      expect(moves[0].x).toBe(Math.round(414 * 0.90));
      expect(moves[0].y).toBe(8);
    });

    it('uses top-right corner swipe for iPad models', async () => {
      mockDriver.getWindowSize.mockResolvedValue({ width: 768, height: 1024 });
      const ok = await openControlCenter(mockDriver as Driver, { deviceModel: 'ipad-5th-gen' });
      expect(ok).toBe(true);

      const lastCall = actionsPerformed[0];
      expect(lastCall.id).toBe('open_cc_tablet');
      const moves = lastCall.actions.filter((a: any) => a.type === 'pointerMove');
      expect(moves[0].x).toBe(Math.round(768 * 0.95));
      expect(moves[0].y).toBe(2);
    });

    it('closes Control Center on iPhone via safe top margin tap', async () => {
      await closeControlCenter(mockDriver as Driver, { deviceModel: 'iphone-7-plus' });
      expect(mockDriver.performActions).toHaveBeenCalled();
      const lastCall = actionsPerformed[actionsPerformed.length - 1];
      expect(lastCall.id).toBe('close_cc_phone');
    });

    it('closes Control Center on iPad by tapping outside drawer', async () => {
      mockDriver.getWindowSize.mockResolvedValue({ width: 768, height: 1024 });
      await closeControlCenter(mockDriver as Driver, { deviceModel: 'ipad-5th-gen' });
      expect(mockDriver.performActions).toHaveBeenCalled();
      const lastCall = actionsPerformed[actionsPerformed.length - 1];
      expect(lastCall.id).toBe('close_cc_tablet');
    });
  });

  describe('setIosScreenBrightness', () => {
    it('uses native slider element if found and displayed', async () => {
      const mockSlider = {
        isExisting: vi.fn().mockResolvedValue(true),
        isDisplayed: vi.fn().mockResolvedValue(true),
        adjustToNormalizedSliderPosition: vi.fn().mockResolvedValue(undefined),
      };
      mockDriver.$.mockResolvedValue(mockSlider);

      const success = await setIosScreenBrightness(mockDriver as Driver, 0.0);
      expect(success).toBe(true);
      expect(mockSlider.adjustToNormalizedSliderPosition).toHaveBeenCalledWith(0.0);
      expect(getIosEcoState().currentBrightnessRatio).toBe(0.0);
      expect(getIosEcoState().lastAdjustedAt).not.toBeNull();
    });

    it('falls back to coordinate drag when native slider element is missing', async () => {
      // Element returns not existing
      mockDriver.$.mockResolvedValue({
        isExisting: vi.fn().mockResolvedValue(false),
        isDisplayed: vi.fn().mockResolvedValue(false),
      });

      const success = await setIosScreenBrightness(mockDriver as Driver, 0.0);
      expect(success).toBe(true);
      // Fallback action should be performed
      const dragAction = actionsPerformed.find((a: any) => a.id === 'drag_brightness_slider');
      expect(dragAction).toBeDefined();
      expect(getIosEcoState().currentBrightnessRatio).toBe(0.0);
    });

    it('clamps ratio within [0.0, 1.0]', async () => {
      await setIosScreenBrightness(mockDriver as Driver, -0.5);
      expect(getIosEcoState().currentBrightnessRatio).toBe(0.0);

      await setIosScreenBrightness(mockDriver as Driver, 1.8);
      expect(getIosEcoState().currentBrightnessRatio).toBe(1.0);
    });
  });

  describe('enableIosDeviceEcoMode and restoreIosDeviceNormalMode', () => {
    it('enables eco mode with 0% brightness and sets isEcoActive to true', async () => {
      const ok = await enableIosDeviceEcoMode(mockDriver as Driver);
      expect(ok).toBe(true);
      const state = getIosEcoState();
      expect(state.isEcoActive).toBe(true);
      expect(state.currentBrightnessRatio).toBe(0.0);
    });

    it('restores normal mode with default 35% brightness and sets isEcoActive to false', async () => {
      await enableIosDeviceEcoMode(mockDriver as Driver);
      expect(getIosEcoState().isEcoActive).toBe(true);

      const ok = await restoreIosDeviceNormalMode(mockDriver as Driver, 0.35);
      expect(ok).toBe(true);
      const state = getIosEcoState();
      expect(state.isEcoActive).toBe(false);
      expect(state.currentBrightnessRatio).toBe(0.35);
    });
  });

  describe('sleepAndLockIosDevice', () => {
    it('restores brightness first, then calls lock and updates state', async () => {
      const ok = await sleepAndLockIosDevice(mockDriver as Driver, { normalBrightness: 0.40 });
      expect(ok).toBe(true);
      expect(mockDriver.lock).toHaveBeenCalled();
      const state = getIosEcoState();
      expect(state.deviceLocked).toBe(true);
      expect(state.currentBrightnessRatio).toBe(0.40);
    });

    it('falls back to mobile: lock script if driver.lock is not a function', async () => {
      delete mockDriver.lock;
      const ok = await sleepAndLockIosDevice(mockDriver as Driver);
      expect(ok).toBe(true);
      expect(mockDriver.executeScript).toHaveBeenCalledWith('mobile: lock', [{ seconds: 0 }]);
      expect(getIosEcoState().deviceLocked).toBe(true);
    });
  });

  describe('directWdaLock', () => {
    it('sends POST /wda/lock and returns true when fetch succeeds', async () => {
      const mockFetch = vi.fn().mockResolvedValue({ ok: true, status: 200 });
      vi.stubGlobal('fetch', mockFetch);

      const ok = await directWdaLock('http://127.0.0.1:8100');
      expect(ok).toBe(true);
      expect(mockFetch).toHaveBeenCalledWith(
        'http://127.0.0.1:8100/wda/lock',
        expect.objectContaining({ method: 'POST' }),
      );
      expect(getIosEcoState().deviceLocked).toBe(true);
      vi.unstubAllGlobals();
    });

    it('returns false gracefully when fetch throws', async () => {
      const mockFetch = vi.fn().mockRejectedValue(new Error('Connection refused'));
      vi.stubGlobal('fetch', mockFetch);

      const ok = await directWdaLock('http://127.0.0.1:8100');
      expect(ok).toBe(false);
      vi.unstubAllGlobals();
    });
  });

  describe('applyDirectIosEco', () => {
    it('executes full Eco ON flow (popToRoot, brightness 0%, dark mode, white point ON, auto-brightness OFF)', async () => {
      const { applyDirectIosEco } = await import('./ios-device-eco-service.js');
      const fetchCalls: Array<{ url: string; method?: string; body?: any }> = [];

      const mockFetch = vi.fn().mockImplementation(async (url: string, opts?: any) => {
        const path = String(url).replace('http://127.0.0.1:8100', '');
        const body = opts?.body ? JSON.parse(opts.body) : null;
        fetchCalls.push({ url: path, method: opts?.method ?? 'GET', body });

        if (path === '/status') {
          return { ok: true, json: async () => ({ value: { ready: true }, sessionId: 'test-session-1' }) };
        }
        if (path === '/wda/locked') {
          return { ok: true, json: async () => ({ value: false }) };
        }
        if (path.includes('/element')) {
          return { ok: true, json: async () => ({ value: { ELEMENT: 'mock-elem-id' } }) };
        }
        if (path.includes('/attribute/value')) {
          // Return '0' (switch is currently off)
          return { ok: true, json: async () => ({ value: '0' }) };
        }
        return { ok: true, json: async () => ({ value: true }) };
      });

      vi.stubGlobal('fetch', mockFetch);

      const res = await applyDirectIosEco('http://127.0.0.1:8100', true);
      expect(res.success).toBe(true);
      expect(res.message).toContain('Режим «ЭКО» успешно применён');
      expect(getIosEcoState().isEcoActive).toBe(true);
      expect(getIosEcoState().currentBrightnessRatio).toBe(0.0);

      // Verify home button was pressed
      const homeCall = fetchCalls.find(c => c.url.includes('/wda/pressButton') && c.body?.name === 'home');
      expect(homeCall).toBeDefined();

      vi.unstubAllGlobals();
    });

    it('executes full Normal Mode flow (popToRoot, brightness 50%, light mode, white point OFF, auto-brightness ON)', async () => {
      const { applyDirectIosEco } = await import('./ios-device-eco-service.js');
      const mockFetch = vi.fn().mockImplementation(async (url: string) => {
        const path = String(url).replace('http://127.0.0.1:8100', '');
        if (path === '/status') {
          return { ok: true, json: async () => ({ value: { ready: true }, sessionId: 'test-session-2' }) };
        }
        if (path === '/wda/locked') {
          return { ok: true, json: async () => ({ value: false }) };
        }
        if (path.includes('/element')) {
          return { ok: true, json: async () => ({ value: { ELEMENT: 'mock-elem-id' } }) };
        }
        if (path.includes('/attribute/value')) {
          // Return '1' (switch currently ON, should be turned OFF)
          return { ok: true, json: async () => ({ value: '1' }) };
        }
        return { ok: true, json: async () => ({ value: true }) };
      });

      vi.stubGlobal('fetch', mockFetch);

      const res = await applyDirectIosEco('http://127.0.0.1:8100', false, { normalRatio: 0.50 });
      expect(res.success).toBe(true);
      expect(res.message).toContain('Обычный режим успешно восстановлен');
      expect(getIosEcoState().isEcoActive).toBe(false);
      expect(getIosEcoState().currentBrightnessRatio).toBe(0.50);

      vi.unstubAllGlobals();
    });
  });
});
