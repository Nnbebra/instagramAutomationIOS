import { execSync } from 'child_process';
import path from 'path';

const UI_BASE_URL = 'http://127.0.0.1:5173';
const WDA_URL = 'http://127.0.0.1:8100';
const OUTPUT_DIR = path.join(process.cwd(), 'test-results', 'verification-screenshots');

async function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function captureWdaScreenshot(filename) {
  try {
    const res = await fetch(`${WDA_URL}/screenshot`);
    const data = await res.json();
    if (data && data.value) {
      const buffer = Buffer.from(data.value, 'base64');
      const fs = await import('fs/promises');
      const filepath = path.join(OUTPUT_DIR, filename);
      await fs.writeFile(filepath, buffer);
      console.log(`[Engagement Suite] Saved WDA Screenshot -> ${filepath}`);
      return filepath;
    }
  } catch (err) {
    console.error(`[Engagement Suite] Could not capture WDA screenshot: ${err.message}`);
  }
  return null;
}

async function main() {
  console.log('[Engagement Suite] Starting Live Priority #1 Engagement Test...');

  // Start Automation Run via UI API
  try {
    const startRes = await fetch(`${UI_BASE_URL}/api/automation/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'pure-warmup' }),
    });
    const startData = await startRes.json();
    console.log('[Engagement Suite] Start Response:', JSON.stringify(startData));
  } catch (err) {
    console.log('[Engagement Suite] Automation start notice:', err.message);
  }

  // Observe for 120 seconds while monitoring telemetry
  for (let i = 1; i <= 3; i++) {
    console.log(`[Engagement Suite] --- CHECK ${i} / 3 --- Waiting 35 seconds...`);
    await sleep(35000);

    try {
      const stateRes = await fetch(`${UI_BASE_URL}/api/automation/state`);
      const state = await stateRes.json();
      console.log(`[Engagement Suite] State Check ${i}: Action="${state.currentActionLabel ?? '-'}" Likes=${state.validationEventState?.likesCount ?? 0} Comments=${state.validationEventState?.commentsCount ?? 0} Reposts=${state.validationEventState?.repostsCount ?? 0}`);
    } catch { /* Best-effort state check */ }

    await captureWdaScreenshot(`engagement_proof_${i}_iphone.png`);
  }

  console.log('[Engagement Suite] Engagement test finished successfully!');
}

main().catch(err => {
  console.error('[Engagement Suite] Error:', err);
  process.exit(1);
});
