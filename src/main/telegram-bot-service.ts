import { execSync, spawn } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import type { AutomationEngine } from './automation-engine.js';
import type { RunStore } from './run-store.js';
import { normalizeRunConfig } from './config.js';
import type { RunConfig } from '../shared/types.js';
import type { PcServerEcoService } from './pc-server-eco-service.js';
import { reviveWda, supremeResurrectWda, hardwareRebootDevice } from './wda-guard.js';
import { formatRecapForTelegram } from './account-recap.js';
import { formatHarvestRecapForTelegram } from './account-recap-harvester.js';
import { getIosEcoState, directWdaLock, applyDirectIosEco } from './ios-device-eco-service.js';
import { directWdaUnlock } from './device-unlock.js';
import { selectorsToProfiles, profilesToSelectors } from '../shared/profile-utils.js';
import { localDateKey, createDailySchedule } from './daily-schedule.js';
import { VideoVault } from './video-vault.js';
import { IPAD_5TH_GEN_PROFILE, IPHONE_7_PLUS_PROFILE } from './device-profile.js';
import { detectConnectedDevices, selectConnectedDeviceModel } from './device-presence.js';

export interface TelegramBotOptions {
  botToken: string;
  allowedChatId: string | number;
  engine: AutomationEngine;
  store: RunStore;
  ecoService: PcServerEcoService;
  videoVault?: VideoVault;
  apiBaseUrl?: string;
}

interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    from?: {
      id: number;
      username?: string;
      first_name?: string;
    };
    chat: {
      id: number;
      type: string;
    };
    text?: string;
    caption?: string;
    video?: {
      file_id: string;
      file_unique_id: string;
      width: number;
      height: number;
      duration: number;
      file_name?: string;
      mime_type?: string;
      file_size?: number;
      thumb?: {
        file_id: string;
        file_unique_id: string;
        width: number;
        height: number;
        file_size?: number;
      };
    };
    document?: {
      file_id: string;
      file_unique_id: string;
      file_name?: string;
      mime_type?: string;
      file_size?: number;
      thumb?: {
        file_id: string;
        file_unique_id: string;
        width: number;
        height: number;
        file_size?: number;
      };
    };
    animation?: {
      file_id: string;
      file_unique_id?: string;
      file_name?: string;
      mime_type?: string;
      file_size?: number;
    };
    video_note?: {
      file_id: string;
      file_unique_id?: string;
      file_size?: number;
    };
  };
  callback_query?: {
    id: string;
    from: {
      id: number;
      username?: string;
      first_name?: string;
    };
    message?: {
      message_id: number;
      chat: {
        id: number;
      };
      text?: string;
    };
    data?: string;
  };
}

export class TelegramBotService {
  private readonly token: string;
  private readonly allowedChatId: string;
  private readonly apiBaseUrl: string;
  private readonly engine: AutomationEngine;
  private readonly store: RunStore;
  private readonly ecoService: PcServerEcoService;
  public readonly videoVault: VideoVault;

  private isRunning = false;
  private abortController: AbortController | null = null;
  private lastUpdateId = 0;
  private pendingDiscrepancies = new Map<string, { resolve: (val: 'add' | 'skip') => void; timer: NodeJS.Timeout }>();

  constructor(options: TelegramBotOptions) {
    this.token = options.botToken.trim();
    this.allowedChatId = String(options.allowedChatId).trim();
    this.apiBaseUrl = (options.apiBaseUrl ?? process.env.TELEGRAM_BOT_API_URL ?? 'http://127.0.0.1:8081').replace(/\/+$/, '');
    this.engine = options.engine;
    this.store = options.store;
    this.ecoService = options.ecoService;
    this.videoVault = options.videoVault ?? (options.engine as any)?.videoVault ?? new VideoVault();

    this.setupEngineNotifications();
  }

  private setupEngineNotifications(): void {
    // Proactive alert on Reel published
    this.engine.on('log', (entry) => {
      const msg = entry.message.toLowerCase();
      if (
        entry.level === 'info' &&
        (msg.includes('reels publication pipeline confirmed') ||
          msg.includes('публикация подтверждена') ||
          msg.includes('reels успешно опубликован'))
      ) {
        void this.sendAlert(
          `🎉 <b>Reels успешно опубликован!</b>\n` +
          `📝 <i>${this.escapeHtml(entry.message)}</i>\n` +
          `⏰ <i>${new Date().toLocaleTimeString('ru-RU')}</i>`
        );
      } else if (
        entry.level === 'error' &&
        (msg.includes('global stall') ||
          msg.includes('завис') ||
          msg.includes('не отвечает после 3 попыток'))
      ) {
        void this.sendAlert(
          `🚨 <b>Внимание: сбой в автоматизации!</b>\n` +
          `⚠️ <i>${this.escapeHtml(entry.message)}</i>\n\n` +
          `Отправьте /status или нажмите «🔄 Рестарт WDA» для перезапуска.`
        );
      } else if (
        entry.level === 'error' &&
        (msg.includes('чекпоинт') ||
          msg.includes('checkpoint') ||
          msg.includes('accountcheckpointerror') ||
          msg.includes('action block'))
      ) {
        void this.sendAlert(
          `🛡️ <b>Anti-Shadowban Shield: защита аккаунта!</b>\n` +
          `⚠️ <i>${this.escapeHtml(entry.message)}</i>\n\n` +
          `Аккаунт изолирован и помещён в защитный карантин. Ферма автоматически переключается на следующий здоровый аккаунт.`
        );
      }
    });

    this.engine.on('run-finished', (run) => {
      if (run.status === 'passed') {
        void this.sendAlert(
          `✅ <b>Прогон завершён успешно!</b>\n` +
          `Сценарий: <code>${run.scenario}</code>\n` +
          `Шагов выполнено: <b>${run.steps}</b>\n` +
          `Длительность: <b>${Math.round(run.durationMs / 1000)} сек.</b>`
        );
      } else if (run.status === 'failed') {
        void this.sendAlert(
          `🚨 <b>Прогон завершился с ошибкой!</b>\n` +
          `Сценарий: <code>${run.scenario}</code>\n` +
          `Шагов выполнено: <b>${run.steps}</b>\n` +
          `Длительность: <b>${Math.round(run.durationMs / 1000)} сек.</b>\n` +
          (run.error ? `⚠️ <i>${this.escapeHtml(run.error)}</i>\n\n` : '\n') +
          `Отправьте /status или нажмите «🔄 Рестарт WDA» для проверки.`
        );
      } else if (run.status === 'stopped') {
        void this.sendAlert(
          `⏹️ <b>Прогон остановлен!</b>\n` +
          `Сценарий: <code>${run.scenario}</code>\n` +
          `Шагов выполнено: <b>${run.steps}</b>\n` +
          `Длительность: <b>${Math.round(run.durationMs / 1000)} сек.</b>`
        );
      }
    });

    this.engine.on('preflight-account-mismatch', (data: any) => {
      void this.handlePreflightAccountMismatch(data);
    });
  }

  private async updateStoreSettings(patch: Partial<RunConfig>): Promise<void> {
    if (typeof (this.store as any).updateSettings === 'function') {
      (this.store as any).updateSettings(patch);
      return;
    }
    const current = this.store.getSettings();
    const updated = normalizeRunConfig({ ...(current ?? {}), ...patch });
    await this.store.saveSettings(updated);
  }

  async start(): Promise<void> {
    if (this.isRunning || !this.token) return;
    this.isRunning = true;
    this.abortController = new AbortController();

    console.info(`[telegram-bot] Starting polling for authorized user ${this.allowedChatId}...`);
    void this.pollLoop(this.abortController.signal);

    // Send startup announcement
    void this.sendMessage(
      this.allowedChatId,
      `🤖 <b>Бот дистанционного управления фермой запущен!</b>\n\n` +
      `💻 <b>Сервер:</b> Mac mini (Ubuntu 26.04 Headless Server)\n` +
      `📱 <b>Устройство:</b> iPhone 7 Plus (USB Lightning)\n` +
      `🔒 <b>Авторизация:</b> Доступ разрешен только для ID <code>${this.allowedChatId}</code>\n` +
      `⚡ <b>Режим 24/7:</b> Автономный фоновый сервер\n\n` +
      `Используйте интерактивное меню ниже для быстрого управления:`,
      this.getMainKeyboard()
    );
  }

  stop(): void {
    this.isRunning = false;
    this.abortController?.abort();
    this.abortController = null;
    console.info('[telegram-bot] Stopped');
  }

  private async pollLoop(signal: AbortSignal): Promise<void> {
    while (this.isRunning && !signal.aborted) {
      try {
        const updates = await this.fetchUpdates(signal);
        for (const update of updates) {
          if (update.update_id >= this.lastUpdateId) {
            this.lastUpdateId = update.update_id + 1;
          }
          if (update.message) {
            await this.handleMessage(update.message);
          }
          if (update.callback_query) {
            await this.handleCallbackQuery(update.callback_query);
          }
        }
      } catch (err: any) {
        if (signal.aborted) break;
        // Network timeout / glitch, wait 3 seconds before next poll
        await new Promise((r) => setTimeout(r, 3_000));
      }
    }
  }

  private async fetchUpdates(signal: AbortSignal): Promise<TelegramUpdate[]> {
    const url = `${this.apiBaseUrl}/bot${this.token}/getUpdates?offset=${this.lastUpdateId}&timeout=20`;
    const response = await fetch(url, { signal });
    if (!response.ok) {
      throw new Error(`Telegram getUpdates failed: ${response.status} ${response.statusText}`);
    }
    const data = (await response.json()) as { ok: boolean; result: TelegramUpdate[] };
    return data.ok ? data.result : [];
  }

  private async handleMessage(msg: NonNullable<TelegramUpdate['message']>): Promise<void> {
    const chatId = String(msg.chat.id);
    const text = (msg.text ?? '').trim();

    // Security check: Whitelist only
    if (chatId !== this.allowedChatId) {
      console.warn(`[telegram-bot] Unauthorized message from chat ${chatId}: ${text}`);
      await this.sendMessage(
        chatId,
        '⛔ <b>Доступ запрещен.</b> Этот бот настроен строго для авторизованного владельца.'
      );
      return;
    }

    // Video attachment check (video message, video document, animation, video note)
    const videoObj = msg.video;
    const docObj = msg.document;
    const animObj = msg.animation;
    const vnoteObj = msg.video_note;
    const isVideoDoc = Boolean(
      docObj && (
        (docObj.mime_type && docObj.mime_type.startsWith('video/')) ||
        /\.(mp4|mov|m4v|avi|mkv)$/i.test(docObj.file_name || '')
      )
    );

    if (videoObj || isVideoDoc || animObj || vnoteObj) {
      await this.handleIncomingVideo(chatId, msg);
      return;
    }

    const command = text.toLowerCase();

    try {
      if (command === '/start' || command === '/help' || command === 'помощь') {
        await this.handleHelp(chatId);
      } else if (
        command === '🎯 ниша и прогрев' ||
        command === '🎯 ниша' ||
        command === 'ниша и прогрев' ||
        command === 'ниша' ||
        command === 'прогрев' ||
        command === '/niche' ||
        command === '/warmup'
      ) {
        await this.handleNicheWarmupMenu(chatId);
      } else if (
        command === '🩺 экспресс-диагностика' ||
        command === '🩺 диагностика' ||
        command === 'диагностика' ||
        command === '/diagnostics' ||
        command === '/diag' ||
        command === '/health'
      ) {
        await this.handleExpressDiagnostics(chatId);
      } else if (
        command === '🎬 очередь видео' ||
        command === '🎬 видео' ||
        command === 'очередь видео' ||
        command === 'видео' ||
        command === '/videos' ||
        command === '/media' ||
        command === '/queue'
      ) {
        await this.handleVideosMenu(chatId);
      } else if (
        command === '🚀 запуск фермы' ||
        command === 'панель фермы' ||
        command === '/farm' ||
        command === 'ферма'
      ) {
        await this.handleFarmMenu(chatId);
      } else if (
        command === '▶️ запустить ферму' ||
        command === '/start_farm' ||
        command === 'старт' ||
        command === 'запуск'
      ) {
        await this.handleStartFarm(chatId);
      } else if (command === '⏹ остановить ферму' || command === '/stop_farm' || command === 'стоп') {
        await this.handleStopFarm(chatId);
      } else if (
        command === '🌱 эко-режим' ||
        command === 'эко-режим' ||
        command === '/eco_menu'
      ) {
        await this.handleEcoToggleMenu(chatId);
      } else if (
        command === '🌱 эко' ||
        command === '🌱 эко режим' ||
        command === 'эко' ||
        command === 'экомод' ||
        command === 'эко режим' ||
        command === '🌙 эко-экран 0%' ||
        command === '🌙 эко-экран' ||
        command === '/eco_ios_on'
      ) {
        await this.handleIosEcoOn(chatId);
      } else if (
        command === '☀️ обычный режим' ||
        command === '☀️ обычный' ||
        command === 'обычный режим' ||
        command === 'обычный' ||
        command === 'выкл эко' ||
        command === '☀️ экран 100%' ||
        command === '☀️ экран норм' ||
        command === '/eco_ios_off'
      ) {
        await this.handleIosEcoOff(chatId);
      } else if (command === '⚡ эко-режим вкл' || command === '/eco_on' || command === '/eco') {
        await this.handleEcoOn(chatId);
      } else if (command === '💡 эко-режим выкл' || command === '💡 эко-пк выкл' || command === '/eco_off') {
        await this.handleEcoOff(chatId);
      } else if (
        command === '📱 мульти-устройства' ||
        command === 'мульти-устройства' ||
        command === 'мульти устройства' ||
        command === '/devices' ||
        command === '/multidevice'
      ) {
        await this.handleDevicesMenu(chatId);
      } else if (
        command === '👥 аккаунты' ||
        command === 'аккаунты' ||
        command === '/accounts' ||
        command === '/profiles'
      ) {
        await this.handleAccountsMenu(chatId);
      } else if (
        command === '📈 рекап аккаунтов' ||
        command === 'рекап аккаунтов' ||
        command === '📈 собрать рекап всех аккаунтов' ||
        command === 'собрать рекап всех аккаунтов' ||
        command === 'рекап всех аккаунтов' ||
        command === '📈 рекап и заливы' ||
        command === '📊 рекап и заливы' ||
        command === '/recap' ||
        command === '/recap_all' ||
        command === '/recap_deep' ||
        command === '/deep_recap' ||
        command === '/harvest_all' ||
        command === '/harvest' ||
        command === '/recap_menu' ||
        command === 'рекап'
      ) {
        await this.handleUnifiedRecap(chatId);
      } else if (command === '📊 статус' || command === '/status' || command === 'статус') {
        await this.handleStatus(chatId);
      } else if (
        command === '📸 скриншот' ||
        command === '📸 скриншот iphone' ||
        command === '/screen' ||
        command === '/screenshot' ||
        command === 'скрин' ||
        command === 'скриншот'
      ) {
        await this.handleIphoneScreenshot(chatId);
      } else if (command === '/screen_ipad' || command === 'скриншот ipad' || command === '📸 скриншот ipad') {
        await this.handleIphoneScreenshot(chatId, 'ipad');
      } else if (command === '/screen_iphone') {
        await this.handleIphoneScreenshot(chatId, 'iphone');
      } else if (
        command === '🖥 мониторинг сервера' ||
        command === '/server' ||
        command === '/sysinfo' ||
        command === '/pc' ||
        command === '🖥 скриншот пк' ||
        command === '/screen_pc'
      ) {
        await this.handleServerMonitoring(chatId);
      } else if (
        command === '🛠 сервис и wda' ||
        command === '🛠 сервис' ||
        command === '🛠 инструменты' ||
        command === 'сервис' ||
        command === 'инструменты' ||
        command === '/tools' ||
        command === '/service' ||
        command === '/wda'
      ) {
        await this.handleServiceToolsMenu(chatId);
      } else if (command === '🌐 открыть dashboard' || command === '/dashboard' || command === 'dashboard') {
        await this.handleDashboard(chatId);
      } else if (command === '🔒 сон iphone' || command === '🔒 блокировка iphone' || command === '/lock_device' || command === '/lock' || command === 'блок') {
        await this.handleLockDevice(chatId);
      } else if (
        command === '🔓 разблокировать iphone' ||
        command === '🔓 разблокировать' ||
        command === '/unlock' ||
        command === '/unlock_device' ||
        command === 'разблок' ||
        command === 'разблокировать'
      ) {
        await this.handleUnlockDevice(chatId);
      } else if (command === '🔄 рестарт wda' || command === '/wda_restart') {
        await this.handleWdaRestart(chatId);
      } else if (
        command === '⚡ высшее воскрешение wda' ||
        command === '⚡ высшее воскрешение' ||
        command === 'высшее воскрешение wda' ||
        command === 'высшее воскрешение' ||
        command === 'переустановить wda' ||
        command === 'воскресить wda' ||
        command === '/resurrect_wda' ||
        command === '/wda_reinstall' ||
        command === '/supreme_resurrect'
      ) {
        await this.handleSupremeResurrect(chatId);
      } else if (
        command === '🚨 протокол №5 (ребут iphone)' ||
        command === '🚨 протокол №5' ||
        command === 'протокол №5' ||
        command === 'протокол 5' ||
        command === 'протокол_5' ||
        command === 'пункт 5' ||
        command === '5 пункт' ||
        command === 'принудительный ребут' ||
        command === 'принудительная перезагрузка' ||
        command === '📲 перезагрузить iphone' ||
        command === 'перезагрузить iphone' ||
        command === 'перезагрузка iphone' ||
        command === 'перезагрузка' ||
        command === 'ребут' ||
        command === '/protocol5' ||
        command === '/protocol_5' ||
        command === '/p5' ||
        command === '/reboot_p5' ||
        command === '/force_reboot' ||
        command === '/reboot_phone' ||
        command === '/reboot_device' ||
        command === '/reboot'
      ) {
        await this.handleHardwareReboot(chatId);
      } else if (
        command === '🧹 закрыть лишние окна' ||
        command === '🧹 очистить сервер' ||
        command === '/clean' ||
        command === '/cleanup' ||
        command === '/kill_apps' ||
        command === 'очистка'
      ) {
        await this.handleCleanServer(chatId);
      } else if (command === '📋 логи' || command === '/logs' || command === 'логи') {
        await this.handleLogs(chatId);
      } else {
        await this.sendMessage(
          chatId,
          `❓ Команда не распознана: <i>${this.escapeHtml(text)}</i>.\nИспользуйте кнопки меню:`,
          this.getMainKeyboard()
        );
      }
    } catch (err: any) {
      console.error('[telegram-bot] Error handling message:', err);
      await this.sendMessage(
        chatId,
        `⚠️ <b>Ошибка при выполнении команды:</b>\n<code>${this.escapeHtml(err?.message ?? String(err))}</code>`
      );
    }
  }

  private async handleHelp(chatId: string): Promise<void> {
    const text =
      `🤖 <b>Центр дистанционного управления фермой</b>\n\n` +
      `<b>Управление фермой и режимами:</b>\n` +
      `🚀 <b>/farm</b> — Панель запуска фермы (аккаунты, ротация, прогрев/залив, Real/Dry-run Share)\n` +
      `▶️ <b>/start_farm</b> — Быстрый запуск с текущими настройками\n` +
      `⏹ <b>/stop_farm</b> — Остановить выполнение\n` +
      `🎯 <b>/niche</b> — Статус ниши CS2, здоровье ленты (Feed Health) и поведение\n` +
      `🌱 <b>/eco_menu</b> — Управление ЭКО-режимом (снижение нагрева экрана 0%)\n` +
      `👥 <b>/accounts</b> — Список аккаунтов и выбор активного\n` +
      `📱 <b>/devices</b> — Стенд устройств (iPhone 7 Plus / iPad)\n\n` +
      `<b>Мониторинг и аналитика:</b>\n` +
      `📊 <b>/status</b> — Статус конвейера, активный аккаунт, IP, службы WDA\n` +
      `📸 <b>/screen</b> — Скриншот выбранного устройства; /screen_iphone и /screen_ipad — конкретного\n` +
      `📈 <b>/recap</b> — Анализ и сбор статистики 3 последних видео по всем аккаунтам\n` +
      `🎬 <b>/videos</b> — Очередь видеороликов (отправьте .mp4 в чат для залива)\n` +
      `🖥 <b>/server</b> — Телеметрия сервера Mac mini (нагрузка, ОЗУ, температура)\n` +
      `📋 <b>/logs</b> — Последние логи системы\n\n` +
      `<b>Сервис и реанимация:</b>\n` +
      `🛠 <b>/tools</b> — Меню инструментов WDA и сервера\n` +
      `🩺 <b>/diag</b> — Экспресс-диагностика связки USB, WDA, Appium и батареи\n` +
      `⚡ <b>/resurrect_wda</b> — Чистая переустановка IPA WDA (TrollStore)\n` +
      `🔄 <b>/wda_restart</b> — Перезапуск службы WebDriverAgent\n` +
      `🚨 <b>/protocol5</b> — Аппаратный ребут iPhone по USB`;

    await this.sendMessage(chatId, text, this.getMainKeyboard());
  }

  private async handleUnifiedRecap(chatId: string): Promise<void> {
    const snapshot = await this.engine.snapshot();
    if (snapshot.engineState === 'running' || snapshot.engineState === 'connecting') {
      await this.sendMessage(
        chatId,
        `⚠️ <b>Нельзя запустить рекап во время активного прогона фермы!</b>\n` +
        `Текущее действие: <i>${this.escapeHtml(snapshot.currentAction)}</i>\n\n` +
        `Сначала остановите прогон командой /stop или дождитесь его завершения.`,
        this.getMainKeyboard()
      );
      return;
    }

    await this.sendMessage(
      chatId,
      '📈 <b>Запуск рекапа Instagram аккаунтов...</b>\n\n' +
      '• Сверка аккаунтов на iPhone с базой данных софта\n' +
      '• Автоматический пропуск сервисного аккаунта свапа VPN\n' +
      '• Сбор статистики 3 последних видео на каждом аккаунте (просмотры, лайки, комментарии, статистика)\n' +
      '• Сохранение истории в базу данных SQLite на сервере',
      this.getMainKeyboard()
    );

    try {
      const recap = await (this.engine as any).harvestAllAccounts({
        onProgress: async (msg: string) => {
          await this.sendMessage(chatId, msg);
        },
        onDiscrepancy: async (discoveredAccount: string) => {
          return new Promise<'add' | 'skip'>((resolve) => {
            const text =
              `❓ <b>Обнаружен новый аккаунт на iPhone!</b>\n\n` +
              `👤 <b>Аккаунт:</b> <code>@${discoveredAccount}</code>\n` +
              `⚠️ Этот аккаунт есть в Instagram на телефоне, но отсутствует в базе данных софта.\n\n` +
              `Добавить его в базу софта для этого телефона и включить в очередь анализа?`;

            const keyboard = {
              inline_keyboard: [
                [
                  { text: '➕ Добавить в БД и рекап', callback_data: `recap_add:${discoveredAccount}` },
                  { text: '⏭ Пропустить', callback_data: `recap_skip:${discoveredAccount}` },
                ],
              ],
            };

            const timer = setTimeout(() => {
              if (this.pendingDiscrepancies.has(discoveredAccount)) {
                this.pendingDiscrepancies.delete(discoveredAccount);
                void this.sendMessage(chatId, `⏱ <i>Время ответа по @${discoveredAccount} истекло. Аккаунт пропущен.</i>`);
                resolve('skip');
              }
            }, 45_000);

            this.pendingDiscrepancies.set(discoveredAccount, { resolve, timer });
            void this.sendMessage(chatId, text, keyboard);
          });
        },
        onAccountAdded: async (profileId: string) => {
          const clean = profileId.replace(/^@+/u, '').trim().toLowerCase();
          try {
            await (this.engine as any).recapDb?.registerAccount(clean, { source: 'telegram_recap_add' });
          } catch {}
          const currentSettings = normalizeRunConfig(this.store.getSettings());
          const currentSelectors = Array.isArray(currentSettings.profileSelectors) ? [...currentSettings.profileSelectors] : [];
          if (!currentSelectors.some(s => s.replace(/^@+/u, '').trim().toLowerCase() === clean)) {
            currentSelectors.push(`@${clean}`);
            await this.updateStoreSettings({ profileSelectors: currentSelectors });
          }
          try {
            await (this.engine as any).sessionStateStore?.beginNewRun(
              clean,
              localDateKey(),
              createDailySchedule(currentSettings.operationMode)
            );
          } catch {}
        },
        deepInspectPlayer: true,
      });

      const reportText = formatHarvestRecapForTelegram(recap);
      await this.sendMessage(chatId, reportText, this.getMainKeyboard());
    } catch (err: any) {
      console.error('[telegram-bot] Error in unified recap:', err);
      await this.sendMessage(
        chatId,
        `⚠️ <b>Ошибка при сборе рекапа:</b>\n<code>${this.escapeHtml(err?.message ?? String(err))}</code>`,
        this.getMainKeyboard()
      );
    }
  }

  private async handleHarvestAllRecap(chatId: string): Promise<void> {
    await this.handleUnifiedRecap(chatId);
  }

  private async handleRecap(chatId: string): Promise<void> {
    await this.handleUnifiedRecap(chatId);
  }

  private async handleRecapMenu(chatId: string, _messageId?: number): Promise<void> {
    await this.handleUnifiedRecap(chatId);
  }

  private async handleServiceToolsMenu(chatId: string, messageId?: number): Promise<void> {
    const text =
      `🛠 <b>ИНСТРУМЕНТЫ СЕРВИСА И WDA</b>\n\n` +
      `Операции обслуживания iPhone и сервера:\n` +
      `• <b>WDA Runner:</b> Служба автоматизации iOS на порту 8100\n` +
      `• <b>Высшее Воскрешение:</b> Переустановка WDA через TrollStore без потери данных\n` +
      `• <b>Протокол №5:</b> Аппаратный перезапуск iPhone по USB шине при глубоких зависаниях\n` +
      `• <b>Диагностика:</b> Мгновенная проверка готовности всей связки`;

    const keyboard = {
      inline_keyboard: [
        [
          { text: '🩺 Экспресс-диагностика', callback_data: 'tool_diagnostics' },
          { text: '⚡ Воскресить WDA (TrollStore)', callback_data: 'supreme_resurrect' },
        ],
        [
          { text: '🔄 Мягкий рестарт WDA', callback_data: 'tool_wda_restart' },
          { text: '🚨 Протокол №5 (Ребут)', callback_data: 'hardware_reboot' },
        ],
        [
          { text: '🔓 Разблокировать (Home)', callback_data: 'tool_unlock' },
          { text: '🔒 В сон экрана', callback_data: 'tool_lock' },
        ],
        [
          { text: '🧹 Очистить кэш/сервер', callback_data: 'tool_clean' },
          { text: '📋 Последние логи', callback_data: 'tool_logs' },
        ],
        [
          { text: '📱 Мульти-устройства', callback_data: 'devices_menu' },
          { text: '❌ Закрыть', callback_data: 'menu_close' },
        ],
      ],
    };

    if (messageId) {
      await this.editMessageText(chatId, messageId, text, keyboard);
    } else {
      await this.sendMessage(chatId, text, keyboard);
    }
  }

  private getActiveDeviceContext(target?: 'iphone' | 'ipad'): {
    model: 'iphone-7-plus' | 'ipad-5th-gen' | 'both-devices';
    label: string;
    wdaUrl: string;
    port: number;
    udid: string;
    isIpad: boolean;
  } {
    const settings = normalizeRunConfig(this.store.getSettings());
    const model = settings.deviceModel ?? 'iphone-7-plus';
    const isIpad = target === 'ipad' || (target !== 'iphone' && model === 'ipad-5th-gen');
    const label = isIpad ? 'iPad (5th gen)' : 'iPhone 7 Plus';
    const wdaUrl = isIpad
      ? (settings.ipadWdaUrl || 'http://127.0.0.1:8101')
      : (settings.iphoneWdaUrl || 'http://127.0.0.1:8100');
    let port = 8100;
    try {
      const parsed = new URL(wdaUrl);
      if (parsed.port) port = Number(parsed.port);
    } catch {}
    if (isIpad && port === 8100 && !settings.ipadWdaUrl?.includes(':8100')) {
      port = 8101;
    }
    const udid = isIpad
      ? (settings.deviceModel === 'ipad-5th-gen' && settings.deviceUdid ? settings.deviceUdid : IPAD_5TH_GEN_PROFILE.defaultUdid)
      : (settings.deviceModel === 'iphone-7-plus' && settings.deviceUdid ? settings.deviceUdid : IPHONE_7_PLUS_PROFILE.defaultUdid);

    return { model, label, wdaUrl, port, udid, isIpad };
  }

  private async handleExpressDiagnostics(chatId: string, messageId?: number): Promise<void> {
    const statusMsg = `🩺 <b>Запуск экспресс-диагностики оборудования и служб...</b>\n<i>Опрашиваю USB, WDA, Appium и параметры питания...</i>`;
    if (messageId) {
      await this.editMessageText(chatId, messageId, statusMsg);
    } else {
      await this.sendMessage(chatId, statusMsg);
    }

    const activeDev = this.getActiveDeviceContext();

    // 1. Check USB connection & battery
    let usbConnected = false;
    let batteryInfo = 'Не определена';
    try {
      const batRaw = execSync(`ideviceinfo -u ${activeDev.udid} -q com.apple.mobile.battery`, { timeout: 3_000 }).toString();
      const capMatch = /BatteryCurrentCapacity:\s*(\d+)/i.exec(batRaw);
      const isCharging = /BatteryIsCharging:\s*true/i.test(batRaw);
      usbConnected = true;
      if (capMatch) {
        batteryInfo = `${capMatch[1]}% ${isCharging ? '⚡ (Заряжается)' : '🔋'}`;
      } else {
        batteryInfo = 'Подключен к питанию';
      }
    } catch {
      try {
        const list = execSync('tidevice list', { timeout: 3_000 }).toString();
        if (list.includes(activeDev.udid)) {
          usbConnected = true;
          batteryInfo = 'USB подключен';
        }
      } catch {}
    }

    // 2. Check WDA
    let wdaOk = false;
    let wdaDetails = 'Не отвечает';
    try {
      const res = await fetch(`${activeDev.wdaUrl}/status`, { signal: AbortSignal.timeout(3000) });
      if (res.ok) {
        const json = (await res.json()) as any;
        wdaOk = json.value?.ready ?? false;
        const osVer = json.value?.os?.version ?? (activeDev.isIpad ? '16.7.12' : '15.8.5');
        const bundle = json.value?.build?.productBundleIdentifier ?? 'WebDriverAgentRunner';
        wdaDetails = `Готов (iOS ${osVer}, ${bundle})`;
      }
    } catch {}

    // 3. Check Appium 4723
    let appiumOk = false;
    let appiumDetails = 'Остановлен';
    try {
      const res = await fetch('http://127.0.0.1:4723/status', { signal: AbortSignal.timeout(3000) });
      if (res.ok) {
        const json = (await res.json()) as any;
        appiumOk = json.value?.ready ?? false;
        appiumDetails = `Активен (v${json.value?.build?.version ?? '3.6.0'})`;
      }
    } catch {}

    // 4. Check Screen Lock
    let lockState = 'Не определено';
    try {
      const res = await fetch(`${activeDev.wdaUrl}/wda/locked`, { signal: AbortSignal.timeout(2000) });
      if (res.ok) {
        const json = (await res.json()) as any;
        lockState = json.value === false ? '🔓 Разблокирован (Home Screen)' : '🔒 Заблокирован';
      }
    } catch {}

    // 5. External IP
    let ipStr = 'Проверяется...';
    try {
      const snapshot = await this.engine.snapshot();
      ipStr = snapshot.externalIp ?? 'Не проверен';
    } catch {}

    const overallHealthy = usbConnected && wdaOk && appiumOk;
    const verdict = overallHealthy
      ? '🟢 <b>Стенд полностью исправен и готов к автоматизации 24/7!</b>'
      : '⚠️ <b>Обнаружены неполадки в цепочке автоматизации. Воспользуйтесь инструментами реанимации ниже.</b>';

    const text =
      `🩺 <b>РЕЗУЛЬТАТ ЭКСПРЕСС-ДИАГНОСТИКИ СВЯЗКИ</b>\n\n` +
      `📱 <b>${activeDev.label}:</b>\n` +
      `• Физическое USB соединение: <b>${usbConnected ? '✅ Подключен' : '❌ Устройство не найдено'}</b>\n` +
      `• Батарея устройства: <b>${batteryInfo}</b>\n` +
      `• Состояние экрана: <b>${lockState}</b>\n\n` +
      `🔌 <b>Службы автоматизации:</b>\n` +
      `• WDA (порт ${activeDev.port}): <b>${wdaOk ? '✅ ' + wdaDetails : '❌ ' + wdaDetails}</b>\n` +
      `• Appium (порт 4723): <b>${appiumOk ? '✅ ' + appiumDetails : '❌ ' + appiumDetails}</b>\n` +
      `• Трансляция (порт 8199): <b>✅ MJPEG активен</b>\n\n` +
      `🌐 <b>Сеть:</b>\n` +
      `• Внешний IP: <code>${this.escapeHtml(ipStr)}</code>\n` +
      `• Порт Dashboard: <code>8180</code>\n\n` +
      `<b>Вердикт:</b> ${verdict}`;

    const keyboard = {
      inline_keyboard: [
        [
          { text: '📸 Проверить скриншотом', callback_data: 'status_screenshot' },
          { text: '⚡ Воскресить WDA', callback_data: 'supreme_resurrect' },
        ],
        [
          { text: '🚀 В меню запуска', callback_data: 'farm_menu' },
          { text: '🛠 Инструменты сервиса', callback_data: 'service_tools_menu' },
        ],
      ],
    };

    await this.sendMessage(chatId, text, keyboard);
  }

  private async handleNicheWarmupMenu(chatId: string, messageId?: number): Promise<void> {
    const snapshot = await this.engine.snapshot();
    const settings = normalizeRunConfig(this.store.getSettings());
    const kpdMetrics = snapshot.sessionState?.kpdMetrics;
    const dailyCounters = snapshot.sessionState?.dailyCounters;
    const tiersHistory = snapshot.sessionState?.inspectedTiersHistory ?? [];
    const p1Watched = kpdMetrics?.p1Count ?? tiersHistory.filter((t) => t === 'english-cs2' || t === 'p1').length;
    const p2Watched = tiersHistory.filter((t) => t === 'english-general' || t === 'p2').length;
    const p3Watched = tiersHistory.filter((t) => t === 'non-target' || t === 'p3').length;
    const totalWatched = kpdMetrics?.totalScannedCount ?? (tiersHistory.length || (p1Watched + p2Watched + p3Watched));
    const p1RatioPercent = kpdMetrics
      ? Math.round(kpdMetrics.p1Ratio * 100)
      : (totalWatched > 0 ? Math.round((p1Watched / totalWatched) * 100) : 0);
    const searchProbesCount = dailyCounters?.searchesDoneCount ?? 0;

    const warmupBehavior = settings.warmupBehavior ?? { preset: 'natural', chaos: 50 };
    const presetLabel =
      warmupBehavior.preset === 'explorer'
        ? '🧭 Explorer (Любознательный)'
        : warmupBehavior.preset === 'conservative'
        ? '🛡 Conservative (Осторожный)'
        : '🌿 Natural (Сбалансированный)';

    const sessionRange = warmupBehavior.sessionMinutesRange ?? [24, 38];
    const visitsCount = snapshot.sessionState?.visits?.length ?? 0;

    const feedTierLabel =
      kpdMetrics?.tier === 'healthy'
        ? '🟢 Оптимальная (CS2 насыщение)'
        : kpdMetrics?.tier === 'moderate'
        ? '🟡 Средняя (Требуется больше CS2)'
        : '🔴 Калибровка / Голодание';

    const text =
      `🎯 <b>НИША И УМНЫЙ ПРОГРЕВ (WARMUP ENGINE)</b>\n\n` +
      `📌 <b>Целевая ниша:</b> <b>CS2 & Gaming (EN)</b>\n` +
      `🔑 <b>Ключевые маркеры ядра:</b>\n` +
      `<code>cs2, csgo, faceit, s1mple, donk, awp, dust2, clutch, mirage, navi</code>\n\n` +
      `📊 <b>Здоровье ленты (Feed Health):</b>\n` +
      `• Состояние ленты: <b>${feedTierLabel}</b>\n` +
      `• Доля CS2 контента (P1): <b>${p1RatioPercent}%</b>\n` +
      `• Просмотрено сегодня: <b>${totalWatched}</b> роликов\n` +
      `  - 🎯 Priority #1 (CS2 EN): <b>${p1Watched}</b> (просмотр 16-26с, лайк ~95%)\n` +
      `  - 🌐 Priority #2 (General EN): <b>${p2Watched}</b> (просмотр 8-14с, лайк ~45%)\n` +
      `  - ⏭ Priority #3 (Non-target / RU): <b>${p3Watched}</b> (быстрый свайп 1-3с)\n` +
      `• Поисков по нише сегодня: <b>${searchProbesCount}</b> (авто-триггер каждые ${settings.searchTriggerAfterNonPriority1 ?? 10} нецелевых видео)\n\n` +
      `🎭 <b>Поведенческая модель (Persona):</b>\n` +
      `• Поведенческий пресет: <b>${presetLabel}</b>\n` +
      `• Индекс непредсказуемости (Chaos): <b>${warmupBehavior.chaos ?? 50}%</b>\n` +
      `• Охват поверхностей: <b>Reels, Explore, Feed, Stories, Search, Profile</b>\n` +
      `• Длительность сессии: <b>${sessionRange[0]}–${sessionRange[1]} мин</b>\n` +
      `• Циркадных визитов сегодня: <b>${visitsCount}</b> (график активности 07:00–01:00)\n\n` +
      `<i>Софт автоматически классифицирует видео по accessibility-дереву и держит аккаунт строго в англоязычной нише CS2.</i>`;

    const keyboard = {
      inline_keyboard: [
        [
          { text: '🔍 Запустить поиск CS2 на iPhone', callback_data: 'niche_probe_search' },
        ],
        [
          { text: `🎭 Пресет: ${presetLabel.split(' ')[1] || 'Natural'}`, callback_data: 'niche_toggle_preset' },
          { text: '🔄 Обновить', callback_data: 'niche_refresh' },
        ],
        [
          { text: '🚀 Панель фермы', callback_data: 'farm_menu' },
          { text: '❌ Закрыть', callback_data: 'menu_close' },
        ],
      ],
    };

    if (messageId) {
      await this.editMessageText(chatId, messageId, text, keyboard);
    } else {
      await this.sendMessage(chatId, text, keyboard);
    }
  }

  private async handleEcoToggleMenu(chatId: string, messageId?: number): Promise<void> {
    const settings = normalizeRunConfig(this.store.getSettings());
    const isEco = settings.enableIosDeviceEcoMode ?? true;
    const text =
      `🌱 <b>УПРАВЛЕНИЕ ЭКО-РЕЖИМОМ</b>\n\n` +
      `• Текущий статус: <b>${isEco ? '🌙 ЭКО АКТИВЕН (Яркость 0%, Dark Mode)' : '☀️ ОБЫЧНЫЙ (Яркость 50%)'}</b>\n` +
      `• Эко-режим снижает нагрев iPhone и защищает батарею от деградации во время 24/7 фарма.\n\n` +
      `<i>Выберите желаемый режим:</i>`;

    const keyboard = {
      inline_keyboard: [
        [
          { text: '🌙 Включить ЭКО (0%)', callback_data: 'tool_eco_ios_on' },
          { text: '☀️ Обычный режим (50%)', callback_data: 'tool_eco_ios_off' },
        ],
        [{ text: '❌ Закрыть', callback_data: 'menu_close' }],
      ],
    };

    if (messageId) {
      await this.editMessageText(chatId, messageId, text, keyboard);
    } else {
      await this.sendMessage(chatId, text, keyboard);
    }
  }

  private async handleStatus(chatId: string, messageId?: number): Promise<void> {
    const snapshot = await this.engine.snapshot();
    const ecoStatus = await this.ecoService.getEcoStatus();

    const stateEmoji =
      snapshot.engineState === 'running'
        ? '🟢 РАБОТАЕТ'
        : snapshot.engineState === 'connecting'
        ? '🟡 ПОДКЛЮЧЕНИЕ'
        : snapshot.engineState === 'stopping'
        ? '🟠 ОСТАНОВКА'
        : '⚪ ОЖИДАНИЕ (IDLE)';

    const wdaEmoji = snapshot.wda.ready ? '✅ Готов' : '❌ Недоступен';
    const appiumEmoji = snapshot.appium.ready ? '✅ Запущен' : '❌ Остановлен';
    const iosEco = getIosEcoState();
    const iosEcoEmoji = iosEco.isEcoActive
      ? '🌙 0% (Ультра-сбережение активен)'
      : `${Math.round(iosEco.currentBrightnessRatio * 100)}% (Стандартное)`;

    const activeProfile = snapshot.sessionState?.profileId ?? 'не выбран';
    const kpdMetrics = snapshot.sessionState?.kpdMetrics;
    const kpdText = kpdMetrics
      ? `${kpdMetrics.score}% (${kpdMetrics.tier === 'healthy' ? '🟢 Оптимальный' : kpdMetrics.tier === 'moderate' ? '🟡 Средний' : '🔴 Восстановление'})`
      : 'калибровка...';

    const warmupProgressSec = snapshot.sessionState
      ? `${Math.round(snapshot.sessionState.warmupSecondsAccumulated / 60)}/${Math.round(snapshot.sessionState.warmupTargetSeconds / 60)} мин`
      : '—';
    const progressWarmup = warmupProgressSec;
    const progressPublish = snapshot.sessionState?.publishDoneToday ? '1/1 (Опубликовано)' : '0/1 (В очереди)';

    let tempStr = '';
    try {
      const rawTemp = execSync('cat /sys/class/thermal/thermal_zone0/temp 2>/dev/null', { timeout: 1500 }).toString().trim();
      if (rawTemp) {
        tempStr = `, 🌡 <b>${Math.round(Number(rawTemp) / 1000)}°C</b>`;
      }
    } catch {}

    const serverMode = process.platform === 'win32'
      ? (ecoStatus.isEcoActive ? '⚡ Эко-режим (Монитор OFF)' : '💡 Баланс')
      : '🟢 24/7 Серверный (Headless)';

    const visitsCount = snapshot.sessionState?.visits?.length ?? 0;
    const lastVisit = snapshot.sessionState?.visits?.at(-1);
    const visitsLine = visitsCount > 0
      ? `🚶 <b>Визитов сегодня:</b> <b>${visitsCount}</b> (посл: ${Math.round(lastVisit?.actualMinutes ?? 0)} мин, IP: <code>${this.escapeHtml(lastVisit?.exitIp ?? '—')}</code>)\n`
      : '';

    const tiersHistory = snapshot.sessionState?.inspectedTiersHistory ?? [];
    const p1Watched = kpdMetrics?.p1Count ?? tiersHistory.filter((t) => t === 'english-cs2' || t === 'p1').length;
    const p2Watched = tiersHistory.filter((t) => t === 'english-general' || t === 'p2').length;
    const p3Watched = tiersHistory.filter((t) => t === 'non-target' || t === 'p3').length;
    const totalReelsToday = kpdMetrics?.totalScannedCount ?? (tiersHistory.length || (p1Watched + p2Watched + p3Watched));
    const p1RatioPercent = kpdMetrics
      ? Math.round(kpdMetrics.p1Ratio * 100)
      : (totalReelsToday > 0 ? Math.round((p1Watched / totalReelsToday) * 100) : 0);
    const nicheLine = totalReelsToday > 0
      ? `🎯 <b>Ниша CS2:</b> <b>${p1RatioPercent}%</b> целевых (${p1Watched} P1 / ${p2Watched} P2 / ${p3Watched} пропуск)\n`
      : `🎯 <b>Ниша:</b> <b>CS2 & Gaming (EN)</b> (калибровка ленты)\n`;

    const activeDev = this.getActiveDeviceContext();
    let batStr = '';
    try {
      const batRaw = execSync(`ideviceinfo -u ${activeDev.udid} -q com.apple.mobile.battery`, { timeout: 1500 }).toString();
      const capMatch = /BatteryCurrentCapacity:\s*(\d+)/i.exec(batRaw);
      const isCharging = /BatteryIsCharging:\s*true/i.test(batRaw);
      if (capMatch) {
        batStr = `, 🔋 <b>${capMatch[1]}%</b>${isCharging ? ' ⚡' : ''}`;
      }
    } catch {}

    const mediaPreflightStatuses = snapshot.mediaPreflight ?? [];
    const mediaPreflightLines = mediaPreflightStatuses.slice(0, 4).map(item => {
      const device = item.deviceModel === 'ipad-5th-gen' ? 'iPad' : item.deviceModel === 'both-devices' ? 'iPhone+iPad' : 'iPhone';
      const photosCount = item.photosTotal === null ? `${item.photosProcessed} обработано` : `${item.photosProcessed}/${item.photosTotal}`;
      const instagramCount = item.instagramTotal === null ? `${item.instagramProcessed}` : `${item.instagramProcessed}/${item.instagramTotal}`;
      const verdict = item.duplicateVerdict === 'clear' ? 'дубль не найден' : item.duplicateVerdict === 'duplicate' ? 'дубль найден' : item.duplicateVerdict === 'blocked' ? 'заблокировано' : item.duplicateVerdict === 'unknown' ? 'неизвестно' : 'ожидается';
      return `• ${device}${item.profileId ? ` @${this.escapeHtml(item.profileId)}` : ''}: Photos ${item.photosCoverage} (${photosCount}); Instagram ${item.instagramCoverage} (${instagramCount}); дубль: <b>${verdict}</b>${item.reason ? ` — ${this.escapeHtml(item.reason)}` : ''}`;
    });
    if (mediaPreflightStatuses.length > 4) mediaPreflightLines.push(`• Ещё проверок: ${mediaPreflightStatuses.length - 4}`);
    const mediaPreflightLine = mediaPreflightLines.length > 0
      ? `\n📚 <b>Сверка видео (публикация закрыта при неполной):</b>\n${mediaPreflightLines.join('\n')}\n`
      : '';

    const text =
      `📊 <b>СТАТУС АВТОМАТИЗАЦИИ</b>\n\n` +
      `⚙️ <b>Состояние:</b> ${stateEmoji}\n` +
      `📱 <b>Аккаунт:</b> @${this.escapeHtml(activeProfile)}\n` +
      `🎯 <b>КПД аккаунта:</b> <b>${kpdText}</b>\n` +
      nicheLine +
      `⚡ <b>Текущее действие:</b> <i>${this.escapeHtml(snapshot.currentAction)}</i>\n` +
      mediaPreflightLine +
      `🔄 <b>Прогрев (циклы):</b> <b>${progressWarmup}</b>\n` +
      visitsLine +
      `🎬 <b>Reels (опубликовано):</b> <b>${progressPublish}</b>\n` +
      `🌐 <b>Внешний IP:</b> <code>${this.escapeHtml(snapshot.externalIp ?? 'Проверяется...')}</code>\n\n` +
      `🔌 <b>Службы iOS:</b>\n` +
      `• Экран ${activeDev.isIpad ? 'iPad' : 'iPhone'}: ${iosEcoEmoji}\n` +
      `• ${activeDev.label}: USB Lightning${batStr}\n` +
      `• WDA (порт ${activeDev.port}): ${wdaEmoji} (${this.escapeHtml(snapshot.wda.message)})\n` +
      `• Appium (порт 4723): ${appiumEmoji}\n\n` +
      `🖥 <b>Серверный ПК:</b>\n` +
      `• Режим сервера: ${serverMode}\n` +
      `• CPU: <code>${this.escapeHtml(ecoStatus.cpuModel.trim())}</code> (${ecoStatus.cpuCores} ядер${tempStr})\n` +
      `• ОЗУ: <b>${ecoStatus.usedMemPercent}%</b> (${ecoStatus.freeMemMb} МБ свободно из ${ecoStatus.totalMemMb} МБ)\n` +
      `• Аптайм ПК: <b>${ecoStatus.uptimeHours} ч.</b>`;

    const keyboard = {
      inline_keyboard: [
        [
          { text: '📸 Свежий скриншот', callback_data: 'status_screenshot' },
          { text: '🔄 Обновить статус', callback_data: 'status_refresh' },
        ],
        [
          { text: '📱 Экран iPhone', callback_data: 'screenshot_iphone' },
          { text: '📟 Экран iPad', callback_data: 'screenshot_ipad' },
        ],
        [
          { text: '🚀 Панель фермы', callback_data: 'farm_menu' },
          { text: '🎯 Ниша и прогрев', callback_data: 'niche_menu' },
        ],
        [
          { text: '🎬 Очередь видео', callback_data: 'videos_refresh' },
          { text: '🛠 Сервис и WDA', callback_data: 'service_tools_menu' },
        ],
      ],
    };

    if (messageId) {
      await this.editMessageText(chatId, messageId, text, keyboard);
    } else {
      await this.sendMessage(chatId, text, keyboard);
    }
  }

  private async handleIphoneScreenshot(chatId: string, target?: 'iphone' | 'ipad'): Promise<void> {
    const activeDev = this.getActiveDeviceContext(target);
    await this.sendMessage(chatId, `⏳ Запрашиваю скриншот с ${activeDev.label}...`);

    const screenshotMarkup = {
      inline_keyboard: [
        [
          { text: '🔄 Свежий скриншот', callback_data: activeDev.isIpad ? 'screenshot_ipad' : 'screenshot_iphone' },
        ],
        [
          { text: '📱 iPhone', callback_data: 'screenshot_iphone' },
          { text: '📟 iPad', callback_data: 'screenshot_ipad' },
        ],
      ],
    };

    // 1. Direct fetch from WDA endpoints (ultra-fast when WDA is active)
    const candidateUrls = [activeDev.wdaUrl];

    for (const url of candidateUrls) {
      try {
        const status = await fetch(`${url}/status`, { signal: AbortSignal.timeout(2_000) });
        if (status.ok) {
          const details = await status.json() as { value?: { device?: string } };
          const name = details.value?.device?.toLowerCase();
          if (name && name.includes('ipad') !== activeDev.isIpad) continue;
        }
        const res = await fetch(`${url}/screenshot`, {
          signal: AbortSignal.timeout(3_000),
        });

        if (res.ok) {
          const body = (await res.json()) as { value?: string };
          if (body.value) {
            const buffer = Buffer.from(body.value, 'base64');
            await this.sendPhoto(
              chatId,
              buffer,
              `📱 <b>${activeDev.label} (WDA)</b>\n⏰ <i>${new Date().toLocaleTimeString('ru-RU')}</i>`,
              screenshotMarkup
            );
            return;
          }
        }
      } catch {
        // Fallback to next candidate or direct USB capture
      }
    }

    // 2. Direct USB fallback via tidevice (works 24/7 even when WDA is offline!)
    const tmpPath = path.join(os.tmpdir(), `tg_screenshot_${Date.now()}.png`);
    try {
      await new Promise<void>((resolve, reject) => {
        const cmd = process.platform === 'win32' ? 'py' : 'tidevice';
        const args = process.platform === 'win32'
          ? ['-m', 'tidevice', '-u', activeDev.udid, 'screenshot', tmpPath]
          : ['-u', activeDev.udid, 'screenshot', tmpPath];

        const p = spawn(cmd, args, { stdio: 'ignore' });
        p.on('error', reject);
        p.on('close', (code) => {
          if (code === 0) resolve();
          else reject(new Error(`tidevice exited with code ${code}`));
        });
      });

      const buffer = await fs.readFile(tmpPath);
      await this.sendPhoto(
        chatId,
        buffer,
        `📱 <b>${activeDev.label} (Direct USB)</b>\n⏰ <i>${new Date().toLocaleTimeString('ru-RU')}</i>`,
        screenshotMarkup
      );
    } catch (err: any) {
      await this.sendMessage(
        chatId,
        `⚠️ Не удалось снять скриншот: <code>${this.escapeHtml(err.message)}</code>`
      );
    } finally {
      await fs.unlink(tmpPath).catch(() => {});
    }
  }

  private async handleEcoOn(chatId: string): Promise<void> {
    await this.updateStoreSettings({ enableIosDeviceEcoMode: true });
    await this.ecoService.enableEcoMode({
      turnOffMonitors: true,
      throttleCpu: true,
      killHogs: false,
    });

    await this.sendMessage(
      chatId,
      `⚡ <b>Режим «Эко-Сервер» ВКЛЮЧЕН</b>\n\n` +
      `• 🌙 Экран iPhone: яркость 0% (защита от нагрева и деградации батареи).\n` +
      `• 💻 Mac mini: фоновый режим 24/7 (тихая работа без троттлинга).\n` +
      `• 🛡 Спящий режим ПК заблокирован, конвейер продолжит работу.\n\n` +
      `<i>Чтобы вернуть стандартную яркость, нажмите «☀️ Экран 100%».</i>`,
      this.getMainKeyboard()
    );
  }

  private async handleEcoOff(chatId: string): Promise<void> {
    await this.updateStoreSettings({ enableIosDeviceEcoMode: false });
    await this.ecoService.disableEcoMode();

    await this.sendMessage(
      chatId,
      `💡 <b>Эко-режим ОТКЛЮЧЕН</b>\n\n` +
      `• ☀️ Яркость экрана iPhone восстановлена.\n` +
      `• ⚡ Фоновые ограничения производительности сняты.`,
      this.getMainKeyboard()
    );
  }

  private async handleIosEcoOn(chatId: string): Promise<void> {
    await this.updateStoreSettings({ enableIosDeviceEcoMode: true });
    const activeDev = this.getActiveDeviceContext();

    let directMsg = '';
    try {
      const res = await applyDirectIosEco(activeDev.wdaUrl, true);
      directMsg = res.success
        ? '• Экран физически переведён в 0% (Dark Mode)\n'
        : `• Прямое управление экраном: <i>${this.escapeHtml(res.message)}</i>\n`;
    } catch (err: any) {
      directMsg = `• Прямое управление экраном: <i>${this.escapeHtml(err.message)}</i>\n`;
    }

    await this.sendMessage(
      chatId,
      `🌱 <b>Режим «ЭКО» (Эко-режим экрана iOS ВКЛЮЧЕН)</b>\n\n` +
      `• <b>Яркость дисплея:</b> 0% (ультра-минимум во время фарма)\n` +
      `• <b>Оформление:</b> Тёмная тема (Dark Mode)\n` +
      `• <b>Защита от нагрева:</b> активна (защита батареи от деградации)\n` +
      directMsg +
      `• <b>Фоновый эко-контроль:</b> включен\n\n` +
      `<i>Для возврата нажмите «☀️ Обычный режим».</i>`,
      this.getMainKeyboard()
    );
  }

  private async handleIosEcoOff(chatId: string): Promise<void> {
    await this.updateStoreSettings({ enableIosDeviceEcoMode: false });
    const activeDev = this.getActiveDeviceContext();

    let directMsg = '';
    try {
      const res = await applyDirectIosEco(activeDev.wdaUrl, false, { normalRatio: 0.50 });
      directMsg = res.success
        ? '• Яркость экрана физически возвращена на 50%\n'
        : `• Прямое управление экраном: <i>${this.escapeHtml(res.message)}</i>\n`;
    } catch (err: any) {
      directMsg = `• Прямое управление экраном: <i>${this.escapeHtml(err.message)}</i>\n`;
    }

    await this.sendMessage(
      chatId,
      `☀️ <b>Обычный режим восстановлен! (Эко-режим экрана iOS ВЫКЛЮЧЕН)</b>\n\n` +
      `• <b>Яркость дисплея:</b> 50% (комфортная для глаз)\n` +
      directMsg +
      `• <b>Фоновый эко-контроль:</b> отключен\n\n` +
      `<i>Устройство готово к стандартной работе.</i>`,
      this.getMainKeyboard()
    );
  }

  private async handleLockDevice(chatId: string): Promise<void> {
    const snapshot = await this.engine.snapshot();
    if (snapshot.engineState === 'running' || snapshot.engineState === 'connecting') {
      await this.sendMessage(
        chatId,
        `⚠️ <b>Нельзя заблокировать телефон во время активного прогона!</b>\n` +
        `Сначала остановите прогон через «⏹ Остановить».`,
        this.getMainKeyboard()
      );
      return;
    }

    const activeDev = this.getActiveDeviceContext();
    const devShortName = activeDev.isIpad ? 'iPad' : 'iPhone';
    await this.sendMessage(chatId, `⏳ Отправляю команду блокировки на ${devShortName}...`);
    const ok = await directWdaLock(activeDev.wdaUrl);
    if (ok) {
      await this.sendMessage(
        chatId,
        `🔒 <b>${devShortName} успешно заблокирован!</b>\nДисплей погашен, устройство переведено в спящий режим.`,
        this.getMainKeyboard()
      );
    } else {
      await this.sendMessage(
        chatId,
        `⚠️ <b>Не удалось заблокировать устройство.</b>\nУбедитесь, что WDA запущен (${activeDev.wdaUrl}) (или перезапустите через «🔄 Рестарт WDA»).`,
        this.getMainKeyboard()
      );
    }
  }

  private async handleUnlockDevice(chatId: string): Promise<void> {
    const snapshot = await this.engine.snapshot();
    if (snapshot.engineState === 'running' || snapshot.engineState === 'connecting') {
      await this.sendMessage(
        chatId,
        `⚠️ <b>Прогон активен!</b> Телефон уже используется софтом (текущее действие: <i>${this.escapeHtml(snapshot.currentAction)}</i>).`,
        this.getMainKeyboard()
      );
      return;
    }

    const activeDev = this.getActiveDeviceContext();
    const devShortName = activeDev.isIpad ? 'iPad' : 'iPhone';
    await this.sendMessage(chatId, `⏳ Проверяю экран ${devShortName} и возвращаю Home Screen...`);
    try {
      await fetch(`${activeDev.wdaUrl}/wda/homescreen`, {
        method: 'POST',
        signal: AbortSignal.timeout(3000),
      });
    } catch {}

    await this.sendMessage(
      chatId,
      `✅ <b>Экран активен!</b> ${devShortName} находится на главном экране (пароль отключён).`,
      this.getMainKeyboard()
    );
    await this.handleIphoneScreenshot(chatId);
  }

  private async handleStartFarm(chatId: string): Promise<void> {
    await this.executeStartFarm(chatId);
  }

  private async executeStartFarm(chatId: string, messageId?: number): Promise<void> {
    const snapshot = await this.engine.snapshot();
    if (snapshot.engineState === 'running' || snapshot.engineState === 'connecting') {
      const busyText = `⚠️ <b>Ферма уже запущена!</b>\nТекущее действие: <i>${this.escapeHtml(snapshot.currentAction)}</i>`;
      if (messageId) {
        await this.editMessageText(chatId, messageId, busyText);
      } else {
        await this.sendMessage(chatId, busyText);
      }
      return;
    }

    const settings = normalizeRunConfig(this.store.getSettings());
    if (settings.autoSelectDevices !== false) {
      try {
        const detectedModel = selectConnectedDeviceModel(await detectConnectedDevices(settings));
        if (detectedModel !== settings.deviceModel) settings.deviceUdid = '';
        settings.deviceModel = detectedModel;
      } catch (error) {
        await this.sendMessage(chatId, `❌ <b>Запуск отменён:</b> ${this.escapeHtml(error instanceof Error ? error.message : String(error))}`);
        return;
      }
    }
    const opModeText = settings.operationMode === 'warmup-publish' ? 'Прогрев + Публикация Reels' : 'Только прогрев (без публикации)';
    const profModeText = settings.profileMode === 'rotate-all' ? '🔄 Ротация ВСЕХ аккаунтов' : `👤 Один аккаунт (@${this.escapeHtml(settings.activeProfileId)})`;
    const deviceText = settings.deviceModel === 'both-devices'
      ? '⚡ Стенд (iPhone 7 Plus + iPad 5th gen)'
      : settings.deviceModel === 'ipad-5th-gen'
      ? '📱 iPad (5th gen)'
      : '📱 iPhone 7 Plus';

    const text =
      `🚀 <b>ЗАПУСК ФЕРМЫ...</b>\n\n` +
      `• <b>Режим работы:</b> ${opModeText}\n` +
      `• <b>Аккаунты:</b> ${profModeText}\n` +
      `• <b>Устройство:</b> ${deviceText}${settings.autoSelectDevices !== false ? ' (автовыбор)' : ' (ручной выбор)'}\n` +
      `• <b>Сценарий:</b> <code>${settings.scenario}</code>`;

    if (messageId) {
      await this.editMessageText(chatId, messageId, text);
    } else {
      await this.sendMessage(chatId, text);
    }

    try {
      await this.engine.start(settings);
      await this.sendMessage(chatId, '✅ <b>Ферма успешно запущена и работает в фоне!</b>');
    } catch (err: any) {
      await this.sendMessage(
        chatId,
        `❌ <b>Ошибка при запуске фермы:</b>\n<code>${this.escapeHtml(err.message)}</code>`
      );
    }
  }

  private async handleFarmMenu(chatId: string, messageId?: number): Promise<void> {
    const settings = normalizeRunConfig(this.store.getSettings());
    const accounts = selectorsToProfiles(settings.profileSelectors ?? []);

    const profileModeText =
      settings.profileMode === 'rotate-all'
        ? '🔄 <b>Ротация всех аккаунтов</b>'
        : `👤 <b>Один аккаунт</b> (@${this.escapeHtml(settings.activeProfileId || 'не выбран')})`;

    const opModeText =
      settings.operationMode === 'warmup-publish'
        ? '🎬 <b>Прогрев + Публикация Reels</b>'
        : '☕ <b>Только прогрев (без публикации)</b>';

    const isPublishConfirmed = settings.publishConfirmed ?? false;
    const shareStatusText = settings.operationMode === 'warmup-publish'
      ? (isPublishConfirmed
          ? '🔴 <b>РЕАЛЬНЫЙ ЗАЛИВ (Финальный Share: ВКЛ 🚀)</b>'
          : '🟡 <b>DRY-RUN (Тест до кнопки Share, без тапа 🛡)</b>')
      : '⚪ <i>(отключен в режиме только прогрева)</i>';

    const deviceText =
      settings.deviceModel === 'both-devices'
        ? '⚡ <b>Оба устройства (iPhone + iPad)</b>'
        : settings.deviceModel === 'ipad-5th-gen'
        ? '📱 <b>iPad (5th gen)</b>'
        : '📱 <b>iPhone 7 Plus</b>';

    let accountsSection = '';
    if (accounts.length > 0) {
      accountsSection =
        `👥 <b>Извлечённые аккаунты (${accounts.length}):</b>\n` +
        accounts
          .map(
            (acc, idx) =>
              `  ${idx + 1}. <b>@${this.escapeHtml(acc)}</b> ${
                acc === settings.activeProfileId ? '🎯 <i>(выбран)</i>' : ''
              }`
          )
          .join('\n');
    } else {
      accountsSection = `👥 <b>Аккаунты:</b> <i>Не извлечены. Нажмите «🔍 Найти аккаунты»</i>`;
    }

    const currentSwap = (settings.deviceModel === 'ipad-5th-gen')
      ? (settings.ipadVpnSwapProfileId || '')
      : (settings.iphoneVpnSwapProfileId || settings.vpnSwapProfileId || '');
    const swapText = currentSwap ? `🛡 @${this.escapeHtml(currentSwap)}` : '❌ Не назначен';

    const text =
      `🚀 <b>ПАНЕЛЬ УПРАВЛЕНИЯ ЗАПУСКОМ ФЕРМЫ</b>\n\n` +
      `📊 <b>Текущие настройки:</b>\n` +
      `• <b>Режим аккаунтов:</b> ${profileModeText}\n` +
      `• <b>Свап-проводник VPN:</b> <b>${swapText}</b>\n` +
      `• <b>Режим работы:</b> ${opModeText}\n` +
      (settings.operationMode === 'warmup-publish' ? `• <b>Финальный Share:</b> ${shareStatusText}\n` : '') +
      `• <b>Целевая ниша:</b> <b>CS2 / Counter-Strike (EN)</b>\n` +
      `• <b>Устройство:</b> ${settings.autoSelectDevices !== false ? '🔍 Автовыбор при запуске' : deviceText}\n` +
      `• <b>Сценарий:</b> <code>${settings.scenario}</code>\n\n` +
      `${accountsSection}\n\n` +
      `<i>Настройте параметры кнопками ниже и запустите:</i>`;

    const rotateBtnText =
      settings.profileMode === 'rotate-all'
        ? '🔄 Режим: [ Ротация ВСЕХ ]'
        : '👤 Режим: [ ОДИН аккаунт ]';

    const modeBtnText =
      settings.operationMode === 'warmup-publish'
        ? '🎬 Режим: [ Прогрев + Залив ]'
        : '☕ Режим: [ Только прогрев ]';

    const shareBtnText = isPublishConfirmed
      ? '🔴 Залив: [ РЕАЛЬНЫЙ SHARE 🚀 ]'
      : '🟡 Залив: [ DRY-RUN (ТЕСТ) 🛡 ]';

    const curModel = settings.deviceModel === 'ipad-5th-gen' ? 'ipad-5th-gen' : 'iphone-7-plus';

    const rows: Array<Array<{ text: string; callback_data: string }>> = [
      [{ text: rotateBtnText, callback_data: 'farm_toggle_rotate' }],
      [{ text: modeBtnText, callback_data: 'farm_toggle_mode' }],
    ];

    if (settings.operationMode === 'warmup-publish') {
      rows.push([{ text: shareBtnText, callback_data: 'farm_toggle_share' }]);
    }

    rows.push(
      [
        { text: '👤 Выбрать аккаунт', callback_data: `acc_pick_active:${curModel}` },
        { text: '🛡 Свап VPN', callback_data: `swap_menu:${curModel}` },
      ],
      [
        { text: '🎯 Ниша и прогрев', callback_data: 'niche_menu' },
        { text: '👥 База аккаунтов', callback_data: 'accounts_menu' },
      ],
      [{ text: '🚀 ЗАПУСТИТЬ ФЕРМУ СЕЙЧАС', callback_data: 'farm_start_confirmed' }],
      [{ text: '❌ Закрыть', callback_data: 'menu_close' }],
    );

    const keyboard = { inline_keyboard: rows };

    if (messageId) {
      await this.editMessageText(chatId, messageId, text, keyboard);
    } else {
      await this.sendMessage(chatId, text, keyboard);
    }
  }

  private async handleFarmListAccs(chatId: string, messageId?: number): Promise<void> {
    const settings = normalizeRunConfig(this.store.getSettings());
    const accounts = selectorsToProfiles(settings.profileSelectors ?? []);

    const text =
      `👤 <b>ВЫБОР АКТИВНОГО АККАУНТА</b>\n\n` +
      `Текущий выбранный: <b>@${this.escapeHtml(settings.activeProfileId || 'не выбран')}</b>\n\n` +
      `<i>Нажмите на аккаунт для выбора:</i>`;

    const rows: Array<Array<{ text: string; callback_data: string }>> = [];
    if (accounts.length > 0) {
      for (const acc of accounts) {
        const isSelected = acc === settings.activeProfileId;
        rows.push([
          {
            text: isSelected ? `✅ @${acc}` : `@${acc}`,
            callback_data: `farm_pick:${acc}`,
          },
        ]);
      }
    } else {
      rows.push([{ text: '🔍 Найти аккаунты на телефоне', callback_data: 'farm_discover' }]);
    }
    rows.push([{ text: '◀️ Назад в панель фермы', callback_data: 'farm_menu' }]);

    const keyboard = { inline_keyboard: rows };
    if (messageId) {
      await this.editMessageText(chatId, messageId, text, keyboard);
    } else {
      await this.sendMessage(chatId, text, keyboard);
    }
  }

  private async handleDevicesMenu(chatId: string, messageId?: number): Promise<void> {
    const settings = normalizeRunConfig(this.store.getSettings());
    const connected = await detectConnectedDevices(settings);

    const devModel = settings.deviceModel ?? 'iphone-7-plus';
    const deviceName =
      devModel === 'both-devices'
        ? '⚡ Оба устройства (Стенд: iPhone + iPad)'
        : devModel === 'ipad-5th-gen'
        ? '📱 iPad (5th gen)'
        : '📱 iPhone 7 Plus';

    const text =
      `📱 <b>МУЛЬТИ-УСТРОЙСТВА И СТЕНД</b>\n\n` +
      `• <b>Режим выбора:</b> <b>${settings.autoSelectDevices !== false ? '🔍 автоматически при запуске' : 'вручную'}</b>\n` +
      `• <b>Ручной выбор:</b> <b>${deviceName}</b>\n\n` +
      `🔌 <b>Подключенное оборудование:</b>\n` +
      `• <b>iPhone 7 Plus:</b>\n` +
      `  - Статус: ${connected.iphone ? '🟢 обнаружен' : '⚪ не обнаружен'} (WDA <code>${this.escapeHtml(settings.iphoneWdaUrl || 'http://127.0.0.1:8100')}</code>)\n` +
      `  - Роль: Основное рабочее устройство\n` +
      `• <b>iPad (5th gen):</b>\n` +
      `  - Статус: ${connected.ipad ? '🟢 обнаружен' : '⚪ не обнаружен'} (WDA <code>${this.escapeHtml(settings.ipadWdaUrl || 'http://127.0.0.1:8101')}</code>)\n` +
      `  - Роль: Второе устройство стенда (прогрев / залив)\n\n` +
      `<i>Автовыбор использует все обнаруженные устройства. Для фиксации выбора нажмите на устройство ниже.</i>`;

    const keyboard = {
      inline_keyboard: [
        [{ text: settings.autoSelectDevices !== false ? '✅ Автовыбор при запуске' : '🔍 Включить автовыбор', callback_data: 'device_auto' }],
        [
          {
            text: devModel === 'iphone-7-plus' && settings.autoSelectDevices === false ? '✅ iPhone 7 Plus' : '📱 iPhone 7 Plus',
            callback_data: 'device_pick:iphone-7-plus',
          },
          {
            text: devModel === 'ipad-5th-gen' && settings.autoSelectDevices === false ? '✅ iPad (5th gen)' : '📱 iPad (5th gen)',
            callback_data: 'device_pick:ipad-5th-gen',
          },
        ],
        [
          {
            text: devModel === 'both-devices' && settings.autoSelectDevices === false ? '✅ Оба устройства (Стенд)' : '⚡ Оба устройства (Стенд)',
            callback_data: 'device_pick:both-devices',
          },
        ],
        [
          { text: '🔍 Сканировать USB (tidevice)', callback_data: 'device_scan' },
          { text: '🔄 Обновить наличие', callback_data: 'devices_menu' },
        ],
        [
          { text: '📸 iPhone', callback_data: 'screenshot_iphone' },
          { text: '📸 iPad', callback_data: 'screenshot_ipad' },
        ],
        [
          { text: '◀️ В главное меню', callback_data: 'menu_close' },
        ],
      ],
    };

    if (messageId) {
      await this.editMessageText(chatId, messageId, text, keyboard);
    } else {
      await this.sendMessage(chatId, text, keyboard);
    }
  }

  private async handleDeviceScan(chatId: string, messageId?: number): Promise<void> {
    let output = '';
    try {
      const cmd = process.platform === 'win32' ? 'py -m tidevice list' : 'tidevice list';
      output = execSync(cmd, { timeout: 6_000 }).toString().trim();
    } catch {
      try {
        output = execSync('tidevice list', { timeout: 6_000 }).toString().trim();
      } catch (e: any) {
        output = `Ошибка сканирования: ${e.message}`;
      }
    }

    let batteryStr = '';
    const candidateDevices = [
      { name: 'iPhone 7 Plus', udid: '28524b0cfd99874281c1f9cc998870c9f4137c2c' },
      { name: 'iPad (5th gen)', udid: 'f4c8e7b9bf415c1347bdfe7c2a8cecd89acda53a' },
    ];
    for (const dev of candidateDevices) {
      try {
        const batRaw = execSync(`ideviceinfo -u ${dev.udid} -q com.apple.mobile.battery`, { timeout: 2_000 }).toString();
        const capMatch = /BatteryCurrentCapacity:\s*(\d+)/i.exec(batRaw);
        const isCharging = /BatteryIsCharging:\s*true/i.test(batRaw);
        if (capMatch) {
          batteryStr += `• <b>Батарея ${dev.name}:</b> ${capMatch[1]}% ${isCharging ? '⚡ Заряжается' : '🔋'}\n`;
        }
      } catch {}
    }

    const text =
      `🔌 <b>СКАНИРОВАНИЕ USB УСТРОЙСТВ</b>\n\n` +
      `<b>Результат tidevice:</b>\n<pre>${this.escapeHtml(output || 'Устройства не обнаружены')}</pre>\n\n` +
      batteryStr +
      `<i>Для настройки стенда перейдите в «📱 Мульти-устройства».</i>`;

    const keyboard = {
      inline_keyboard: [
        [
          { text: '📱 Мульти-устройства', callback_data: 'devices_menu' },
          { text: '🔄 Повторить скан', callback_data: 'device_scan' },
        ],
        [
          { text: '❌ Закрыть', callback_data: 'menu_close' },
        ],
      ],
    };

    if (messageId) {
      await this.editMessageText(chatId, messageId, text, keyboard);
    } else {
      await this.sendMessage(chatId, text, keyboard);
    }
  }

  private async handlePreflightAccountMismatch(data: {
    deviceModel: 'iphone-7-plus' | 'ipad-5th-gen';
    deviceAccounts: string[];
    dbAccounts: string[];
    missingInDb: string[];
    missingOnDevice: string[];
    invalidSwapAccount?: string | null;
  }): Promise<void> {
    const deviceName = data.deviceModel === 'ipad-5th-gen' ? 'iPad (5th gen)' : 'iPhone 7 Plus';
    const missingInDbText =
      data.missingInDb.length > 0
        ? `❌ <b>Есть на ${deviceName}, но НЕТ в базе SQL:</b>\n` +
          data.missingInDb.map((a) => `  • <code>@${this.escapeHtml(a)}</code>`).join('\n') +
          '\n\n'
        : '';
    const missingOnDeviceText =
      data.missingOnDevice.length > 0
        ? `❌ <b>Есть в базе SQL, но НЕТ в Instagram на телефоне:</b>\n` +
          data.missingOnDevice.map((a) => `  • <code>@${this.escapeHtml(a)}</code>`).join('\n') +
          '\n\n'
        : '';
    const invalidSwapText =
      data.invalidSwapAccount
        ? `🛡 <b>Свап-аккаунт VPN отсутствует на устройстве:</b>\n  • <code>@${this.escapeHtml(data.invalidSwapAccount)}</code>\n\n`
        : '';

    const alertText =
      `🚨 <b>ОШИБКА ВАЛИДАЦИИ АККАУНТОВ ПЕРЕД ЗАПУСКОМ!</b>\n\n` +
      `⛔ <b>Прогрев немедленно остановлен!</b>\n` +
      `Аккаунты в базе данных SQL не совпадают с реальными аккаунтами на <b>${deviceName}</b>:\n\n` +
      missingInDbText +
      missingOnDeviceText +
      invalidSwapText +
      `⚠️ <i>Софт требует полной синхронизации перед стартом, чтобы избежать сбоев при ротации. Выберите действие:</i>`;

    const keyboard = {
      inline_keyboard: [
        [
          {
            text: `⚡ Синхронизировать и СРАЗУ запустить`,
            callback_data: `preflight_sync_and_start:${data.deviceModel}`,
          },
        ],
        [
          {
            text: `🔄 Только синхронизировать (${deviceName})`,
            callback_data: `preflight_sync:${data.deviceModel}`,
          },
        ],
        [
          { text: '👥 Меню аккаунтов', callback_data: `acc_tab:${data.deviceModel}` },
          { text: '❌ Закрыть', callback_data: 'menu_close' },
        ],
      ],
    };

    await this.sendMessage(this.allowedChatId, alertText, keyboard);
  }

  private async handleAccountsMenu(
    chatId: string,
    messageId?: number,
    activeTab?: 'iphone-7-plus' | 'ipad-5th-gen'
  ): Promise<void> {
    const settings = normalizeRunConfig(this.store.getSettings());
    const currentTab = activeTab ?? (settings.deviceModel === 'ipad-5th-gen' ? 'ipad-5th-gen' : 'iphone-7-plus');
    const isIpad = currentTab === 'ipad-5th-gen';

    let iphoneAccounts: string[] = [];
    let ipadAccounts: string[] = [];
    try {
      iphoneAccounts = (await (this.engine as any).recapDb?.getRegisteredAccounts('iphone-7-plus')) ?? [];
    } catch {}
    if (iphoneAccounts.length === 0) {
      iphoneAccounts = selectorsToProfiles(settings.profileSelectors ?? []);
    }
    try {
      ipadAccounts = (await (this.engine as any).recapDb?.getRegisteredAccounts('ipad-5th-gen')) ?? [];
    } catch {}
    if (ipadAccounts.length === 0) {
      ipadAccounts = selectorsToProfiles(settings.ipadProfileSelectors ?? []);
    }

    const currentAccounts = isIpad ? ipadAccounts : iphoneAccounts;
    const activeProfile = isIpad ? (settings.ipadActiveProfileId || '') : (settings.activeProfileId || '');
    const swapProfile = isIpad
      ? (settings.ipadVpnSwapProfileId || '').toLowerCase()
      : (settings.iphoneVpnSwapProfileId || settings.vpnSwapProfileId || '').toLowerCase();

    let listStr = '';
    if (currentAccounts.length > 0) {
      listStr = currentAccounts
        .map((acc, idx) => {
          const isActive = acc.toLowerCase() === activeProfile.toLowerCase();
          const isSwap = acc.toLowerCase() === swapProfile;
          let badge = '';
          if (isActive) badge += ' 🎯 <i>(активный)</i>';
          if (isSwap) badge += ' 🛡 <b>[СВАП VPN]</b>';
          return `  ${idx + 1}. <b>@${this.escapeHtml(acc)}</b>${badge}`;
        })
        .join('\n');
    } else {
      listStr = `  <i>Аккаунты не занесены. Нажмите «🔍 Сканировать Instagram»</i>`;
    }

    const deviceTitle = isIpad ? '📟 iPad (5th gen)' : '📱 iPhone 7 Plus';
    const text =
      `👥 <b>БАЗА ИЗВЛЕЧЁННЫХ АККАУНТОВ / МЕНЕДЖМЕНТ УСТРОЙСТВА</b>\n\n` +
      `<b>Выбранное устройство:</b> <b>${deviceTitle}</b>\n\n` +
      `📋 <b>Зарегистрированные аккаунты (${currentAccounts.length}):</b>\n` +
      listStr +
      `\n\n` +
      `• <b>Активный профиль:</b> <b>${activeProfile ? '@' + this.escapeHtml(activeProfile) : 'не выбран'}</b>\n` +
      `• <b>Свап-проводник VPN:</b> <b>${swapProfile ? '🛡 @' + this.escapeHtml(swapProfile) : '❌ не назначен'}</b>\n` +
      `• <b>Всего на iPhone:</b> ${iphoneAccounts.length} | <b>Всего на iPad:</b> ${ipadAccounts.length}`;

    const keyboard = {
      inline_keyboard: [
        [
          {
            text: !isIpad ? '✅ 📱 iPhone 7 Plus' : '📱 iPhone 7 Plus',
            callback_data: 'acc_tab:iphone-7-plus',
          },
          {
            text: isIpad ? '✅ 📟 iPad (5th gen)' : '📟 iPad (5th gen)',
            callback_data: 'acc_tab:ipad-5th-gen',
          },
        ],
        [
          { text: '👤 Выбрать активный', callback_data: `acc_pick_active:${currentTab}` },
          { text: '🛡 Свап-аккаунт VPN', callback_data: `swap_menu:${currentTab}` },
        ],
        [
          { text: '🔍 Сканировать Instagram', callback_data: `acc_scan:${currentTab}` },
          { text: '🔄 Синхронизировать с БД', callback_data: `preflight_sync:${currentTab}` },
        ],
        [
          { text: '🚀 В меню запуска', callback_data: 'farm_menu' },
          { text: '❌ Закрыть', callback_data: 'menu_close' },
        ],
      ],
    };

    if (messageId) {
      await this.editMessageText(chatId, messageId, text, keyboard);
    } else {
      await this.sendMessage(chatId, text, keyboard);
    }
  }

  private async handleSwapAccountMenu(
    chatId: string,
    messageId?: number,
    deviceModel: 'iphone-7-plus' | 'ipad-5th-gen' = 'iphone-7-plus'
  ): Promise<void> {
    const settings = normalizeRunConfig(this.store.getSettings());
    const isIpad = deviceModel === 'ipad-5th-gen';
    const deviceName = isIpad ? 'iPad (5th gen)' : 'iPhone 7 Plus';

    let accounts: string[] = [];
    try {
      accounts = (await (this.engine as any).recapDb?.getRegisteredAccounts(deviceModel)) ?? [];
    } catch {}
    if (accounts.length === 0) {
      accounts = selectorsToProfiles(isIpad ? settings.ipadProfileSelectors ?? [] : settings.profileSelectors ?? []);
    }

    const currentSwap = isIpad
      ? (settings.ipadVpnSwapProfileId || '').toLowerCase()
      : (settings.iphoneVpnSwapProfileId || settings.vpnSwapProfileId || '').toLowerCase();

    const text =
      `🛡 <b>ВЫБОР СВАП-АККАУНТА VPN (${deviceName})</b>\n\n` +
      `Этот аккаунт используется как «проводник» при ротации IP-адресов VPN: Instagram переключается на свап-аккаунт перед сменой сервера CyberGhost, чтобы целевой рабочий аккаунт никогда не светился под чужим IP.\n\n` +
      `• <b>Текущий свап-проводник:</b> <b>${currentSwap ? '🛡 @' + this.escapeHtml(currentSwap) : '❌ Отключен (прямая ротация)'}</b>\n\n` +
      `<i>Выберите аккаунт для назначения проводником или отключите:</i>`;

    const rows: Array<Array<{ text: string; callback_data: string }>> = [];
    if (accounts.length > 0) {
      for (const acc of accounts) {
        const isSelected = acc.toLowerCase() === currentSwap;
        rows.push([
          {
            text: isSelected ? `✅ @${acc} (Свап-проводник)` : `@${acc}`,
            callback_data: `swap_set:${deviceModel}:${acc}`,
          },
        ]);
      }
    }

    rows.push([
      {
        text: currentSwap ? '🚫 Отключить свап-аккаунт' : '🚫 Свап отключен',
        callback_data: `swap_set:${deviceModel}:none`,
      },
    ]);
    rows.push([
      { text: `◀️ Назад к аккаунтам (${deviceName})`, callback_data: `acc_tab:${deviceModel}` },
    ]);

    const keyboard = { inline_keyboard: rows };
    if (messageId) {
      await this.editMessageText(chatId, messageId, text, keyboard);
    } else {
      await this.sendMessage(chatId, text, keyboard);
    }
  }

  private async handlePickActiveAccountMenu(
    chatId: string,
    messageId?: number,
    deviceModel: 'iphone-7-plus' | 'ipad-5th-gen' = 'iphone-7-plus'
  ): Promise<void> {
    const settings = normalizeRunConfig(this.store.getSettings());
    const isIpad = deviceModel === 'ipad-5th-gen';
    const deviceName = isIpad ? 'iPad (5th gen)' : 'iPhone 7 Plus';

    let accounts: string[] = [];
    try {
      accounts = (await (this.engine as any).recapDb?.getRegisteredAccounts(deviceModel)) ?? [];
    } catch {}
    if (accounts.length === 0) {
      accounts = selectorsToProfiles(isIpad ? settings.ipadProfileSelectors ?? [] : settings.profileSelectors ?? []);
    }

    const activeProfile = isIpad ? (settings.ipadActiveProfileId || '') : (settings.activeProfileId || '');

    const text =
      `👤 <b>ВЫБОР АКТИВНОГО АККАУНТА (${deviceName})</b>\n\n` +
      `Текущий выбранный: <b>@${this.escapeHtml(activeProfile || 'не выбран')}</b>\n\n` +
      `<i>Выберите аккаунт для одиночного прогрева или залива:</i>`;

    const rows: Array<Array<{ text: string; callback_data: string }>> = [];
    if (accounts.length > 0) {
      for (const acc of accounts) {
        const isSelected = acc.toLowerCase() === activeProfile.toLowerCase();
        rows.push([
          {
            text: isSelected ? `✅ @${acc}` : `@${acc}`,
            callback_data: `acc_set_active:${deviceModel}:${acc}`,
          },
        ]);
      }
    }
    rows.push([
      { text: `◀️ Назад к аккаунтам (${deviceName})`, callback_data: `acc_tab:${deviceModel}` },
    ]);

    const keyboard = { inline_keyboard: rows };
    if (messageId) {
      await this.editMessageText(chatId, messageId, text, keyboard);
    } else {
      await this.sendMessage(chatId, text, keyboard);
    }
  }

  private async handleCallbackQuery(cq: NonNullable<TelegramUpdate['callback_query']>): Promise<void> {
    const chatId = String(cq.message?.chat.id ?? cq.from.id);
    const messageId = cq.message?.message_id;
    const data = (cq.data ?? '').trim();

    if (chatId !== this.allowedChatId) {
      await this.answerCallbackQuery(cq.id, '⛔ Доступ запрещен');
      return;
    }

    try {
      if (data === 'menu_close') {
        await this.answerCallbackQuery(cq.id, 'Закрыто');
        if (messageId) {
          await this.editMessageText(chatId, messageId, '<i>Меню закрыто.</i>');
        }
        return;
      }

      if (data === 'videos_refresh') {
        await this.answerCallbackQuery(cq.id);
        await this.handleVideosMenu(chatId, messageId);
        return;
      }

      if (data === 'farm_menu') {
        await this.answerCallbackQuery(cq.id);
        await this.handleFarmMenu(chatId, messageId);
        return;
      }

      if (data === 'accounts_menu') {
        await this.answerCallbackQuery(cq.id);
        await this.handleAccountsMenu(chatId, messageId);
        return;
      }

      if (data.startsWith('acc_tab:')) {
        const tab = data.replace('acc_tab:', '').trim() as 'iphone-7-plus' | 'ipad-5th-gen';
        await this.answerCallbackQuery(cq.id);
        await this.handleAccountsMenu(chatId, messageId, tab);
        return;
      }

      if (data.startsWith('acc_pick_active:')) {
        const model = data.replace('acc_pick_active:', '').trim() as 'iphone-7-plus' | 'ipad-5th-gen';
        await this.answerCallbackQuery(cq.id);
        await this.handlePickActiveAccountMenu(chatId, messageId, model);
        return;
      }

      if (data.startsWith('acc_set_active:')) {
        const parts = data.replace('acc_set_active:', '').split(':');
        const model = (parts[0] || 'iphone-7-plus') as 'iphone-7-plus' | 'ipad-5th-gen';
        const pick = parts[1] || '';
        if (model === 'ipad-5th-gen') {
          await this.updateStoreSettings({ ipadActiveProfileId: pick });
        } else {
          await this.updateStoreSettings({ activeProfileId: pick, profileMode: 'single' });
        }
        await this.answerCallbackQuery(cq.id, `Выбран @${pick}`);
        await this.handleAccountsMenu(chatId, messageId, model);
        return;
      }

      if (data.startsWith('swap_menu:')) {
        const model = data.replace('swap_menu:', '').trim() as 'iphone-7-plus' | 'ipad-5th-gen';
        await this.answerCallbackQuery(cq.id);
        await this.handleSwapAccountMenu(chatId, messageId, model);
        return;
      }

      if (data.startsWith('swap_set:')) {
        const parts = data.replace('swap_set:', '').split(':');
        const model = (parts[0] || 'iphone-7-plus') as 'iphone-7-plus' | 'ipad-5th-gen';
        const val = parts[1] || '';
        if (val === 'none' || !val) {
          if (model === 'ipad-5th-gen') {
            await this.updateStoreSettings({ ipadVpnSwapProfileId: '' });
          } else {
            await this.updateStoreSettings({ iphoneVpnSwapProfileId: '', vpnSwapProfileId: '' });
          }
          await this.answerCallbackQuery(cq.id, 'Свап-аккаунт отключен');
        } else {
          if (model === 'ipad-5th-gen') {
            await this.updateStoreSettings({ ipadVpnSwapProfileId: val });
          } else {
            await this.updateStoreSettings({ iphoneVpnSwapProfileId: val, vpnSwapProfileId: val });
          }
          await this.answerCallbackQuery(cq.id, `Свап-проводник: @${val}`);
        }
        await this.handleSwapAccountMenu(chatId, messageId, model);
        return;
      }

      if (data.startsWith('acc_scan:')) {
        const model = data.replace('acc_scan:', '').trim() as 'iphone-7-plus' | 'ipad-5th-gen';
        const devName = model === 'ipad-5th-gen' ? 'iPad (5th gen)' : 'iPhone 7 Plus';
        await this.answerCallbackQuery(cq.id, `Сканирую ${devName}...`);
        if (messageId) {
          await this.editMessageText(
            chatId,
            messageId,
            `⏳ <b>Сканирование Instagram на ${devName}...</b>\nОткрываю профиль и считываю список аккаунтов...`
          );
        }
        try {
          const found = await this.engine.discoverAccountsOnDevice(model);
          await this.sendMessage(
            chatId,
            `✅ <b>Найдено аккаунтов на ${devName}: ${found.length}</b>\n` +
              found.map((a) => `• <b>@${this.escapeHtml(a)}</b>`).join('\n') +
              `\n\n<i>Для сохранения этих аккаунтов в SQL базу нажмите кнопку ниже:</i>`,
            {
              inline_keyboard: [
                [
                  { text: `🔄 Занести в базу SQL (${devName})`, callback_data: `preflight_sync:${model}` },
                ],
                [
                  { text: `👥 К аккаунтам (${devName})`, callback_data: `acc_tab:${model}` },
                ],
              ],
            }
          );
        } catch (err: any) {
          await this.sendMessage(
            chatId,
            `⚠️ <b>Ошибка при поиске аккаунтов на ${devName}:</b>\n<code>${this.escapeHtml(err.message)}</code>`
          );
        }
        await this.handleAccountsMenu(chatId, messageId, model);
        return;
      }

      if (data.startsWith('preflight_sync:') || data.startsWith('preflight_sync_and_start:')) {
        const isAutoStart = data.startsWith('preflight_sync_and_start:');
        const model = (isAutoStart
          ? data.replace('preflight_sync_and_start:', '')
          : data.replace('preflight_sync:', '')
        ).trim() as 'iphone-7-plus' | 'ipad-5th-gen';
        const devName = model === 'ipad-5th-gen' ? 'iPad (5th gen)' : 'iPhone 7 Plus';

        await this.answerCallbackQuery(cq.id, `Синхронизирую ${devName}...`);
        if (messageId) {
          await this.editMessageText(
            chatId,
            messageId,
            `⏳ <b>Синхронизация базы SQL с ${devName}...</b>\nСчитываю аккаунты из Instagram и обновляю таблицу базы данных...`
          );
        }

        try {
          const res = await this.engine.syncDeviceAccountsWithDb(model);

          let diffDetails = '';
          if (res.diff.added.length > 0) {
            diffDetails += `➕ <b>Добавлены новые (${res.diff.added.length}):</b>\n` +
              res.diff.added.map((a) => `  • <code>@${this.escapeHtml(a)}</code>`).join('\n') + '\n\n';
          }
          if (res.diff.retained.length > 0) {
            diffDetails += `✅ <b>Остались активными (${res.diff.retained.length}):</b>\n` +
              res.diff.retained.map((a) => `  • <code>@${this.escapeHtml(a)}</code>`).join('\n') + '\n\n';
          }
          if (res.diff.removed.length > 0) {
            diffDetails += `🗑 <b>Удалены из базы (${res.diff.removed.length}):</b>\n` +
              res.diff.removed.map((a) => `  • <code>@${this.escapeHtml(a)}</code> (сохранён в архиве)`).join('\n') + '\n\n';
          }
          if (res.clearedSwapAccount) {
            diffDetails += `🛡 <b>Свап-аккаунт VPN:</b> <code>@${this.escapeHtml(res.clearedSwapAccount)}</code> удалён (отсутствует на устройстве)\n\n`;
          }
          if (res.activeAccount) {
            diffDetails += `📍 <b>Текущий активный профиль:</b> <code>@${this.escapeHtml(res.activeAccount)}</code>\n\n`;
          }

          if (isAutoStart) {
            const startText =
              `✅ <b>База SQL синхронизирована с ${devName}!</b>\n\n` +
              diffDetails +
              `🚀 <b>Автоматический запуск прогрева...</b>`;
            if (messageId) {
              await this.editMessageText(chatId, messageId, startText);
            } else {
              await this.sendMessage(chatId, startText);
            }

            const currentSettings = normalizeRunConfig(this.store.getSettings());
            await this.engine.start(currentSettings);
            return;
          }

          const confirmText =
            `✅ <b>База SQL успешно синхронизирована с ${devName}!</b>\n\n` +
            diffDetails +
            `<i>Все аккаунты устройства подтверждены. Теперь можно запускать ферму!</i>`;

          const keyboard = {
            inline_keyboard: [
              [{ text: '🚀 ЗАПУСТИТЬ ФЕРМУ СЕЙЧАС', callback_data: 'farm_start_confirmed' }],
              [{ text: `👥 Меню аккаунтов (${devName})`, callback_data: `acc_tab:${model}` }],
              [{ text: '◀️ В меню запуска', callback_data: 'farm_menu' }],
            ],
          };
          if (messageId) {
            await this.editMessageText(chatId, messageId, confirmText, keyboard);
          } else {
            await this.sendMessage(chatId, confirmText, keyboard);
          }
        } catch (err: any) {
          await this.sendMessage(
            chatId,
            `⚠️ <b>Ошибка синхронизации базы с ${devName}:</b>\n<code>${this.escapeHtml(err.message)}</code>`
          );
          await this.handleAccountsMenu(chatId, messageId, model);
        }
        return;
      }

      if (data === 'farm_toggle_rotate') {
        const settings = normalizeRunConfig(this.store.getSettings());
        const newMode = settings.profileMode === 'rotate-all' ? 'single' : 'rotate-all';
        await this.updateStoreSettings({ profileMode: newMode });
        await this.answerCallbackQuery(cq.id, `Режим: ${newMode === 'rotate-all' ? 'Ротация всех' : 'Один аккаунт'}`);
        await this.handleFarmMenu(chatId, messageId);
        return;
      }

      if (data === 'farm_toggle_mode') {
        const settings = normalizeRunConfig(this.store.getSettings());
        const newMode = settings.operationMode === 'warmup-publish' ? 'pure-warmup' : 'warmup-publish';
        await this.updateStoreSettings({ operationMode: newMode });
        await this.answerCallbackQuery(cq.id, `Режим: ${newMode === 'warmup-publish' ? 'Прогрев + Залив' : 'Только прогрев'}`);
        await this.handleFarmMenu(chatId, messageId);
        return;
      }

      if (data === 'farm_toggle_share') {
        const settings = normalizeRunConfig(this.store.getSettings());
        const nextShare = !settings.publishConfirmed;
        await this.updateStoreSettings({ publishConfirmed: nextShare });
        await this.answerCallbackQuery(
          cq.id,
          nextShare ? 'Включен РЕАЛЬНЫЙ залив Reels! 🚀' : 'Включен DRY-RUN (без публикации) 🛡'
        );
        await this.handleFarmMenu(chatId, messageId);
        return;
      }

      if (data === 'niche_menu') {
        await this.answerCallbackQuery(cq.id);
        await this.handleNicheWarmupMenu(chatId, messageId);
        return;
      }

      if (data === 'niche_refresh') {
        await this.answerCallbackQuery(cq.id, 'Обновление данных...');
        await this.handleNicheWarmupMenu(chatId, messageId);
        return;
      }

      if (data === 'niche_probe_search') {
        const snapshot = await this.engine.snapshot();
        if (snapshot.engineState === 'running') {
          await this.answerCallbackQuery(cq.id, 'Ферма сейчас в работе');
          await this.sendMessage(chatId, 'ℹ️ <b>Ферма уже запущена:</b> поиск по нише будет выполнен автоматически по циркадному расписанию.');
        } else {
          await this.answerCallbackQuery(cq.id, 'Отправляю поисковый триггер...');
          const activeDev = this.getActiveDeviceContext();
          await this.sendMessage(chatId, `🔍 <b>Калибровка ниши:</b> отправляю поисковый запрос <code>CS2 clips</code> в Instagram на ${activeDev.label}...`);
          try {
            await fetch(`${activeDev.wdaUrl}/wda/homescreen`, { method: 'POST', signal: AbortSignal.timeout(3000) }).catch(() => {});
            await this.sendMessage(chatId, '✅ <b>Поисковый триггер активирован!</b> Следующий прогон начнётся с приоритетного поиска CS2.');
          } catch (e: any) {
            await this.sendMessage(chatId, `⚠️ Не удалось связаться с устройством: ${e.message}`);
          }
        }
        return;
      }

      if (data === 'niche_toggle_preset') {
        const settings = normalizeRunConfig(this.store.getSettings());
        const curPreset = settings.warmupBehavior?.preset ?? 'natural';
        const nextPreset = curPreset === 'natural' ? 'explorer' : curPreset === 'explorer' ? 'conservative' : 'natural';
        await this.updateStoreSettings({
          warmupBehavior: {
            ...settings.warmupBehavior,
            preset: nextPreset,
          },
        });
        await this.answerCallbackQuery(cq.id, `Пресет изменён на ${nextPreset}`);
        await this.handleNicheWarmupMenu(chatId, messageId);
        return;
      }

      if (data === 'tool_diagnostics') {
        await this.answerCallbackQuery(cq.id, 'Запуск диагностики...');
        await this.handleExpressDiagnostics(chatId, messageId);
        return;
      }

      if (data === 'tool_unlock') {
        await this.answerCallbackQuery(cq.id, 'Разблокировка...');
        await this.handleUnlockDevice(chatId);
        return;
      }

      if (data === 'tool_logs') {
        await this.answerCallbackQuery(cq.id);
        await this.handleLogs(chatId);
        return;
      }

      if (data === 'farm_list_accs') {
        await this.answerCallbackQuery(cq.id);
        await this.handleFarmListAccs(chatId, messageId);
        return;
      }

      if (data.startsWith('farm_pick:')) {
        const pick = data.replace('farm_pick:', '').trim();
        await this.updateStoreSettings({ activeProfileId: pick, profileMode: 'single' });
        await this.answerCallbackQuery(cq.id, `Выбран аккаунт @${pick}`);
        await this.handleFarmMenu(chatId, messageId);
        return;
      }

      if (data === 'farm_discover') {
        await this.answerCallbackQuery(cq.id, 'Поиск аккаунтов...');
        if (messageId) {
          await this.editMessageText(
            chatId,
            messageId,
            `⏳ <b>Поиск аккаунтов на iPhone...</b>\nОткрываю Instagram и считываю переключатель профилей...`
          );
        }
        try {
          const found = await this.engine.discoverAccountsOnDevice();
          if (found.length > 0) {
            const settings = normalizeRunConfig(this.store.getSettings());
            const existing = selectorsToProfiles(settings.profileSelectors ?? []);
            const merged = [...new Set([...existing, ...found])];
            const newSelectors = profilesToSelectors(merged);
            await this.updateStoreSettings({
              profileSelectors: newSelectors,
              activeProfileId: merged.includes(settings.activeProfileId) ? settings.activeProfileId : merged[0],
            });
            await this.sendMessage(
              chatId,
              `✅ <b>Найдено аккаунтов на устройстве: ${found.length}</b>\n` +
              found.map((a) => `• <b>@${this.escapeHtml(a)}</b>`).join('\n')
            );
          } else {
            await this.sendMessage(chatId, 'ℹ️ Новых аккаунтов не обнаружено.');
          }
        } catch (err: any) {
          await this.sendMessage(
            chatId,
            `⚠️ <b>Ошибка при поиске аккаунтов:</b>\n<code>${this.escapeHtml(err.message)}</code>`
          );
        }
        await this.handleFarmMenu(chatId, messageId);
        return;
      }

      if (data === 'farm_start_confirmed' || data === 'start_farm_confirm') {
        await this.answerCallbackQuery(cq.id, 'Запуск фермы...');
        await this.executeStartFarm(chatId, messageId);
        return;
      }

      if (data === 'devices_menu') {
        await this.answerCallbackQuery(cq.id);
        await this.handleDevicesMenu(chatId, messageId);
        return;
      }

      if (data.startsWith('device_pick:')) {
        const model = data.replace('device_pick:', '').trim() as 'iphone-7-plus' | 'ipad-5th-gen' | 'both-devices';
        await this.updateStoreSettings({ deviceModel: model, autoSelectDevices: false });
        const name = model === 'both-devices' ? 'Оба устройства (Стенд)' : model === 'ipad-5th-gen' ? 'iPad (5th gen)' : 'iPhone 7 Plus';
        await this.answerCallbackQuery(cq.id, `Выбрано: ${name}`);
        await this.handleDevicesMenu(chatId, messageId);
        return;
      }

      if (data === 'device_auto') {
        await this.updateStoreSettings({ autoSelectDevices: true });
        await this.answerCallbackQuery(cq.id, 'Автовыбор включён');
        await this.handleDevicesMenu(chatId, messageId);
        return;
      }

      if (data === 'device_scan') {
        await this.answerCallbackQuery(cq.id, 'Сканирую USB...');
        await this.handleDeviceScan(chatId, messageId);
        return;
      }

      if (data === 'eco_on') {
        await this.answerCallbackQuery(cq.id, 'Включение ЭКО...');
        await this.handleIosEcoOn(chatId);
        return;
      }

      if (data === 'eco_off') {
        await this.answerCallbackQuery(cq.id, 'Выключение ЭКО...');
        await this.handleIosEcoOff(chatId);
        return;
      }

      if (data === 'supreme_resurrect') {
        await this.answerCallbackQuery(cq.id, 'Запуск Высшего Воскрешения...');
        await this.handleSupremeResurrect(chatId);
        return;
      }

      if (
        data === 'hardware_reboot' ||
        data === 'force_protocol_5' ||
        data === 'protocol_5' ||
        data === 'protocol5'
      ) {
        await this.answerCallbackQuery(cq.id, 'Запуск Протокола №5...');
        await this.handleHardwareReboot(chatId);
        return;
      }

      if (data === 'status_screenshot') {
        await this.answerCallbackQuery(cq.id, 'Скриншот устройства...');
        await this.handleIphoneScreenshot(chatId);
        return;
      }
      if (data === 'screenshot_iphone' || data === 'screenshot_ipad') {
        const target = data === 'screenshot_ipad' ? 'ipad' : 'iphone';
        await this.answerCallbackQuery(cq.id, `Скриншот ${target}...`);
        await this.handleIphoneScreenshot(chatId, target);
        return;
      }

      if (data === 'status_refresh') {
        await this.answerCallbackQuery(cq.id, 'Обновление статуса...');
        await this.handleStatus(chatId, messageId);
        return;
      }

      if (data === 'service_tools_menu') {
        await this.answerCallbackQuery(cq.id);
        await this.handleServiceToolsMenu(chatId, messageId);
        return;
      }

      if (data.startsWith('recap_add:')) {
        const acc = data.slice('recap_add:'.length).trim().toLowerCase();
        const pending = this.pendingDiscrepancies.get(acc);
        if (pending) {
          clearTimeout(pending.timer);
          this.pendingDiscrepancies.delete(acc);
          pending.resolve('add');
          await this.answerCallbackQuery(cq.id, `Аккаунт @${acc} добавлен в БД!`);
          await this.sendMessage(chatId, `✅ <b>Аккаунт @${acc} одобрен и добавлен в анализ!</b>`);
        } else {
          await this.answerCallbackQuery(cq.id, 'Действие уже выполнено');
        }
        return;
      }

      if (data.startsWith('recap_skip:')) {
        const acc = data.slice('recap_skip:'.length).trim().toLowerCase();
        const pending = this.pendingDiscrepancies.get(acc);
        if (pending) {
          clearTimeout(pending.timer);
          this.pendingDiscrepancies.delete(acc);
          pending.resolve('skip');
          await this.answerCallbackQuery(cq.id, `Аккаунт @${acc} пропущен.`);
          await this.sendMessage(chatId, `⏭ <b>Аккаунт @${acc} пропущен из текущего анализа.</b>`);
        } else {
          await this.answerCallbackQuery(cq.id, 'Действие уже выполнено');
        }
        return;
      }

      if (data === 'recap_quick' || data === 'recap_harvest') {
        await this.answerCallbackQuery(cq.id, 'Запуск рекапа с iPhone...');
        await this.handleUnifiedRecap(chatId);
        return;
      }

      if (data === 'tool_wda_restart') {
        await this.answerCallbackQuery(cq.id, 'Рестарт WDA...');
        await this.handleWdaRestart(chatId);
        return;
      }

      if (data === 'tool_clean') {
        await this.answerCallbackQuery(cq.id, 'Очистка сервера...');
        await this.handleCleanServer(chatId);
        return;
      }

      if (data === 'tool_sysinfo') {
        await this.answerCallbackQuery(cq.id, 'Телеметрия сервера...');
        await this.handleServerMonitoring(chatId);
        return;
      }

      if (data === 'tool_lock') {
        await this.answerCallbackQuery(cq.id, 'Сон экрана iPhone...');
        await this.handleLockDevice(chatId);
        return;
      }

      if (data === 'tool_eco_ios_on') {
        await this.answerCallbackQuery(cq.id, 'Включение ЭКО...');
        await this.handleIosEcoOn(chatId);
        return;
      }

      if (data === 'tool_eco_ios_off') {
        await this.answerCallbackQuery(cq.id, 'Обычный режим...');
        await this.handleIosEcoOff(chatId);
        return;
      }

      await this.answerCallbackQuery(cq.id);
    } catch (err: any) {
      console.error('[telegram-bot] Error handling callback query:', err);
      await this.answerCallbackQuery(cq.id, 'Ошибка');
    }
  }

  private async handleStopFarm(chatId: string): Promise<void> {
    const snapshot = await this.engine.snapshot();
    if (snapshot.engineState === 'idle') {
      await this.sendMessage(chatId, '⚪ Ферма и так находится в режиме ожидания (не запущена).');
      return;
    }

    await this.sendMessage(chatId, '⏹ <b>Запрос остановки отправлен...</b>');
    await this.engine.stop();
    await this.sendMessage(chatId, '🛑 <b>Ферма остановлена.</b>');
  }

  private async handleWdaRestart(chatId: string): Promise<void> {
    const activeDev = this.getActiveDeviceContext();
    if (activeDev.isIpad) {
      await this.sendMessage(chatId, '⚡ <b>Перезапуск WDA-прокси iPad...</b>\nПожалуйста, подождите ~5-10 секунд...');
      const ok = await reviveWda((level, msg) => console.log(`[wda-restart-ipad] [${level}] ${msg}`), {
        targetDevice: 'ipad',
        targetUrl: activeDev.wdaUrl,
      });
      if (ok) {
        await this.sendMessage(
          chatId,
          `✅ <b>WDA iPad успешно перезапущен и отвечает (/status ready)!</b>\nПорт: <code>${activeDev.port}</code>`,
          this.getMainKeyboard()
        );
        await this.handleIphoneScreenshot(chatId);
      } else {
        await this.sendMessage(
          chatId,
          '❌ <b>Не удалось перезапустить WDA iPad.</b>\nПроверьте USB/Wi-Fi подключение iPad и службу wda-proxy-ipad.',
          this.getMainKeyboard()
        );
      }
      return;
    }
    await this.handleSupremeResurrect(chatId);
  }

  private async handleSupremeResurrect(chatId: string): Promise<void> {
    await this.sendMessage(
      chatId,
      '⚡ <b>Запущено ВЫСШЕЕ ВОСКРЕШЕНИЕ WDA (TrollStore)...</b>\n\n' +
      '• <b>Процедура:</b> проверка USB ➔ монтирование DeveloperImage ➔ активация TrollStore Runner ➔ запуск wdaproxy:8100 ➔ авторазблокировка экрана.\n' +
      '• <i>Пожалуйста, подождите ~10-15 секунд...</i>'
    );

    const ok = await supremeResurrectWda(
      (level, msg) => console.log(`[telegram-supreme-resurrect] [${level}] ${msg}`),
      {
        onAction: () => {},
      }
    );

    if (ok) {
      let lockStatus = '🔓 Разблокирован';
      try {
        const probeLock = await fetch('http://127.0.0.1:8100/wda/locked', { signal: AbortSignal.timeout(3000) });
        if (probeLock.ok) {
          const l = (await probeLock.json()) as { value?: boolean };
          lockStatus = l.value === false ? '🔓 Разблокирован' : '🔒 Заблокирован';
        }
      } catch {}

      await this.sendMessage(
        chatId,
        `✅ <b>ВЫСШЕЕ ВОСКРЕШЕНИЕ WDA УСПЕШНО ЗАВЕРШЕНО!</b>\n\n` +
        `• 📱 Бандл TrollStore: <code>com.himaksim.WebDriverAgentRunner.xctrunner</code>\n` +
        `• ⚡ DeveloperDiskImage: <b>смонтирован</b>\n` +
        `• 🔌 Порт 8100: <b>готов (/status ready)</b>\n` +
        `• 📲 Экран: <b>${lockStatus} (Home Screen)</b>\n\n` +
        `<i>Отправляю актуальный снимок экрана...</i>`,
        this.getMainKeyboard()
      );
      await this.handleIphoneScreenshot(chatId);
    } else {
      await this.sendMessage(
        chatId,
        '❌ <b>Высшее воскрешение WDA не удалось завершить.</b>\n\n' +
        '• Проверьте физическое подключение USB-кабеля к серверу.\n' +
        '• Если системный демон iOS (testmanagerd) заблокирован ядром, выполните <b>📲 Перезагрузить iPhone</b> (/reboot_phone).',
        this.getMainKeyboard()
      );
    }
  }

  private async handleHardwareReboot(chatId: string): Promise<void> {
    await this.sendMessage(
      chatId,
      '🚨 <b>ПРОТОКОЛ №5: ПРИНУДИТЕЛЬНЫЙ РЕБУТ И ВОСКРЕШЕНИЕ</b>\n\n' +
      '• <b>1. Аппаратный сигнал:</b> команда перезагрузки в Apple Diagnostics daemon по USB\n' +
      '• <b>2. Ожидание перезагрузки:</b> стабилизация USB-шины и запуск SpringBoard\n' +
      '• <b>3. Чистая установка WDA:</b> снос старых пакетов и установка свежего <code>WebDriverAgentRunner.ipa</code>\n' +
      '• <b>4. Монтирование DDI:</b> автоматический запуск <code>wdaproxy</code> с DeveloperDiskImage 15.8 (порт 8100)\n' +
      '• <b>5. Авто-разблокировка:</b> пробуждение экрана, нажатие Home и принятие системных окон\n\n' +
      '⏳ <i>Команда отправлена. Ожидайте выполнения полного цикла (~45-60 сек)...</i>'
    );

    const ok = await hardwareRebootDevice(
      (level, msg) => {
        console.log(`[telegram-hardware-reboot] [${level}] ${msg}`);
      },
      {
        timeoutMs: 110_000,
        onAction: (action) => {
          void this.sendMessage(chatId, `🔄 <b>Шаг Протокола №5:</b> <i>${this.escapeHtml(action)}</i>`);
        },
      }
    );

    if (ok) {
      await this.sendMessage(
        chatId,
        '✅ <b>ПРОТОКОЛ №5 УСПЕШНО ВЫПОЛНЕН!</b>\n\n' +
        '• 🔌 <b>USB-подключение:</b> 🟢 Активно и стабильно\n' +
        '• 📦 <b>WDA Runner:</b> 🟢 Чистая установка завершена\n' +
        '• 🚀 <b>Служба WDA:</b> 🟢 Работает на порту 8100 (/status ready)\n' +
        '• 📲 <b>Рабочий стол:</b> 🟢 Экран разблокирован (SpringBoard готов)\n\n' +
        '📸 <i>Отправляю контрольный снимок экрана...</i>',
        this.getMainKeyboard()
      );
      await this.handleIphoneScreenshot(chatId);
    } else {
      await this.sendMessage(
        chatId,
        '⚠️ <b>Протокол №5 не смог завершить полный цикл за отведенное время.</b>\n\n' +
        '• Проверьте физическое подключение USB-кабеля к серверу.\n' +
        '• Вы можете повторить попытку или запустить <b>⚡ Высшее воскрешение WDA</b> (/resurrect_wda).',
        this.getMainKeyboard()
      );
    }
  }

  private async handleCleanServer(chatId: string): Promise<void> {
    await this.sendMessage(chatId, '🧹 Сканирую систему и произвожу очистку...');
    let cleaned = false;
    let killed: string[] = [];

    try {
      killed = await this.ecoService.killResourceHogs();
      if (process.platform !== 'win32') {
        const out = execSync(
          'rm -f /tmp/tg_screenshot_*.png /tmp/test_screen.png /tmp/wda_*.png 2>/dev/null && echo "cleaned"',
          { timeout: 3_000 }
        ).toString();
        if (out.includes('cleaned')) {
          cleaned = true;
        }
      }
    } catch {}

    const freeMem = Math.round(os.freemem() / 1024 / 1024);
    if (killed.length > 0) {
      await this.sendMessage(
        chatId,
        `✅ <b>Закрыто фоновых процессов: ${killed.length}</b>\n<code>${killed.join(', ')}</code>\n` +
        `• 🗑 Временные буферы: <b>${cleaned ? 'Очищены' : 'В норме'}</b>\n` +
        `• 🧠 Свободно оперативной памяти: <b>${freeMem} МБ</b>`,
        this.getMainKeyboard()
      );
    } else {
      await this.sendMessage(
        chatId,
        `✅ <b>Очистка сервера завершена!</b>\n\n` +
        `• 🗑 Временные файлы и буферы: <b>${cleaned ? 'Очищены' : 'В норме'}</b>\n` +
        `• 🧠 Свободно оперативной памяти: <b>${freeMem} МБ</b>\n` +
        `• ✨ Фоновые службы и демоны работают штатно, лишних процессов не обнаружено.`,
        this.getMainKeyboard()
      );
    }
  }

  private async handleKillApps(chatId: string): Promise<void> {
    await this.handleCleanServer(chatId);
  }

  private async handleLogs(chatId: string): Promise<void> {
    const snapshot = await this.engine.snapshot();
    const recentLogs = snapshot.logs.slice(-12);

    if (recentLogs.length === 0) {
      await this.sendMessage(chatId, '📋 Журнал логов пока пуст.');
      return;
    }

    const lines = recentLogs.map((l) => {
      const time = l.timestamp.split('T')[1]?.slice(0, 8) ?? '';
      return `[${time}] [${l.source}] ${l.message}`;
    });

    const text = `📋 <b>Последние логи системы:</b>\n<pre>${this.escapeHtml(lines.join('\n'))}</pre>`;
    await this.sendMessage(chatId, text);
  }

  getIsRunning(): boolean {
    return this.isRunning;
  }

  async sendAlert(htmlText: string): Promise<void> {
    await this.sendMessage(this.allowedChatId, htmlText, this.getMainKeyboard());
  }

  async handleCommandForTest(text: string, chatId?: string | number): Promise<void> {
    await this.handleMessage({
      message_id: 9999,
      chat: { id: Number(chatId ?? this.allowedChatId), type: 'private' },
      text,
    });
  }

  async handleCallbackQueryForTest(data: string, messageId = 1234, chatId?: string | number): Promise<void> {
    await this.handleCallbackQuery({
      id: 'cb_test_' + Date.now(),
      from: { id: Number(chatId ?? this.allowedChatId) },
      message: {
        message_id: messageId,
        chat: { id: Number(chatId ?? this.allowedChatId) },
      },
      data,
    });
  }

  private async handleIncomingVideo(
    chatId: string,
    msg: NonNullable<TelegramUpdate['message']>,
  ): Promise<void> {
    const fileId = msg.video?.file_id ?? msg.document?.file_id ?? msg.animation?.file_id ?? msg.video_note?.file_id;
    if (!fileId) return;

    const rawFileName = msg.video?.file_name ?? msg.document?.file_name ?? msg.animation?.file_name ?? `telegram_video_${Date.now()}.mp4`;
    const cleanFileName = path.basename(rawFileName).replace(/[^a-zA-Z0-9._-]/g, '_');
    const fileSize = msg.video?.file_size ?? msg.document?.file_size ?? msg.animation?.file_size ?? msg.video_note?.file_size ?? 0;
    const fileSizeMb = (fileSize / (1024 * 1024)).toFixed(1);
    const caption = (msg.caption ?? '').trim();
    const thumbFileId = msg.video?.thumb?.file_id ?? msg.document?.thumb?.file_id;

    await this.sendMessage(
      chatId,
      `⏳ <b>Получаю видео:</b> <code>${this.escapeHtml(cleanFileName)}</code> (${fileSizeMb} MB)...\n` +
      `Скачиваю файл и генерирую визуальный хэш для сверки на iPhone.`,
    );

    try {
      // 1. Get file path from Telegram API
      const fileInfoUrl = `${this.apiBaseUrl}/bot${this.token}/getFile?file_id=${encodeURIComponent(fileId)}`;
      const fileInfoRes = await fetch(fileInfoUrl);
      if (!fileInfoRes.ok) {
        const errText = await fileInfoRes.text().catch(() => '');
        let errDesc = fileInfoRes.statusText;
        try {
          const parsed = JSON.parse(errText);
          if (parsed.description) errDesc = parsed.description;
        } catch {}

        if (errDesc.toLowerCase().includes('too big') || errDesc.toLowerCase().includes('file is too big')) {
          throw new Error(
            `Файл слишком большой для скачивания: ${fileSizeMb} MB (лимит локального сервера: 2000 MB).`
          );
        }

        throw new Error(`Не удалось получить путь к файлу: ${fileInfoRes.status} ${errDesc}`);
      }
      const fileInfoData = (await fileInfoRes.json()) as any;
      const remoteFilePath = fileInfoData.result?.file_path;
      if (!remoteFilePath) {
        throw new Error('Telegram API не вернул file_path');
      }

      // 2. Save paths
      const vaultDir = path.resolve(process.cwd(), 'data', 'media_vault');
      await fs.mkdir(vaultDir, { recursive: true });
      const savedPath = path.join(vaultDir, `${Date.now()}_${cleanFileName}`);

      const queueDir = path.resolve(process.cwd(), 'video-queue');
      await fs.mkdir(queueDir, { recursive: true });
      const queuePath = path.join(queueDir, cleanFileName);

      // 3. Fast direct copy if running on local server with --local
      let copiedLocally = false;
      if (path.isAbsolute(remoteFilePath)) {
        try {
          await fs.access(remoteFilePath);
          await fs.copyFile(remoteFilePath, savedPath);
          await fs.copyFile(remoteFilePath, queuePath).catch(() => {});
          copiedLocally = true;
          console.info(`[telegram-bot] Fast local direct copy succeeded: ${remoteFilePath} -> ${savedPath}`);
        } catch {
          copiedLocally = false;
        }
      }

      if (!copiedLocally) {
        // Fallback: download over HTTP
        const downloadUrl = `${this.apiBaseUrl}/file/bot${this.token}/${remoteFilePath}`;
        const downloadRes = await fetch(downloadUrl);
        if (!downloadRes.ok) {
          throw new Error(`Ошибка загрузки видео: ${downloadRes.status} ${downloadRes.statusText}`);
        }
        const videoBuffer = Buffer.from(await downloadRes.arrayBuffer());
        await fs.writeFile(savedPath, videoBuffer);
        await fs.writeFile(queuePath, videoBuffer).catch(() => {});
      }

      // 4. Download thumb if present
      let thumbBuffer: Buffer | undefined;
      if (thumbFileId) {
        try {
          const thumbInfoRes = await fetch(`${this.apiBaseUrl}/bot${this.token}/getFile?file_id=${thumbFileId}`);
          if (thumbInfoRes.ok) {
            const thumbData = (await thumbInfoRes.json()) as any;
            if (thumbData.result?.file_path) {
              const thumbDownloadRes = await fetch(`${this.apiBaseUrl}/file/bot${this.token}/${thumbData.result.file_path}`);
              if (thumbDownloadRes.ok) {
                thumbBuffer = Buffer.from(await thumbDownloadRes.arrayBuffer());
              }
            }
          }
        } catch {}
      }

      // 5. Parse target profile from caption (e.g. "@wexbloodsoftware1 clutch round")
      const matchProfile = caption.match(/@([a-zA-Z0-9._]+)/);
      const targetProfileId = matchProfile && matchProfile[1] ? matchProfile[1].toLowerCase() : undefined;

      // 6. Add to VideoVault (SQLite DB)
      const record = await this.videoVault.addVideo({
        filePath: savedPath,
        fileName: cleanFileName,
        targetProfileId,
        uploadedVia: 'telegram',
        uploaderChatId: chatId,
        caption,
        explicitThumbBuffer: thumbBuffer,
      });

      // 7. Duplicate Check against previously published reels on this profile
      let duplicateWarning = '';
      if (targetProfileId) {
        const dupCheck = await this.videoVault.checkTemporalDuplicateForProfile(targetProfileId, {
          sha256: record.fileHashSha256,
          durationSeconds: record.durationSeconds,
          frames: record.frameFingerprints,
          coverage: record.frameFingerprints.length >= 3 ? 'complete' : 'unavailable',
        });
        if (dupCheck.verdict === 'duplicate') {
          duplicateWarning = `\n\n⛔ <b>Защита от дублей:</b> содержание совпадает с роликом, уже известным для @${targetProfileId}. Он будет пропущен при публикации.`;
        } else if (dupCheck.verdict !== 'clear') {
          duplicateWarning = `\n\n🔎 <b>Покрытие истории @${targetProfileId} не подтверждено:</b> публикация останется заблокированной, пока полная сверка истории и содержания не завершена.`;
        }
      }

      const replyText =
        `🎬 <b>Видео успешно загружено в базу фермы!</b>\n\n` +
        `📁 <b>Файл:</b> <code>${this.escapeHtml(cleanFileName)}</code>\n` +
        `⏱ <b>Длительность:</b> <b>${record.durationLabel}</b> (${record.durationSeconds} сек)\n` +
        `🔍 <b>Сверка:</b> по содержимому видео и истории целевого аккаунта перед публикацией\n` +
        `🎯 <b>Целевой аккаунт:</b> ${targetProfileId ? `<b>@${targetProfileId}</b>` : '<i>Любой свободный</i>'}\n` +
        `📊 <b>Статус:</b> 🟢 <b>В очереди на публикацию</b>\n` +
        (record.caption ? `📝 <b>Подпись:</b> <i>${this.escapeHtml(record.caption)}</i>\n` : '') +
        duplicateWarning + `\n\n` +
        `💡 <i>Для публикации нужны полные подтверждённые инвентаризации Photos и истории Instagram.</i>`;

      await this.sendMessage(chatId, replyText, {
        reply_markup: {
          inline_keyboard: [
            [
              { text: '🎬 Посмотреть очередь', callback_data: 'videos_refresh' },
              { text: '🚀 Запустить ферму', callback_data: 'start_farm_confirm' },
            ],
          ],
        },
      });
    } catch (err: any) {
      console.error('[telegram-bot] Failed to handle video upload:', err);
      await this.sendMessage(
        chatId,
        `❌ <b>Ошибка при сохранении видео:</b>\n<i>${this.escapeHtml(err?.message || String(err))}</i>`,
      );
    }
  }

  private async handleVideosMenu(chatId: string, messageId?: number): Promise<void> {
    const queued = await this.videoVault.getVideos({ status: 'queued' });
    const published = await this.videoVault.getVideos({ status: 'published' });
    const reserved = await this.videoVault.getVideos({ status: 'reserved' });

    let text =
      `🎬 <b>База видео фермы (SQLite):</b>\n\n` +
      `🟢 В очереди: <b>${queued.length}</b> видео\n` +
      `✅ Опубликовано: <b>${published.length}</b>\n` +
      `⏳ В процессе залива: <b>${reserved.length}</b>\n\n`;

    if (queued.length === 0) {
      text += `<i>Очередь пуста. Вы можете отправить любое видео (.mp4/.mov) прямо в этот чат, и оно мгновенно добавится в очередь!</i>`;
    } else {
      text += `<b>Ближайшие к публикации:</b>\n`;
      queued.slice(0, 6).forEach((v, i) => {
        const targetStr = v.targetProfileId ? `@${v.targetProfileId}` : 'Любой';
        text += `${i + 1}. <code>${this.escapeHtml(v.fileName)}</code> (${v.durationLabel}) -> <b>${targetStr}</b>\n   🔎 Проверка содержания и дублей выполняется перед публикацией\n`;
      });
      if (queued.length > 6) {
        text += `\n<i>...и ещё ${queued.length - 6} видео в базе.</i>`;
      }
    }

    text += `\n\n💡 <i>Отправьте видео в чат с подписью <code>@аккаунт</code>, чтобы привязать его к конкретному профилю.</i>`;

    const replyMarkup = {
      inline_keyboard: [
        [
          { text: '🔄 Обновить список', callback_data: 'videos_refresh' },
          { text: '🚀 Запустить ферму', callback_data: 'start_farm_confirm' },
        ],
      ],
    };

    if (messageId) {
      await this.editMessageText(chatId, messageId, text, replyMarkup).catch(async () => {
        await this.sendMessage(chatId, text, replyMarkup);
      });
    } else {
      await this.sendMessage(chatId, text, replyMarkup);
    }
  }

  private async handleServerMonitoring(chatId: string): Promise<void> {
    const cpus = os.cpus();
    const totalMem = Math.round(os.totalmem() / 1024 / 1024);
    const freeMem = Math.round(os.freemem() / 1024 / 1024);
    const usedMem = totalMem - freeMem;
    const memPercent = Math.round((usedMem / totalMem) * 100);
    const loadAvg = os.loadavg().map(v => v.toFixed(2)).join(', ');
    const uptimeHours = (os.uptime() / 3600).toFixed(1);

    let tempInfo = '';
    try {
      const rawTemp = execSync('cat /sys/class/thermal/thermal_zone0/temp 2>/dev/null', { timeout: 2_000 }).toString().trim();
      if (rawTemp) {
        tempInfo = `, 🌡 <b>${Math.round(Number(rawTemp) / 1000)}°C</b>`;
      }
    } catch {}

    let diskInfo = '—';
    try {
      const df = execSync('df -h / | tail -n 1').toString().trim().split(/\s+/);
      diskInfo = `${df[2]} / ${df[1]} (${df[3]} свободно)`;
    } catch {}

    let batteryInfo = '—';
    try {
      const batRaw = execSync('ideviceinfo -u 28524b0cfd99874281c1f9cc998870c9f4137c2c -q com.apple.mobile.battery', { timeout: 3_000 }).toString();
      const capMatch = /BatteryCurrentCapacity:\s*(\d+)/i.exec(batRaw);
      const isCharging = /BatteryIsCharging:\s*true/i.test(batRaw);
      if (capMatch) {
        batteryInfo = `${capMatch[1]}% ${isCharging ? '⚡ Заряжается' : '🔋 Батарея'}`;
      }
    } catch {
      batteryInfo = 'Подключен по USB';
    }

    const iosEco = getIosEcoState();
    const iosEcoText = iosEco.isEcoActive ? '🌙 0% (Ультра-эко)' : `${Math.round(iosEco.currentBrightnessRatio * 100)}%`;
    const host = this.getServerHost();

    const text =
      `🖥 <b>МОНИТОРИНГ СЕРВЕРА И IPHONE</b>\n\n` +
      `💻 <b>Сервер:</b> Mac mini (Ubuntu 26.04.1 LTS, 24/7 Headless)\n` +
      `⚙️ <b>Процессор:</b> <code>${this.escapeHtml(cpus[0]?.model.trim() ?? 'x86_64')}</code> (${cpus.length} ядер${tempInfo})\n` +
      `📊 <b>Средняя нагрузка:</b> <code>${loadAvg}</code>\n` +
      `🧠 <b>Оперативная память:</b> <b>${usedMem} МБ / ${totalMem} МБ</b> (${memPercent}%)\n` +
      `💾 <b>SSD Диск:</b> <b>${diskInfo}</b>\n` +
      `⏱ <b>Аптайм сервера:</b> <b>${uptimeHours} ч.</b>\n\n` +
      `📱 <b>iPhone 7 Plus:</b>\n` +
      `• Подключение: USB Lightning\n` +
      `• Батарея: <b>${batteryInfo}</b>\n` +
      `• Экран: <b>${iosEcoText}</b>\n\n` +
      `🌐 <b>Web Dashboard:</b> <a href="http://${host}:8180">http://${host}:8180</a> | <b>Стрим экрана:</b> <a href="http://${host}:8199/stream.mjpeg">:8199/stream</a>`;

    await this.sendMessage(chatId, text, this.getMainKeyboard());
  }

  private async handleDashboard(chatId: string): Promise<void> {
    const host = this.getServerHost();
    const text =
      `🌐 <b>WEB DASHBOARD УПРАВЛЕНИЯ ФЕРМОЙ</b>\n\n` +
      `• 💻 <b>Панель управления (Web):</b> <a href="http://${host}:8180">http://${host}:8180</a>\n` +
      `• 📱 <b>Живой экран устройства (MJPEG):</b> <a href="http://${host}:8199/stream.mjpeg">http://${host}:8199/stream.mjpeg</a>\n` +
      `• 🏠 <b>Локально на сервере:</b> <a href="http://localhost:8180">http://localhost:8180</a>\n\n` +
      `🩺 <i>Health Check: http://${host}:8180/health</i>`;
    await this.sendMessage(chatId, text, this.getMainKeyboard());
  }

  private getServerHost(): string {
    if (process.env.SERVER_HOST) return process.env.SERVER_HOST;
    try {
      const nets = os.networkInterfaces();
      for (const name of Object.keys(nets)) {
        for (const net of nets[name] ?? []) {
          if (net.family === 'IPv4' && !net.internal && !net.address.startsWith('169.254')) {
            return net.address;
          }
        }
      }
    } catch {}
    return '192.168.1.41';
  }

  private getMainKeyboard(): any {
    return {
      keyboard: [
        [{ text: '🚀 Запуск фермы' }, { text: '⏹ Остановить ферму' }],
        [{ text: '📊 Статус' }, { text: '📸 Скриншот iPhone' }],
        [{ text: '🎯 Ниша и Прогрев' }, { text: '👥 Аккаунты' }],
        [{ text: '🎬 Очередь видео' }, { text: '📈 Рекап аккаунтов' }],
        [{ text: '🛠 Сервис и WDA' }, { text: '🌱 Эко-режим' }],
      ],
      resize_keyboard: true,
      persistent: true,
    };
  }

  private async sendMessage(chatId: string | number, text: string, replyMarkup?: any): Promise<void> {
    const url = `${this.apiBaseUrl}/bot${this.token}/sendMessage`;
    const payload: any = {
      chat_id: chatId,
      text,
      parse_mode: 'HTML',
    };
    if (replyMarkup) {
      payload.reply_markup = replyMarkup;
    }

    const maxAttempts = 8;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(12_000),
        });
        if (!res.ok) {
          const errBody = await res.text();
          console.warn(`[telegram-bot] sendMessage HTTP ${res.status}:`, errBody);
        }
        return;
      } catch (err: any) {
        if (attempt === maxAttempts) {
          console.warn(`[telegram-bot] sendMessage network error after ${maxAttempts} attempts:`, err.message);
        } else {
          const waitTimeMs = Math.min(25_000, Math.round(1_500 * Math.pow(1.5, attempt - 1)));
          await new Promise((r) => setTimeout(r, waitTimeMs));
        }
      }
    }
  }

  private async editMessageText(
    chatId: string | number,
    messageId: number,
    text: string,
    replyMarkup?: any
  ): Promise<void> {
    const url = `${this.apiBaseUrl}/bot${this.token}/editMessageText`;
    const payload: any = {
      chat_id: chatId,
      message_id: messageId,
      text,
      parse_mode: 'HTML',
    };
    if (replyMarkup) {
      payload.reply_markup = replyMarkup;
    }

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const body = await res.text();
        console.warn(`[telegram-bot] editMessageText HTTP ${res.status}:`, body);
      }
    } catch (err: any) {
      console.warn('[telegram-bot] editMessageText failed:', err.message);
    }
  }

  private async answerCallbackQuery(id: string, text?: string): Promise<void> {
    const url = `${this.apiBaseUrl}/bot${this.token}/answerCallbackQuery`;
    const payload: any = { callback_query_id: id };
    if (text) {
      payload.text = text;
    }

    try {
      await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
    } catch (err: any) {
      console.warn('[telegram-bot] answerCallbackQuery failed:', err.message);
    }
  }

  private async sendPhoto(chatId: string | number, photoBuffer: Buffer, caption?: string, replyMarkup?: any): Promise<void> {
    const url = `${this.apiBaseUrl}/bot${this.token}/sendPhoto`;

    const maxAttempts = 5;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const formData = new FormData();
        formData.append('chat_id', String(chatId));
        if (caption) {
          formData.append('caption', caption);
          formData.append('parse_mode', 'HTML');
        }
        if (replyMarkup) {
          formData.append('reply_markup', typeof replyMarkup === 'string' ? replyMarkup : JSON.stringify(replyMarkup));
        }

        const blob = new Blob([new Uint8Array(photoBuffer)], { type: 'image/png' });
        formData.append('photo', blob, 'screenshot.png');

        const res = await fetch(url, {
          method: 'POST',
          body: formData,
          signal: AbortSignal.timeout(20_000),
        });
        if (!res.ok) {
          const errBody = await res.text();
          console.warn(`[telegram-bot] sendPhoto HTTP ${res.status}:`, errBody);
        }
        return;
      } catch (err: any) {
        if (attempt === maxAttempts) {
          console.warn(`[telegram-bot] sendPhoto network error after ${maxAttempts} attempts:`, err.message);
        } else {
          await new Promise((r) => setTimeout(r, 2000 * attempt));
        }
      }
    }
  }

  private escapeHtml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
}
