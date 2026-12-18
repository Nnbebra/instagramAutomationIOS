import { mkdir, writeFile, copyFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';

const remoteDebugPort = '9223';
const outputDirectory = path.resolve('test-results', 'verification-screenshots');
const artifactDirectory = 'C:\\Users\\hi Maxim\\.gemini\\antigravity-ide\\brain\\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18';

await mkdir(outputDirectory, { recursive: true });
await mkdir(artifactDirectory, { recursive: true });

function log(msg) {
  console.log(`[UI Smoke] ${new Date().toLocaleTimeString()} - ${msg}`);
}

async function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function waitForDevtools(port, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const targets = await fetch(`http://127.0.0.1:${port}/json`).then(r => r.json());
      const target = targets.find(item => item.type === 'page' && item.url.includes('localhost'))
        ?? targets.find(item => item.type === 'page');
      if (target?.webSocketDebuggerUrl) return target;
    } catch { /* waiting */ }
    await sleep(500);
  }
  throw new Error(`Electron DevTools target did not appear on port ${port}`);
}

async function captureIphoneScreenshot(targetPath) {
  try {
    const res = await fetch('http://127.0.0.1:8100/screenshot');
    const json = await res.json();
    if (json.value) {
      const buffer = Buffer.from(json.value, 'base64');
      await writeFile(targetPath, buffer);
      return true;
    }
  } catch (err) {
    console.error('iPhone WDA capture error:', err.message);
  }
  return false;
}

async function main() {
  log('Starting smoke test...');
  const devEnv = {
    ...process.env,
    UI_E2E_REMOTE_DEBUGGING: '1',
    UI_E2E_REMOTE_DEBUGGING_PORT: remoteDebugPort,
  };

  const electronProcess = spawn('npm.cmd', ['run', 'dev'], {
    cwd: process.cwd(),
    env: devEnv,
    windowsHide: true,
    shell: process.platform === 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  electronProcess.stdout?.on('data', chunk => {
    const str = String(chunk);
    if (str.includes('[desktop]') || str.includes('engine') || str.includes('Niche') || str.includes('Reels')) {
      process.stdout.write(`[Electron Core] ${str}`);
    }
  });

  let socket = null;
  let nextId = 0;
  const pending = new Map();

  try {
    const target = await waitForDevtools(remoteDebugPort);
    log(`Connected to Electron UI at ${target.url}`);

    socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });

    socket.addEventListener('message', event => {
      const payload = JSON.parse(event.data);
      if (!payload.id) return;
      const resolver = pending.get(payload.id);
      if (!resolver) return;
      pending.delete(payload.id);
      payload.error ? resolver.reject(new Error(payload.error.message)) : resolver.resolve(payload.result);
    });

    function command(method, params = {}) {
      const id = ++nextId;
      socket.send(JSON.stringify({ id, method, params }));
      return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
    }

    async function evaluate(expression) {
      const result = await command('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
      return result.result?.value;
    }

    await Promise.all([command('Page.enable'), command('Runtime.enable')]);
    log('Resetting QA run...');
    await evaluate(`(() => {
      const btn = document.querySelector('[data-testid="reset-qa-run"]');
      if (btn) btn.click();
    })()`);
    await sleep(1500);

    log('Selecting pure-warmup mode...');
    await evaluate(`(() => {
      const select = document.querySelector('[data-testid="operation-mode"]');
      if (select) {
        select.value = 'pure-warmup';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
    })()`);
    await sleep(1000);

    log('Clicking Start in UI...');
    await evaluate(`document.querySelector('[data-testid="start-pause"]').click()`);
    await sleep(2000);

    for (let i = 1; i <= 2; i++) {
      await sleep(15_000);
      const action = await evaluate(`document.querySelector('[data-testid="current-action"] strong')?.textContent || 'N/A'`);
      const timer = await evaluate(`[...document.querySelectorAll('.metric-grid > div')].find(n => n.textContent.includes('Таймер сессии'))?.querySelector('strong')?.textContent || 'N/A'`);
      log(`Step ${i} Action: ${action} | Timer: ${timer}`);

      const uiCapture = await command('Page.captureScreenshot', { format: 'png' });
      await writeFile(path.join(outputDirectory, `smoke_ui_${i}.png`), Buffer.from(uiCapture.data, 'base64'));
      await captureIphoneScreenshot(path.join(outputDirectory, `smoke_iphone_${i}.png`));
    }

    log('Clicking Stop in UI...');
    await evaluate(`document.querySelector('[data-testid="start-pause"]').click()`);
    await sleep(2000);
    log('Smoke test passed successfully!');
  } finally {
    if (socket) socket.close();
    electronProcess.kill();
  }
}

main().catch(err => {
  console.error('[UI Smoke] Error:', err);
  process.exit(1);
});
