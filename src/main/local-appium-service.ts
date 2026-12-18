import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { AppiumService } from './appium-service.js';

const execFileAsync = promisify(execFile);
/** Runs only the Appium process started by this laptop edition. */
export class LocalAppiumService extends AppiumService {
  private child: ChildProcess | null = null;
  private starting: Promise<void> | null = null;
  private generation = 0;

  constructor(
    private readonly projectRoot: string,
    private readonly nodePath: string,
    private readonly appiumHome: string,
    private readonly localPort = 4723,
  ) {
    super(projectRoot, '127.0.0.1', localPort);
  }

  override async ensureRunning(): Promise<void> {
    if (!this.starting) this.starting = this.startOwnedProcess().finally(() => { this.starting = null; });
    return this.starting;
  }

  private async startOwnedProcess(): Promise<void> {
    const generation = this.generation;
    if (this.child && await this.ownsListener() && (await this.status()).ready) return;
    this.stop();
    const launchGeneration = this.generation;
    if (generation !== launchGeneration - 1) throw new Error('Запуск Appium остановлен.');
    if (await this.portOccupied()) throw new Error(`Порт Appium ${this.localPort} уже занят.`);
    if (launchGeneration !== this.generation) throw new Error('Запуск Appium остановлен.');

    const child = spawn(this.nodePath, [path.join(this.projectRoot, 'node_modules', 'appium', 'index.js'),
      '--address', '127.0.0.1', '--port', String(this.localPort), '--base-path', '/'], {
      cwd: this.projectRoot,
      windowsHide: true,
      stdio: 'ignore',
      env: { ...process.env, APPIUM_HOME: this.appiumHome, PATH: `${path.dirname(this.nodePath)}${path.delimiter}${process.env.PATH ?? ''}` },
    });
    this.child = child;
    child.on('error', () => { if (this.child === child) this.child = null; });
    child.on('exit', () => { if (this.child === child) this.child = null; });

    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline && this.child === child) {
      if (await this.ownsListener() && (await this.status()).ready && await this.ownsListener()) return;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    this.stop();
    throw new Error('Не удалось запустить локальный Appium.');
  }

  private async ownsListener(): Promise<boolean> {
    const pid = this.child?.pid;
    if (process.platform !== 'win32' || !pid) return false;
    try {
      const { stdout } = await execFileAsync('netstat.exe', ['-ano', '-p', 'tcp'], { timeout: 3000, windowsHide: true });
      return stdout.split(/\r?\n/u).some(line => {
        const columns = line.trim().split(/\s+/u);
        return columns[0]?.toUpperCase() === 'TCP' && columns[1] === `127.0.0.1:${this.localPort}`
          && columns[3]?.toUpperCase() === 'LISTENING' && Number(columns[4]) === pid && this.child?.pid === pid;
      });
    } catch { return false; }
  }

  private portOccupied(): Promise<boolean> {
    return new Promise(resolve => {
      const socket = net.connect({ host: '127.0.0.1', port: this.localPort });
      socket.setTimeout(1000);
      socket.once('connect', () => { socket.destroy(); resolve(true); });
      socket.once('error', (error: NodeJS.ErrnoException) => resolve(error.code !== 'ECONNREFUSED'));
      socket.once('timeout', () => { socket.destroy(); resolve(true); });
    });
  }

  override async restart(): Promise<void> {
    this.stop();
    if (this.starting) await this.starting.catch(() => {});
    await this.ensureRunning();
  }

  override stop(): void {
    this.generation++;
    const child = this.child;
    this.child = null;
    if (!child || child.exitCode !== null) return;
    if (process.platform === 'win32' && child.pid) {
      try {
        execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { timeout: 5000, windowsHide: true, stdio: 'ignore' });
        return;
      } catch { /* The process may have exited already. */ }
    }
    child.kill();
  }
}
