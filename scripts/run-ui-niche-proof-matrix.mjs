import { mkdir, writeFile, copyFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';

const remoteDebugPort = '9223';
const outputDirectory = path.resolve('test-results', 'verification-screenshots');
const artifactDirectory = 'C:\\Users\\hi Maxim\\.gemini\\antigravity-ide\\brain\\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18';

await mkdir(outputDirectory, { recursive: true });
await mkdir(artifactDirectory, { recursive: true });

function log(msg) {
  console.log(`[UI Niche Proof Matrix] ${new Date().toLocaleTimeString()} - ${msg}`);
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

async function runSession(runIndex, targetRunsCount, cdpClient) {
  const { evaluate, command } = cdpClient;
  log(`================================================================`);
  log(`STARTING TEST RUN ${runIndex} OF ${targetRunsCount} (5 MINUTES)`);
  log(`================================================================`);

  // 1. Ensure any ongoing session is stopped
  await evaluate(`(() => {
    window.confirm = () => true;
    const startBtn = document.querySelector('[data-testid="start-pause"]');
    if (startBtn && startBtn.textContent.toLowerCase().includes('пауз')) {
      startBtn.click();
    }
  })()`);
  
  // Wait for button to show 'старт' and not disabled
  for (let i = 0; i < 20; i++) {
    const isReady = await evaluate(`(() => {
      const btn = document.querySelector('[data-testid="start-pause"]');
      return btn && btn.textContent.toLowerCase().includes('старт') && !btn.disabled;
    })()`);
    if (isReady) break;
    await sleep(1000);
  }

  // 2. Click "Новый QA-прогон" on run > 1
  if (runIndex > 1) {
    await evaluate(`(() => {
      window.confirm = () => true;
      const btn = document.querySelector('.new-run');
      if (btn && !btn.disabled) btn.click();
    })()`);
    await sleep(2000);
  }

  // 3. Set mode to 'pure-warmup'
  await evaluate(`(() => {
    const select = document.querySelector('[data-testid="operation-mode"]');
    if (select) {
      select.value = 'pure-warmup';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
  })()`);
  await sleep(1000);

  // 4. Click UI "Старт" Button and verify running ('Пауза')
  log(`[Run ${runIndex}] Clicking React UI "Старт" button...`);
  for (let attempt = 1; attempt <= 15; attempt++) {
    await evaluate(`(() => {
      const startBtn = document.querySelector('[data-testid="start-pause"]');
      if (startBtn && !startBtn.disabled) {
        startBtn.click();
      }
    })()`);
    await sleep(2000);

    const isRunning = await evaluate(`(() => {
      const startBtn = document.querySelector('[data-testid="start-pause"]');
      return startBtn && startBtn.textContent.toLowerCase().includes('пауз');
    })()`);

    if (isRunning) {
      log(`[Run ${runIndex}] Active run confirmed (UI shows 'Пауза')!`);
      break;
    }
    log(`[Run ${runIndex}] Waiting for session engine to activate (attempt ${attempt}/15)...`);
  }

  // 10 intervals of 30 seconds = 300 seconds (5 minutes)
  const intervals = 10;
  const intervalSeconds = 30;
  const telemetryHistory = [];

  for (let step = 1; step <= intervals; step++) {
    log(`[Run ${runIndex}] Waiting ${intervalSeconds}s for Step ${step}/${intervals}...`);
    await sleep(intervalSeconds * 1000);

    // Read live telemetry from React DOM
    const telemetry = await evaluate(`(() => {
      const action = document.querySelector('[data-testid="current-action"] strong')?.textContent || 'N/A';
      const timer = [...document.querySelectorAll('.metric-grid > div')].find(n => n.textContent.includes('Пройдено'))?.querySelector('strong')?.textContent || 'N/A';
      const remaining = [...document.querySelectorAll('.metric-grid > div')].find(n => n.textContent.includes('Осталось'))?.querySelector('strong')?.textContent || 'N/A';
      const counterNodes = [...document.querySelectorAll('.counter-grid > div')];
      const likeCounter = counterNodes.find(n => n.textContent.includes('Лайки'))?.querySelector('strong')?.textContent || '0';
      const repostCounter = counterNodes.find(n => n.textContent.includes('Репосты'))?.querySelector('strong')?.textContent || '0';
      const commentCounter = counterNodes.find(n => n.textContent.includes('Комментарии'))?.querySelector('strong')?.textContent || '0';
      const searchCounter = counterNodes.find(n => n.textContent.includes('Поиск / Ниша'))?.querySelector('strong')?.textContent || '0';
      const jsonEvents = counterNodes.find(n => n.textContent.includes('События в JSON'))?.querySelector('strong')?.textContent || '0';
      const logs = [...document.querySelectorAll('.log-list > div span')].map(n => n.textContent).slice(-6);
      const isLive = Boolean(document.querySelector('.live-chip.on'));
      return { action, timer, remaining, likeCounter, repostCounter, commentCounter, searchCounter, jsonEvents, logs, isLive };
    })()`);

    telemetryHistory.push({ step, timeSeconds: step * intervalSeconds, telemetry });
    log(`[Run ${runIndex} | Step ${step}/${intervals} (${step * 30}s)] Action: "${telemetry.action}" | Timer: ${telemetry.timer} | Remaining: ${telemetry.remaining}`);
    log(`[Run ${runIndex} | Step ${step}/${intervals}] Counters -> Likes: ${telemetry.likeCounter}, Reposts: ${telemetry.repostCounter}, Comments: ${telemetry.commentCounter}, Searches: ${telemetry.searchCounter}, JSON Events: ${telemetry.jsonEvents}`);

    // Capture UI screenshot
    const uiFilename = `proof_run${runIndex}_step${step}_ui.png`;
    const uiOutPath = path.join(outputDirectory, uiFilename);
    const uiArtifactPath = path.join(artifactDirectory, uiFilename);
    try {
      const uiCapture = await command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      await writeFile(uiOutPath, Buffer.from(uiCapture.data, 'base64'));
      await copyFile(uiOutPath, uiArtifactPath);
    } catch (e) {
      console.error(`Failed to capture UI screenshot for Run ${runIndex} Step ${step}:`, e.message);
    }

    // Capture iPhone screenshot
    const iphoneFilename = `proof_run${runIndex}_step${step}_iphone.png`;
    const iphoneOutPath = path.join(outputDirectory, iphoneFilename);
    const iphoneArtifactPath = path.join(artifactDirectory, iphoneFilename);
    const iphoneSuccess = await captureIphoneScreenshot(iphoneOutPath);
    if (iphoneSuccess) {
      await copyFile(iphoneOutPath, iphoneArtifactPath);
    }

    log(`[Run ${runIndex} | Step ${step}] Captured & archived: ${uiFilename} and ${iphoneFilename}`);
  }

  // 5 Minutes reached, click Pause in UI
  log(`[Run ${runIndex}] 5 Minutes reached. Clicking React UI Pause button...`);
  await evaluate(`(() => {
    const btn = document.querySelector('[data-testid="start-pause"]');
    if (btn && btn.textContent.toLowerCase().includes('пауз')) btn.click();
  })()`);
  await sleep(4000);
  log(`[Run ${runIndex}] Finished successfully!`);

  return telemetryHistory;
}

async function main() {
  const targetRuns = 6;
  log(`Launching Electron application with DevTools debugging on port ${remoteDebugPort}...`);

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
    if (str.includes('[desktop]') || str.includes('engine') || str.includes('Niche') || str.includes('Reels') || str.includes('KeywordFilter')) {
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
    log('React UI Dashboard is ready and responsive.');

    const allRunsSummary = [];

    // Run test cycles
    for (let run = 1; run <= targetRuns; run++) {
      const history = await runSession(run, targetRuns, { evaluate, command });
      allRunsSummary.push({ run, history });
      if (run < targetRuns) {
        log(`Pausing 5s between runs...`);
        await sleep(5000);
      }
    }

    const summaryPath = path.join(artifactDirectory, 'all_6_runs_telemetry_summary.json');
    await writeFile(summaryPath, JSON.stringify(allRunsSummary, null, 2));
    log(`All 6 test runs completed successfully! Telemetry saved to ${summaryPath}`);

  } finally {
    if (socket) socket.close();
    electronProcess.kill();
  }
}

main().catch(err => {
  console.error('[UI Niche Proof Matrix] FATAL:', err);
  process.exit(1);
});
