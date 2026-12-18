import { appendFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const port = Number(process.env.UI_E2E_REMOTE_DEBUGGING_PORT ?? 9223);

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
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener('open', resolve, { once: true });
  socket.addEventListener('error', reject, { once: true });
});
let nextId = 0;
const pending = new Map();
socket.addEventListener('message', event => {
  const payload = JSON.parse(event.data);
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

await Promise.all([command('Page.enable'), command('Runtime.enable')]);
const report = await evaluate('window.testStand.runIsolatedDispatchTest()');
const outputDirectory = path.dirname(report.artifacts[0]);
await new Promise(resolve => setTimeout(resolve, 500));
const counters = await evaluate(`[...document.querySelectorAll('[data-testid="daily-action-counters"] > div')].map(node => node.textContent)`);
const screenshot = await command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
const dashboardPath = path.join(outputDirectory, 'ui_dashboard_dispatch_counters.png');
await writeFile(dashboardPath, Buffer.from(screenshot.data, 'base64'));
await appendFile(
  path.join(outputDirectory, 'ui-driver.log'),
  `${new Date().toISOString()} renderer counters ${JSON.stringify(counters)}\n`,
  'utf8',
);
process.stdout.write(`${JSON.stringify({ ...report, dashboardPath, rendererCounters: counters }, null, 2)}\n`);
socket.close();
