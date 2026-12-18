import { writeFile } from 'node:fs/promises';
import path from 'node:path';

const CDP_PORT = Number(process.env.UI_E2E_REMOTE_DEBUGGING_PORT ?? 9223);
const VALIDATION_SECONDS = Number(process.env.VALIDATION_SESSION_SECONDS ?? 60);

async function getWsUrl() {
  const targets = await fetch(`http://127.0.0.1:${CDP_PORT}/json`).then(r => r.json());
  const page = targets.find(t => t.type === 'page' && t.url.includes('localhost')) || targets[0];
  if (!page?.webSocketDebuggerUrl) throw new Error('No CDP WebSocket debugger URL found');
  return page.webSocketDebuggerUrl;
}

class CdpClient {
  constructor(url) {
    this.url = url;
    this.id = 1;
    this.pending = new Map();
  }

  async connect() {
    this.ws = new WebSocket(this.url);
    await new Promise((resolve, reject) => {
      this.ws.onopen = resolve;
      this.ws.onerror = reject;
    });
    this.ws.onmessage = (event) => {
      const payload = JSON.parse(event.data);
      if (payload.id && this.pending.has(payload.id)) {
        const { resolve, reject } = this.pending.get(payload.id);
        this.pending.delete(payload.id);
        if (payload.error) reject(payload.error);
        else resolve(payload.result);
      }
    };
  }

  eval(expression) {
    const curId = this.id++;
    return new Promise((resolve, reject) => {
      this.pending.set(curId, { resolve, reject });
      this.ws.send(JSON.stringify({
        id: curId,
        method: 'Runtime.evaluate',
        params: {
          expression,
          awaitPromise: true,
          returnByValue: true,
        },
      }));
    }).then(res => res.result?.value);
  }

  close() {
    try { this.ws.close(); } catch {}
  }
}

async function main() {
  console.log('======================================================================');
  console.log('🚀 LAUNCHING FULL MULTI-ACCOUNT ROTATION: WARMUP + PUBLISH');
  console.log(`⏱️ Mode: warmup-publish | ProfileMode: rotate-all | Session: ${VALIDATION_SECONDS}s`);
  console.log('======================================================================');

  const wsUrl = await getWsUrl();
  const cdp = new CdpClient(wsUrl);
  await cdp.connect();

  console.log('[1/5] Querying current settings from Electron TestStand...');
  const currentSettings = await cdp.eval('window.testStand.getSettings()');
  console.log('Current active profile in settings:', currentSettings.activeProfileId);
  console.log('Configured profile selectors:', currentSettings.profileSelectors.length);

  console.log('[2/5] Resetting and arming fresh QA run for today (window.testStand.beginNewQaRun())...');
  const freshSnapshot = await cdp.eval('window.testStand.beginNewQaRun()');
  console.log('Fresh run prepared, stage:', freshSnapshot.currentStage);

  console.log('[3/5] Updating and saving settings for full rotation...');
  const targetConfig = {
    ...currentSettings,
    scenario: 'master-pipeline',
    operationMode: 'warmup-publish',
    profileMode: 'rotate-all',
    enableLiveInteractions: true,
    enableShareConfirm: true,
    publishConfirmed: true,
    devicePasscode: '635026',
    validationSessionSeconds: VALIDATION_SECONDS,
  };
  await cdp.eval(`window.testStand.saveSettings(${JSON.stringify(targetConfig)})`);
  console.log('Settings saved with validationSessionSeconds =', VALIDATION_SECONDS);

  console.log('[4/5] Starting execution cycle (window.testStand.startRun())...');
  const runResponse = await cdp.eval(`window.testStand.startRun(${JSON.stringify(targetConfig)})`);
  console.log('Run started with ID:', runResponse?.runId);

  console.log('[5/5] Monitoring run progress across accounts...');
  let lastAction = '';
  let lastProfile = '';
  let lastStage = '';
  const startTime = Date.now();

  while (true) {
    await new Promise(r => setTimeout(r, 4000));
    try {
      const snap = await cdp.eval('window.testStand.snapshot()');
      if (!snap) continue;

      const profile = snap.sessionState?.profileId ?? 'none';
      const stage = snap.currentStage ?? 'unknown';
      const action = snap.currentAction ?? '';
      const engineState = snap.engineState;

      if (action !== lastAction || profile !== lastProfile || stage !== lastStage) {
        const elapsedMin = ((Date.now() - startTime) / 60000).toFixed(1);
        console.log(`[+${elapsedMin}m] [${stage.toUpperCase()}] [@${profile}] ${action}`);
        lastAction = action;
        lastProfile = profile;
        lastStage = stage;
      }

      if (engineState === 'idle' && !snap.activeRunId) {
        console.log('======================================================================');
        console.log('🏁 EXECUTION FINISHED! Engine is idle.');
        console.log('Final Action:', snap.currentAction);
        break;
      }
    } catch (err) {
      console.warn('Snapshot polling error:', err.message);
    }
  }

  console.log('Fetching system recap and post-run audit data...');
  const recap = await cdp.eval('window.testStand.getRecap()');
  const finalSnapshot = await cdp.eval('window.testStand.snapshot()');

  await writeFile('test-results/last-rotation-recap.json', JSON.stringify(recap, null, 2));
  await writeFile('test-results/last-rotation-snapshot.json', JSON.stringify(finalSnapshot, null, 2));
  console.log('Saved last-rotation-recap.json and snapshot.');

  cdp.close();
  console.log('CDP connection closed. Done!');
}

main().catch(err => {
  console.error('Fatal error running rotation:', err);
  process.exit(1);
});
