import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { configDefaults, defineConfig } from 'vitest/config';

const tempDirectory = realpathSync(tmpdir());
const runtimeDirectory = mkdtempSync(path.join(tempDirectory, 'instagram-flow-vitest-'));
process.once('exit', () => {
  try {
    const resolved = realpathSync(runtimeDirectory);
    if (path.dirname(resolved) === tempDirectory && resolved === runtimeDirectory) {
      rmSync(resolved, { recursive: true, force: true });
    }
  } catch { /* The OS can clean up temp files still held open by a worker. */ }
});

export default defineConfig({
  test: {
    env: {
      TRAFFIC_AUTOMATION_DATA_DIRECTORY: path.join(runtimeDirectory, 'data'),
      TRAFFIC_AUTOMATION_LOGS_DIRECTORY: path.join(runtimeDirectory, 'logs'),
    },
    testTimeout: 60000,
    hookTimeout: 60000,
    // Keep SFTP comparison snapshots and other scratch work out of Vitest's
    // default glob. These directories are temporary copies, not test suites.
    include: ['src/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    exclude: [...configDefaults.exclude, '**/.tmp/**'],
  },
});
