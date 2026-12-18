import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ScreenInteractionResult, ScreenStreamStatus } from '../shared/types.js';

export interface ScreenStreamServiceOptions {
  port?: number;
  udid?: string;
  projectRoot: string;
  log?: (level: 'info' | 'warn' | 'error', message: string) => void;
}

export class ScreenStreamService {
  private readonly port: number;
  private udid: string;
  private readonly projectRoot: string;
  private readonly log: (level: 'info' | 'warn' | 'error', message: string) => void;

  private process: ChildProcess | null = null;
  private ownerToken: string | null = null;
  private verifiedOwner = false;
  private isStarting = false;
  private isEnabled = true;
  private lastStatus: ScreenStreamStatus | null = null;
  private wdaSessionId: string | null = null;
  private readonly wdaBaseUrl = 'http://127.0.0.1:8100';
  private consecutiveFailures = 0;
  private readonly maxConsecutiveFailures = 3;

  constructor(options: ScreenStreamServiceOptions) {
    this.port = options.port ?? 8199;
    this.udid = options.udid ?? '28524b0cfd99874281c1f9cc998870c9f4137c2c';
    this.projectRoot = options.projectRoot;
    this.log = options.log ?? ((level, msg) => console.log(`[ScreenStreamService] [${level}] ${msg}`));
  }

  public setUdid(udid: string): void {
    const trimmed = udid.trim();
    if (trimmed && this.udid !== trimmed) {
      this.udid = trimmed;
      if (this.process && !this.process.killed) {
        this.stop();
        void this.start();
      }
    }
  }

  public getStreamUrl(): string {
    return `http://127.0.0.1:${this.port}/stream.mjpeg`;
  }

  public getFrameUrl(): string {
    return `http://127.0.0.1:${this.port}/frame.jpg`;
  }

  public async start(): Promise<ScreenStreamStatus> {
    if (this.process && !this.process.killed) {
      return this.getStatus();
    }

    this.consecutiveFailures = 0;
    this.isStarting = true;
    this.isEnabled = true;
    const scriptPath = path.join(this.projectRoot, 'scripts', 'device_screen_streamer.py');

    // Find Python binary (prefer py -3 on Windows, python3 on Linux)
    const pythonExec = process.env.PYTHON_PATH || (process.platform === 'win32' ? 'py' : 'python3');
    const args = (pythonExec === 'py' && process.platform === 'win32')
      ? ['-3', scriptPath, '--port', String(this.port), '--udid', this.udid]
      : [scriptPath, '--port', String(this.port), '--udid', this.udid];

    this.log('info', `Запуск сервиса стриминга экрана iPhone на порту ${this.port}...`);

    try {
      const ownerToken = randomUUID();
      this.ownerToken = ownerToken;
      this.verifiedOwner = false;
      const child = spawn(pythonExec, args, {
        env: { ...process.env, LOCAL_STREAM_OWNER_TOKEN: ownerToken },
        cwd: this.projectRoot,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      this.process = child;

      child.on('error', (err) => {
        if (this.process !== child) return;
        this.log('warn', `Ошибка процесса стриминга экрана: ${err instanceof Error ? err.message : String(err)}`);
        this.process = null;
        this.consecutiveFailures++;
      });

      child.stdout?.on('data', (chunk: Buffer) => {
        const text = chunk.toString().trim();
        if (text) {
          this.log('info', `[Streamer] ${text}`);
        }
      });

      child.stderr?.on('data', (chunk: Buffer) => {
        const text = chunk.toString().trim();
        if (text) {
          this.log('warn', `[Streamer stderr] ${text}`);
        }
      });

      child.on('exit', (code, signal) => {
        if (this.process !== child) return;
        this.log('warn', `Процесс стриминга экрана завершился (code=${code}, signal=${signal})`);
        this.process = null;
        if (code !== 0 && code !== null) {
          this.consecutiveFailures++;
        }
        if (this.isEnabled && this.consecutiveFailures < this.maxConsecutiveFailures) {
          setTimeout(() => {
            if (this.isEnabled && !this.process && !this.isStarting) {
              void this.start();
            }
          }, 3000);
        } else if (this.consecutiveFailures >= this.maxConsecutiveFailures) {
          this.log('warn', `Авто-перезапуск стримера экрана приостановлен (${this.consecutiveFailures} сбоев подряд).`);
          setTimeout(() => {
            this.consecutiveFailures = 0;
          }, 30_000);
        }
      });

      // Poll until HTTP endpoint responds
      const deadline = Date.now() + 8_000;
      while (Date.now() < deadline) {
        try {
          const res = await fetch(`http://127.0.0.1:${this.port}/status`, {
            signal: AbortSignal.timeout(1_000),
          });
          if (res.ok) {
            const data = (await res.json()) as ScreenStreamStatus & { ownerToken?: string };
            if (data.ownerToken !== ownerToken || this.process !== child) throw new Error('Порт занят другим процессом');
            this.verifiedOwner = true;
            this.lastStatus = {
              ...data,
              running: true,
              streamUrl: this.getStreamUrl(),
              frameUrl: this.getFrameUrl(),
            };
            this.isStarting = false;
            this.consecutiveFailures = 0;
            this.log('info', `Стример экрана готов: ${this.getStreamUrl()} 📱🟢`);
            return this.lastStatus;
          }
        } catch {
          await new Promise(r => setTimeout(r, 400));
        }
      }
    } catch (err) {
      this.log('error', `Не удалось запустить процесс стриминга: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.isStarting = false;
    }

    return this.getStatus();
  }

  public stop(): void {
    this.isEnabled = false;
    this.verifiedOwner = false;
    this.ownerToken = null;
    this.consecutiveFailures = 0;
    if (this.process && !this.process.killed) {
      this.log('info', 'Остановка процесса стриминга экрана...');
      const child = this.process;
      this.process = null;
      try {
        if (process.platform === 'win32' && child.pid) {
          execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { timeout: 5000, windowsHide: true, stdio: 'ignore' });
        } else {
          child.kill('SIGTERM');
        }
      } catch {
        try {
          child.kill();
        } catch { /* ignore */ }
      }
    }
  }

  public async getStatus(): Promise<ScreenStreamStatus> {
    const isRunning = Boolean(this.process && !this.process.killed && this.verifiedOwner);
    if (!isRunning) {
      if (!this.process && this.isEnabled && !this.isStarting && this.consecutiveFailures < this.maxConsecutiveFailures) {
        void this.start();
      }
      return {
        running: false,
        connected: false,
        port: this.port,
        fps: 0,
        streamUrl: this.getStreamUrl(),
        frameUrl: this.getFrameUrl(),
        error: this.isEnabled ? 'Запуск стримера...' : 'Стриминг выключен',
      };
    }

    try {
      const res = await fetch(`http://127.0.0.1:${this.port}/status`, {
        signal: AbortSignal.timeout(1_500),
      });
      if (res.ok) {
        const data = (await res.json()) as ScreenStreamStatus & { ownerToken?: string };
        if (data.ownerToken !== this.ownerToken) { this.verifiedOwner = false; throw new Error('Порт занят другим процессом'); }
        this.lastStatus = {
          ...data,
          running: true,
          streamUrl: this.getStreamUrl(),
          frameUrl: this.getFrameUrl(),
        };
        return this.lastStatus;
      }
    } catch (err) {
      // transient timeout
    }

    return {
      running: isRunning,
      connected: this.lastStatus?.connected ?? false,
      port: this.port,
      fps: this.lastStatus?.fps ?? 0,
      streamUrl: this.getStreamUrl(),
      frameUrl: this.getFrameUrl(),
      deviceName: this.lastStatus?.deviceName,
      error: isRunning ? 'Подключение к потоку...' : 'Стример остановлен',
    };
  }

  public async getLatestFrameBase64(): Promise<string | null> {
    if (!this.verifiedOwner || !this.process || this.process.killed) return null;
    try {
      const res = await fetch(`http://127.0.0.1:${this.port}/frame.jpg?t=${Date.now()}`, {
        signal: AbortSignal.timeout(1_200),
      });
      if (res.ok) {
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length > 500) {
          return `data:image/jpeg;base64,${buf.toString('base64')}`;
        }
      }
    } catch {
      // transient timeout or offline
    }
    return null;
  }

  private async getWdaSession(): Promise<string | null> {
    try {
      // 1. Check if WDA already has an active session from Appium or previous run
      const statusRes = await fetch(`${this.wdaBaseUrl}/status`, { signal: AbortSignal.timeout(1_500) });
      if (statusRes.ok) {
        const statusData = (await statusRes.json()) as {
          sessionId?: string | null;
          value?: { ready?: boolean; sessionId?: string | null };
        };
        const existingSid = statusData.sessionId ?? statusData.value?.sessionId;
        if (existingSid) {
          this.wdaSessionId = existingSid;
          return this.wdaSessionId;
        }
      }

      // 2. If cached session exists, return it
      if (this.wdaSessionId) {
        return this.wdaSessionId;
      }

      // 3. Create a session on WDA
      const sessRes = await fetch(`${this.wdaBaseUrl}/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ capabilities: { alwaysMatch: {} } }),
        signal: AbortSignal.timeout(4_000),
      });
      if (sessRes.ok) {
        const sessData = (await sessRes.json()) as { sessionId?: string; value?: { sessionId?: string } };
        this.wdaSessionId = sessData.sessionId ?? sessData.value?.sessionId ?? null;
        return this.wdaSessionId;
      }
    } catch (err) {
      this.log('warn', `WDA session probe failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    return null;
  }

  public async tap(x: number, y: number): Promise<ScreenInteractionResult> {
    const sessionId = await this.getWdaSession();
    if (sessionId) {
      try {
        const res = await fetch(`${this.wdaBaseUrl}/session/${sessionId}/actions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            actions: [{
              type: 'pointer',
              id: 'ui_tap',
              parameters: { pointerType: 'touch' },
              actions: [
                { type: 'pointerMove', duration: 0, x, y },
                { type: 'pointerDown', button: 0 },
                { type: 'pause', duration: 80 },
                { type: 'pointerUp', button: 0 },
              ],
            }],
          }),
          signal: AbortSignal.timeout(4_000),
        });

        if (res.ok) {
          // Release actions
          void fetch(`${this.wdaBaseUrl}/session/${sessionId}/actions`, { method: 'DELETE' }).catch(() => {});
          return { success: true, message: `Тап (${x}, ${y})` };
        }

        if (res.status === 404) {
          this.wdaSessionId = null;
        }
      } catch (err) {
        this.log('warn', `WDA direct tap failed: ${err instanceof Error ? err.message : String(err)}`);
        this.wdaSessionId = null;
      }
    }

    // Fallback: try python streamer's /tap endpoint
    try {
      const res = await fetch(`http://127.0.0.1:${this.port}/tap`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ x, y }),
        signal: AbortSignal.timeout(3_000),
      });
      if (res.ok) {
        const body = (await res.json()) as { success?: boolean; message?: string };
        if (body.success) {
          return { success: true, message: `Тап (${x}, ${y})` };
        }
      }
    } catch { /* ignore */ }

    return { success: false, message: 'WDA не отвечает. Нажмите «Проверить связь»' };
  }

  public async swipe(fromX: number, fromY: number, toX: number, toY: number, durationMs = 250): Promise<ScreenInteractionResult> {
    const sessionId = await this.getWdaSession();
    if (!sessionId) {
      return { success: false, message: 'WDA не запущен' };
    }

    try {
      const res = await fetch(`${this.wdaBaseUrl}/session/${sessionId}/actions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          actions: [{
            type: 'pointer',
            id: 'ui_swipe',
            parameters: { pointerType: 'touch' },
            actions: [
              { type: 'pointerMove', duration: 0, x: fromX, y: fromY },
              { type: 'pointerDown', button: 0 },
              { type: 'pause', duration: 40 },
              { type: 'pointerMove', duration: Math.max(100, Math.min(800, durationMs)), x: toX, y: toY },
              { type: 'pointerUp', button: 0 },
            ],
          }],
        }),
        signal: AbortSignal.timeout(5_000),
      });

      if (res.ok) {
        void fetch(`${this.wdaBaseUrl}/session/${sessionId}/actions`, { method: 'DELETE' }).catch(() => {});
        return { success: true, message: `Свайп (${fromX},${fromY}) → (${toX},${toY})` };
      }
      if (res.status === 404) {
        this.wdaSessionId = null;
      }
    } catch (err) {
      this.log('warn', `WDA swipe failed: ${err instanceof Error ? err.message : String(err)}`);
      this.wdaSessionId = null;
    }

    return { success: false, message: 'Ошибка выполнения свайпа' };
  }

  public async pressHome(): Promise<ScreenInteractionResult> {
    try {
      const res = await fetch(`${this.wdaBaseUrl}/wda/homescreen`, {
        method: 'POST',
        signal: AbortSignal.timeout(3_000),
      });
      if (res.ok) {
        return { success: true, message: 'Кнопка Домой' };
      }
    } catch (err) {
      this.log('warn', `WDA homescreen failed: ${err instanceof Error ? err.message : String(err)}`);
    }

    // Fallback: try streamer /home endpoint
    try {
      const res = await fetch(`http://127.0.0.1:${this.port}/home`, {
        method: 'POST',
        signal: AbortSignal.timeout(3_000),
      });
      if (res.ok) {
        return { success: true, message: 'Кнопка Домой' };
      }
    } catch { /* ignore */ }

    return { success: false, message: 'Не удалось свернуть на экран «Домой»' };
  }
}
