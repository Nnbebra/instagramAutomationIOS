import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { build } from 'esbuild';

const root = process.cwd();
const resultDirectory = path.resolve(root, 'test-results');
const bundlePath = path.join(resultDirectory, `.live-ipad-profile-inventory-${process.pid}.mjs`);
await mkdir(resultDirectory, { recursive: true });

try {
  await build({
    entryPoints: [path.resolve(root, 'scripts/live-ipad-profile-inventory.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    outfile: bundlePath,
  });
  const run = spawnSync(process.execPath, [bundlePath], {
    cwd: root,
    stdio: 'inherit',
    env: process.env,
    timeout: Number(process.env.IPAD_PROFILE_PROCESS_TIMEOUT_MS ?? 20 * 60_000 + 15_000),
    killSignal: 'SIGTERM',
  });
  if (run.error?.code === 'ETIMEDOUT') {
    console.error('Instagram profile inventory process exceeded its configured wall-clock budget.');
    process.exitCode = 124;
  } else if (run.error) {
    throw run.error;
  }
  else process.exitCode = run.status ?? 1;
} finally {
  await rm(bundlePath, { force: true });
}
