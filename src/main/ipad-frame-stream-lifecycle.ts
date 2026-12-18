import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

/** Owns only the Python process it starts. It never adopts or terminates an
 * unrelated listener, including the existing phone preview on port 8199. */
export interface IpadFrameStreamOptions {
  projectRoot: string;
  udid: string;
  port?: number;
  pythonPath?: string;
  platform?: string;
  fetchImpl?: typeof fetch;
  spawnProcess?: (command: string, args: string[], options: SpawnOptions) => ChildProcess;
  mjpeg?: { url: string; wdaStatusUrl: string; landscape: boolean };
}

export interface StartedIpadFrameStream {
  baseUrl: string;
  udid: string;
  pid: number;
}

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export class IpadFrameStreamLifecycle {
  private readonly options: IpadFrameStreamOptions;
  private readonly baseUrl: string;
  private child: ChildProcess | null = null;
  private starting: Promise<StartedIpadFrameStream> | null = null;

  constructor(options: IpadFrameStreamOptions) {
    const port = options.port ?? 14819;
    if ((options.platform ?? process.platform) !== 'linux') throw new Error('The native iPad frame streamer requires the Ubuntu project host.');
    if (!/^[a-f0-9]{40}$/iu.test(options.udid)) throw new Error('The native iPad frame streamer requires one exact UDID.');
    if (!Number.isSafeInteger(port) || port < 1024 || port > 65535 || port === 8199) {
      throw new Error('The native iPad frame streamer requires an isolated local port.');
    }
    if (!path.isAbsolute(options.projectRoot)) throw new Error('The project root must be absolute.');
    if (options.mjpeg) {
      const mjpeg = new URL(options.mjpeg.url);
      const status = new URL(options.mjpeg.wdaStatusUrl);
      if (mjpeg.protocol !== 'http:' || status.protocol !== 'http:' || mjpeg.hostname !== status.hostname
          || !status.pathname.endsWith('/status')) {
        throw new Error('The iPad MJPEG stream must use the same WDA device as its status endpoint.');
      }
    }
    this.options = { ...options, port };
    this.baseUrl = `http://127.0.0.1:${port}`;
  }

  async start(signal: AbortSignal): Promise<StartedIpadFrameStream> {
    if (this.starting) return this.starting;
    this.starting = this.startOwned(signal);
    try { return await this.starting; } finally { this.starting = null; }
  }

  private async startOwned(signal: AbortSignal): Promise<StartedIpadFrameStream> {
    signal.throwIfAborted();
    if (this.child && this.child.exitCode === null && this.child.signalCode === null && !this.child.killed) {
      const status = await this.readStatus(signal);
      if (!status) throw new Error('The owned iPad frame streamer stopped responding.');
      return { baseUrl: this.baseUrl, udid: this.options.udid, pid: this.child.pid! };
    }
    const scriptPath = path.join(this.options.projectRoot, 'scripts',
      this.options.mjpeg ? 'wda_mjpeg_frame_streamer.py' : 'device_screen_streamer.py');
    if (!existsSync(scriptPath)) throw new Error('The project iPad frame streamer script is missing.');
    const fetchImpl = this.options.fetchImpl ?? fetch;
    try {
      const occupied = await fetchImpl(`${this.baseUrl}/status`, { signal: AbortSignal.any([signal, AbortSignal.timeout(800)]) });
      await occupied.body?.cancel();
      throw new Error('The iPad frame streamer port is already in use by another process.');
    } catch (error) {
      if (signal.aborted) signal.throwIfAborted();
      if (error instanceof Error && error.message.includes('already in use')) throw error;
    }
    const spawnProcess = this.options.spawnProcess ?? spawn;
    const args = [scriptPath, '--port', String(this.options.port), '--udid', this.options.udid];
    if (this.options.mjpeg) {
      args.push('--mjpeg-url', this.options.mjpeg.url, '--wda-status-url', this.options.mjpeg.wdaStatusUrl);
      if (this.options.mjpeg.landscape) args.push('--landscape');
    }
    const child = spawnProcess(this.options.pythonPath ?? 'python3', args,
      { cwd: this.options.projectRoot, stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true });
    this.child = child;
    let spawnError: Error | null = null;
    child.once('error', error => { spawnError = error; });
    const deadline = Date.now() + 10_000;
    try {
      while (Date.now() < deadline) {
        signal.throwIfAborted();
        if (spawnError) throw spawnError;
        if (child.exitCode !== null || child.signalCode !== null) throw new Error('The iPad frame streamer exited before readiness.');
        if (await this.readStatus(signal)) {
          if (!child.pid) throw new Error('The iPad frame streamer has no owned process ID.');
          return { baseUrl: this.baseUrl, udid: this.options.udid, pid: child.pid };
        }
        await wait(200);
      }
      throw new Error('The iPad frame streamer did not confirm exact device readiness.');
    } catch (error) {
      await this.stop();
      throw error;
    }
  }

  private async readStatus(signal: AbortSignal): Promise<boolean> {
    try {
      const fetchImpl = this.options.fetchImpl ?? fetch;
      const response = await fetchImpl(`${this.baseUrl}/status`, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(800)]),
      });
      if (!response.ok) return false;
      const status = await response.json() as Record<string, unknown>;
      const frameTime = Number(status.lastFrameTime) * 1000;
      return status.running === true && status.connected === true && status.udid === this.options.udid
        && Number.isFinite(frameTime) && Math.abs(Date.now() - frameTime) <= 5_000;
    } catch {
      if (signal.aborted) signal.throwIfAborted();
      return false;
    }
  }

  async stop(): Promise<void> {
    const child = this.child;
    this.child = null;
    if (!child || child.exitCode !== null || child.signalCode !== null || child.killed) return;
    const exited = new Promise<void>(resolve => child.once('exit', () => resolve()));
    child.kill('SIGTERM');
    await Promise.race([exited, wait(2_000)]);
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await Promise.race([exited, wait(1_000)]);
    }
  }
}
