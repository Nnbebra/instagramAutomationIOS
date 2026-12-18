import path from 'node:path';
import fs from 'node:fs';

const outDir = 'C:/Users/hi Maxim/.gemini/antigravity-ide/brain/bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18/.tempmediaStorage';
if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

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
  console.log('--- Step 1: Activating Instagram ---');
  await reqWda('/session', 'POST', {
    capabilities: {
      alwaysMatch: {
        bundleId: 'com.burbn.instagram',
      },
    },
  });
  await sleep(3000);
  await takeScreenshot('live_01_instagram_open');

  console.log('--- Step 2: Navigating to Profile Tab ---');
  // Tap Profile at bottom right (x: 375, y: 705 on 414x736 screen)
  await reqWda('/wda/tap/nil', 'POST', { x: 375, y: 705 });
  await sleep(2500);
  await takeScreenshot('live_02_profile_tab');

  console.log('--- Step 3: Navigating to Reels Tab ---');
  // Tap Reels tab (x: 248, y: 705)
  await reqWda('/wda/tap/nil', 'POST', { x: 248, y: 705 });
  await sleep(3000);
  await takeScreenshot('live_03_reels_feed');

  console.log('--- Step 4: Swipe to next Reel ---');
  await reqWda('/wda/dragfromtoforduration', 'POST', {
    fromX: 200,
    fromY: 550,
    toX: 200,
    toY: 150,
    duration: 0.3,
  });
  await sleep(2500);
  await takeScreenshot('live_04_next_reel_swipe');

  console.log('\n--- ALL LIVE STEPS COMPLETED ---');
}

run().catch(console.error);
