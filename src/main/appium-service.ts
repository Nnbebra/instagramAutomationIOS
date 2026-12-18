import { execSync, spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync, writeFileSync, rmSync, cpSync } from 'node:fs';
import path from 'node:path';
import type { ServiceStatus } from '../shared/types.js';
import { safeFreePort } from './port-guard.js';

export class AppiumService extends EventEmitter {
  private process: ChildProcess | null = null;

  constructor(
    private readonly appRoot: string,
    private readonly host = '127.0.0.1',
    private readonly port = 4723,
  ) {
    super();
  }

  private ensureNodeEngineCompat(): void {
    try {
      const appiumPkg = path.join(this.appRoot, 'node_modules', 'appium', 'package.json');
      if (existsSync(appiumPkg)) {
        const pkg = JSON.parse(readFileSync(appiumPkg, 'utf8'));
        if (pkg.engines?.node && pkg.engines.node !== '>=20.0.0') {
          pkg.engines.node = '>=20.0.0';
          writeFileSync(appiumPkg, JSON.stringify(pkg, null, 2), 'utf8');
          this.emit('log', 'info', '[Appium] Self-healed Appium node engine version constraint to >=20.0.0');
        }
      }
    } catch {
      // Best effort
    }
  }

  private ensureSupportCjsCompat(): void {
    try {
      const problematicDirs = [
        path.join(this.appRoot, 'node_modules', '@appium', 'support', 'node_modules', 'uuid'),
        path.join(this.appRoot, 'node_modules', '@appium', 'support', 'node_modules', 'plist'),
        path.join(this.appRoot, 'node_modules', '@appium', 'support', 'node_modules', 'archiver'),
        path.join(this.appRoot, 'node_modules', 'appium-xcuitest-driver', 'node_modules', 'uuid'),
        path.join(this.appRoot, 'node_modules', 'appium-xcuitest-driver', 'node_modules', 'plist'),
        path.join(this.appRoot, 'node_modules', 'appium-xcuitest-driver', 'node_modules', 'archiver'),
      ];
      for (const p of problematicDirs) {
        if (existsSync(p)) {
          rmSync(p, { recursive: true, force: true });
          this.emit('log', 'info', `[Appium] Removed nested ESM override directory: ${p}`);
        }
      }
      // Ensure env-paths CJS shim if ESM version is present
      const envPathsPkg = path.join(this.appRoot, 'node_modules', 'appium-xcuitest-driver', 'node_modules', 'env-paths', 'package.json');
      if (existsSync(envPathsPkg)) {
        const pkg = JSON.parse(readFileSync(envPathsPkg, 'utf8'));
        if (pkg.type === 'module') {
          const cjsSource = path.join(this.appRoot, 'node_modules', 'app-builder-lib', 'node_modules', 'env-paths');
          if (existsSync(cjsSource)) {
            cpSync(cjsSource, path.dirname(envPathsPkg), { recursive: true, force: true });
            this.emit('log', 'info', '[Appium] Self-healed env-paths to CJS 2.2.1');
          }
        }
      }
    } catch {
      // Best effort
    }
  }

  private ensureDriverManifest(): void {
    try {
      const manifestPath = path.join(
        this.appRoot,
        'node_modules',
        '.cache',
        'appium',
        'extensions.yaml',
      );
      if (existsSync(manifestPath)) {
        const content = readFileSync(manifestPath, 'utf8');
        const xcuitestDir = path.join(this.appRoot, 'node_modules', 'appium-xcuitest-driver');
        const installBlockMatch = content.match(/^([ \t]*installPath:)[ \t]*([^\r\n]*(?:\r?\n[ \t]+[^\r\n:]+)*)/m);
        if (installBlockMatch && installBlockMatch[2]) {
          const currentPath = installBlockMatch[2]
            .replace(/\r?\n[ \t]+/g, ' ')
            .trim()
            .replace(/^['"]|['"]$/g, '');
          if (!existsSync(currentPath) && existsSync(xcuitestDir)) {
            const updated = content.replace(
              /^([ \t]*installPath:)[ \t]*[^\r\n]*(?:\r?\n[ \t]+[^\r\n:]+)*/gm,
              `$1 '${xcuitestDir.replace(/'/g, "''")}'`,
            );
            writeFileSync(manifestPath, updated, 'utf8');
            this.emit('log', 'info', `[Appium] Self-healed xcuitest driver installPath: ${xcuitestDir}`);
          }
        }
      }
    } catch (err) {
      this.emit('log', 'warn', `[Appium] Driver manifest check error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private ensurePLimitCompat(): void {
    try {
      const pLimitDir = path.join(this.appRoot, 'node_modules', 'p-limit');
      const cjsPath = path.join(pLimitDir, 'index.cjs');
      if (existsSync(pLimitDir) && !existsSync(cjsPath)) {
        const cjsCode = `'use strict';
function pLimit(concurrency) {
  if (typeof concurrency === 'object' && concurrency !== null) {
    concurrency = concurrency.concurrency;
  }
  if (!((Number.isInteger(concurrency) || concurrency === Infinity) && concurrency > 0)) {
    throw new TypeError('Expected concurrency to be a number from 1 and up');
  }
  const queue = [];
  let activeCount = 0;
  const next = () => {
    activeCount--;
    if (queue.length > 0) {
      const item = queue.shift();
      item();
    }
  };
  const run = async (fn, resolve, reject, args) => {
    activeCount++;
    try {
      const result = await fn(...args);
      resolve(result);
    } catch (err) {
      reject(err);
    } finally {
      next();
    }
  };
  const generator = (fn, ...args) =>
    new Promise((resolve, reject) => {
      const task = () => run(fn, resolve, reject, args);
      if (activeCount < concurrency) {
        task();
      } else {
        queue.push(task);
      }
    });
  Object.defineProperties(generator, {
    activeCount: { get: () => activeCount },
    pendingCount: { get: () => queue.length },
    clearQueue: { value: () => { queue.length = 0; } },
  });
  return generator;
}
function limitFunction(fn, options) {
  const concurrency = typeof options === 'number' ? options : options?.concurrency ?? 1;
  const limit = pLimit(concurrency);
  return (...args) => limit(() => fn(...args));
}
pLimit.default = pLimit;
pLimit.pLimit = pLimit;
pLimit.limitFunction = limitFunction;
module.exports = pLimit;
`;
        writeFileSync(cjsPath, cjsCode, 'utf8');
        const pkgPath = path.join(pLimitDir, 'package.json');
        if (existsSync(pkgPath)) {
          const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
          pkg.main = './index.cjs';
          pkg.exports = {
            import: './index.js',
            require: './index.cjs',
            default: './index.js',
          };
          writeFileSync(pkgPath, JSON.stringify(pkg, null, 2), 'utf8');
        }
      }
    } catch {
      // Best effort
    }
  }

  async status(): Promise<ServiceStatus> {
    try {
      const response = await fetch(`http://${this.host}:${this.port}/status`, {
        signal: AbortSignal.timeout(2_500),
      });
      const body = (await response.json()) as {
        value?: { ready?: boolean; message?: string; build?: { version?: string } };
      };

      return {
        reachable: response.ok,
        ready: response.ok && body.value?.ready !== false,
        message: body.value?.message ?? (response.ok ? 'Appium is ready' : 'Appium error'),
        version: body.value?.build?.version,
      };
    } catch {
      return {
        reachable: false,
        ready: false,
        message: 'Appium недоступен на 127.0.0.1:4723.',
      };
    }
  }

  private freePort(): void {
    safeFreePort(this.port);
  }

  async restart(): Promise<void> {
    this.stop();
    this.freePort();
    await new Promise(resolve => setTimeout(resolve, 1_000));
    await this.ensureRunning();
  }

  async ensureRunning(): Promise<void> {
    if ((await this.status()).ready) return;
    this.ensureNodeEngineCompat();
    this.ensureSupportCjsCompat();
    this.ensureDriverManifest();
    this.ensurePLimitCompat();
    this.stop();
    this.freePort();

    const appiumEntry = path.join(
      this.appRoot,
      'node_modules',
      'appium',
      'index.js',
    );

    const child = spawn(
      process.execPath,
      [appiumEntry, '--address', this.host, '--port', String(this.port), '--base-path', '/'],
      {
        cwd: this.appRoot,
        windowsHide: true,
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: '1',
        },
      },
    );

    this.process = child;
    child.on('error', err => {
      this.emit('log', 'warn', `Appium spawn error: ${err instanceof Error ? err.message : String(err)}`);
      this.process = null;
    });
    child.stdout?.on('data', chunk => this.emitLines('info', String(chunk)));
    child.stderr?.on('data', chunk => this.emitLines('error', String(chunk)));
    child.once('exit', code => {
      this.emit('log', 'warn', `Appium process exited with code ${String(code)}`);
      this.process = null;
    });

    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline) {
      if ((await this.status()).ready) return;
      await new Promise(resolve => setTimeout(resolve, 500));
    }

    this.stop();
    throw new Error('Appium did not become ready within 25 seconds');
  }

  stop(): void {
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
    for (let line of text.split(/\r?\n/u).map(value => value.trim()).filter(Boolean)) {
      // Strip ANSI escape codes
      line = line.replace(/\u001B\[[0-9;]*[a-zA-Z]/gu, '').trim();
      if (!line) continue;
      // Filter out internal Appium status polling logs
      const isNoise = line.includes('GET /status')
        || line.includes('getStatus()')
        || line.includes('Responding to client with driver.getStatus()')
        || line.includes('Calling AppiumDriver.getStatus()');
      if (isNoise) continue;
      this.emit('log', level, line);
    }
  }
}
