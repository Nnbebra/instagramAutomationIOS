import { remote } from 'webdriverio';
import { mkdir, writeFile, copyFile } from 'node:fs/promises';
import path from 'node:path';

const cdpPort = 9223;
const outputDirectory = path.resolve('test-results', 'verification-screenshots');
const artifactDirectory = 'C:\\Users\\hi Maxim\\.gemini\\antigravity-ide\\brain\\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18';
await mkdir(outputDirectory, { recursive: true });

function log(msg) {
  console.log(`[5-Min Observation Test] ${new Date().toLocaleTimeString()} - ${msg}`);
}

async function getCDPSocket() {
  const targets = await fetch(`http://127.0.0.1:${cdpPort}/json`).then(r => r.json());
  const target = targets.find(t => t.type === 'page');
  if (!target?.webSocketDebuggerUrl) throw new Error('CDP WebSocket URL not found');
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    socket.addEventListener('open', res, { once: true });
    socket.addEventListener('error', rej, { once: true });
  });
  return socket;
}

async function captureIphoneScreenshot(filename) {
  try {
    const res = await fetch('http://127.0.0.1:8100/screenshot');
    if (!res.ok) throw new Error(`WDA screenshot HTTP status ${res.status}`);
    const json = await res.json();
    const base64Data = json.value;
    if (!base64Data) throw new Error('WDA screenshot returned empty payload');
    const filePath = path.join(outputDirectory, filename);
    await writeFile(filePath, Buffer.from(base64Data, 'base64'));
    log(`Captured Physical iPhone Screenshot via WDA -> ${filePath}`);
    return filePath;
  } catch (err) {
    log(`WDA screenshot note: ${err.message}`);
    return null;
  }
}

async function main() {
  log('Starting 5-Minute Live Observation Suite in Pure Warmup mode...');

  const socket = await getCDPSocket();
  let idCounter = 0;
  const pending = new Map();

  socket.addEventListener('message', ev => {
    const data = JSON.parse(ev.data);
    if (data.id && pending.has(data.id)) {
      const r = pending.get(data.id);
      pending.delete(data.id);
      data.error ? r.reject(new Error(data.error.message)) : r.resolve(data.result);
    }
  });

  const send = (method, params = {}) => {
    const id = ++idCounter;
    socket.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
  };

  const evalJS = async (expr) => {
    const res = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.text);
    return res.result.value;
  };

  await Promise.all([send('Page.enable'), send('Runtime.enable')]);

  // Stop existing run if currently active
  log('Checking active automation state...');
  await evalJS(`(async () => {
    if (window.testStand && window.testStand.stopRun) {
      await window.testStand.stopRun().catch(() => {});
    }
  })()`);
  await new Promise(r => setTimeout(r, 2000));

  // Ensure pure-warmup mode and start run
  log('Starting automation run via UI bridge...');
  const startResult = await send('Runtime.evaluate', {
    expression: `(async () => {
      const modeSelect = document.querySelector('[data-testid="operation-mode"]');
      if (modeSelect) {
        modeSelect.value = 'pure-warmup';
        modeSelect.dispatchEvent(new Event('change', { bubbles: true }));
      }
      const cfg = await window.testStand.getSettings();
      return await window.testStand.startRun({
        ...cfg,
        activeProfileId: 'wexblood007',
        profileSelectors: [
          '-ios predicate string:type == "XCUIElementTypeButton" AND name BEGINSWITH "Профиль (INSTAGRAM), wexblood007"',
          '-ios predicate string:type == "XCUIElementTypeButton" AND name BEGINSWITH "Профиль (INSTAGRAM), wexblood676767"',
        ],
        operationMode: 'pure-warmup',
        validationSessionSeconds: 300,
      });
    })()`,
    awaitPromise: true,
    returnByValue: true,
  });

  if (startResult.exceptionDetails) {
    log(`Start run error: ${JSON.stringify(startResult.exceptionDetails)}`);
  } else {
    log(`Start run result: ${JSON.stringify(startResult.result.value)}`);
  }
  await new Promise(r => setTimeout(r, 3000));

  log('Automation start command executed! Entering 5-minute observation loop (sampling every 60 seconds)...');

  for (let minute = 1; minute <= 5; minute += 1) {
    log(`--- MINUTE ${minute} / 5 --- Waiting 60 seconds...`);
    await new Promise(r => setTimeout(r, 60_000));

    // Capture UI screenshot
    const uiScreenshotData = await send('Page.captureScreenshot', { format: 'png' });
    const uiFilename = `obs_min${minute}_ui.png`;
    const uiPath = path.join(outputDirectory, uiFilename);
    await writeFile(uiPath, Buffer.from(uiScreenshotData.data, 'base64'));
    log(`Saved Minute ${minute} UI Screenshot -> ${uiPath}`);

    // Capture Physical iPhone Screenshot
    const iphoneFilename = `obs_min${minute}_iphone.png`;
    await captureIphoneScreenshot(iphoneFilename);

    // Copy to artifact directory
    await copyFile(uiPath, path.join(artifactDirectory, `proof_obs_min${minute}_ui.png`));
    await copyFile(
      path.join(outputDirectory, iphoneFilename),
      path.join(artifactDirectory, `proof_obs_min${minute}_iphone.png`),
    ).catch(() => {});

    // Check current UI action & stage
    const actionText = await evalJS(`(() => {
      const el = document.querySelector('[data-testid="current-action"] strong');
      return el ? el.textContent : 'Unknown';
    })()`);
    log(`Minute ${minute} Telemetry: Action="${actionText}"`);
  }

  socket.close();
  log('5-Minute Live Observation Suite completed successfully!');
}

main().catch(err => {
  console.error('[5-Min Observation Test] Error:', err);
  process.exit(1);
});
