import { mkdir, writeFile, copyFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';

const remoteDebugPort = '9223';
const outputDirectory = path.resolve('test-results', 'verification-screenshots');
const artifactDirectory = 'C:\\Users\\hi Maxim\\.gemini\\antigravity-ide\\brain\\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18';

await mkdir(outputDirectory, { recursive: true });
await mkdir(artifactDirectory, { recursive: true });

function log(msg) {
  console.log(`[5-MIN UI E2E] ${new Date().toLocaleTimeString()} - ${msg}`);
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
  log('Launching Electron UI with DevTools debugging port...');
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
    if (str.includes('[desktop]') || str.includes('engine')) {
      process.stdout.write(`[Electron] ${str}`);
    }
  });

  let socket = null;
  let nextId = 0;
  const pending = new Map();

  try {
    const target = await waitForDevtools(remoteDebugPort);
    log(`Connected to Electron UI Renderer at ${target.url}`);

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

    async function waitFor(expression, timeoutMs, label) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (await evaluate(expression)) return;
        await sleep(1000);
      }
      throw new Error(`Timed out waiting for ${label}`);
    }

    await Promise.all([command('Page.enable'), command('Runtime.enable')]);
    await waitFor(`Boolean(document.querySelector('[data-testid="start-pause"]'))`, 30_000, 'React Start Button');
    log('React UI Dashboard Loaded.');

    // Click "Новый QA-прогон" to ensure 0-second clean start
    await evaluate(`(() => {
      const btn = document.querySelector('[data-testid="reset-qa-run"]');
      if (btn) btn.click();
    })()`);
    await sleep(1500);

    // Select "pure-warmup" (Глухой прогрев)
    await evaluate(`(() => {
      const select = document.querySelector('[data-testid="operation-mode"]');
      if (select) {
        select.value = 'pure-warmup';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
    })()`);
    await sleep(1000);

    // Click the React "Старт" Button!
    log('Clicking the React "Старт" Button directly in UI...');
    await evaluate(`document.querySelector('[data-testid="start-pause"]').click()`);
    await waitFor(`Boolean(document.querySelector('.live-chip.on'))`, 45_000, 'LIVE State');
    log('UI entered active LIVE state!');

    // 5-Minute Minute-by-Minute Capture Loop
    const totalMinutes = 5;
    for (let min = 1; min <= totalMinutes; min += 1) {
      log(`Observing minute ${min}/${totalMinutes} (waiting 60 seconds)...`);
      await sleep(60_000);

      // Read live telemetry from React DOM
      const domTelemetry = await evaluate(`(() => {
        const action = document.querySelector('[data-testid="current-action"] strong')?.textContent || 'N/A';
        const timer = [...document.querySelectorAll('.metric-grid > div')].find(n => n.textContent.includes('Таймер сессии'))?.querySelector('strong')?.textContent || 'N/A';
        const remaining = [...document.querySelectorAll('.metric-grid > div')].find(n => n.textContent.includes('Осталось прогрева'))?.querySelector('strong')?.textContent || 'N/A';
        const likeCounter = [...document.querySelectorAll('.metric-grid > div')].find(n => n.textContent.includes('Лайки'))?.querySelector('strong')?.textContent || '0';
        const repostCounter = [...document.querySelectorAll('.metric-grid > div')].find(n => n.textContent.includes('Репосты'))?.querySelector('strong')?.textContent || '0';
        const commentCounter = [...document.querySelectorAll('.metric-grid > div')].find(n => n.textContent.includes('Комментарии'))?.querySelector('strong')?.textContent || '0';
        const searchCounter = [...document.querySelectorAll('.metric-grid > div')].find(n => n.textContent.includes('Поиск / Ниша'))?.querySelector('strong')?.textContent || '0';
        const logs = [...document.querySelectorAll('.log-list > div span')].map(n => n.textContent).slice(-5);
        return { action, timer, remaining, likeCounter, repostCounter, commentCounter, searchCounter, logs };
      })()`);

      log(`[Minute ${min} Telemetry] Action: "${domTelemetry.action}", Timer: ${domTelemetry.timer}, Remaining: ${domTelemetry.remaining}`);
      log(`[Minute ${min} Counters] Likes: ${domTelemetry.likeCounter}, Reposts: ${domTelemetry.repostCounter}, Comments: ${domTelemetry.commentCounter}, Search: ${domTelemetry.searchCounter}`);

      // Capture Electron UI screenshot via CDP
      const uiScreenshot = await command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      const uiPath = path.join(outputDirectory, `proof_5min_ui_min${min}.png`);
      await writeFile(uiPath, Buffer.from(uiScreenshot.data, 'base64'));
      await copyFile(uiPath, path.join(artifactDirectory, `proof_5min_ui_min${min}.png`));

      // Capture Physical iPhone screen via WDA
      const iphonePath = path.join(outputDirectory, `proof_5min_iphone_min${min}.png`);
      await captureIphoneScreenshot(iphonePath);
      await copyFile(iphonePath, path.join(artifactDirectory, `proof_5min_iphone_min${min}.png`));

      log(`Minute ${min} captures saved successfully (UI & iPhone).`);
    }

    // Stop execution at Minute 5 via React "Пауза/Стоп" button
    log('Minute 5 reached. Clicking UI Stop/Pause button...');
    await evaluate(`document.querySelector('[data-testid="start-pause"]').click()`);
    await sleep(3000);
    log('5-Minute UI Test Completed Successfully!');

  } finally {
    if (socket) socket.close();
    electronProcess.kill();
  }
}

main().catch(err => {
  console.error('[5-MIN UI E2E] Error:', err);
  process.exit(1);
});
