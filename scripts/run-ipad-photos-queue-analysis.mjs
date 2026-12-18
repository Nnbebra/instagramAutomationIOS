import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { build } from 'esbuild';

const root = process.cwd();
const tempDirectory = path.resolve(root, '.tmp');
const bundlePath = path.join(tempDirectory, `analyze-ipad-photos-queue-${process.pid}.mjs`);
await mkdir(tempDirectory, { recursive: true });

try {
  await build({
    entryPoints: [path.resolve(root, 'scripts/analyze-ipad-photos-queue.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    outfile: bundlePath,
  });
  const run = spawnSync(process.execPath, [bundlePath, ...process.argv.slice(2)], { cwd: root, stdio: 'inherit' });
  if (run.error) throw run.error;
  process.exitCode = run.status ?? 1;
} finally {
  await rm(bundlePath, { force: true });
}
