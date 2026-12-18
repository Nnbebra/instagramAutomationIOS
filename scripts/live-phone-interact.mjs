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

const status = await request('/status');
const sessionId = status.sessionId;
console.log('Using active Session ID:', sessionId);

// 1. Get window size
const sizeRes = await request(`/session/${sessionId}/window/size`);
console.log('Window Size:', sizeRes.value);
const { width, height } = sizeRes.value;

// 2. Tap on the location pill in CyberGhost
// On CyberGhost main screen, the server picker is centered horizontally at roughly y = height * 0.57
const tapX = Math.round(width * 0.5);
const tapY = Math.round(height * 0.57);
console.log(`Tapping server picker at (${tapX}, ${tapY})...`);

await request(`/session/${sessionId}/wda/tap/nil`, {
  method: 'POST',
  body: JSON.stringify({ x: tapX, y: tapY }),
});

console.log('Waiting 3s for server picker list / Избранное to render...');
await new Promise(r => setTimeout(r, 3000));
await takeShot('live_phone_cyberghost_servers_opened');

// 3. Switch to Instagram
console.log('\n--- Step 5: Switching to Instagram app on live phone ---');
await request(`/session/${sessionId}/wda/apps/activate`, {
  method: 'POST',
  body: JSON.stringify({ bundleId: 'com.burbn.instagram' }),
});

console.log('Waiting 4s for Instagram to load...');
await new Promise(r => setTimeout(r, 4000));
await takeShot('live_phone_instagram_opened');

console.log('\n✅ Live verification steps complete!');
