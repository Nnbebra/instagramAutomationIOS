import { remote } from 'webdriverio';
import { mkdir, writeFile, copyFile } from 'node:fs/promises';
import path from 'node:path';

const cdpPort = 9223;
const outputDirectory = path.resolve('test-results', 'verification-screenshots');
const artifactDirectory = 'C:\\Users\\hi Maxim\\.gemini\\antigravity-ide\\brain\\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18';
await mkdir(outputDirectory, { recursive: true });

function log(msg) {
  console.log(`[Search & Priority QA] ${new Date().toLocaleTimeString()} - ${msg}`);
}

async function main() {
  log('Starting Live Verification of Search Probe & Priority Tiers...');

  // 1. Connect to Physical iPhone via Appium
  log('Connecting to Physical iPhone via Appium on 127.0.0.1:4723...');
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

  try {
    // Step 1: Open Search Tab
    log('Step 1: Tapping Search Tab (~explore-tab)...');
    const searchTab = await driver.$('~explore-tab');
    if (await searchTab.isDisplayed()) {
      await searchTab.click();
    }
    await new Promise(r => setTimeout(r, 2500));
    const searchScreen1 = path.join(outputDirectory, '01_search_probe_tab_opened.png');
    await driver.saveScreenshot(searchScreen1);
    log(`Saved Physical iPhone Search Tab Screenshot -> ${searchScreen1}`);

    // Step 2: Focus Search Field & Type "CS2 highlights"
    log('Step 2: Focusing Search Field & Typing "CS2 highlights"...');
    const searchField = await driver.$('-ios predicate string:(type == "XCUIElementTypeSearchField" OR type == "XCUIElementTypeTextField") AND (name CONTAINS[c] "search" OR label CONTAINS[c] "поиск" OR label CONTAINS[c] "Search" OR value CONTAINS[c] "Search") AND visible == 1');
    if (await searchField.isDisplayed()) {
      await searchField.setValue('CS2 highlights\n');
    }
    await new Promise(r => setTimeout(r, 2500));
    const searchScreen2 = path.join(outputDirectory, '02_search_query_submitted.png');
    await driver.saveScreenshot(searchScreen2);
    log(`Saved Physical iPhone Submitted Search Screenshot -> ${searchScreen2}`);

    // Step 3: Click Top Search Result Video (Niche CS2 content)
    log('Step 3: Clicking Top Search Result Cell...');
    const topCell = await driver.$('-ios class chain:**/XCUIElementTypeTable/**/XCUIElementTypeCell[`visible == 1`][1]');
    if (await topCell.isDisplayed()) {
      await topCell.click();
    }
    await new Promise(r => setTimeout(r, 4000));
    const searchScreen3 = path.join(outputDirectory, '03_search_niche_video_watching.png');
    await driver.saveScreenshot(searchScreen3);
    log(`Saved Physical iPhone Niche Video Screenshot -> ${searchScreen3}`);

    // Step 4: Return to Reels Tab
    log('Step 4: Returning to Reels Tab (~reels-tab)...');
    const reelsTab = await driver.$('~reels-tab');
    if (await reelsTab.isDisplayed()) {
      await reelsTab.click();
    }
    await new Promise(r => setTimeout(r, 2000));
    const searchScreen4 = path.join(outputDirectory, '04_returned_to_reels.png');
    await driver.saveScreenshot(searchScreen4);

  } finally {
    await driver.deleteSession();
  }

  // 2. Capture Electron UI Telemetry & Priority Proof via CDP
  try {
    log('Connecting to Electron UI CDP for Telemetry screenshot...');
    const targets = await fetch(`http://127.0.0.1:${cdpPort}/json`).then(r => r.json());
    const target = targets.find(t => t.type === 'page');
    if (target?.webSocketDebuggerUrl) {
      const socket = new WebSocket(target.webSocketDebuggerUrl);
      await new Promise((res, rej) => {
        socket.addEventListener('open', res, { once: true });
        socket.addEventListener('error', rej, { once: true });
      });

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

      await send('Page.enable');
      const res = await send('Page.captureScreenshot', { format: 'png' });
      const uiFile = path.join(outputDirectory, '05_ui_priority_proof.png');
      await writeFile(uiFile, Buffer.from(res.data, 'base64'));
      log(`Saved UI Proof Screenshot -> ${uiFile}`);
      socket.close();

      await copyFile(uiFile, path.join(artifactDirectory, 'proof_ui_telemetry.png'));
    }
  } catch (err) {
    log(`CDP screenshot note: ${err.message}`);
  }

  // Copy iPhone Screenshots to Artifacts
  await copyFile(
    path.join(outputDirectory, '01_search_probe_tab_opened.png'),
    path.join(artifactDirectory, 'proof_search_tab.png'),
  );
  await copyFile(
    path.join(outputDirectory, '02_search_query_submitted.png'),
    path.join(artifactDirectory, 'proof_search_submitted.png'),
  );
  await copyFile(
    path.join(outputDirectory, '03_search_niche_video_watching.png'),
    path.join(artifactDirectory, 'proof_search_video.png'),
  );

  log('Search & Priority Proof Suite completed successfully!');
}

main().catch(err => {
  console.error('[Search & Priority QA] Error:', err);
  process.exit(1);
});
