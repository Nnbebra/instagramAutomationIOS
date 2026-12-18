import { describe, expect, it, vi } from 'vitest';
import {
  findConfiguredProfileSelector,
  normalizeProfileHandle,
} from './scenarios/account-switcher.js';
import { rotateIpViaAirplaneMode } from './airplane-mode.js';
import type { ScenarioContext } from './scenarios/context.js';

describe('Account Switcher & Airplane Mode IP Rotation', () => {
  describe('normalizeProfileHandle', () => {
    it('strips leading @ symbols and trims spaces', () => {
      expect(normalizeProfileHandle('@wexblood007')).toBe('wexblood007');
      expect(normalizeProfileHandle('@@wexbloodsoftware1 ')).toBe('wexbloodsoftware1');
      expect(normalizeProfileHandle('wexblood676767')).toBe('wexblood676767');
    });
  });

  describe('findConfiguredProfileSelector', () => {
    it('matches exact profile handle case-insensitively', () => {
      const selectors = [
        '-ios predicate string:type == "XCUIElementTypeButton" AND name BEGINSWITH "Профиль (INSTAGRAM), wexblood007"',
        '-ios predicate string:type == "XCUIElementTypeButton" AND name BEGINSWITH "Профиль (INSTAGRAM), wexbloodsoftware1"',
      ];

      expect(findConfiguredProfileSelector(selectors, '@wexblood007')).toBe(selectors[0]);
      expect(findConfiguredProfileSelector(selectors, 'wexbloodsoftware1')).toBe(selectors[1]);
      expect(findConfiguredProfileSelector(selectors, 'nonexistent')).toBeNull();
    });
  });

  describe('rotateIpViaAirplaneMode', () => {
    it('gracefully handles missing switch or simulated environment', async () => {
      const mockDriver: any = {
        executeScript: vi.fn().mockResolvedValue(undefined),
        $: vi.fn().mockReturnValue({
          isExisting: vi.fn().mockResolvedValue(false),
          isDisplayed: vi.fn().mockResolvedValue(false),
          getText: vi.fn().mockResolvedValue(''),
        }),
        activateApp: vi.fn().mockResolvedValue(undefined),
        performActions: vi.fn().mockResolvedValue(undefined),
        releaseActions: vi.fn().mockResolvedValue(undefined),
      };

      const mockContext: any = {
        driver: mockDriver,
        signal: new AbortController().signal,
        config: { bundleId: 'com.burbn.instagram', activeProfileId: 'test_user' },
        log: vi.fn(),
      };

      const result = await rotateIpViaAirplaneMode(mockContext as ScenarioContext, {
        airplaneHoldSeconds: 0,
        reconnectWaitSeconds: 0,
        skipExternalIpResolution: true,
      });

      expect(mockDriver.activateApp).toHaveBeenCalledWith('com.cyberghostsrl.cyberghostvpn');
      expect(result.durationMs).toBeGreaterThanOrEqual(0);
    });
  });
});
