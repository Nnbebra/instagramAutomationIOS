import { writeFile } from 'node:fs/promises';

const BASE_URL = 'http://192.168.137.165:8100';
const ARTIFACT_DIR = 'C:/Users/Costa Del Sol/.gemini/antigravity-ide/brain/f3673b7e-5a03-4904-9c86-66f495b6d102';

async function request(path, options = {}) {
  const url = `${BASE_URL}${path}`;
  const res = await fetch(url, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
  });
  return res.json();
}

async function takeShot(name) {
  console.log(`[Screenshot] Capturing ${name}...`);
  const res = await request('/screenshot');
  if (res.value) {
    const buffer = Buffer.from(res.value, 'base64');
    const filePath = `${ARTIFACT_DIR}/${name}.png`;
    await writeFile(filePath, buffer);
    console.log(`[Screenshot] Saved ${name}.png (${buffer.length} bytes)`);
    return filePath;
  }
  throw new Error('Screenshot failed: ' + JSON.stringify(res));
}

async function performTap(sessionId, x, y, desc = '') {
  console.log(`[Action] Tap (${x}, ${y}) - ${desc}`);
  const payload = {
    actions: [{
      type: 'pointer',
      id: 'tap-action',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x, y },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }],
  };
  await request(`/session/${sessionId}/actions`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

async function performSwipe(sessionId, fromX, fromY, toX, toY, duration = 500, desc = '') {
  console.log(`[Action] Swipe (${fromX}, ${fromY}) -> (${toX}, ${toY}) - ${desc}`);
  const payload = {
    actions: [{
      type: 'pointer',
      id: 'swipe-action',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: fromX, y: fromY },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerMove', duration, x: toX, y: toY },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }],
  };
  await request(`/session/${sessionId}/actions`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

async function activateApp(sessionId, bundleId) {
  console.log(`[Action] Activate app: ${bundleId}`);
  await request(`/session/${sessionId}/wda/apps/activate`, {
    method: 'POST',
    body: JSON.stringify({ bundleId }),
  });
}

async function terminateApp(sessionId, bundleId) {
  console.log(`[Action] Terminate app: ${bundleId}`);
  await request(`/session/${sessionId}/wda/apps/terminate`, {
    method: 'POST',
    body: JSON.stringify({ bundleId }),
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  console.log('=== STARTING LIVE PHONE AUDIT & VISUAL PROOF EXECUTION ===');
  const status = await request('/status');
  let sessionId = status.sessionId;
  if (!sessionId) {
    const s = await request('/session', {
      method: 'POST',
      body: JSON.stringify({ capabilities: { alwaysMatch: { platformName: 'iOS' } } }),
    });
    sessionId = s.sessionId || s.value?.sessionId;
  }
  console.log('Connected to WDA Session:', sessionId);

  // 1. Activate Instagram
  await activateApp(sessionId, 'com.burbn.instagram');
  await sleep(2500);

  // 2. Go to Profile Tab (x=370, y=700)
  await performTap(sessionId, 370, 700, 'Profile tab');
  await sleep(2000);
  await takeShot('audit_1_profile_tab');

  // 3. Go to Search / Explore Tab (x=125, y=700 on standard 5-tab bar)
  await performTap(sessionId, 125, 700, 'Explore / Search tab');
  await sleep(2500);
  await takeShot('audit_2_explore_screen');

  // 4. Go to Reels Tab (x=207, y=700)
  await performTap(sessionId, 207, 700, 'Reels tab');
  await sleep(2500);
  await takeShot('audit_3_reels_tab');

  // 5. Swipe to next Reel (simulating warmup interaction)
  await performSwipe(sessionId, 207, 560, 207, 180, 500, 'Swipe up to next Reel');
  await sleep(2500);
  await takeShot('audit_4_next_reel');

  // 6. Switch to CyberGhost VPN
  await activateApp(sessionId, 'com.cyberghostsrl.cyberghostvpn');
  await sleep(3500);
  await takeShot('audit_5_cyberghost_main');

  // 7. Open Country / Server list in CyberGhost (tap pill at bottom ~ x=207, y=620)
  await performTap(sessionId, 207, 620, 'CyberGhost server selector');
  await sleep(2500);
  await takeShot('audit_6_cyberghost_servers');

  // 8. Test CyberGhost Freeze Recovery (Kill process completely)
  await terminateApp(sessionId, 'com.cyberghostsrl.cyberghostvpn');
  await sleep(2000);
  await takeShot('audit_7_cyberghost_killed');

  // 9. Fresh Relaunch of CyberGhost
  await activateApp(sessionId, 'com.cyberghostsrl.cyberghostvpn');
  await sleep(3500);
  await takeShot('audit_8_cyberghost_relaunch_fresh');

  // 10. Switch back to Instagram and return to Profile
  await activateApp(sessionId, 'com.burbn.instagram');
  await sleep(2000);
  await performTap(sessionId, 370, 700, 'Instagram profile tab');
  await sleep(2000);
  await takeShot('audit_9_instagram_restored');

  console.log('=== LIVE AUDIT COMPLETE: ALL 9 SCREENSHOTS CAPTURED ===');
}

main().catch(err => {
  console.error('Fatal error during live audit:', err);
  process.exit(1);
});
