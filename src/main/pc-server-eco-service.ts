import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import fs from 'node:fs/promises';
import os from 'node:os';

const execAsync = promisify(exec);

export interface EcoStatus {
  isEcoActive: boolean;
  monitorsOff: boolean;
  activePowerScheme: string | null;
  originalPowerScheme: string | null;
  cpuModel: string;
  cpuCores: number;
  freeMemMb: number;
  totalMemMb: number;
  usedMemPercent: number;
  uptimeHours: number;
}

export const DEFAULT_RESOURCE_HOGS = [
  'discord.exe',
  'steam.exe',
  'spotify.exe',
  'chrome.exe',
  'msedge.exe',
  'epicgameslauncher.exe',
  'telegram.exe',
  'torrent.exe',
  'qbittorrent.exe',
  'yandex.exe',
  'opera.exe',
];

// Well-known Windows power scheme GUIDs
const POWER_SAVER_GUID = 'a1841308-3541-4fab-bc81-f71556f20b4a';
const BALANCED_GUID = '381b4222-f694-41f0-9685-ff5bb260df2e';

export class PcServerEcoService {
  private isEcoActive = false;
  private monitorsOff = false;
  private originalPowerScheme: string | null = null;
  private readonly scriptPath: string;

  constructor(appPath?: string) {
    const basePath = appPath ?? process.cwd();
    this.scriptPath = path.join(basePath, 'scripts', 'pc-eco-helper.ps1');
  }

  async getActivePowerScheme(): Promise<string | null> {
    if (process.platform !== 'win32') return null;
    try {
      const { stdout } = await execAsync('powercfg /getactivescheme');
      const match = /GUID:\s*([a-f0-9\-]+)/i.exec(stdout);
      return match?.[1] ? match[1].toLowerCase() : null;
    } catch {
      return null;
    }
  }

  async enableEcoMode(options?: {
    turnOffMonitors?: boolean;
    throttleCpu?: boolean;
    killHogs?: boolean;
  }): Promise<{ success: boolean; killed: string[]; message: string }> {
    if (process.platform !== 'win32') {
      this.isEcoActive = true;
      return { success: true, killed: [], message: 'Eco-mode enabled (non-Windows simulation)' };
    }

    const turnOffMonitors = options?.turnOffMonitors ?? true;
    const throttleCpu = options?.throttleCpu ?? true;
    const killHogs = options?.killHogs ?? false;

    // 1. Save original power plan
    if (!this.originalPowerScheme) {
      this.originalPowerScheme = await this.getActivePowerScheme();
    }

    // 2. Switch to Power Saver scheme
    try {
      await execAsync(`powercfg /setactive ${POWER_SAVER_GUID}`);
      if (throttleCpu) {
        // Limit max CPU performance state to 60% on AC to drastically reduce heat and fan noise
        await execAsync('powercfg /setacvalueindex SCHEME_CURRENT SUB_PROCESSOR PROCTHROTTLEMAX 60');
        await execAsync('powercfg /setactive SCHEME_CURRENT');
      }
    } catch (err) {
      console.warn('[pc-server-eco] Failed to set power saver scheme:', err);
    }

    // 3. Kill resource hogs if requested
    let killed: string[] = [];
    if (killHogs) {
      killed = await this.killResourceHogs();
    }

    // 4. Turn off monitors & prevent system sleep
    if (turnOffMonitors) {
      try {
        await execAsync(`powershell -NoProfile -ExecutionPolicy Bypass -File "${this.scriptPath}" -Action off`);
        this.monitorsOff = true;
      } catch (err) {
        console.warn('[pc-server-eco] Failed to turn off monitors via script:', err);
      }
    } else {
      // Just keep PC alive
      try {
        await execAsync(`powershell -NoProfile -ExecutionPolicy Bypass -File "${this.scriptPath}" -Action keepalive`);
      } catch {}
    }

    this.isEcoActive = true;
    return {
      success: true,
      killed,
      message: 'Режим «Эко-Сервер» успешно включен: монитор погашен, процессор ограничен 60%, сон заблокирован.',
    };
  }

  async disableEcoMode(): Promise<{ success: boolean; message: string }> {
    if (process.platform !== 'win32') {
      this.isEcoActive = false;
      this.monitorsOff = false;
      return { success: true, message: 'Eco-mode disabled' };
    }

    // 1. Restore original or balanced power plan
    const restoreScheme = this.originalPowerScheme || BALANCED_GUID;
    try {
      await execAsync(`powercfg /setactive ${restoreScheme}`);
      // Restore CPU max state
      await execAsync('powercfg /setacvalueindex SCHEME_CURRENT SUB_PROCESSOR PROCTHROTTLEMAX 100');
      await execAsync('powercfg /setactive SCHEME_CURRENT');
    } catch (err) {
      console.warn('[pc-server-eco] Failed to restore power scheme:', err);
    }

    // 2. Wake monitors and restore execution state
    try {
      await execAsync(`powershell -NoProfile -ExecutionPolicy Bypass -File "${this.scriptPath}" -Action wake`);
      this.monitorsOff = false;
    } catch (err) {
      console.warn('[pc-server-eco] Failed to wake monitors:', err);
    }

    this.isEcoActive = false;
    return {
      success: true,
      message: 'Режим «Эко-Сервер» отключен: мониторы включены, план питания восстановлен.',
    };
  }

  async killResourceHogs(customList?: string[]): Promise<string[]> {
    if (process.platform !== 'win32') return [];
    const targets = customList && customList.length > 0 ? customList : DEFAULT_RESOURCE_HOGS;
    const killed: string[] = [];

    for (const app of targets) {
      try {
        const { stdout } = await execAsync(`taskkill /IM ${app} /F 2>nul || ver >nul`);
        if (stdout && stdout.toLowerCase().includes('успешно') || stdout.toLowerCase().includes('success')) {
          killed.push(app);
        }
      } catch {
        // Process wasn't running, ignore
      }
    }

    return killed;
  }

  async getEcoStatus(): Promise<EcoStatus> {
    const cpus = os.cpus();
    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const usedPercent = Math.round(((totalMem - freeMem) / totalMem) * 100);
    const activeScheme = await this.getActivePowerScheme();

    return {
      isEcoActive: this.isEcoActive,
      monitorsOff: this.monitorsOff,
      activePowerScheme: activeScheme,
      originalPowerScheme: this.originalPowerScheme,
      cpuModel: cpus[0]?.model ?? 'Unknown CPU',
      cpuCores: cpus.length,
      freeMemMb: Math.round(freeMem / (1024 * 1024)),
      totalMemMb: Math.round(totalMem / (1024 * 1024)),
      usedMemPercent: usedPercent,
      uptimeHours: Math.round((os.uptime() / 3600) * 10) / 10,
    };
  }
}
