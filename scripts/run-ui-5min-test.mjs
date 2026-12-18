import { mkdir, copyFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { AutomationEngine } from '../src/main/automation-engine.js';
import { RunStore } from '../src/main/run-store.js';
import { MediaHistoryStore } from '../src/main/media-history.js';
import { SessionStateStore } from '../src/main/session-state.js';
import { normalizeRunConfig } from '../src/main/config.js';

const execFileAsync = promisify(execFile);
const outputDirectory = path.resolve('test-results', 'verification-screenshots');
const artifactDirectory = 'C:\\Users\\hi Maxim\\.gemini\\antigravity-ide\\brain\\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18';

await mkdir(outputDirectory, { recursive: true });
await mkdir(artifactDirectory, { recursive: true });

function log(msg) {
  console.log(`[UI 5-MIN TEST] ${new Date().toLocaleTimeString()} - ${msg}`);
}

async function captureDesktopScreenshot(targetPath) {
  const psScript = `
    Add-Type -AssemblyName System.Windows.Forms,System.Drawing
    $screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $bitmap = New-Object System.Drawing.Bitmap $screen.Width, $screen.Height
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $graphics.CopyFromScreen($screen.Location, [System.Drawing.Point]::Empty, $screen.Size)
    $bitmap.Save('${targetPath.replace(/\\/g, '\\\\')}', [System.Drawing.Imaging.ImageFormat]::Png)
    $graphics.Dispose()
    $bitmap.Dispose()
  `;
  await execFileAsync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psScript]);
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
    console.error('Failed to capture iPhone screenshot via WDA:', err.message);
  }
  return false;
}

async function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function main() {
  log('Starting 5-Minute End-to-End Automated UI & Device Test...');

  const runStore = new RunStore(path.resolve('userData', 'runs.json'));
  const mediaHistory = new MediaHistoryStore(path.resolve('userData', 'media-history.json'));
  const sessionStateStore = new SessionStateStore(path.resolve('userData', 'session-state.json'));
  await Promise.all([runStore.init(), mediaHistory.init(), sessionStateStore.init()]);

  const engine = new AutomationEngine(
    runStore,
    mediaHistory,
    sessionStateStore,
    path.resolve('userData', 'screenshots'),
    {
      appiumHost: '127.0.0.1',
      appiumPort: 4723,
      wdaHost: '127.0.0.1',
      wdaPort: 8100,
      wdaUdid: '28524b0cfd99874281c1f9cc998870c9f4137c2c',
    },
  );

  // 1. Prepare clean QA run state via engine UI IPC contract
  log('Calling engine.beginNewQaRun()...');
  await engine.beginNewQaRun();

  // 2. Start the automation using the exact UI configuration
  const baseConfig = normalizeRunConfig(runStore.getSettings());
  const config = {
    ...baseConfig,
    operationMode: 'pure-warmup',
    scenario: 'master-pipeline',
    enableLiveInteractions: true,
  };

  log(`Starting Automation Engine with scenario: ${config.scenario}, mode: ${config.operationMode}`);
  const runId = await engine.startRun(config);
  log(`Engine run started! Run ID: ${runId}`);

  // 3. 5-Minute Observation Loop (Capturing every 60 seconds)
  const totalMinutes = 5;
  for (let minute = 1; minute <= totalMinutes; minute += 1) {
    log(`Minute ${minute}/${totalMinutes}: Observing automation for 60 seconds...`);
    await sleep(60_000);

    const snapshot = await engine.snapshot();
    const activeProfile = snapshot.sessionState?.profiles[snapshot.sessionState?.activeProfileId || 'active-profile'];
    const counters = activeProfile?.dailyCounters || {};
    
    log(`--- Telemetry Minute ${minute} ---`);
    log(`Stage: ${snapshot.stage}`);
    log(`Current Action: ${snapshot.currentAction || 'N/A'}`);
    log(`Likes: ${counters.likesCount || 0}, Reposts: ${counters.repostsCount || 0}, Comments: ${counters.commentsOpenedCount || 0}, Searches: ${counters.searchesDoneCount || 0}`);
    log(`Accumulated Warmup: ${activeProfile?.warmupSecondsAccumulated || 0}s / ${activeProfile?.warmupTargetSeconds || 1800}s`);

    const uiFile = path.join(outputDirectory, `ui_proof_min${minute}.png`);
    const iphoneFile = path.join(outputDirectory, `iphone_proof_min${minute}.png`);

    await captureDesktopScreenshot(uiFile);
    await captureIphoneScreenshot(iphoneFile);

    await copyFile(uiFile, path.join(artifactDirectory, `proof_5min_ui_min${minute}.png`));
    await copyFile(iphoneFile, path.join(artifactDirectory, `proof_5min_iphone_min${minute}.png`));

    log(`Saved Minute ${minute} artifacts -> UI: proof_5min_ui_min${minute}.png, iPhone: proof_5min_iphone_min${minute}.png`);
  }

  log('5-Minute observation completed. Stopping engine...');
  await engine.stopRun();
  log('Test completed successfully!');
}

main().catch(err => {
  console.error('[UI 5-MIN TEST] Fatal Error:', err);
  process.exit(1);
});
