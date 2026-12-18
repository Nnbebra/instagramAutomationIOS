import { appendFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';

export interface SwapLedgerEntry {
  timestamp: string;
  dateKey: string;
  fromProfileId: string | null;
  toProfileId: string;
  visitIndex: number;
  plannedVisitMin: number;
  vpnBackend: 'cyberghost-ui' | 'gateway';
  assignedServer: string;
  exitId: string;
  exitIp: string | null;
  homeIp: string | null;
  countryCode: string | null;
  city: string | null;
  asn: string | null;
  org: string | null;
  isHostingOrVpn: boolean | null;
  verified: boolean;
  airGapped: boolean;
  offlineSwitchUsed: boolean;
  swapDurationMs: number;
  failureReasons?: string[];
}

export class SwapLedger {
  private readonly filePath: string;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(customPath?: string) {
    this.filePath = customPath ?? path.resolve(process.cwd(), 'data', 'swap-ledger.jsonl');
  }

  async record(entry: SwapLedgerEntry): Promise<void> {
    if (process.env.VITEST === 'true' && !this.filePath.includes('tmp')) {
      return;
    }
    const line = JSON.stringify(entry) + '\n';
    this.writeQueue = this.writeQueue.then(async () => {
      try {
        await mkdir(path.dirname(this.filePath), { recursive: true });
        await appendFile(this.filePath, line, 'utf8');
      } catch {
        // best-effort ledger write
      }
    });
    return this.writeQueue;
  }

  async readEntriesForDate(dateKey: string): Promise<SwapLedgerEntry[]> {
    try {
      const content = await readFile(this.filePath, 'utf8');
      return content
        .split('\n')
        .filter(Boolean)
        .map(line => {
          try {
            return JSON.parse(line) as SwapLedgerEntry;
          } catch {
            return null;
          }
        })
        .filter((e): e is SwapLedgerEntry => Boolean(e && e.dateKey === dateKey));
    } catch {
      return [];
    }
  }
}

export const defaultSwapLedger = new SwapLedger();
