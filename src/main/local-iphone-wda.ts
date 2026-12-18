import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import { promisify } from 'node:util';
import type { DeviceStatus } from '../shared/types.js';
import { WdaRelayService } from './wda-relay-service.js';

const execFileAsync = promisify(execFile);
const DEFAULT_PRODUCT_TYPE = 'iPhone12,5';
const DEFAULT_DEVICE_LABEL = 'iPhone 11 Pro Max';

export function summarizeWdaRunnerError(stderr: string): string | null {
  const matches = [...stderr.replace(/\x1b\[[0-9;]*m/gu, '').matchAll(/(?:ConnectionError|TimeoutError|InvalidServiceError|LaunchError):\s*([^\r\n]+)/gu)];
  return matches.at(-1)?.[1]?.trim().slice(0, 240) || null;
}

/** Passive status checks during a run must not restart an in-use relay. */
export function readLocalWdaForStatus(
  relay: Pick<WdaRelayService, 'checkStatus' | 'ensureRunning'>,
  runActive: boolean,
): Promise<DeviceStatus> {
  return runActive ? relay.checkStatus() : relay.ensureRunning();
}

export interface LocalIphoneWdaOptions {
  pythonPath: string;
  udid: string;
  runnerBundleId: string;
  port?: number;
  productType?: string;
  deviceLabel?: string;
  iosVersion?: string;
}

/** USB-only WDA lifecycle for the laptop edition. It owns only its own processes. */
export class LocalIphoneWda extends WdaRelayService {
  private readonly options: Required<LocalIphoneWdaOptions>;
  private runner: ChildProcess | null = null;
  private forwarder: ChildProcess | null = null;
  private starting: Promise<DeviceStatus> | null = null;
  private recovering: Promise<DeviceStatus> | null = null;
  private generation = 0;
  private runnerStderr = '';

  constructor(options: LocalIphoneWdaOptions) {
    const port = options.port ?? 8100;
    super('127.0.0.1', port, options.udid);
    this.options = {
      pythonPath: options.pythonPath,
      udid: options.udid,
      runnerBundleId: options.runnerBundleId,
      port,
      productType: options.productType ?? DEFAULT_PRODUCT_TYPE,
      deviceLabel: options.deviceLabel ?? DEFAULT_DEVICE_LABEL,
      iosVersion: options.iosVersion ?? '',
    };
  }

  getTarget(): Readonly<Required<LocalIphoneWdaOptions>> {
    return this.options;
  }

  setTarget(target: {
    udid: string;
    runnerBundleId: string;
    productType?: string;
    deviceLabel?: string;
    iosVersion?: string;
  }): boolean {
    const nextProductType = target.productType ?? DEFAULT_PRODUCT_TYPE;
    const nextLabel = target.deviceLabel ?? DEFAULT_DEVICE_LABEL;
    const nextIos = target.iosVersion ?? '';
    const changed = this.options.udid !== target.udid
      || this.options.runnerBundleId !== target.runnerBundleId
      || this.options.productType !== nextProductType
      || this.options.deviceLabel !== nextLabel
      || this.options.iosVersion !== nextIos;
    if (!changed) return false;
    this.generation++;
    this.stopOwnedProcesses();
    this.options.udid = target.udid;
    this.options.runnerBundleId = target.runnerBundleId;
    this.options.productType = nextProductType;
    this.options.deviceLabel = nextLabel;
    this.options.iosVersion = nextIos;
    this.emit('log', 'info', `[WDA USB] Целевое устройство переключено на ${nextLabel} (${target.udid}).`);
    return true;
  }

  override async checkStatus(): Promise<DeviceStatus> {
    const endpointUrl = `http://127.0.0.1:${this.options.port}`;
    // Only require our UDID-bound USB forwarder to be alive — on iOS 17+/18+/27 (iPhone 11 Pro Max),
    // WDA frequently keeps running on-device after `pymobiledevice3 developer dvt xcuitest` detaches
    // or when WDA was already started on the phone.
    if (!this.forwarder) {
      return { reachable: false, ready: false, connectionType: 'usb', endpointUrl, message: 'WDA не запущен.' };
    }
    const forwarder = this.forwarder;
    try {
      if (!(await this.ownsListener())) throw new Error('WDA forwarder is not listening');
      const response = await fetch(`${endpointUrl}/status`, { signal: AbortSignal.timeout(2500) });
      const body = await response.json() as { value?: { ready?: boolean; message?: string; os?: { version?: string }; device?: string } };
      if (this.forwarder !== forwarder) {
        throw new Error('WDA forwarder process changed');
      }
      return {
        reachable: response.ok,
        ready: response.ok && body.value?.ready === true,
        connectionType: 'usb',
        endpointUrl,
        message: body.value?.message ?? 'WDA ответил.',
        iosVersion: body.value?.os?.version,
        deviceName: body.value?.device,
      };
    } catch {
      return { reachable: false, ready: false, connectionType: 'usb', endpointUrl, message: 'WDA не отвечает.' };
    }
  }

  override async ensureRunning(): Promise<DeviceStatus> {
    if (this.recovering) return this.recovering;
    if (!this.starting) {
      this.starting = this.startOwnedProcesses().finally(() => { this.starting = null; });
    }
    return this.starting;
  }

  private async startOwnedProcesses(force = false): Promise<DeviceStatus> {
    const generation = this.generation;
    if (!force) {
      const current = await this.checkStatus();
      if (current.ready) return current;
    }
    if (generation !== this.generation) throw new Error('Запуск WDA остановлен.');
    if (generation === this.generation) this.stopOwnedProcesses();
    if (await this.isPortOccupied()) {
      await new Promise(resolve => setTimeout(resolve, 350));
      if (await this.isPortOccupied()) {
        throw new Error(`Порт ${this.options.port} уже занят. Освободите его и повторите подключение.`);
      }
    }

    let stdout: string;
    try {
      ({ stdout } = await execFileAsync(this.options.pythonPath, ['-m', 'pymobiledevice3', 'usbmux', 'list', '--usb'], {
        timeout: 15_000, windowsHide: true, maxBuffer: 1024 * 1024,
      }));
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      const stderr = (err as { stderr?: unknown })?.stderr ? String((err as { stderr?: unknown }).stderr) : '';
      if (/usbmuxd/iu.test(msg) || /usbmuxd/iu.test(stderr)) {
        throw new Error('Служба Apple USB (usbmuxd / iTunes) не запущена. Откройте iTunes на ПК и переподключите кабель iPhone.');
      }
      throw err;
    }
    const devices = JSON.parse(stdout) as Array<{ UniqueDeviceID?: string; Identifier?: string; ProductType?: string }>;
    const target = devices.filter(device => (device.UniqueDeviceID ?? device.Identifier) === this.options.udid);
    if (target.length !== 1 || target[0]?.ProductType !== this.options.productType) {
      throw new Error(`Подключите настроенный ${this.options.deviceLabel} по USB и разрешите доступ компьютеру.`);
    }
    if (generation !== this.generation) throw new Error('Запуск WDA остановлен.');

    const majorIos = Number(this.options.iosVersion.split('.')[0]);
    if (Number.isFinite(majorIos) && majorIos > 0 && majorIos < 17) {
      await this.ensureDeveloperDiskMounted();
    }
    if (generation !== this.generation) throw new Error('Запуск WDA остановлен.');

    this.runnerStderr = '';
    // Start the UDID-bound USB port forwarder first: if WDA is already running on the iPhone
    // (common on iPhone 11 Pro Max / iOS 17+), /status becomes ready immediately without spawning xcuitest.
    this.forwarder = this.launch(['usbmux', 'forward', String(this.options.port), '8100', '--udid', this.options.udid, '--host', '127.0.0.1']);
    const quickProbeDeadline = Date.now() + 2_200;
    while (Date.now() < quickProbeDeadline && this.forwarder && generation === this.generation) {
      const quickStatus = await this.checkStatus();
      if (quickStatus.ready) return quickStatus;
      await new Promise(resolve => setTimeout(resolve, 400));
    }
    if (generation !== this.generation) throw new Error('Запуск WDA остановлен.');

    // WDA wasn't already listening on-device -> spawn xcuitest runner and wait for /status ready
    this.runner = this.launch(['developer', 'dvt', 'xcuitest', this.options.runnerBundleId, '--udid', this.options.udid]);
    const deadline = Date.now() + 40_000;
    while (Date.now() < deadline && this.forwarder && generation === this.generation) {
      const status = await this.checkStatus();
      if (status.ready) return status;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    if (generation === this.generation) this.stopOwnedProcesses();
    const reason = summarizeWdaRunnerError(this.runnerStderr);
    throw new Error(reason
      ? `Не удалось запустить WDA: ${reason}`
      : 'Не удалось запустить WDA. Проверьте подпись приложения и режим разработчика на iPhone.');
  }

  private async ensureDeveloperDiskMounted(): Promise<void> {
    try {
      const { stdout } = await execFileAsync(
        this.options.pythonPath,
        ['-m', 'pymobiledevice3', 'mounter', 'list', '--udid', this.options.udid],
        { timeout: 15_000, windowsHide: true, maxBuffer: 1024 * 1024 },
      );
      const mounted = JSON.parse(stdout) as Array<{ IsMounted?: boolean }>;
      if (Array.isArray(mounted) && mounted.some(item => item?.IsMounted !== false)) return;
    } catch {
      // Fall through to auto-mount if list fails or returns unmounted.
    }
    this.emit('log', 'info', `[WDA USB] Монтирование DeveloperDiskImage для ${this.options.deviceLabel} (iOS ${this.options.iosVersion})...`);
    await execFileAsync(
      this.options.pythonPath,
      ['-m', 'pymobiledevice3', 'mounter', 'auto-mount', '--udid', this.options.udid],
      { timeout: 45_000, windowsHide: true, maxBuffer: 1024 * 1024 },
    );
  }

  private launch(args: string[]): ChildProcess {
    const child = spawn(this.options.pythonPath, ['-m', 'pymobiledevice3', ...args], {
      windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    });
    if (args.includes('xcuitest')) {
      child.stderr?.on('data', (chunk: Buffer) => {
        this.runnerStderr = (this.runnerStderr + chunk.toString('utf8')).slice(-8_192);
      });
    } else {
      child.stderr?.resume();
    }
    child.on('error', () => this.forget(child));
    child.on('exit', () => this.forget(child));
    return child;
  }

  private forget(child: ChildProcess): void {
    if (this.runner === child) this.runner = null;
    if (this.forwarder === child) this.forwarder = null;
  }

  private isPortOccupied(): Promise<boolean> {
    return new Promise(resolve => {
      const socket = net.connect({ host: '127.0.0.1', port: this.options.port });
      socket.setTimeout(1000);
      socket.once('connect', () => { socket.destroy(); resolve(true); });
      socket.once('error', (error: NodeJS.ErrnoException) => resolve(error.code !== 'ECONNREFUSED'));
      socket.once('timeout', () => { socket.destroy(); resolve(true); });
    });
  }

  private async ownsListener(): Promise<boolean> {
    if (process.platform !== 'win32' || !this.forwarder?.pid) return false;
    try {
      const pid = this.forwarder.pid;
      const { stdout } = await execFileAsync('netstat.exe', ['-ano', '-p', 'tcp'], { timeout: 3000, windowsHide: true });
      const listener = stdout.split(/\r?\n/u).find(line => {
        const columns = line.trim().split(/\s+/u);
        return columns[0]?.toUpperCase() === 'TCP'
          && columns[1] === `127.0.0.1:${this.options.port}`
          && columns[3]?.toUpperCase() === 'LISTENING';
      });
      const listenerPid = Number(listener?.trim().split(/\s+/u)[4]);
      if (!listenerPid || this.forwarder?.pid !== pid) return false;
      if (listenerPid === pid) return true;
      const descendants = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        `(Get-CimInstance Win32_Process -Filter 'ParentProcessId=${pid}').ProcessId`],
      { timeout: 5000, windowsHide: true });
      return this.forwarder?.pid === pid && descendants.stdout.split(/\s+/u).some(value => Number(value) === listenerPid);
    } catch {
      return false;
    }
  }

  private stopOwnedProcesses(): void {
    const processes = [this.forwarder, this.runner];
    this.forwarder = null;
    this.runner = null;
    for (const child of processes) {
      if (!child || child.exitCode !== null) continue;
      if (process.platform === 'win32' && child.pid) {
        try {
          execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { timeout: 5000, windowsHide: true, stdio: 'ignore' });
          continue;
        } catch { /* The process may have already exited. */ }
      }
      child.kill();
    }
  }

  override freePort(): void { /* Never terminate an unrelated process. */ }
  override stopProxy(): void { /* No network proxy is used by this edition. */ }
  override setRunActive(_active: boolean): void { /* Recovery is requested explicitly. */ }
  override startAutoHealSentinel(_intervalMs = 10_000): void { /* No background device actions. */ }
  override stopAutoHealSentinel(): void { /* No sentinel is started. */ }
  override async autoHeal(): Promise<boolean> { return (await this.ensureRunning()).ready; }
  override async resurrectDeviceAndWda(reason: string): Promise<boolean> {
    if (!this.recovering) {
      const generation = this.generation;
      this.recovering = (async () => {
        await this.starting?.catch(() => {});
        if (generation !== this.generation) throw new Error('Восстановление WDA остановлено.');
        this.emit('log', 'warn', `[WDA USB] Перезапуск агента и USB-туннеля: ${reason}`);
        return this.startOwnedProcesses(true);
      })().finally(() => { this.recovering = null; });
    }
    return (await this.recovering).ready;
  }
  override stop(): void { this.generation++; this.stopOwnedProcesses(); }
}
