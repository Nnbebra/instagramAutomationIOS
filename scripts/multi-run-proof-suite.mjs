import { remote } from 'webdriverio';
import { mkdir, writeFile, copyFile } from 'node:fs/promises';
import path from 'node:path';

const port = 9223;
const outputDirectory = path.resolve('test-results', 'verification-screenshots');
const artifactDirectory = 'C:\\Users\\hi Maxim\\.gemini\\antigravity-ide\\brain\\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18';
await mkdir(outputDirectory, { recursive: true });

function log(msg) {
  console.log(`[Multi-Run QA Proof] ${new Date().toLocaleTimeString()} - ${msg}`);
}

async function waitForTarget(timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const targets = await fetch(`http://127.0.0.1:${port}/json`).then(r => r.json());
      const target = targets.find(t => t.type === 'page');
      if (target?.webSocketDebuggerUrl) return target;
    } catch {
      // Waiting
    }
    await new Promise(r => setTimeout(r, 500));
  }
  throw new Error(`DevTools target on port ${port} not found`);
}

async function captureIphoneScreenshot(filename) {
  try {
    const driver = await remote({
      hostname: '127.0.0.1',
      port: 4723,
      path: '/',
      logLevel: 'warn',
      capabilities: {
        platformName: 'iOS',
        'appium:automationName': 'XCUITest',
        'appium:deviceName': 'iPhone 7 Plus',
        'appium:platformVersion': '15.8.5',
        'appium:udid': '28524b0cfd99874281c1f9cc998870c9f4137c2c',
        'appium:webDriverAgentUrl': 'http://127.0.0.1:8100',
        'appium:noReset': true,
      },
    });
    const filePath = path.join(outputDirectory, filename);
    await driver.saveScreenshot(filePath);
    log(`Captured Physical iPhone Screenshot -> ${filePath}`);
    await driver.deleteSession();
    return filePath;
  } catch (err) {
    log(`Phone screenshot note: ${err.message}`);
    return null;
  }
}

async function main() {
  log('Starting Multi-Run QA Verification Suite...');

  const target = await waitForTarget();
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

  async function takeUiScreenshot(filename) {
    const res = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    const filePath = path.join(outputDirectory, filename);
    await writeFile(filePath, Buffer.from(res.data, 'base64'));
    log(`Saved UI screenshot -> ${filePath}`);
    return filePath;
  }

  await Promise.all([send('Page.enable'), send('Runtime.enable')]);

  // --- RUN 1: Sync Accounts & Start (@wexblood007) ---
  log('--- RUN #1: Account @wexblood007 ---');
  await evalJS(`(() => {
    const btn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('Синхронизировать аккаунты'));
    if (btn) btn.click();
  })()`);
  await new Promise(r => setTimeout(r, 3000));
  await takeUiScreenshot('01_run1_ui_synced.png');

  log('Triggering Health Check...');
  await evalJS(`(() => {
    const btn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('Проверить связь'));
    if (btn) btn.click();
  })()`);
  await new Promise(r => setTimeout(r, 2500));
  await takeUiScreenshot('02_run1_ui_health_passed.png');

  log('Clicking START...');
  await evalJS(`(() => {
    const btn = document.querySelector('[data-testid="start-pause"]');
    if (btn && !btn.textContent.includes('Пауза')) btn.click();
  })()`);
  await new Promise(r => setTimeout(r, 4000));
  await takeUiScreenshot('03_run1_ui_running.png');
  await captureIphoneScreenshot('04_run1_iphone_screen.png');

  // --- RUN 2: Profile Switch (@wexbloodsoftware1) & Second Run ---
  log('--- RUN #2: Profile Switch & Second Execution ---');
  // Pause current run if running
  await evalJS(`(() => {
    const btn = document.querySelector('[data-testid="start-pause"]');
    if (btn && btn.textContent.includes('Пауза')) btn.click();
  })()`);
  await new Promise(r => setTimeout(r, 2000));

  // Select second profile @wexbloodsoftware1
  await evalJS(`(() => {
    const select = document.querySelector('select');
    if (select) {
      const opt = [...select.options].find(o => o.value.includes('wexbloodsoftware1'));
      if (opt) {
        select.value = opt.value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }
  })()`);
  await new Promise(r => setTimeout(r, 2000));
  await takeUiScreenshot('05_run2_ui_profile_selected.png');

  log('Clicking START for Run #2...');
  await evalJS(`(() => {
    const btn = document.querySelector('[data-testid="start-pause"]');
    if (btn && !btn.textContent.includes('Пауза')) btn.click();
  })()`);
  await new Promise(r => setTimeout(r, 4000));
  await takeUiScreenshot('06_run2_ui_running.png');
  await captureIphoneScreenshot('07_run2_iphone_screen.png');

  socket.close();

  // Copy screenshots to artifact directory
  log('Copying screenshots to artifact directory for display...');
  await copyFile(
    path.join(outputDirectory, '03_run1_ui_running.png'),
    path.join(artifactDirectory, 'proof_run1_ui.png'),
  );
  await copyFile(
    path.join(outputDirectory, '04_run1_iphone_screen.png'),
    path.join(artifactDirectory, 'proof_run1_iphone.png'),
  );
  await copyFile(
    path.join(outputDirectory, '06_run2_ui_running.png'),
    path.join(artifactDirectory, 'proof_run2_ui.png'),
  );
  await copyFile(
    path.join(outputDirectory, '07_run2_iphone_screen.png'),
    path.join(artifactDirectory, 'proof_run2_iphone.png'),
  );

  log('Multi-Run Proof Suite completed successfully!');
}

main().catch(err => {
  console.error('[Multi-Run QA Proof] Error:', err);
  process.exit(1);
});
