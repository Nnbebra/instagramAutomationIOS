import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const port = 9223;
const outputDirectory = path.resolve('test-results', 'verification-screenshots');
await mkdir(outputDirectory, { recursive: true });

function log(msg) {
  console.log(`[UI & Device E2E] ${new Date().toLocaleTimeString()} - ${msg}`);
}

async function waitForTarget(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const targets = await fetch(`http://127.0.0.1:${port}/json`).then(r => r.json());
      const target = targets.find(t => t.type === 'page');
      if (target?.webSocketDebuggerUrl) return target;
    } catch {
      // Waiting for Electron renderer
    }
    await new Promise(r => setTimeout(r, 500));
  }
  throw new Error(`Electron DevTools target on port ${port} not found`);
}

async function main() {
  log('Connecting to Electron UI via CDP port 9223...');
  const target = await waitForTarget();
  log(`Found renderer target: ${target.title} (${target.url})`);

  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    socket.addEventListener('open', res, { once: true });
    socket.addEventListener('error', rej, { once: true });
  });

  let idCounter = 0;
  const pending = new Map();

  socket.addEventListener('message', event => {
    const data = JSON.parse(event.data);
    if (!data.id) return;
    const resolver = pending.get(data.id);
    if (resolver) {
      pending.delete(data.id);
      if (data.error) resolver.reject(new Error(data.error.message));
      else resolver.resolve(data.result);
    }
  });

  function send(method, params = {}) {
    const id = ++idCounter;
    socket.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
  }

  async function evalJS(expr) {
    const res = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.text);
    return res.result.value;
  }

  async function takeScreenshot(filename) {
    const res = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    const filePath = path.join(outputDirectory, filename);
    await writeFile(filePath, Buffer.from(res.data, 'base64'));
    log(`Saved UI screenshot -> ${filePath}`);
    return filePath;
  }

  await Promise.all([send('Page.enable'), send('Runtime.enable')]);

  // Step 1: Verify Initial Render
  log('Step 1: Checking Initial UI state...');
  await takeScreenshot('01_initial_ui_state.png');

  // Step 2: Click "Синхронизировать аккаунты"
  log('Step 2: Clicking "Синхронизировать аккаунты" button...');
  const clickedSync = await evalJS(`(() => {
    const buttons = [...document.querySelectorAll('button')];
    const btn = buttons.find(b => b.textContent.includes('Синхронизировать аккаунты'));
    if (btn) { btn.click(); return true; }
    return false;
  })()`);
  log(`Click Sync Accounts button: ${clickedSync ? 'SUCCESS' : 'NOT FOUND'}`);

  await new Promise(r => setTimeout(r, 4000));
  await takeScreenshot('02_accounts_synced.png');

  // Verify accounts loaded in UI
  const accountsInfo = await evalJS(`(() => {
    const select = document.querySelector('select');
    const textarea = document.querySelector('textarea');
    const options = select ? [...select.options].map(o => o.value) : [];
    return {
      dropdownOptions: options,
      textareaValue: textarea ? textarea.value : '',
    };
  })()`);
  log(`UI Accounts state: Dropdown=[${accountsInfo.dropdownOptions.join(', ')}], Textarea length=${accountsInfo.textareaValue.length}`);

  // Step 3: Click "Проверить связь"
  log('Step 3: Clicking "Проверить связь" button...');
  const clickedHealth = await evalJS(`(() => {
    const buttons = [...document.querySelectorAll('button')];
    const btn = buttons.find(b => b.textContent.includes('Проверить связь'));
    if (btn) { btn.click(); return true; }
    return false;
  })()`);
  log(`Click Health Check button: ${clickedHealth ? 'SUCCESS' : 'NOT FOUND'}`);

  await new Promise(r => setTimeout(r, 3000));
  await takeScreenshot('03_health_check_passed.png');

  // Step 4: Select profile & Click "СТАРТ"
  log('Step 4: Clicking "СТАРТ" button...');
  const clickedStart = await evalJS(`(() => {
    const btn = document.querySelector('[data-testid="start-pause"]');
    if (btn) { btn.click(); return true; }
    return false;
  })()`);
  log(`Click Start button: ${clickedStart ? 'SUCCESS' : 'NOT FOUND'}`);

  await new Promise(r => setTimeout(r, 5000));
  await takeScreenshot('04_automation_running.png');

  // Check UI log list & status
  const uiStatus = await evalJS(`(() => {
    const stage = document.querySelector('.status-head h2')?.textContent;
    const action = document.querySelector('[data-testid="current-action"] strong')?.textContent;
    const logs = [...document.querySelectorAll('.log-list > div span')].map(s => s.textContent).slice(-10);
    return { stage, action, logs };
  })()`);
  log(`UI Stage: "${uiStatus.stage}", Action: "${uiStatus.action}"`);
  log(`Recent UI Logs:\n${uiStatus.logs.map(l => '  - ' + l).join('\n')}`);

  socket.close();
  log('CDP Automation verification script finished successfully.');
}

main().catch(err => {
  console.error('[UI & Device E2E] Error:', err);
  process.exit(1);
});
