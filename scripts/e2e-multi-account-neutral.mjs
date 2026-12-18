import { copyFile, mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

const port = Number(process.env.UI_E2E_REMOTE_DEBUGGING_PORT ?? 9223);
const secondsPerProfile = Number(process.env.UI_E2E_SESSION_SECONDS ?? 180);
const profileIds = (process.env.UI_E2E_PROFILES ?? 'wexblood2,wexblood3')
  .split(',')
  .map(value => value.trim())
  .filter(Boolean)
  .slice(0, 2);
if (profileIds.length !== 2) throw new Error('UI_E2E_PROFILES must contain exactly two profile ids');

const stamp = new Date().toISOString().replace(/[:.]/gu, '-');
const resultsRoot = path.resolve('test-results');
const outputDirectory = path.join(resultsRoot, `multi-account-e2e-${stamp}`);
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

async function latestLiveRunDirectory() {
  const names = (await readdir(resultsRoot)).filter(name => name.startsWith('live-run-'));
  const candidates = await Promise.all(names.map(async name => {
    const fullPath = path.join(resultsRoot, name);
    return { fullPath, modified: (await stat(fullPath)).mtimeMs };
  }));
  return candidates.sort((left, right) => right.modified - left.modified)[0]?.fullPath ?? null;
}

async function copyFirstMatching(sourceDirectory, patterns, outputName) {
  if (!sourceDirectory) return null;
  const names = await readdir(sourceDirectory);
  const match = names.find(name => patterns.every(pattern => name.toLocaleLowerCase().includes(pattern)));
  if (!match) return null;
  const destination = path.join(outputDirectory, outputName);
  await copyFile(path.join(sourceDirectory, match), destination);
  return destination;
}

try {
  await Promise.all([command('Page.enable'), command('Runtime.enable')]);
  await waitFor(`Boolean(document.querySelector('[data-testid="start-pause"]'))`, 30_000, 'React dashboard');
  await evaluate(`(() => {
    const setSelect = (testId, value) => {
      const input = document.querySelector('[data-testid="' + testId + '"]');
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
      setter.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const details = document.querySelector('[data-testid="advanced-settings"]');
    details.open = true;
    const secondsInput = document.querySelector('[data-testid="validation-seconds"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(secondsInput, '${secondsPerProfile}');
    secondsInput.dispatchEvent(new Event('input', { bubbles: true }));
    secondsInput.dispatchEvent(new Event('change', { bubbles: true }));
    const accounts = document.querySelector('[data-testid="test-accounts"]');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(accounts, ${JSON.stringify(profileIds.join('\n'))});
    accounts.dispatchEvent(new Event('input', { bubbles: true }));
    accounts.dispatchEvent(new Event('change', { bubbles: true }));
    setSelect('operation-mode', 'pure-warmup');
    setSelect('profile-mode', 'rotate-all');
    return true;
  })()`);
  record(`configured neutral two-profile run: profiles=${profileIds.join(',')} secondsPerProfile=${secondsPerProfile}`);
  await evaluate(`document.querySelector('[data-testid="start-pause"]').click()`);
  record('clicked React Старт button');

  await waitFor(`Boolean(document.querySelector('.live-chip.on'))`, 45_000, 'LIVE state');
  await waitFor(`document.querySelector('[data-testid="current-action"] strong')?.textContent !== 'Подключение к iPhone'`, 60_000, 'first WDA action');
  await new Promise(resolve => setTimeout(resolve, 4_000));

  const activeState = await evaluate(`({
    action: document.querySelector('[data-testid="current-action"] strong')?.textContent,
    stage: document.querySelector('.status-head h2')?.textContent,
    progress: document.querySelector('.progress-ring strong')?.textContent,
    counters: [...document.querySelectorAll('[data-testid="daily-action-counters"] > div')].map(node => node.textContent),
  })`);
  record(`active UI ${JSON.stringify(activeState)}`);
  const screenshot = await command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  await writeFile(path.join(outputDirectory, 'ui_dashboard_active.png'), Buffer.from(screenshot.data, 'base64'));
  record('captured ui_dashboard_active.png');

  await waitFor(`!document.querySelector('.live-chip.on')`, (secondsPerProfile * 2 + 360) * 1_000, 'two-profile completion');
  const completedSnapshot = await evaluate(`window.testStand.snapshot()`);
  const messages = completedSnapshot.logs.map(entry => entry.message);
  const accountResults = profileIds.map(profileId => ({
    profileId,
    completed: messages.some(message => message.includes('Daily QA target completed for ' + profileId)),
    searchRecorded: messages.some(message => message.includes('Endurance search probe') || message.includes('Поиск CS2')),
  }));
  const liveRunDirectory = await latestLiveRunDirectory();
  const copiedArtifacts = {
    acc1Search: await copyFirstMatching(liveRunDirectory, [profileIds[0].toLocaleLowerCase(), 'search_query'], 'acc1_warmup_search.png'),
    acc1Reels: await copyFirstMatching(liveRunDirectory, [profileIds[0].toLocaleLowerCase(), 'after_swipe'], 'acc1_reels_transition.png'),
    acc2Search: await copyFirstMatching(liveRunDirectory, [profileIds[1].toLocaleLowerCase(), 'search_query'], 'acc2_warmup_search.png'),
    acc2Keyword: await copyFirstMatching(liveRunDirectory, [profileIds[1].toLocaleLowerCase(), 'after_swipe'], 'acc2_keyword_filtered.png'),
    accountSwitch: await copyFirstMatching(liveRunDirectory, ['account_switched', profileIds[1].toLocaleLowerCase()], 'acc2_profile_verified.png'),
  };
  const report = {
    kind: 'neutral-multi-account-physical-smoke',
    startedFromElectronUi: true,
    liveInteractions: false,
    finalShare: false,
    profiles: accountResults,
    sourceLiveRunDirectory: liveRunDirectory,
    artifacts: copiedArtifacts,
    stats: completedSnapshot.stats,
    currentStage: completedSnapshot.currentStage,
    logs: completedSnapshot.logs,
  };
  await writeFile(path.join(outputDirectory, 'integration-report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  record(`completed ${JSON.stringify(accountResults)}`);
  if (accountResults.some(result => !result.completed)) throw new Error('At least one profile did not complete');
} finally {
  await writeFile(path.join(outputDirectory, 'ui-e2e.log'), `${trace.join('\n')}\n`, 'utf8');
  socket.close();
}
