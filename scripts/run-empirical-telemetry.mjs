import { mkdir, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';

const workspaceRoot = process.cwd();
const remoteDebugPort = process.env.UI_E2E_REMOTE_DEBUGGING_PORT ?? '9223';
const targetPackageId = process.env.GENERIC_TARGET_PACKAGE_ID?.trim() || 'com.generic.test.app';

const devEnv = {
  ...process.env,
  UI_E2E_REMOTE_DEBUGGING: '1',
  UI_E2E_REMOTE_DEBUGGING_PORT: remoteDebugPort,
  UI_GENERIC_EVENT_TEST: '1',
  GENERIC_TARGET_PACKAGE_ID: targetPackageId,
};

const devProcess = spawn('npm.cmd', ['run', 'dev'], {
  cwd: workspaceRoot,
  env: devEnv,
  windowsHide: true,
  // Windows cannot directly spawn a .cmd shim reliably with shell disabled.
  // Keep Unix execution direct while delegating npm.cmd resolution to cmd.exe.
  shell: process.platform === 'win32',
  stdio: ['ignore', 'pipe', 'pipe'],
});

let devOutput = '';
const collect = chunk => { devOutput += String(chunk); };
devProcess.stdout?.on('data', collect);
devProcess.stderr?.on('data', collect);

try {
  await waitForDevtools(remoteDebugPort, 60_000);
  const report = await runNodeScript('scripts/e2e-generic-event.mjs', devEnv);
  const parsed = JSON.parse(report);
  const totalActions = Array.isArray(parsed.actions) ? parsed.actions.length : 0;
  const verifiedActions = Array.isArray(parsed.actions)
    ? parsed.actions.filter(action => action.verified === true).length
    : 0;
  const successRate = totalActions === 0 ? 0 : Number((verifiedActions / totalActions).toFixed(4));
  const summary = {
    timestamp: new Date().toISOString(),
    targetPackageId,
    totalActions,
    verifiedActions,
    successRate,
    artifactsDirectory: parsed.artifactsDirectory,
    dashboardPath: parsed.dashboardPath,
  };
  await mkdir(parsed.artifactsDirectory, { recursive: true });
  await writeFile(
    path.join(parsed.artifactsDirectory, 'empirical-telemetry-summary.json'),
    `${JSON.stringify(summary, null, 2)}\n`,
    'utf8',
  );
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
} finally {
  devProcess.kill();
}

async function waitForDevtools(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const targets = await fetch(`http://127.0.0.1:${port}/json`).then(response => response.json());
      if (Array.isArray(targets) && targets.length > 0) return;
    } catch {
      /* Electron app is still starting. */
    }
    await sleep(500);
  }
  throw new Error(`Electron DevTools target did not appear on port ${port}.\n${devOutput}`);
}

async function runNodeScript(scriptPath, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(workspaceRoot, scriptPath)], {
      cwd: workspaceRoot,
      env,
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', chunk => { stdout += String(chunk); });
    child.stderr?.on('data', chunk => { stderr += String(chunk); });
    child.once('exit', code => {
      if (code === 0) resolve(stdout);
      else reject(new Error(stderr || stdout || `Child process exited with code ${String(code)}`));
    });
    child.once('error', reject);
  });
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}
