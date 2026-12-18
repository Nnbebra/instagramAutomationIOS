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
  console.log(`[Snap] Capturing screenshot: ${name}...`);
  const res = await request('/screenshot');
  if (res.value) {
    const buffer = Buffer.from(res.value, 'base64');
    const filePath = `${ARTIFACT_DIR}/${name}.png`;
    await writeFile(filePath, buffer);
    console.log(`[Snap] Saved ${name}.png (${buffer.length} bytes)`);
    return filePath;
  }
  throw new Error('Screenshot failed: ' + JSON.stringify(res));
}

console.log('--- Step 1: Create or get active WDA session ---');
const status = await request('/status');
console.log('WDA Status:', status.value?.message);

let sessionId = status.sessionId;
if (!sessionId) {
  console.log('Creating new WDA session...');
  const sessionRes = await request('/session', {
    method: 'POST',
    body: JSON.stringify({
      capabilities: {
        alwaysMatch: {
          platformName: 'iOS',
        },
      },
    }),
  });
  sessionId = sessionRes.sessionId || sessionRes.value?.sessionId;
  console.log('Created Session ID:', sessionId);
} else {
  console.log('Using existing Session ID:', sessionId);
}

// 1. Launch CyberGhost VPN
console.log('\n--- Step 2: Launching CyberGhost VPN on live phone ---');
await request(`/session/${sessionId}/wda/apps/activate`, {
  method: 'POST',
  body: JSON.stringify({ bundleId: 'com.cyberghostsrl.cyberghostvpn' }),
});

console.log('Waiting 4s for CyberGhost to render...');
await new Promise(r => setTimeout(r, 4000));
await takeShot('live_phone_cyberghost_opened');

// 2. Test Restart Recovery Mechanism: Terminate CyberGhost
console.log('\n--- Step 3: Testing CyberGhost Restart Recovery (terminateApp) ---');
await request(`/session/${sessionId}/wda/apps/terminate`, {
  method: 'POST',
  body: JSON.stringify({ bundleId: 'com.cyberghostsrl.cyberghostvpn' }),
});

console.log('CyberGhost process terminated. Waiting 2s...');
await new Promise(r => setTimeout(r, 2000));
await takeShot('live_phone_cyberghost_terminated');

// 3. Relaunch CyberGhost cleanly
console.log('\n--- Step 4: Relaunching CyberGhost (clean UI recovery) ---');
await request(`/session/${sessionId}/wda/apps/activate`, {
  method: 'POST',
  body: JSON.stringify({ bundleId: 'com.cyberghostsrl.cyberghostvpn' }),
});

console.log('Waiting 4s for fresh CyberGhost UI...');
await new Promise(r => setTimeout(r, 4000));
await takeShot('live_phone_cyberghost_restarted_fresh');

console.log('\n✅ CyberGhost Live Test Cycle Complete!');
