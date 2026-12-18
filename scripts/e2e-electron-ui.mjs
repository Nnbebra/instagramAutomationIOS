import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const port = Number(process.env.UI_E2E_REMOTE_DEBUGGING_PORT ?? 9223);
const seconds = Number(process.env.UI_E2E_SESSION_SECONDS ?? 120);
const stamp = new Date().toISOString().replace(/[:.]/gu, '-');
const outputDirectory = path.resolve('test-results', `electron-ui-e2e-${stamp}`);
await mkdir(outputDirectory, { recursive: true });
const trace = [];

function record(message) {
  const line = `${new Date().toISOString()} ${message}`;
  trace.push(line);
  process.stdout.write(`${line}\n`);
}

async function waitForTarget(timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const targets = await fetch(`http://127.0.0.1:${port}/json`).then(response => response.json());
      const target = targets.find(item => item.type === 'page' && item.url.includes('localhost'))
        ?? targets.find(item => item.type === 'page');
      if (target?.webSocketDebuggerUrl) return target;
    } catch { /* Electron is still booting. */ }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error(`Electron DevTools target did not appear on port ${port}`);
}

const target = await waitForTarget();
record(`connected renderer=${target.url}`);
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener('open', resolve, { once: true });
  socket.addEventListener('error', reject, { once: true });
});

let nextId = 0;
const pending = new Map();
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
  return result.result.value;
}

async function waitFor(expression, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await evaluate(expression)) return;
    await new Promise(resolve => setTimeout(resolve, 1_000));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

await Promise.all([command('Page.enable'), command('Runtime.enable')]);
await waitFor(`Boolean(document.querySelector('[data-testid="start-pause"]'))`, 30_000, 'React dashboard');
await evaluate(`(() => {
  const details = document.querySelector('[data-testid="advanced-settings"]');
  details.open = true;
  const input = document.querySelector('[data-testid="validation-seconds"]');
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(input, '${seconds}');
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return input.value;
})()`);
record(`configured validationSessionSeconds=${seconds} through React input`);
await evaluate(`document.querySelector('[data-testid="start-pause"]').click()`);
record('clicked React Старт button');

await waitFor(`Boolean(document.querySelector('.live-chip.on'))`, 45_000, 'LIVE state');
await waitFor(`document.querySelector('[data-testid="current-action"] strong')?.textContent !== 'Подключение к iPhone'`, 60_000, 'first WDA action');
await new Promise(resolve => setTimeout(resolve, 4_000));

const activeState = await evaluate(`({
  action: document.querySelector('[data-testid="current-action"] strong')?.textContent,
  stage: document.querySelector('.status-head h2')?.textContent,
  timer: [...document.querySelectorAll('.metric-grid > div')].find(node => node.textContent.includes('Таймер сессии'))?.querySelector('strong')?.textContent,
  logs: [...document.querySelectorAll('.log-list > div span')].map(node => node.textContent),
})`);
record(`active UI ${JSON.stringify(activeState)}`);
const screenshot = await command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
const screenshotPath = path.join(outputDirectory, 'electron-ui-active.png');
await writeFile(screenshotPath, Buffer.from(screenshot.data, 'base64'));
record(`captured ${screenshotPath}`);

await waitFor(`!document.querySelector('.live-chip.on')`, (seconds + 150) * 1_000, 'session completion');
const completedState = await evaluate(`({
  action: document.querySelector('[data-testid="current-action"] strong')?.textContent,
  stage: document.querySelector('.status-head h2')?.textContent,
  timer: [...document.querySelectorAll('.metric-grid > div')].find(node => node.textContent.includes('Таймер сессии'))?.querySelector('strong')?.textContent,
  logs: [...document.querySelectorAll('.log-list > div span')].map(node => node.textContent),
})`);
record(`completed UI ${JSON.stringify(completedState)}`);
await writeFile(path.join(outputDirectory, 'ui-e2e.log'), `${trace.join('\n')}\n`, 'utf8');
socket.close();
