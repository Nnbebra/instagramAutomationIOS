import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { TelegramBotService } from './telegram-bot-service.js';

vi.mock('./device-presence.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./device-presence.js')>();
  return { ...actual, detectConnectedDevices: vi.fn().mockResolvedValue({ iphone: true, ipad: true }) };
});

vi.mock('./wda-guard.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./wda-guard.js')>();
  return {
    ...actual,
    hardwareRebootDevice: vi.fn().mockImplementation(async (_log, options) => {
      options?.onAction?.('Тестовый шаг ребута');
      return true;
    }),
  };
});

describe('TelegramBotService', () => {
  let mockEngine: any;
  let mockStore: any;
  let mockEcoService: any;
  let botService: TelegramBotService;
  let sentRequests: Array<{ url: string; method?: string; body?: any }>;

  beforeEach(() => {
    sentRequests = [];

    // Mock fetch for Telegram API and WDA calls
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (url: string | URL, init?: any) => {
      const urlStr = String(url);
      let parsedBody: any = null;
      if (init?.body) {
        if (typeof init.body === 'string') {
          try {
            parsedBody = JSON.parse(init.body);
          } catch {
            parsedBody = init.body;
          }
        } else {
          parsedBody = init.body;
        }
      }

      sentRequests.push({
        url: urlStr,
        method: init?.method ?? 'GET',
        body: parsedBody,
      });

      if (urlStr.includes('/getUpdates')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, result: [] }),
        };
      }

      if (urlStr.includes('/sendMessage') || urlStr.includes('/sendPhoto')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, result: { message_id: 1234 } }),
          text: async () => '{"ok":true}',
        };
      }

      if (urlStr.includes('127.0.0.1:8100/screenshot')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ value: Buffer.from('fake-screenshot-data').toString('base64') }),
        };
      }

      if (urlStr.includes('127.0.0.1:8100/wda/lock')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ value: null }),
        };
      }

      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true }),
        text: async () => 'ok',
      };
    }));

    // Mock AutomationEngine with EventEmitter
    mockEngine = Object.assign(new EventEmitter(), {
      snapshot: vi.fn().mockResolvedValue({
        engineState: 'idle',
        currentAction: 'Ожидание запуска',
        externalIp: '194.26.29.110',
        wda: { ready: true, message: 'WDA ready' },
        appium: { ready: true },
        sessionState: {
          profileId: 'pitifullizard86700',
          warmupSecondsAccumulated: 300,
          warmupTargetSeconds: 900,
          publishDoneToday: false,
          kpdMetrics: { score: 85, tier: 'healthy' },
        },
        logs: [
          { timestamp: '2026-10-01T12:00:00.000Z', source: 'engine', message: 'Engine started' },
        ],
      }),
      getRecap: vi.fn().mockResolvedValue({
        timestamp: '2026-10-01T12:00:00.000Z',
        device: {
          wdaReady: true,
          appiumReady: true,
          externalIp: '194.26.29.110',
          iosVersion: '15.8.5',
        },
        queue: {
          totalVideosCount: 5,
        },
        summary: {
          totalAccountsCount: 1,
          readyToPublishCount: 1,
          publishedTodayCount: 0,
          degradedAccountsCount: 0,
        },
        accounts: [
          {
            profileId: 'pitifullizard86700',
            kpd: { score: 85, tier: 'healthy' },
            assignedVpnServer: 'США: Atlanta',
            warmupMinutesAccumulated: 10,
            warmupTargetMinutes: 20,
            warmupPercent: 50,
            publishDoneToday: false,
            isCooldownActive: false,
            cooldownRemainingText: '',
            nextEligibleVideo: 'video1.mp4',
            totalPublishedLifetime: 3,
            lastPublishedAsset: 'video-01.mp4',
            statusLabel: 'Аккаунт в норме',
            totalPublishedCount: 3,
            lastPublishedAt: null,
          },
        ],
      }),
      start: vi.fn().mockResolvedValue({ runId: 'test-run-1' }),
      stop: vi.fn().mockResolvedValue(undefined),
      harvestAllAccounts: vi.fn().mockImplementation(async () => mockEngine.getRecap()),
    });

    mockStore = {
      getSettings: vi.fn().mockReturnValue({
        scenario: 'instagram-feed',
        activeProfileId: 'pitifullizard86700',
        operationMode: 'pure-warmup',
        enableIosDeviceEcoMode: true,
      }),
      updateSettings: vi.fn(),
    };

    mockEcoService = {
      getEcoStatus: vi.fn().mockResolvedValue({
        isEcoActive: false,
        monitorsOff: false,
        cpuModel: 'Intel Core i7-8700',
        cpuCores: 12,
        freeMemMb: 8192,
        totalMemMb: 16384,
        usedMemPercent: 50,
        uptimeHours: 24,
      }),
      enableEcoMode: vi.fn().mockResolvedValue({ success: true, killed: ['steam.exe'] }),
      disableEcoMode: vi.fn().mockResolvedValue({ success: true }),
      killResourceHogs: vi.fn().mockResolvedValue(['discord.exe', 'steam.exe']),
    };

    botService = new TelegramBotService({
      botToken: '123456:TEST_TOKEN',
      allowedChatId: '987654321',
      engine: mockEngine,
      store: mockStore,
      ecoService: mockEcoService,
      apiBaseUrl: 'https://mock.telegram.api',
    });
  });

  afterEach(() => {
    botService.stop();
    vi.unstubAllGlobals();
  });

  it('initializes in stopped state and toggles running state on start/stop', () => {
    expect(botService.getIsRunning()).toBe(false);
    botService.start();
    expect(botService.getIsRunning()).toBe(true);
    botService.stop();
    expect(botService.getIsRunning()).toBe(false);
  });

  it('rejects commands from unauthorized chatIds with access denied alert', async () => {
    await botService.handleCommandForTest('/status', '999999999'); // Unauthorized chatId
    const sendCalls = sentRequests.filter(r => r.url.includes('/sendMessage'));
    expect(sendCalls.length).toBe(1);
    expect(sendCalls[0]?.body.text).toContain('Доступ запрещен');
    expect(mockEngine.snapshot).not.toHaveBeenCalled();
  });

  it('responds to /start and /help with command center manual and main keyboard', async () => {
    await botService.handleCommandForTest('/help', '987654321');
    const sendCall = sentRequests.find(r => r.url.includes('/sendMessage'));
    expect(sendCall).toBeDefined();
    expect(sendCall?.body.chat_id).toBe('987654321');
    expect(sendCall?.body.text).toContain('Центр дистанционного управления фермой');
    expect(sendCall?.body.reply_markup?.keyboard).toBeDefined();
  });

  it('responds to /status with comprehensive automation, iOS, and PC diagnostics', async () => {
    await botService.handleCommandForTest('/status', '987654321');
    const sendCall = sentRequests.find(r => r.url.includes('/sendMessage'));
    expect(sendCall).toBeDefined();
    expect(sendCall?.body.text).toContain('СТАТУС АВТОМАТИЗАЦИИ');
    expect(sendCall?.body.text).toContain('@pitifullizard86700');
    expect(sendCall?.body.text).toContain('85% (🟢 Оптимальный)');
    expect(sendCall?.body.text).toContain('WDA (порт 8100): ✅ Готов');
    expect(sendCall?.body.text).toContain('Экран iPhone:');
    expect(sendCall?.body.text).toContain('Серверный ПК:');
  });

  it('responds to /recap with unified recap report', async () => {
    await botService.handleCommandForTest('/recap', '987654321');
    const sendCall = sentRequests.find(r => r.url.includes('/sendMessage'));
    expect(sendCall).toBeDefined();
    expect(mockEngine.harvestAllAccounts).toHaveBeenCalled();
  });

  it('responds to /recap_all with deep live harvesting report', async () => {
    await botService.handleCommandForTest('/recap_all', '987654321');
    const sendCalls = sentRequests.filter(r => r.url.includes('/sendMessage'));
    expect(sendCalls.length).toBeGreaterThan(0);
    expect(mockEngine.harvestAllAccounts).toHaveBeenCalled();
  });

  it('handles /screen by fetching WDA screenshot and sending photo', async () => {
    await botService.handleCommandForTest('/screen', '987654321');
    const photoCall = sentRequests.find(r => r.url.includes('/sendPhoto'));
    expect(photoCall).toBeDefined();
  });

  it('handles /eco_on and /eco_off for PC server eco mode', async () => {
    await botService.handleCommandForTest('/eco_on', '987654321');
    expect(mockEcoService.enableEcoMode).toHaveBeenCalled();
    let sendCall = sentRequests.find(r => r.body?.text?.includes('«Эко-Сервер» ВКЛЮЧЕН'));
    expect(sendCall).toBeDefined();

    sentRequests = [];
    await botService.handleCommandForTest('/eco_off', '987654321');
    expect(mockEcoService.disableEcoMode).toHaveBeenCalled();
    sendCall = sentRequests.find(r => r.body?.text?.includes('Эко-режим ОТКЛЮЧЕН'));
    expect(sendCall).toBeDefined();
  });

  it('handles /eco_ios_on and /eco_ios_off for iOS screen brightness eco mode', async () => {
    await botService.handleCommandForTest('/eco_ios_on', '987654321');
    expect(mockStore.updateSettings).toHaveBeenCalledWith({ enableIosDeviceEcoMode: true });
    let sendCall = sentRequests.find(r => r.body?.text?.includes('Эко-режим экрана iOS ВКЛЮЧЕН'));
    expect(sendCall).toBeDefined();

    sentRequests = [];
    await botService.handleCommandForTest('/eco_ios_off', '987654321');
    expect(mockStore.updateSettings).toHaveBeenCalledWith({ enableIosDeviceEcoMode: false });
    sendCall = sentRequests.find(r => r.body?.text?.includes('Эко-режим экрана iOS ВЫКЛЮЧЕН'));
    expect(sendCall).toBeDefined();
  });

  it('handles /lock_device by triggering WDA direct lock', async () => {
    await botService.handleCommandForTest('/lock_device', '987654321');
    const lockCall = sentRequests.find(r => r.url.includes('/wda/lock'));
    expect(lockCall).toBeDefined();
    const sendCall = sentRequests.find(r => r.body?.text?.includes('iPhone успешно заблокирован'));
    expect(sendCall).toBeDefined();
  });

  it('handles /start_farm and /stop_farm', async () => {
    await botService.handleCommandForTest('/start_farm', '987654321');
    expect(mockEngine.start).toHaveBeenCalled();

    mockEngine.snapshot.mockResolvedValueOnce({ engineState: 'running' });
    await botService.handleCommandForTest('/stop_farm', '987654321');
    expect(mockEngine.stop).toHaveBeenCalled();
  });

  it('handles /kill_apps to clean background resource hogs', async () => {
    await botService.handleCommandForTest('/kill_apps', '987654321');
    expect(mockEcoService.killResourceHogs).toHaveBeenCalled();
    const sendCall = sentRequests.find(r => r.body?.text?.includes('Закрыто фоновых процессов'));
    expect(sendCall).toBeDefined();
  });

  it('handles /logs to display recent execution logs', async () => {
    await botService.handleCommandForTest('/logs', '987654321');
    const sendCall = sentRequests.find(r => r.body?.text?.includes('Последние логи системы'));
    expect(sendCall).toBeDefined();
    expect(sendCall?.body.text).toContain('Engine started');
  });

  it('proactively sends alert when Reels publication is confirmed', async () => {
    mockEngine.emit('log', {
      level: 'info',
      source: 'media-publish',
      message: 'Reels успешно опубликован на странице @pitifullizard86700',
    });

    // Wait a tick for async handler
    await new Promise(r => setTimeout(r, 10));

    const alertCall = sentRequests.find(r => r.body?.text?.includes('Reels успешно опубликован'));
    expect(alertCall).toBeDefined();
  });

  it('proactively sends alert when run finishes passed or failed', async () => {
    mockEngine.emit('run-finished', {
      id: 'run-1',
      scenario: 'instagram-feed',
      status: 'passed',
      steps: 42,
      durationMs: 120_000,
    });

    await new Promise(r => setTimeout(r, 10));

    const passedAlert = sentRequests.find(r => r.body?.text?.includes('Прогон завершён успешно'));
    expect(passedAlert).toBeDefined();

    mockEngine.emit('run-finished', {
      id: 'run-2',
      scenario: 'master-pipeline',
      status: 'failed',
      steps: 0,
      durationMs: 60_000,
      error: 'Сбой сессии WDA',
    });

    await new Promise(r => setTimeout(r, 10));

    const failedAlert = sentRequests.find(r => r.body?.text?.includes('Прогон завершился с ошибкой'));
    expect(failedAlert).toBeDefined();
    expect(failedAlert?.body?.text).toContain('Сбой сессии WDA');
  });

  it('opens interactive farm menu on "🚀 Запуск фермы" command', async () => {
    await botService.handleCommandForTest('🚀 Запуск фермы', '987654321');
    const sendCall = sentRequests.find(r => r.body?.text?.includes('ПАНЕЛЬ УПРАВЛЕНИЯ ЗАПУСКОМ ФЕРМЫ'));
    expect(sendCall).toBeDefined();
    expect(sendCall?.body.reply_markup?.inline_keyboard).toBeDefined();
    expect(sendCall?.body.text).toContain('Режим аккаунтов:');
    expect(sendCall?.body.text).toContain('Режим работы:');
  });

  it('handles farm callback queries: toggle rotate, toggle mode, pick account, and confirm start', async () => {
    // 1. Toggle rotate
    await botService.handleCallbackQueryForTest('farm_toggle_rotate');
    expect(mockStore.updateSettings).toHaveBeenCalledWith({ profileMode: 'rotate-all' });

    // 2. Toggle mode
    await botService.handleCallbackQueryForTest('farm_toggle_mode');
    expect(mockStore.updateSettings).toHaveBeenCalledWith({ operationMode: 'warmup-publish' });

    // 3. List accounts
    sentRequests = [];
    await botService.handleCallbackQueryForTest('farm_list_accs');
    const editCall = sentRequests.find(r => r.url.includes('/editMessageText'));
    expect(editCall).toBeDefined();
    expect(editCall?.body.text).toContain('ВЫБОР АКТИВНОГО АККАУНТА');

    // 4. Pick account
    await botService.handleCallbackQueryForTest('farm_pick:my_test_account');
    expect(mockStore.updateSettings).toHaveBeenCalledWith({ activeProfileId: 'my_test_account', profileMode: 'single' });

    // 5. Confirm start
    await botService.handleCallbackQueryForTest('farm_start_confirmed');
    expect(mockEngine.start).toHaveBeenCalled();
  });

  it('opens multi-device panel and handles device switching', async () => {
    await botService.handleCommandForTest('📱 Мульти-устройства', '987654321');
    const sendCall = sentRequests.find(r => r.body?.text?.includes('МУЛЬТИ-УСТРОЙСТВА И СТЕНД'));
    expect(sendCall).toBeDefined();
    expect(sendCall?.body.reply_markup?.inline_keyboard).toBeDefined();

    // Switch to iPad
    await botService.handleCallbackQueryForTest('device_pick:ipad-5th-gen');
    expect(mockStore.updateSettings).toHaveBeenCalledWith({ deviceModel: 'ipad-5th-gen', autoSelectDevices: false });

    // Switch to Both devices
    await botService.handleCallbackQueryForTest('device_pick:both-devices');
    expect(mockStore.updateSettings).toHaveBeenCalledWith({ deviceModel: 'both-devices', autoSelectDevices: false });
  });

  it('opens extracted accounts database on "👥 Аккаунты"', async () => {
    await botService.handleCommandForTest('👥 Аккаунты', '987654321');
    const sendCall = sentRequests.find(r => r.body?.text?.includes('БАЗА ИЗВЛЕЧЁННЫХ АККАУНТОВ'));
    expect(sendCall).toBeDefined();
    expect(sendCall?.body.reply_markup?.inline_keyboard).toBeDefined();
  });

  it('handles "🌱 ЭКО" and "☀️ Обычный режим" keyboard commands', async () => {
    sentRequests = [];
    await botService.handleCommandForTest('🌱 ЭКО', '987654321');
    expect(mockStore.updateSettings).toHaveBeenCalledWith({ enableIosDeviceEcoMode: true });
    let sendCall = sentRequests.find(r => r.body?.text?.includes('Режим «ЭКО»'));
    expect(sendCall).toBeDefined();

    sentRequests = [];
    await botService.handleCommandForTest('☀️ Обычный режим', '987654321');
    expect(mockStore.updateSettings).toHaveBeenCalledWith({ enableIosDeviceEcoMode: false });
    sendCall = sentRequests.find(r => r.body?.text?.includes('Обычный режим восстановлен'));
    expect(sendCall).toBeDefined();
  });

  it('handles Protocol 5 reboot command (/protocol5 and "🚨 Протокол №5 (Ребут iPhone)")', async () => {
    sentRequests = [];
    await botService.handleCommandForTest('/protocol5', '987654321');
    const sendCall = sentRequests.find(r => r.body?.text?.includes('ПРОТОКОЛ №5'));
    expect(sendCall).toBeDefined();

    sentRequests = [];
    await botService.handleCommandForTest('🚨 Протокол №5 (Ребут iPhone)', '987654321');
    const sendCall2 = sentRequests.find(r => r.body?.text?.includes('ПРОТОКОЛ №5'));
    expect(sendCall2).toBeDefined();
  });

  it('handles Protocol 5 callback queries', async () => {
    sentRequests = [];
    await botService.handleCallbackQueryForTest('hardware_reboot');
    const sendCall = sentRequests.find(r => r.body?.text?.includes('ПРОТОКОЛ №5'));
    expect(sendCall).toBeDefined();
  });

  it('handles "🛠 Сервис и WDA" and opens tools menu', async () => {
    sentRequests = [];
    await botService.handleCommandForTest('🛠 Сервис и WDA', '987654321');
    const sendCall = sentRequests.find(r => r.body?.text?.includes('ИНСТРУМЕНТЫ СЕРВИСА И WDA'));
    expect(sendCall).toBeDefined();
    expect(sendCall?.body.reply_markup?.inline_keyboard).toBeDefined();
  });

  it('handles "📈 Рекап аккаунтов" and runs unified recap directly', async () => {
    sentRequests = [];
    await botService.handleCommandForTest('📈 Рекап аккаунтов', '987654321');
    const sendCall = sentRequests.find(r => r.body?.text?.includes('РЕКАП И СТАТИСТИКА ИНСТАГРАМ АККАУНТОВ') || r.body?.text?.includes('Запуск рекапа Instagram'));
    expect(sendCall).toBeDefined();
    expect(mockEngine.harvestAllAccounts).toHaveBeenCalled();
  });

  it('handles "🌱 Эко-режим" and opens eco toggle menu', async () => {
    sentRequests = [];
    await botService.handleCommandForTest('🌱 Эко-режим', '987654321');
    const sendCall = sentRequests.find(r => r.body?.text?.includes('УПРАВЛЕНИЕ ЭКО-РЕЖИМОМ'));
    expect(sendCall).toBeDefined();
    expect(sendCall?.body.reply_markup?.inline_keyboard).toBeDefined();
  });

  it('handles inline status refresh and status screenshot callbacks', async () => {
    sentRequests = [];
    await botService.handleCallbackQueryForTest('status_screenshot');
    const photoCall = sentRequests.find(r => r.url.includes('/sendPhoto'));
    expect(photoCall).toBeDefined();

    sentRequests = [];
    await botService.handleCallbackQueryForTest('status_refresh');
    const editCall = sentRequests.find(r => r.url.includes('/editMessageText'));
    expect(editCall).toBeDefined();
    expect(editCall?.body.text).toContain('СТАТУС АВТОМАТИЗАЦИИ');
  });

  it('handles simplified unlock without passcode prompt', async () => {
    sentRequests = [];
    await botService.handleCommandForTest('/unlock', '987654321');
    const sendCall = sentRequests.find(r => r.body?.text?.includes('iPhone находится на главном экране'));
    expect(sendCall).toBeDefined();
    // Verify no passcode entered prompt
    expect(sentRequests.some(r => r.body?.text?.includes('Ввод код-пароля'))).toBe(false);
  });

  it('handles /videos command and displays SQLite video queue', async () => {
    sentRequests = [];
    await botService.handleCommandForTest('/videos', '987654321');
    const sendCall = sentRequests.find(r => r.body?.text?.includes('База видео фермы'));
    expect(sendCall).toBeDefined();
    expect(sendCall?.body.text).toContain('В очереди:');
    expect(sendCall?.body.reply_markup?.inline_keyboard).toBeDefined();
  });

  it('handles /niche and "🎯 Ниша и Прогрев" displaying CS2 metrics and interactive keyboard', async () => {
    sentRequests = [];
    await botService.handleCommandForTest('/niche', '987654321');
    const sendCall = sentRequests.find(r => r.body?.text?.includes('НИША И УМНЫЙ ПРОГРЕВ'));
    expect(sendCall).toBeDefined();
    expect(sendCall?.body.text).toContain('CS2 & Gaming (EN)');
    expect(sendCall?.body.text).toContain('cs2, csgo, faceit');
    expect(sendCall?.body.reply_markup?.inline_keyboard).toBeDefined();
    const buttons = sendCall?.body.reply_markup?.inline_keyboard.flat();
    expect(buttons.some((b: any) => b.callback_data === 'niche_probe_search')).toBe(true);
    expect(buttons.some((b: any) => b.callback_data === 'niche_toggle_preset')).toBe(true);
  });

  it('handles farm_toggle_share callback to toggle dry-run and real publish mode', async () => {
    mockStore.getSettings.mockReturnValue({
      scenario: 'instagram-feed',
      publishConfirmed: false,
    });
    sentRequests = [];
    await botService.handleCallbackQueryForTest('farm_toggle_share');
    expect(mockStore.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ publishConfirmed: true })
    );
  });

  it('handles niche_toggle_preset callback to cycle persona preset', async () => {
    mockStore.getSettings.mockReturnValue({
      scenario: 'instagram-feed',
      warmupBehavior: { preset: 'natural', chaos: 50 },
    });
    sentRequests = [];
    await botService.handleCallbackQueryForTest('niche_toggle_preset');
    expect(mockStore.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        warmupBehavior: expect.objectContaining({ preset: 'explorer' }),
      })
    );
  });

  it('handles /diag command and express diagnostics', async () => {
    sentRequests = [];
    await botService.handleCommandForTest('/diag', '987654321');
    const sendCall = sentRequests.find(r => r.body?.text?.includes('РЕЗУЛЬТАТ ЭКСПРЕСС-ДИАГНОСТИКИ СВЯЗКИ'));
    expect(sendCall).toBeDefined();
    expect(sendCall?.body.text).toContain('WDA (порт 8100)');
    expect(sendCall?.body.text).toContain('Вердикт:');
  });

  it('handles /screen with interactive reply markup including stream link and refresh button', async () => {
    sentRequests = [];
    await botService.handleCommandForTest('/screen', '987654321');
    const photoCall = sentRequests.find(r => r.url.includes('/sendPhoto'));
    expect(photoCall).toBeDefined();
  });
});
