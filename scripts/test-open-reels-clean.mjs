import path from 'node:path';
import fs from 'node:fs';

const outDir = 'C:/Users/hi Maxim/.gemini/antigravity-ide/brain/bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18/.tempmediaStorage';

async function reqWda(endpoint, method = 'GET', body = null) {
  const res = await fetch(`http://127.0.0.1:8100${endpoint}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : null,
  });
  return res.json();
}

async function takeScreenshot(name) {
  const json = await reqWda('/screenshot');
  const buf = Buffer.from(json.value, 'base64');
  const filepath = path.join(outDir, `${name}.png`);
  fs.writeFileSync(filepath, buf);
  console.log(`[SCREENSHOT] Saved: ${name}.png`);
  return filepath;
}

async function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function run() {
  console.log('--- Dismissing modal X at (236, 365) ---');
  await reqWda('/wda/tap/nil', 'POST', { x: 236, y: 365 });
  await sleep(1500);

  console.log('--- Tapping Reels icon (2nd tab at x: 124, y: 705) ---');
  await reqWda('/wda/tap/nil', 'POST', { x: 124, y: 705 });
  await sleep(3000);
  await takeScreenshot('live_07_reels_tab_opened');

  console.log('--- Swiping up in Reels ---');
  await reqWda('/wda/dragfromtoforduration', 'POST', {
    fromX: 200,
    fromY: 550,
    toX: 200,
    toY: 150,
    duration: 0.25,
  });
  await sleep(3000);
  await takeScreenshot('live_08_swiped_reel');
}

run().catch(console.error);
