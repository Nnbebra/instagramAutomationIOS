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

async function run() {
  const size = await reqWda('/window/size');
  console.log('Window size:', size);

  // Find all buttons in bottom bar
  const buttons = await reqWda('/elements', 'POST', {
    using: 'class name',
    value: 'XCUIElementTypeButton',
  });
  console.log(`Found ${buttons.value?.length} buttons.`);

  // Find Reels button or tap tab bar
  const tabBars = await reqWda('/elements', 'POST', {
    using: 'class name',
    value: 'XCUIElementTypeTabBar',
  });
  console.log('Tab bars:', tabBars);

  // Swipe up on the screen to scroll past the card
  console.log('Swiping up 500px...');
  await reqWda('/wda/dragfromtoforduration', 'POST', {
    fromX: 200,
    fromY: 600,
    toX: 200,
    toY: 200,
    duration: 0.3,
  });
  await new Promise(r => setTimeout(r, 2000));

  const json = await reqWda('/screenshot');
  const buf = Buffer.from(json.value, 'base64');
  const filepath = path.join(outDir, 'live_10_feed_scrolled.png');
  fs.writeFileSync(filepath, buf);
  console.log(`[SCREENSHOT] Saved: live_10_feed_scrolled.png`);
}

run().catch(console.error);
