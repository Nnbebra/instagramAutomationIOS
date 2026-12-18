import { execSync, spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import net from 'node:net';
import type { DeviceStatus } from '../shared/types.js';
import {
  resolveActiveWdaEndpoint,
  checkWdaStatus,
  type ResolvedWdaEndpoint,
} from './wda-endpoint-resolver.js';
import { safeFreePort } from './port-guard.js';

let activeWdaRelayInstance: WdaRelayService | null = null;

export function getActiveWdaRelay(): WdaRelayService | null {
  return activeWdaRelayInstance;
}

export class WdaRelayService extends EventEmitter {
  private process: ChildProcess | null = null;
  private proxyServer: net.Server | null = null;
  private currentTargetHost: string | null = null;
  private currentTargetPort: number | null = null;
  private activeEndpoint: ResolvedWdaEndpoint | null = null;
  private sentinelTimer: ReturnType<typeof setInterval> | null = null;
  private isHealing = false;
  private consecutiveProbeFailures = 0;

  constructor(
    private readonly host = '127.0.0.1',
    private readonly port = 8100,
    private readonly udid = '28524b0cfd99874281c1f9cc998870c9f4137c2c',
  ) {
    super();
    activeWdaRelayInstance = this;
  }

  getActiveEndpoint(): ResolvedWdaEndpoint | null {
    return this.activeEndpoint;
  }

  async checkStatus(): Promise<DeviceStatus> {
    try {
      const response = await fetch(`http://${this.host}:${this.port}/status`, {
        signal: AbortSignal.timeout(3_000),
      });
      const body = (await response.json()) as {
        value?: {
          ready?: boolean;
          state?: string;
          message?: string;
          os?: { version?: string };
          build?: { version?: string };
          device?: string;
        };
      };

      if (body.value?.ready === true || response.ok) {
        // Hybrid safety: ensure an iPad endpoint did not get proxied onto the iPhone relay port
        const deviceLower = (body.value?.device || '').toLowerCase();
        if (deviceLower === 'ipad' || deviceLower.includes('ipad')) {
          this.emit('log', 'warn', 'Конфликт: порт 8100 перехвачен iPad вместо iPhone. Остановка паразитного TCP-прокси...');
          this.stopProxy();
          this.freePort();
          return {
            reachable: false,
            ready: false,
            message: 'Конфликт: порт 8100 перехвачен iPad. Прокси сброшен, ожидание подключения iPhone по USB-кабелю.',
            connectionType: 'usb',
            endpointUrl: `http://${this.host}:${this.port}`,
          };
        }

        return {
          reachable: response.ok,
          ready: body.value?.ready === true,
          message: body.value?.ready === true ? 'iPhone готов (USB-кабель: 127.0.0.1:8100)' : (body.value?.message ?? body.value?.state ?? 'WDA responded'),
          version: body.value?.build?.version,
          iosVersion: body.value?.os?.version,
          deviceName: body.value?.device,
          connectionType: 'usb',
          endpointUrl: `http://${this.host}:${this.port}`,
        };
      }
    } catch {
      // Loopback not responding directly
    }

    // Fast check: if on 127.0.0.1 and not responding, see if a remote endpoint is reachable on Wi-Fi / Hotspot (iPhone only)
    if (this.host === '127.0.0.1' && this.port === 8100) {
      try {
        const remoteEndpoint = await resolveActiveWdaEndpoint({ allowFullScan: false, skipLocal: true, targetDevice: 'iphone' });
        if (remoteEndpoint?.host && remoteEndpoint.host !== '127.0.0.1') {
          const proxyStarted = await this.startProxy(remoteEndpoint.host, remoteEndpoint.port);
          if (proxyStarted) {
            this.activeEndpoint = remoteEndpoint;
            return {
              reachable: true,
              ready: true,
              message: `iPhone WDA проксирован через ${remoteEndpoint.host}:${remoteEndpoint.port} (${remoteEndpoint.networkType})`,
              version: remoteEndpoint.wdaVersion,
              iosVersion: remoteEndpoint.iosVersion,
              deviceName: remoteEndpoint.deviceName,
              connectionType: 'wifi',
              endpointUrl: `http://${remoteEndpoint.host}:${remoteEndpoint.port}`,
            };
          }
        }
      } catch {
        // Fall through to unreachable
      }
    }

    return {
      reachable: false,
      ready: false,
      message: 'iPhone WDA недоступен по USB-кабелю (127.0.0.1:8100). Проверьте провод и запуск WDA.',
      connectionType: 'usb',
      endpointUrl: `http://${this.host}:${this.port}`,
    };
  }

  public freePort(): void {
    safeFreePort(this.port);
  }

  /**
   * Start a native Node.js TCP stream proxy on this.port forwarding to targetHost:targetPort.
   */
  async startProxy(targetHost: string, targetPort = 8100): Promise<boolean> {
    if (
      this.proxyServer &&
      this.currentTargetHost === targetHost &&
      this.currentTargetPort === targetPort
    ) {
      return true;
    }

    this.stopProxy();
    this.freePort();

    return new Promise<boolean>((resolve) => {
      try {
        const server = net.createServer((clientSocket) => {
          clientSocket.setNoDelay(true);
          clientSocket.setKeepAlive(true, 3_000);

          const targetSocket = net.createConnection({ host: targetHost, port: targetPort });
          targetSocket.setNoDelay(true);
          targetSocket.setKeepAlive(true, 3_000);

          clientSocket.pipe(targetSocket);
          targetSocket.pipe(clientSocket);

          targetSocket.on('error', () => {
            try {
              clientSocket.destroy();
            } catch {}
          });

          clientSocket.on('error', () => {
            try {
              targetSocket.destroy();
            } catch {}
          });

          targetSocket.on('close', () => {
            try {
              clientSocket.end();
            } catch {}
          });

          clientSocket.on('close', () => {
            try {
              targetSocket.end();
            } catch {}
          });
        });

        server.once('error', (err) => {
          this.emit('log', 'warn', `WDA TCP proxy error on ${this.port}: ${err.message}`);
          this.proxyServer = null;
          resolve(false);
        });

        server.listen(this.port, '127.0.0.1', () => {
          this.proxyServer = server;
          this.currentTargetHost = targetHost;
          this.currentTargetPort = targetPort;
          this.emit('log', 'info', `WDA TCP proxy active: 127.0.0.1:${this.port} -> ${targetHost}:${targetPort}`);
          resolve(true);
        });
      } catch (error) {
        this.emit('log', 'warn', `Failed to start TCP proxy: ${String(error)}`);
        resolve(false);
      }
    });
  }

  public stopProxy(): void {
    if (this.proxyServer) {
      try {
        if (typeof (this.proxyServer as any).closeAllConnections === 'function') {
          (this.proxyServer as any).closeAllConnections();
        }
        this.proxyServer.close();
      } catch {}
      this.proxyServer = null;
      this.currentTargetHost = null;
      this.currentTargetPort = null;
    }
  }

  private ensureRunningPromise: Promise<DeviceStatus> | null = null;
  private activeRunProtected = false;

  public setRunActive(active: boolean): void {
    this.activeRunProtected = active;
    if (active) {
      this.consecutiveProbeFailures = 0;
    }
  }

  async ensureRunning(): Promise<DeviceStatus> {
    if (this.ensureRunningPromise) {
      return this.ensureRunningPromise;
    }
    this.ensureRunningPromise = this.doEnsureRunning().finally(() => {
      this.ensureRunningPromise = null;
    });
    return this.ensureRunningPromise;
  }

  private async doEnsureRunning(): Promise<DeviceStatus> {
    const initialStatus = await this.checkStatus();
    if (initialStatus.ready) return initialStatus;

    if (this.process || this.proxyServer) {
      await new Promise((r) => setTimeout(r, 1_000));
      const retryStatus = await this.checkStatus();
      if (retryStatus.ready) return retryStatus;
    }

    this.stop();
    this.freePort();

    const isWin = process.platform === 'win32';
    // On Windows where 'tidevice relay' is used, launch runner with timeout; on Linux 'wdaproxy' launches runner itself via testmanagerd
    if (isWin) {
      try {
        this.emit('log', 'info', `[iPhone] Запуск WDA Runner через USB (кабель, UDID: ${this.udid})...`);
        execSync(`py -m tidevice -u ${this.udid} launch com.himaksim.WebDriverAgentRunner.xctrunner`, {
          windowsHide: true,
          timeout: 8_000,
        });
      } catch {
        /* best effort */
      }
    }

    this.emit('log', 'info', `[iPhone] Подключение USB-релея WDA (tidevice relay ${this.port})...`);
    const tideviceProg = isWin ? 'py' : 'tidevice';
    const relayArgs = isWin
      ? ['-m', 'tidevice', '-u', this.udid, 'relay', String(this.port), String(this.port)]
      : ['-u', this.udid, 'wdaproxy', '-B', 'com.himaksim.WebDriverAgentRunner.xctrunner', '--port', String(this.port)];

    let child = spawn(tideviceProg, relayArgs, {
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    this.process = child;
    child.on('error', (err) => {
      this.emit('log', 'warn', `[iPhone] WDA relay spawn error: ${err instanceof Error ? err.message : String(err)}`);
      this.process = null;
    });
    child.stdout?.on('data', (chunk) => this.emitLines('info', String(chunk)));
    child.stderr?.on('data', (chunk) => this.emitLines('error', String(chunk)));
    child.once('exit', (code) => {
      if (code !== 0 && code !== null) {
        this.emit('log', 'warn', `[iPhone] WDA relay process exited with code ${String(code)}`);
      }
      this.process = null;
    });

    const deadline = Date.now() + 8_000;
    while (Date.now() < deadline) {
      const status = await this.checkStatus();
      if (status.ready) {
        this.emit('log', 'info', '✅ iPhone WDA успешно подключен через USB-кабель (127.0.0.1:8100)');
        return status;
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }

    // 2. If USB didn't respond within 8s, attempt finding iPhone on Wi-Fi (excluding iPad!)
    this.emit('log', 'info', '[iPhone] USB-кабель не ответил, проверка беспроводной сети (поиск iPhone, исключая iPad)...');
    try {
      const endpoint = await resolveActiveWdaEndpoint({ allowFullScan: false, targetDevice: 'iphone', skipLocal: true });
      if (endpoint && endpoint.host !== '127.0.0.1') {
        this.emit('log', 'info', `[iPhone] Обнаружен iPhone на ${endpoint.host}:${endpoint.port}. Запуск TCP-моста...`);
        const started = await this.startProxy(endpoint.host, endpoint.port);
        if (started) {
          const status = await this.checkStatus();
          if (status.ready) {
            return status;
          }
        }
      }
    } catch (err) {
      this.emit('log', 'warn', `[iPhone] Поиск iPhone в сети: ${String(err)}`);
    }

    return this.checkStatus();
  }

  /**
   * Proactive background sentinel that continuously monitors WDA health
   * and auto-heals any dropped connections or dead agents when idle.
   * When an active run is in progress (activeRunProtected = true), WDA recovery
   * is strictly coordinated by AutomationEngine.recoverDriverAndApp() so the sentinel
   * never kills port 8100 or invalidates Appium's session mid-command.
   */
  startAutoHealSentinel(intervalMs = 10_000): void {
    if (this.sentinelTimer) return;
    this.sentinelTimer = setInterval(async () => {
      if (this.isHealing || this.activeRunProtected) return;
      try {
        const probeRes = await fetch(`http://${this.host}:${this.port}/status`, {
          signal: AbortSignal.timeout(6_000),
        });
        if (probeRes.ok) {
          const body = (await probeRes.json().catch(() => null)) as { ready?: boolean; value?: { ready?: boolean; device?: string } } | null;
          const isIpad = (body?.value?.device || '').toLowerCase().includes('ipad');
          const isReady = Boolean(body?.value?.ready ?? body?.ready);
          if (isReady && !isIpad) {
            this.consecutiveProbeFailures = 0;
            return;
          }
        }
      } catch {
        // Probe failed
      }

      this.consecutiveProbeFailures += 1;
      // Require 4 consecutive failed probes (~40-50s) before kicking off auto-healing
      if (this.consecutiveProbeFailures >= 4) {
        this.emit('log', 'warn', `[WDA Sentinel] Связь с iPhone WDA потеряна. Запуск авто-восстановления...`);
        await this.autoHeal().catch((err) => {
          this.emit('log', 'warn', `[WDA Sentinel] Ошибка авто-восстановления: ${err instanceof Error ? err.message : String(err)}`);
        });
      }
    }, intervalMs);

    if (typeof this.sentinelTimer.unref === 'function') {
      this.sentinelTimer.unref();
    }
  }

  stopAutoHealSentinel(): void {
    if (this.sentinelTimer) {
      clearInterval(this.sentinelTimer);
      this.sentinelTimer = null;
    }
    this.consecutiveProbeFailures = 0;
  }

  async autoHeal(): Promise<boolean> {
    if (this.isHealing) return false;
    this.isHealing = true;
    try {
      this.emit('log', 'info', '[WDA Sentinel] Авто-восстановление iPhone WDA (USB / Wi-Fi)...');
      // 1. Try restarting tidevice USB relay first
      this.stop();
      this.freePort();
      const usbStatus = await this.ensureRunning();
      if (usbStatus.ready) {
        this.consecutiveProbeFailures = 0;
        this.emit('wda-healed', { type: 'usb' });
        return true;
      }

      // 2. Only if USB fails, search network specifically for iPhone
      const endpoint = await resolveActiveWdaEndpoint({ allowFullScan: true, skipLocal: true, targetDevice: 'iphone' });
      if (endpoint && endpoint.host !== '127.0.0.1') {
        this.emit('log', 'info', `[WDA Sentinel] Найден iPhone WDA на ${endpoint.host}:${endpoint.port} (${endpoint.networkType}). Перезапуск TCP-моста...`);
        this.stopProxy();
        this.freePort();
        await new Promise((r) => setTimeout(r, 250));
        const started = await this.startProxy(endpoint.host, endpoint.port);
        if (started) {
          const probe = await this.checkStatus();
          if (probe.ready) {
            this.emit('log', 'info', `[WDA Sentinel] ✅ iPhone WDA успешно восстановлен через TCP-мост к ${endpoint.host}`);
            this.consecutiveProbeFailures = 0;
            this.emit('wda-healed', { type: 'network', host: endpoint.host });
            return true;
          }
        }
      }

      // 3. Give the spawned wdaproxy/relay process from step 1 an extra 6s window to finish initializing
      // without killing it via a second ensureRunning() call!
      await new Promise((r) => setTimeout(r, 6_000));
      const rechecked = await this.checkStatus();
      if (rechecked.ready) {
        this.emit('log', 'info', '[WDA Sentinel] ✅ WDA успешно перезапущен и готов к работе!');
        this.consecutiveProbeFailures = 0;
        this.emit('wda-healed', { type: 'restarted' });
        return true;
      }
      return false;
    } finally {
      this.isHealing = false;
    }
  }

  /**
   * 4-Stage Autonomous Self-Resurrection Ladder ("когда я в унике"):
   * Stage 1: Soft Service Restart (systemctl restart wda-relay.service / process respawn)
   * Stage 2: Hard XCTest Kill & Relaunch (tidevice kill <bundleId> + unlock screen)
   * Stage 3: USB Stack Reset (restart usbmuxd + wda-relay)
   * Stage 4: Device Reboot & Unlock (tidevice reboot, wait 60s, unlock, homescreen)
   */
  async resurrectDeviceAndWda(reason = 'wda_unresponsive'): Promise<boolean> {
    if (this.isHealing) return false;
    this.isHealing = true;
    this.emit('log', 'warn', `[Autonomous Resurrection] Начинаю процедуру восстановления WDA/iPhone (Причина: ${reason})...`);

    const isWin = process.platform === 'win32';
    const tideviceCmd = isWin ? 'py -m tidevice' : 'tidevice';
    const bundleId = await resolveInstalledWdaBundleId(this.udid);

    try {
      // --- STAGE 1: Soft Service Restart (up to 15s) ---
      this.emit('log', 'info', `[Resurrection] Ступень 1/4: Мягкий перезапуск сервиса WDA...`);
      this.stop();
      this.freePort();
      if (!isWin) {
        try {
          execSync('sudo -n systemctl restart wda-relay.service', { timeout: 8_000, stdio: 'ignore' });
        } catch { /* best effort */ }
      }
      const s1 = await this.ensureRunning();
      if (s1.ready) {
        this.emit('log', 'info', `[Resurrection] ✅ Ступень 1 успешна: WDA ожил после рестарта сервиса.`);
        this.consecutiveProbeFailures = 0;
        return true;
      }

      // --- STAGE 2: Hard XCTest Kill & Relaunch (up to 25s) ---
      this.emit('log', 'warn', `[Resurrection] Ступень 2/4: Завершение зависшего XCTest (${bundleId}) и повторный запуск...`);
      try {
        execSync(`${tideviceCmd} -u ${this.udid} kill ${bundleId}`, { timeout: 8_000, stdio: 'ignore' });
      } catch { /* best effort */ }
      if (!isWin) {
        try {
          execSync('sudo -n systemctl restart usbmuxd wda-relay.service', { timeout: 10_000, stdio: 'ignore' });
        } catch { /* best effort */ }
      } else {
        try {
          execSync(`${tideviceCmd} -u ${this.udid} launch ${bundleId}`, { timeout: 8_000, stdio: 'ignore' });
        } catch { /* best effort */ }
      }
      await new Promise((r) => setTimeout(r, 4_000));
      const s2 = await this.ensureRunning();
      if (s2.ready) {
        this.emit('log', 'info', `[Resurrection] ✅ Ступень 2 успешна: WDA поднят после перезапуска XCTest.`);
        await this.unlockScreenDirect();
        this.consecutiveProbeFailures = 0;
        return true;
      }

      // --- STAGE 3: USB Stack Reset (up to 30s) ---
      this.emit('log', 'warn', `[Resurrection] Ступень 3/4: Сброс USB-стека usbmuxd...`);
      if (!isWin) {
        try {
          execSync('sudo -n systemctl restart usbmuxd', { timeout: 10_000, stdio: 'ignore' });
          await new Promise((r) => setTimeout(r, 4_000));
          execSync('sudo -n systemctl restart wda-relay.service', { timeout: 8_000, stdio: 'ignore' });
        } catch { /* best effort */ }
      }
      await new Promise((r) => setTimeout(r, 3_000));
      const s3 = await this.ensureRunning();
      if (s3.ready) {
        this.emit('log', 'info', `[Resurrection] ✅ Ступень 3 успешна: WDA ожил после сброса USB-стека.`);
        await this.unlockScreenDirect();
        this.consecutiveProbeFailures = 0;
        return true;
      }

      // --- STAGE 4: Device Reboot & Unlock (up to 75s, extreme recovery) ---
      this.emit('log', 'error', `[Resurrection] Ступень 4/4: Полный аппаратный ребут iPhone 7 Plus через USB...`);
      try {
        execSync(`${tideviceCmd} -u ${this.udid} reboot`, { timeout: 10_000, stdio: 'ignore' });
      } catch { /* best effort */ }

      this.emit('log', 'info', `[Resurrection] Ожидание загрузки iOS после ребута (до 60 секунд)...`);
      const bootDeadline = Date.now() + 60_000;
      let deviceReconnected = false;
      while (Date.now() < bootDeadline) {
        await new Promise((r) => setTimeout(r, 5_000));
        try {
          const listOut = execSync(`${tideviceCmd} list`, { timeout: 6_000, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'ignore'] });
          if (listOut.includes(this.udid)) {
            deviceReconnected = true;
            break;
          }
        } catch { /* still rebooting */ }
      }

      if (deviceReconnected) {
        this.emit('log', 'info', `[Resurrection] iPhone обнаружен по USB после ребута. Запуск WDA...`);
        if (!isWin) {
          try {
            execSync('sudo -n systemctl restart wda-relay.service', { timeout: 8_000, stdio: 'ignore' });
          } catch { /* best effort */ }
        }
        await new Promise((r) => setTimeout(r, 6_000));
        const s4 = await this.ensureRunning();
        if (s4.ready) {
          this.emit('log', 'info', `[Resurrection] ✅ Ступень 4 успешна: iPhone и WDA полностью восстановлены после ребута!`);
          await this.unlockScreenDirect();
          await this.goToHomeScreenDirect();
          this.consecutiveProbeFailures = 0;
          return true;
        }
      }

      this.emit('log', 'error', `[Resurrection] ❌ Все 4 ступени самовоскрешения исчерпаны без успеха.`);
      return false;
    } finally {
      this.isHealing = false;
    }
  }

  async unlockScreenDirect(): Promise<void> {
    try {
      await fetch(`http://${this.host}:${this.port}/wda/unlock`, {
        method: 'POST',
        signal: AbortSignal.timeout(3_000),
      });
    } catch { /* best effort */ }
  }

  async goToHomeScreenDirect(): Promise<void> {
    try {
      await fetch(`http://${this.host}:${this.port}/wda/homescreen`, {
        method: 'POST',
        signal: AbortSignal.timeout(3_000),
      });
    } catch { /* best effort */ }
  }

  stop(): void {
    this.stopAutoHealSentinel();
    this.stopProxy();

    if (this.process?.pid) {
      if (process.platform === 'win32') {
        try {
          execSync(`taskkill /F /T /PID ${this.process.pid}`, { windowsHide: true });
        } catch {
          this.process.kill();
        }
      } else {
        this.process.kill();
      }
    }
    this.process = null;
  }

  private emitLines(level: 'info' | 'error', text: string): void {
    for (const line of text.split(/\r?\n/u).map((value) => value.trim()).filter(Boolean)) {
      this.emit('log', level, line);
    }
  }
}

export async function resolveInstalledWdaBundleId(udid: string): Promise<string> {
  if (process.env.WDA_BUNDLE_ID) {
    return process.env.WDA_BUNDLE_ID;
  }
  const isWin = process.platform === 'win32';
  const tideviceCmd = isWin ? 'py -m tidevice' : 'tidevice';
  try {
    const output = execSync(`${tideviceCmd} -u ${udid} applist`, {
      timeout: 8_000,
      encoding: 'utf-8',
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const lines = output.split('\n');
    for (const line of lines) {
      if (line.includes('com.Antigravity.WebDriverAgentRunner.xctrunner')) {
        return 'com.Antigravity.WebDriverAgentRunner.xctrunner';
      }
      if (line.includes('com.himaksim.WebDriverAgentRunner.xctrunner')) {
        return 'com.himaksim.WebDriverAgentRunner.xctrunner';
      }
    }
    for (const line of lines) {
      const match = line.match(/([a-zA-Z0-9._-]+WebDriverAgentRunner[a-zA-Z0-9._-]*)/);
      if (match && match[1]) {
        return match[1];
      }
    }
  } catch {
    // fallback
  }
  return 'com.himaksim.WebDriverAgentRunner.xctrunner';
}
