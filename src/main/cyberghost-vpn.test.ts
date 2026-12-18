import { describe, expect, it, vi } from 'vitest';
import {
  CYBERGHOST_BUNDLE_ID,
  DEFAULT_ACCOUNT_VPN_MAP,
  getCityKeywords,
  getOrAssignVpnServer,
  restartCyberGhostApp,
  rotateVpnForProfile,
  rotateVpnViaSwapAccount,
} from './cyberghost-vpn.js';
import type { ScenarioContext } from './scenarios/context.js';

describe('CyberGhost VPN Module', () => {
  describe('getOrAssignVpnServer & getCityKeywords', () => {
    it('returns configured profile server when specified in config', () => {
      const mockContext = {
        config: {
          profileVpnServers: {
            wexblood67: 'Соединенные Штаты Америки - Los Angeles',
          },
        },
        sessionStateStore: {
          get: vi.fn().mockReturnValue(null),
          setAssignedVpnServer: vi.fn(),
        },
      } as unknown as ScenarioContext;

      const server = getOrAssignVpnServer(mockContext, 'wexblood67');
      expect(server).toBe('Соединенные Штаты Америки - Los Angeles');
      expect(mockContext.sessionStateStore?.setAssignedVpnServer).toHaveBeenCalledWith(
        'wexblood67',
        'Соединенные Штаты Америки - Los Angeles',
      );
    });

    it('falls back to DEFAULT_ACCOUNT_VPN_MAP when not explicitly configured', () => {
      const mockContext = {
        config: {},
        sessionStateStore: {
          get: vi.fn().mockReturnValue(null),
          setAssignedVpnServer: vi.fn(),
        },
      } as unknown as ScenarioContext;

      const server = getOrAssignVpnServer(mockContext, 'wexblood67');
      expect(server).toBe(DEFAULT_ACCOUNT_VPN_MAP.wexblood67);
    });

    it('finds city keywords accurately', () => {
      expect(getCityKeywords('Соединенные Штаты Америки - Miami')).toContain('Miami');
      expect(getCityKeywords('Соединенные Штаты Америки - Atlanta')).toContain('Atlanta');
      expect(getCityKeywords('Соединенные Штаты Америки - New York')).toContain('New York');
    });
  });

  describe('restartCyberGhostApp', () => {
    it('terminates CyberGhost and reactivates bundle cleanly', async () => {
      const executeScript = vi.fn().mockResolvedValue(true);
      const activateApp = vi.fn().mockResolvedValue(true);
      const logs: string[] = [];

      const mockDriver = {
        executeScript,
        activateApp,
      };

      const mockContext = {
        driver: mockDriver,
        signal: new AbortController().signal,
        log: (_level: string, msg: string) => logs.push(msg),
      } as unknown as ScenarioContext;

      const ok = await restartCyberGhostApp(mockContext, 'тестовый перезапуск');
      expect(ok).toBe(true);
      expect(executeScript).toHaveBeenCalledWith('mobile: terminateApp', [{ bundleId: CYBERGHOST_BUNDLE_ID }]);
      expect(activateApp).toHaveBeenCalledWith(CYBERGHOST_BUNDLE_ID);
      expect(logs.some(l => l.includes('чистое состояние интерфейса восстановлено'))).toBe(true);
    });
  });

  describe('rotateVpnForProfile auto-restart recovery', () => {
    it('restarts CyberGhost and succeeds on attempt 2 when UI freezes on attempt 1', async () => {
      let attemptCount = 0;
      let connectedToTarget = false;

      const mockElement = (existing: boolean, displayed: boolean, text = '') => ({
        isExisting: vi.fn().mockResolvedValue(existing),
        isDisplayed: vi.fn().mockResolvedValue(displayed),
        getText: vi.fn().mockResolvedValue(text),
        getAttribute: vi.fn().mockResolvedValue(text),
        click: vi.fn().mockResolvedValue(undefined),
        getLocation: vi.fn().mockResolvedValue({ x: 100, y: 200 }),
      });

      const mockDriver = {
        executeScript: vi.fn().mockResolvedValue(true),
        activateApp: vi.fn().mockResolvedValue(true),
        performActions: vi.fn().mockImplementation(() => {
          if (attemptCount >= 1) {
            connectedToTarget = true;
          }
          return Promise.resolve(undefined);
        }),
        releaseActions: vi.fn().mockResolvedValue(undefined),
        $: vi.fn().mockImplementation((selector: string) => {
          // Detect table picker tabs: "Избранное" or "Все"
          if (selector.includes('Избранное') || selector.includes('Все')) {
            if (attemptCount === 0) {
              // Attempt 1: UI frozen/bugged -> server picker table doesn't open
              return Promise.resolve(mockElement(false, false));
            }
            // Attempt 2: After restart -> visible!
            return Promise.resolve(mockElement(true, true));
          }
          // Server location button on main screen
          if (selector.includes('Лучшее местоположение') || selector.includes('местоположение')) {
            return Promise.resolve(mockElement(true, true));
          }
          // Connected status check
          if (selector.includes('Защищено') || selector.includes('Подключено')) {
            if (connectedToTarget) {
              return Promise.resolve(mockElement(true, true, 'Защищено: Соединенные Штаты Америки - Washington'));
            }
            // Not connected yet on attempt 1
            return Promise.resolve(mockElement(false, false));
          }
          if (selector.includes('IP VPN:') || selector.includes('VPN IP:')) {
            return Promise.resolve(mockElement(connectedToTarget, connectedToTarget, 'IP VPN: 89.238.186.114'));
          }
          if (selector.includes('Соединенные Штаты')) {
            if (connectedToTarget) {
              return Promise.resolve(mockElement(true, true, 'Соединенные Штаты Америки - Washington'));
            }
            return Promise.resolve(mockElement(false, false));
          }
          return Promise.resolve(mockElement(false, false));
        }),
        $$: vi.fn().mockImplementation((selector: string) => {
          if (selector.includes('Washington')) {
            return Promise.resolve([mockElement(true, true, 'Washington')]);
          }
          return Promise.resolve([]);
        }),
      };

      const logs: string[] = [];
      const mockContext = {
        driver: mockDriver,
        signal: new AbortController().signal,
        config: {},
        sessionStateStore: {
          get: vi.fn().mockReturnValue(null),
          setAssignedVpnServer: vi.fn(),
        },
        log: (_level: string, msg: string) => {
          logs.push(msg);
          if (msg.includes('Кнопка смены сервера или список локаций не отображается')) {
            attemptCount++;
          }
        },
      } as unknown as ScenarioContext;

      const result = await rotateVpnForProfile(mockContext, 'wexbloodsoftware1');

      expect(result).toBe(true);
      expect(logs.some(l => l.includes('Кнопка смены сервера или список локаций не отображается (баг UI при нагреве). Выполняю перезапуск CyberGhost'))).toBe(true);
      expect(logs.some(l => l.includes('Повторная попытка ротации (2/2) после перезапуска'))).toBe(true);
      expect(logs.some(l => l.includes('УСПЕШНО ПОДКЛЮЧЕНО!'))).toBe(true);
    });
  });

  describe('Stealth Shield in rotateVpnViaSwapAccount', () => {
    it('executes cold app termination and clipboard sanitization before VPN rotation', async () => {
      const logs: string[] = [];
      const executeScript = vi.fn().mockImplementation((command: string) => {
        if (command === 'mobile: terminateApp') return Promise.resolve(true);
        if (command === 'mobile: setPasteboard') return Promise.resolve(true);
        if (command === 'mobile: activeAppInfo') return Promise.resolve({ bundleId: 'com.burbn.instagram' });
        return Promise.resolve(true);
      });

      const mockElement = (existing: boolean, displayed: boolean, text = '') => ({
        isExisting: vi.fn().mockResolvedValue(existing),
        isDisplayed: vi.fn().mockResolvedValue(displayed),
        getText: vi.fn().mockResolvedValue(text),
        getAttribute: vi.fn().mockResolvedValue(text),
        click: vi.fn().mockResolvedValue(undefined),
        getLocation: vi.fn().mockResolvedValue({ x: 100, y: 200 }),
      });

      const mockDriver = {
        executeScript,
        activateApp: vi.fn().mockResolvedValue(true),
        performActions: vi.fn().mockResolvedValue(undefined),
        releaseActions: vi.fn().mockResolvedValue(undefined),
        $: vi.fn().mockImplementation((selector: string) => {
          if (selector.includes('user-switch-title-button') || selector.includes('Профиль')) {
            return Promise.resolve(mockElement(true, true, 'Профиль (INSTAGRAM), dollface6381'));
          }
          if (selector.includes('Избранное') || selector.includes('Все')) {
            return Promise.resolve(mockElement(true, true));
          }
          if (selector.includes('Защищено') || selector.includes('Подключено')) {
            return Promise.resolve(mockElement(true, true, 'Защищено: Соединенные Штаты Америки - Washington'));
          }
          if (selector.includes('IP VPN:') || selector.includes('VPN IP:')) {
            return Promise.resolve(mockElement(true, true, 'IP VPN: 89.238.186.114'));
          }
          if (selector.includes('Соединенные Штаты')) {
            return Promise.resolve(mockElement(true, true, 'Соединенные Штаты Америки - Washington'));
          }
          return Promise.resolve(mockElement(false, false));
        }),
        $$: vi.fn().mockImplementation((selector: string) => {
          if (selector.includes('New York') || selector.includes('Washington') || selector.includes('Соединенные Штаты')) {
            return Promise.resolve([mockElement(true, true, 'New York')]);
          }
          return Promise.resolve([]);
        }),
      };

      const mockContext = {
        driver: mockDriver,
        signal: new AbortController().signal,
        config: {
          vpnSwapProfileId: 'dollface6381',
        },
        sessionStateStore: {
          get: vi.fn().mockReturnValue(null),
          setAssignedVpnServer: vi.fn(),
        },
        log: (_level: string, msg: string) => logs.push(msg),
      } as unknown as ScenarioContext;

      const ok = await rotateVpnViaSwapAccount(mockContext, 'wexblood007');
      expect(ok).toBe(true);
      expect(logs.some(l => l.includes('[Stealth Shield]'))).toBe(true);
      expect(logs.some(l => l.includes('Холодное завершение Instagram (уничтожение активных сокетов и телеметрии перед сменой IP)'))).toBe(true);
      expect(executeScript).toHaveBeenCalledWith('mobile: setPasteboard', [{ content: '' }]);
      expect(executeScript).toHaveBeenCalledWith('mobile: terminateApp', [{ bundleId: 'com.burbn.instagram' }]);
    });
  });
});
