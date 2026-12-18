/**
 * Post-proof verification: dismiss the Meta Verified promo sheet, open the
 * @wexblood007 profile grid and capture screenshot proof of the published reel.
 * Direct WDA REST usage — no Appium session overhead.
 */
import { writeFile } from 'node:fs/promises';
import path from 'node:path';

const OUT = path.resolve('test-results', 'proof-4min-publish');
const WDA = 'http://127.0.0.1:8100';

async function req(endpoint, method = 'GET', body = null) {
  const res = await fetch(`${WDA}${endpoint}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : null,
  });
  const json = await res.json().catch(() => null);
  if (json && json.value && typeof json.value === 'string' && json.value.includes('error')) {
    console.log(`⚠️ WDA ${endpoint} -> ${JSON.stringify(json).slice(0, 200)}`);
  }
  return json;
}

async function screenshot(name) {
  const json = await req('/screenshot');
  const file = path.join(OUT, name);
  await writeFile(file, Buffer.from(json.value, 'base64'));
  console.log(`📸 ${name}`);
  return file;
}

async function tap(x, y) {
  await req(`/session/${sid}/actions`, 'POST', {
    actions: [{
      type: 'pointer', id: `tap_${x}_${y}`, parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x, y },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }],
  });
}

async function swipeDown(fromY, toY) {
  await req(`/session/${sid}/actions`, 'POST', {
    actions: [{
      type: 'pointer', id: 'swipe_down', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 207, y: fromY },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 60 },
        { type: 'pointerMove', duration: 300, x: 207, y: toY },
        { type: 'pointerUp', button: 0 },
      ],
    }],
  });
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Create a real WDA session — /actions requires a valid session id.
console.log('Creating WDA session...');
const sessionRes = await req('/session', 'POST', {
  capabilities: { alwaysMatch: { bundleId: 'com.burbn.instagram' } },
});
const sid = sessionRes.sessionId || sessionRes.value?.sessionId;
if (!sid) {
  console.error('❌ Failed to create WDA session:', JSON.stringify(sessionRes).slice(0, 300));
  process.exit(1);
}
console.log(`Session: ${sid}`);

// 1. Dismiss the Meta Verified bottom sheet: multiple strategies.
console.log('Closing Meta Verified promo sheet...');
// Strategy A: tap the dimmed backdrop above the sheet
await tap(207, 120);
await sleep(1_200);
// Strategy B: long fast fling from the sheet body downward
await swipeDown(560, 735);
await sleep(1_200);
// Strategy C: another fling, slightly different start
await swipeDown(620, 735);
await sleep(1_500);
await screenshot('proof_step1_sheet_dismissed.png');

// 2. Go to profile tab (bottom-right, ~x=375 y=710 on 414x736).
console.log('Opening profile tab...');
await tap(375, 710);
await sleep(3_000);
await screenshot('proof_step2_profile_grid.png');

// 3. Open the Reels grid tab on the profile.
console.log('Opening Reels grid tab...');
await tap(207, 245); // reels tab row under profile header
await sleep(2_500);
await screenshot('proof_step3_reels_grid.png');

console.log('DONE');
