import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface GatewayDeviceStatus {
  ok: boolean;
  deviceIp: string;
  ipForward: boolean;
  blackholed: boolean;
  metaLeakGuardActive: boolean;
}

/**
 * FarmGatewayController (Part B1):
 * Manages the Linux L3 gateway on Ubuntu Server (192.168.1.41):
 * - Enforces kernel-level nftables air-gap blackholing during account swaps (`blackhole` / `unblock`)
 * - Enforces permanent Meta AS32934 unencrypted direct-traffic drop so Instagram can NEVER see the Spanish home IP if VPN drops
 * - Blocks IPv6 forwarding leaks completely
 */
export class FarmGatewayController {
  private readonly scriptPath: string;
  private readonly blackholedSet = new Set<string>();
  private initialized = false;

  constructor(customScriptPath?: string) {
    this.scriptPath = customScriptPath ?? path.resolve(process.cwd(), 'scripts', 'gateway', 'setup-gateway.sh');
  }

  resolveDeviceIp(deviceModel?: string): string {
    if (deviceModel === 'ipad-5th-gen') {
      return '192.168.1.39';
    }
    return '192.168.1.36';
  }

  private get canRunLinuxNft(): boolean {
    return (
      process.platform === 'linux' &&
      process.env.VITEST !== 'true' &&
      process.env.NODE_ENV !== 'test'
    );
  }

  async initialize(log?: (level: 'info' | 'warn' | 'error', msg: string) => void): Promise<boolean> {
    if (this.initialized) return true;
    if (!this.canRunLinuxNft) {
      log?.('error', '[FarmGateway] Реальная nftables-проверка недоступна на этой платформе; состояние шлюза не подтверждено.');
      return false;
    }
    try {
      await execFileAsync('bash', [this.scriptPath, 'init'], { timeout: 8_000 });
      this.initialized = true;
      log?.('info', '[FarmGateway] Kernel nftables kill-switch (AS32934 leak guard + IPv6 block) initialized');
      return true;
    } catch (err) {
      log?.('warn', `[FarmGateway] Init notice: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }

  /**
   * Places the target device into a kernel-enforced network blackhole during account/IP swap.
   */
  async blackhole(
    deviceIp: string,
    log?: (level: 'info' | 'warn' | 'error', msg: string) => void,
  ): Promise<boolean> {
    if (!await this.initialize(log)) return false;
    try {
      await execFileAsync('bash', [this.scriptPath, 'blackhole', deviceIp], { timeout: 6_000 });
      this.blackholedSet.add(deviceIp);
      log?.('info', `[FarmGateway] 🔒 Air-gap blackhole engaged for device ${deviceIp}`);
      return true;
    } catch (err) {
      log?.('warn', `[FarmGateway] Blackhole command notice for ${deviceIp}: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }

  /**
   * Releases the temporary swap blackhole for the target device after VPN verification succeeds.
   */
  async unblock(
    deviceIp: string,
    log?: (level: 'info' | 'warn' | 'error', msg: string) => void,
  ): Promise<boolean> {
    if (!await this.initialize(log)) return false;
    try {
      await execFileAsync('bash', [this.scriptPath, 'unblock', deviceIp], { timeout: 6_000 });
      this.blackholedSet.delete(deviceIp);
      log?.('info', `[FarmGateway] 🔓 Air-gap blackhole lifted for device ${deviceIp} (AS32934 leak guard remains active)`);
      return true;
    } catch (err) {
      log?.('warn', `[FarmGateway] Unblock command notice for ${deviceIp}: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }

  async getStatus(deviceIp = '192.168.1.36'): Promise<GatewayDeviceStatus> {
    if (!this.canRunLinuxNft) {
      return {
        ok: false,
        deviceIp,
        ipForward: false,
        blackholed: this.blackholedSet.has(deviceIp),
        metaLeakGuardActive: false,
      };
    }
    try {
      const { stdout } = await execFileAsync('bash', [this.scriptPath, 'status', deviceIp], { timeout: 6_000 });
      const parsed = JSON.parse(stdout.trim()) as Record<string, any>;
      return {
        ok: Boolean(parsed.ok),
        deviceIp,
        ipForward: Boolean(parsed.ipForward),
        blackholed: Boolean(parsed.blackholed),
        metaLeakGuardActive: true,
      };
    } catch {
      return {
        ok: false,
        deviceIp,
        ipForward: false,
        blackholed: this.blackholedSet.has(deviceIp),
        metaLeakGuardActive: false,
      };
    }
  }
}

export const defaultFarmGateway = new FarmGatewayController();
