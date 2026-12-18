import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { AutomationEngine } from './automation-engine.js';
import { AppiumService } from './appium-service.js';
import { ensureMediaQueue } from './media-queue.js';
import { MediaHistory } from './media-history.js';
import { RunStore } from './run-store.js';
import { SessionStateStore } from './session-state.js';
import { loadEnduranceRuntimeConfig } from './endurance-config.js';
import { loadGenericUiDriverConfig } from './generic-ui-config.js';
import { loadGenericEventExecutorConfig } from './generic-event-config.js';
import { ScreenStreamService } from './screen-stream-service.js';
import { PcServerEcoService } from './pc-server-eco-service.js';
import { TelegramBotService } from './telegram-bot-service.js';
import { directWdaLock, getIosEcoState } from './ios-device-eco-service.js';
import { reviveWda, supremeResurrectWda, hardwareRebootDevice } from './wda-guard.js';
import { overnightFlightRecorder } from './overnight-flight-recorder.js';
import { normalizeRunConfig } from './config.js';
import { startArtifactSweeper } from './artifact-sweeper.js';
import { detectConnectedDevices, selectConnectedDeviceModel } from './device-presence.js';

export interface ServerOptions {
  port?: number;
  projectRoot?: string;
  telegramBotToken?: string;
  telegramAllowedChatId?: string | number;
  autoStartBot?: boolean;
}

export class AutomationServer {
  private readonly port: number;
  private readonly projectRoot: string;
  private httpServer: http.Server | null = null;
  private engine: AutomationEngine | null = null;
  private store: RunStore | null = null;
  private ecoService: PcServerEcoService | null = null;
  private telegramBot: TelegramBotService | null = null;
  private screenStream: ScreenStreamService | null = null;
  private appiumService: AppiumService | null = null;
  private isRunning = false;
  private stopSweeper?: () => void;

  constructor(options: ServerOptions = {}) {
    this.port = options.port ?? Number(process.env.SERVER_PORT ?? 8180);
    this.projectRoot = options.projectRoot ?? process.cwd();
  }

  async initialize(): Promise<void> {
    const dataDirectory = path.join(this.projectRoot, 'data');
    const artifactsDirectory = path.join(this.projectRoot, 'artifacts');
    const mediaQueueDirectory = path.join(this.projectRoot, 'video-queue');
    const mediaHistoryPath = path.join(this.projectRoot, 'test-results', 'media-history.json');
    const screenshotsDirectory = path.join(this.projectRoot, 'test-results', 'screenshots');
    const sessionStatePath = path.join(dataDirectory, 'session-state.json');
    const enduranceConfigPath = path.join(this.projectRoot, 'runtime-config.json');

    await fs.mkdir(dataDirectory, { recursive: true });
    await fs.mkdir(artifactsDirectory, { recursive: true });
    await fs.mkdir(path.dirname(mediaHistoryPath), { recursive: true });
    await fs.mkdir(screenshotsDirectory, { recursive: true });
    await ensureMediaQueue(mediaQueueDirectory);

    const mediaHistory = new MediaHistory(mediaHistoryPath);
    const sessionStateStore = new SessionStateStore(sessionStatePath);
    await mediaHistory.initialize();
    await sessionStateStore.initialize();

    const enduranceConfig = await loadEnduranceRuntimeConfig(enduranceConfigPath);
    const genericUiConfig = await loadGenericUiDriverConfig(enduranceConfigPath);
    const genericEventConfig = await loadGenericEventExecutorConfig(enduranceConfigPath);

    this.store = new RunStore(dataDirectory);
    await this.store.initialize();
    await overnightFlightRecorder.initialize();

    this.appiumService = new AppiumService(this.projectRoot);
    this.engine = new AutomationEngine(
      this.store,
      this.appiumService,
      artifactsDirectory,
      screenshotsDirectory,
      mediaHistory,
      sessionStateStore,
      enduranceConfig,
      genericUiConfig,
      genericEventConfig,
      undefined,
      dataDirectory,
    );
    await this.engine.recoverPendingPublicationProjections();
    await this.engine.migrateLegacyCompletedQaRun().catch(() => {});

    this.ecoService = new PcServerEcoService(this.projectRoot);

    this.screenStream = new ScreenStreamService({
      projectRoot: this.projectRoot,
      port: 8199,
    });

    // Telegram Bot Service initialization
    const settings = this.store.getSettings();
    const token = process.env.TELEGRAM_BOT_TOKEN || settings?.telegramBotToken;
    const chatId = process.env.TELEGRAM_ALLOWED_CHAT_ID || settings?.telegramAllowedChatId;

    if (token && chatId) {
      this.telegramBot = new TelegramBotService({
        botToken: token,
        allowedChatId: chatId,
        engine: this.engine,
        store: this.store,
        ecoService: this.ecoService,
      });
      this.telegramBot.start();
      console.info(`[server] Telegram Bot успешно запущен для чата ${chatId}`);
    } else {
      console.info('[server] Telegram Bot не запущен (TELEGRAM_BOT_TOKEN или TELEGRAM_ALLOWED_CHAT_ID не заданы в .env/настройках)');
    }
  }

  async start(): Promise<void> {
    if (this.isRunning) return;
    if (!this.engine) {
      await this.initialize();
    }

    this.httpServer = http.createServer((req, res) => {
      void this.handleHttpRequest(req, res);
    });

    await new Promise<void>((resolve, reject) => {
      this.httpServer!.listen(this.port, '0.0.0.0', () => {
        this.isRunning = true;
        resolve();
      });
      this.httpServer!.once('error', reject);
    });

    this.stopSweeper = startArtifactSweeper([
      path.resolve(this.projectRoot, 'artifacts'),
      path.resolve(this.projectRoot, 'logs'),
      path.resolve(this.projectRoot, 'test-results'),
    ]);

    console.info(`=======================================================`);
    console.info(`🚀 Локальный headless-сервер автоматизации ЗАПУЩЕН!`);
    console.info(`🌐 Web Dashboard: http://localhost:${this.port}`);
    console.info(`🩺 Health Check: http://localhost:${this.port}/health`);
    console.info(`📊 Статус:        http://localhost:${this.port}/status`);
    console.info(`📱 WDA стрим:    http://localhost:8199/stream.mjpeg`);
    console.info(`=======================================================`);
  }

  async stop(): Promise<void> {
    if (!this.isRunning) return;
    if (this.stopSweeper) {
      this.stopSweeper();
      this.stopSweeper = undefined;
    }
    this.telegramBot?.stop();
    this.screenStream?.stop();
    this.appiumService?.stop();

    if (this.httpServer) {
      await new Promise<void>((resolve) => {
        this.httpServer!.close(() => resolve());
      });
      this.httpServer = null;
    }
    this.isRunning = false;
    console.info('[server] Сервер автоматизации остановлен.');
  }

  getPort(): number {
    return this.port;
  }

  getEngine(): AutomationEngine | null {
    return this.engine;
  }

  getTelegramBot(): TelegramBotService | null {
    return this.telegramBot;
  }

  getStore(): RunStore | null {
    return this.store;
  }

  getEcoService(): PcServerEcoService | null {
    return this.ecoService;
  }

  private async handleHttpRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const method = req.method?.toUpperCase() ?? 'GET';

    // CORS headers for local diagnostics and integration
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      // 1. Health check
      if (url.pathname === '/health' && method === 'GET') {
        const engineState = this.engine?.getState() ?? 'idle';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ok: true,
          status: 'healthy',
          uptime: process.uptime(),
          engineState,
          botRunning: this.telegramBot?.getIsRunning() ?? false,
          iosEcoActive: getIosEcoState().isEcoActive,
        }));
        return;
      }

      if (url.pathname === '/api/devices' && method === 'GET') {
        const settings = normalizeRunConfig(this.store?.getSettings() ?? null);
        const connected = await detectConnectedDevices(settings);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ connected, selected: settings.deviceModel }));
        return;
      }

      // 2. Snapshot status
      if (url.pathname === '/status' && method === 'GET') {
        const snapshot = await this.engine?.snapshot();
        const ecoStatus = await this.ecoService?.getEcoStatus();
        const iosEco = getIosEcoState();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          snapshot,
          pcEco: ecoStatus,
          iosEco,
          botRunning: this.telegramBot?.getIsRunning() ?? false,
        }));
        return;
      }

      // 3. System Recap
      if (url.pathname === '/recap' && method === 'GET') {
        const recap = await this.engine?.getRecap();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(recap));
        return;
      }

      if ((url.pathname === '/api/recap/harvest-all' || url.pathname === '/recap/harvest-all') && (method === 'POST' || method === 'GET')) {
        const recap = await this.engine?.harvestAllAccounts();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, recap }));
        return;
      }

      // 4. Start farm
      if (url.pathname === '/api/farm/start' && method === 'POST') {
        const settings = normalizeRunConfig(this.store?.getSettings() ?? null);
        if (settings.autoSelectDevices !== false) {
          const detectedModel = selectConnectedDeviceModel(await detectConnectedDevices(settings));
          if (detectedModel !== settings.deviceModel) settings.deviceUdid = '';
          settings.deviceModel = detectedModel;
        }
        const result = await this.engine?.start(settings);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, deviceModel: settings.deviceModel, result }));
        return;
      }

      // 5. Stop farm
      if (url.pathname === '/api/farm/stop' && method === 'POST') {
        await this.engine?.stop();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, message: 'Stop requested' }));
        return;
      }

      // Helper to resolve device WDA URL
      const currentSettings = this.store?.getSettings() ?? null;
      const isTargetIpad = currentSettings?.deviceModel === 'ipad-5th-gen';
      const activeWdaUrl = isTargetIpad
        ? (currentSettings?.ipadWdaUrl || 'http://127.0.0.1:8101')
        : (currentSettings?.iphoneWdaUrl || 'http://127.0.0.1:8100');

      // 6. Device Lock
      if (url.pathname === '/api/device/lock' && method === 'POST') {
        const locked = await directWdaLock(activeWdaUrl);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: locked, message: locked ? 'Device locked' : 'Failed to lock via WDA' }));
        return;
      }

      // 7. Device Screenshot (proxy from WDA)
      if (url.pathname === '/api/device/screenshot' && method === 'GET') {
        try {
          const wdaRes = await fetch(`${activeWdaUrl}/screenshot`, {
            signal: AbortSignal.timeout(6000),
          });
          if (wdaRes.ok) {
            const body = (await wdaRes.json()) as { value?: string };
            if (body.value) {
              const buffer = Buffer.from(body.value, 'base64');
              res.writeHead(200, {
                'Content-Type': 'image/png',
                'Content-Length': buffer.length,
              });
              res.end(buffer);
              return;
            }
          }
        } catch {}
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'WDA screenshot unavailable' }));
        return;
      }

      // 8. WDA Restart
      if (url.pathname === '/api/wda/restart' && method === 'POST') {
        const revived = await reviveWda(() => {}, {
          targetDevice: isTargetIpad ? 'ipad' : 'iphone',
          targetUrl: activeWdaUrl,
          onAction: () => {},
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: revived, message: revived ? 'WDA restarted' : 'WDA restart failed' }));
        return;
      }

      // 8.1. Supreme WDA Resurrect
      if (url.pathname === '/api/wda/supreme-resurrect' && method === 'POST') {
        const ok = await supremeResurrectWda(() => {}, { onAction: () => {} });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok, message: ok ? 'Supreme WDA resurrection succeeded' : 'Supreme WDA resurrection failed' }));
        return;
      }

      // 8.2. Hardware Device Reboot (Diagnostics over USB / Protocol 5)
      if ((url.pathname === '/api/device/reboot' || url.pathname === '/api/device/protocol5') && method === 'POST') {
        const ok = await hardwareRebootDevice(() => {}, {});
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok, message: ok ? 'Protocol 5 hardware device reboot succeeded' : 'Protocol 5 reboot failed' }));
        return;
      }

      // 9. Eco Mode Toggles
      if (url.pathname === '/api/eco/pc/toggle' && method === 'POST') {
        const current = await this.ecoService?.getEcoStatus();
        let result: any;
        if (current?.isEcoActive) {
          result = await this.ecoService?.disableEcoMode();
        } else {
          result = await this.ecoService?.enableEcoMode();
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, result }));
        return;
      }

      if (url.pathname === '/api/eco/ios/toggle' && method === 'POST') {
        const settings = this.store?.getSettings();
        const next = !(settings?.enableIosDeviceEcoMode ?? true);
        await this.store?.saveSettings(normalizeRunConfig({ ...settings, enableIosDeviceEcoMode: next }));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, enableIosDeviceEcoMode: next }));
        return;
      }

      // 10. Bot Status and test notification
      if (url.pathname === '/api/bot/status' && method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          running: this.telegramBot?.getIsRunning() ?? false,
          configured: Boolean(process.env.TELEGRAM_BOT_TOKEN || this.store?.getSettings()?.telegramBotToken),
        }));
        return;
      }

            if (url.pathname === '/api/bot/send-test' && method === 'POST') {
        if (!this.telegramBot) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Telegram Bot не запущен' }));
          return;
        }
        await this.telegramBot.sendAlert(
          '🔔 <b>Тестовое оповещение от сервера</b>\n' +
          `⏰ <i>${new Date().toLocaleTimeString('ru-RU')}</i>\n` +
          'Статус: бот успешно подключен и готов к работе!'
        );
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, message: 'Test alert sent' }));
        return;
      }

      if (url.pathname === '/api/bot/execute' && method === 'POST') {
        if (!this.telegramBot) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Telegram Bot is not running' }));
          return;
        }
        let bodyStr = '';
        req.on('data', chunk => { bodyStr += String(chunk); });
        req.on('end', async () => {
          try {
            const data = JSON.parse(bodyStr || '{}');
            const cmd = data.command || '/status';
            await this.telegramBot?.handleCommandForTest(cmd);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, command: cmd, message: 'Command executed' }));
          } catch (err: any) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: err.message }));
          }
        });
        return;
      }

      // 11. Root Web Dashboard
      if (url.pathname === '/' && method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(this.renderDashboardHtml());
        return;
      }

      // Not Found
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Endpoint not found' }));
    } catch (error) {
      console.error('[server] HTTP Request Error:', error);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    }
  }

  private renderDashboardHtml(): string {
    return `<!DOCTYPE html>
<html lang="ru">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>iOS Traffic Automation Server</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;600&family=Outfit:wght@400;500;600;700&display=swap" rel="stylesheet">
  <style>
    :root {
      --bg-dark: #070c18;
      --card-bg: rgba(18, 27, 47, 0.75);
      --card-border: rgba(255, 255, 255, 0.08);
      --text-main: #f1f5f9;
      --text-muted: #94a3b8;
      --accent: #38bdf8;
      --accent-glow: rgba(56, 189, 248, 0.25);
      --success: #10b981;
      --warning: #f59e0b;
      --danger: #ef4444;
      --glass: backdrop-filter: blur(16px);
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      background: radial-gradient(circle at 50% 0%, #152238 0%, #070c18 100%);
      color: var(--text-main);
      font-family: 'Outfit', sans-serif;
      min-height: 100vh;
      padding: 24px;
    }
    .container { max-width: 1200px; margin: 0 auto; display: flex; flex-direction: column; gap: 20px; }
    header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 18px 24px;
      background: var(--card-bg);
      border: 1px solid var(--card-border);
      border-radius: 16px;
      backdrop-filter: blur(12px);
    }
    .brand { display: flex; align-items: center; gap: 12px; }
    .brand h1 { font-size: 20px; font-weight: 700; letter-spacing: -0.5px; }
    .status-badge {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 6px 14px;
      border-radius: 9999px;
      font-size: 13px;
      font-weight: 600;
      background: rgba(16, 185, 129, 0.15);
      color: var(--success);
      border: 1px solid rgba(16, 185, 129, 0.3);
    }
    .status-dot { width: 8px; height: 8px; border-radius: 50%; background: currentColor; box-shadow: 0 0 10px currentColor; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 18px; }
    .card {
      background: var(--card-bg);
      border: 1px solid var(--card-border);
      border-radius: 16px;
      padding: 20px;
      backdrop-filter: blur(12px);
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .card-title {
      font-size: 13px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.8px;
      color: var(--text-muted);
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .metric { font-size: 28px; font-weight: 700; color: #fff; }
    .metric-sub { font-size: 13px; color: var(--text-muted); }
    .controls { display: flex; flex-wrap: wrap; gap: 10px; }
    button {
      background: #1e293b;
      color: #fff;
      border: 1px solid rgba(255, 255, 255, 0.1);
      padding: 10px 18px;
      border-radius: 10px;
      font-family: inherit;
      font-weight: 600;
      font-size: 13px;
      cursor: pointer;
      transition: all 0.2s ease;
      display: inline-flex;
      align-items: center;
      gap: 8px;
    }
    button:hover { background: #334155; border-color: rgba(255, 255, 255, 0.2); transform: translateY(-1px); }
    button.primary { background: linear-gradient(135deg, #0284c7, #0369a1); border: none; box-shadow: 0 4px 14px rgba(2, 132, 199, 0.35); }
    button.primary:hover { background: linear-gradient(135deg, #0369a1, #075985); }
    button.danger { background: rgba(239, 68, 68, 0.15); color: #f87171; border-color: rgba(239, 68, 68, 0.3); }
    button.danger:hover { background: rgba(239, 68, 68, 0.3); }
    .logs-box {
      background: #020617;
      border: 1px solid rgba(255, 255, 255, 0.05);
      border-radius: 12px;
      padding: 14px;
      font-family: 'JetBrains Mono', monospace;
      font-size: 12px;
      height: 200px;
      overflow-y: auto;
      line-height: 1.6;
      color: #cbd5e1;
    }
    .log-line { border-bottom: 1px solid rgba(255, 255, 255, 0.03); padding: 2px 0; }
    .log-time { color: #64748b; margin-right: 8px; }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <div class="brand">
        <span style="font-size: 26px;">🤖</span>
        <div>
          <h1>iOS Traffic Automation Server</h1>
          <div style="font-size: 12px; color: var(--text-muted);">Headless Control Panel • Headless Ready</div>
        </div>
      </div>
      <div id="engineStatusBadge" class="status-badge">
        <span class="status-dot"></span>
        <span id="engineStateText">ПОДКЛЮЧЕНИЕ...</span>
      </div>
    </header>

    <div class="grid">
      <div class="card">
        <div class="card-title">📱 Активный профиль IG <span style="font-size: 16px;">👤</span></div>
        <div class="metric" id="activeProfileText">—</div>
        <div class="metric-sub" id="currentActionText">Инициализация...</div>
      </div>

      <div class="card">
        <div class="card-title">🎯 КПД и Здоровье <span style="font-size: 16px;">📈</span></div>
        <div class="metric" id="kpdScoreText">—</div>
        <div class="metric-sub" id="warmupProgressText">Прогрев: 0 мин</div>
      </div>

      <div class="card">
        <div class="card-title">🔌 Службы iOS и WDA <span style="font-size: 16px;">⚡</span></div>
        <div class="metric" id="wdaStatusText">Проверка...</div>
        <div class="metric-sub" id="iosEcoText">Эко-экран: авто (0%)</div>
      </div>

      <div class="card">
        <div class="card-title">🖥 Серверный ПК <span style="font-size: 16px;">🧊</span></div>
        <div class="metric" id="cpuUsageText">—</div>
        <div class="metric-sub" id="pcEcoText">Эко-режим ПК: активен</div>
      </div>
    </div>

    <div class="card">
      <div class="card-title">🎮 Быстрое управление фермой</div>
      <div class="controls">
        <button class="primary" onclick="apiCall('/api/farm/start', 'POST')">▶️ Запустить ферму</button>
        <button class="danger" onclick="apiCall('/api/farm/stop', 'POST')">⏹ Остановить ферму</button>
        <button onclick="apiCall('/api/device/lock', 'POST')">🔒 Сон iPhone</button>
        <button onclick="apiCall('/api/wda/restart', 'POST')">🔄 Рестарт WDA</button>
        <button class="danger" onclick="if(confirm('Запустить Протокол №5 (Аппаратный ребут iPhone + переустановка WDA)?')) apiCall('/api/device/protocol5', 'POST')">🚨 Протокол №5 (Ребут)</button>
        <button onclick="apiCall('/api/eco/pc/toggle', 'POST')">⚡ Эко-ПК (Монитор/CPU)</button>
        <button onclick="apiCall('/api/eco/ios/toggle', 'POST')">🌙 Эко-дисплей iOS (0%)</button>
        <button onclick="apiCall('/api/bot/send-test', 'POST')">📨 Тест Telegram</button>
      </div>
    </div>

    <div class="card">
      <div class="card-title">📋 Логи автоматизации в реальном времени</div>
      <div id="logsBox" class="logs-box">
        <div class="log-line">Подключение к логам сервера...</div>
      </div>
    </div>
  </div>

  <script>
    async function apiCall(endpoint, method = 'GET') {
      try {
        const res = await fetch(endpoint, { method });
        const data = await res.json();
        console.log(endpoint, data);
        updateStatus();
      } catch (err) {
        alert('Ошибка API: ' + err.message);
      }
    }

    async function updateStatus() {
      try {
        const res = await fetch('/status');
        if (!res.ok) return;
        const data = await res.json();
        const snap = data.snapshot;

        const stateText = document.getElementById('engineStateText');
        const stateBadge = document.getElementById('engineStatusBadge');
        if (snap) {
          stateText.textContent = snap.engineState === 'running' ? 'РАБОТАЕТ' : (snap.engineState === 'connecting' ? 'ПОДКЛЮЧЕНИЕ' : 'ОЖИДАНИЕ (IDLE)');
          stateBadge.style.color = snap.engineState === 'running' ? '#10b981' : '#f59e0b';
          document.getElementById('activeProfileText').textContent = snap.sessionState?.profileId ? '@' + snap.sessionState.profileId : 'Не выбран';
          document.getElementById('currentActionText').textContent = snap.currentAction || 'Ожидание';

          const kpd = snap.sessionState?.kpdMetrics;
          document.getElementById('kpdScoreText').textContent = kpd ? (kpd.score + '%') : '—';
          const warmupSec = snap.sessionState?.warmupSecondsAccumulated || 0;
          const targetSec = snap.sessionState?.warmupTargetSeconds || 900;
          document.getElementById('warmupProgressText').textContent = 'Прогрев: ' + Math.round(warmupSec/60) + '/' + Math.round(targetSec/60) + ' мин';

          document.getElementById('wdaStatusText').textContent = snap.wda?.ready ? 'WDA Онлайн ✅' : 'WDA Офлайн ❌';

          if (snap.logs && snap.logs.length > 0) {
            const logsBox = document.getElementById('logsBox');
            logsBox.innerHTML = snap.logs.slice(-25).map(l => {
              const time = l.timestamp.split('T')[1]?.slice(0, 8) || '';
              return '<div class="log-line"><span class="log-time">[' + time + ']</span> [' + l.source + '] ' + l.message + '</div>';
            }).join('');
            logsBox.scrollTop = logsBox.scrollHeight;
          }
        }

        if (data.pcEco) {
          document.getElementById('cpuUsageText').textContent = data.pcEco.usedMemPercent + '% RAM';
          document.getElementById('pcEcoText').textContent = 'CPU: ' + data.pcEco.cpuCores + ' ядер • Аптайм: ' + data.pcEco.uptimeHours + ' ч.';
        }
      } catch (err) {
        console.warn('Update error:', err);
      }
    }

    setInterval(updateStatus, 3000);
    updateStatus();
  </script>
</body>
</html>`;
  }
}

// Auto-run if executed directly via CLI
const scriptName = process.argv[1] ? path.basename(process.argv[1]) : '';
const isDirectRun = scriptName === 'server.ts' || scriptName === 'server.js';
if (isDirectRun) {
  const server = new AutomationServer();
  server.start().catch((err) => {
    console.error('[server] Критическая ошибка при запуске сервера:', err);
    process.exit(1);
  });

  const shutdown = async () => {
    console.info('\n[server] Получен сигнал завершения, плавная остановка...');
    await server.stop();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
