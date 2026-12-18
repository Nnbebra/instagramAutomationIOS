import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { RunConfig, RunRecord } from '../shared/types.js';

interface StoreData {
  runs: RunRecord[];
  settings: RunConfig | null;
}

export class RunStore {
  private readonly filePath: string;
  private readonly legacyFilePath: string;
  private readonly temporaryPath: string;
  private data: StoreData = { runs: [], settings: null };
  private flushQueue: Promise<void> = Promise.resolve();

  constructor(private readonly directory: string) {
    this.filePath = path.join(directory, 'app-config.json');
    this.legacyFilePath = path.join(directory, 'stand-data.json');
    this.temporaryPath = path.join(directory, 'app-config.tmp.json');
  }

  async initialize(): Promise<void> {
    await mkdir(this.directory, { recursive: true });

    try {
      let raw: string;
      try {
        raw = await readFile(this.filePath, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        raw = await readFile(this.legacyFilePath, 'utf8');
      }
      const data = JSON.parse(raw) as Partial<StoreData>;
      this.data = {
        runs: Array.isArray(data.runs) ? data.runs : [],
        settings: data.settings ?? null,
      };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') throw error;
    }
  }

  getSettings(): RunConfig | null {
    return this.data.settings ? structuredClone(this.data.settings) : null;
  }

  async saveSettings(settings: RunConfig): Promise<void> {
    this.data.settings = structuredClone(settings);
    await this.flush();
  }

  async addRun(run: RunRecord): Promise<void> {
    this.data.runs.unshift(structuredClone(run));
    this.data.runs = this.data.runs.slice(0, 500);
    await this.flush();
  }

  recentRuns(limit = 20): RunRecord[] {
    return structuredClone(this.data.runs.slice(0, limit));
  }

  stats(): { total: number; passed: number; failed: number; stopped: number } {
    return this.data.runs.reduce(
      (stats, run) => {
        stats.total += 1;
        stats[run.status] += 1;
        return stats;
      },
      { total: 0, passed: 0, failed: 0, stopped: 0 },
    );
  }

  private async flush(): Promise<void> {
    const contents = JSON.stringify(this.data, null, 2);
    this.flushQueue = this.flushQueue.then(async () => {
      await writeFile(this.temporaryPath, contents, 'utf8');
      await rename(this.temporaryPath, this.filePath);
    });
    await this.flushQueue;
  }
}
