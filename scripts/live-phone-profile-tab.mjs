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

// Tap on profile tab (bottom right)
console.log('Tapping Profile tab at (373, 705)...');
await request(`/session/${sessionId}/wda/tap/nil`, {
  method: 'POST',
  body: JSON.stringify({ x: 373, y: 705 }),
});

console.log('Waiting 3s for Profile screen to render...');
await new Promise(r => setTimeout(r, 3000));
await takeShot('live_phone_instagram_profile_tab');

console.log('\n✅ Profile tab captured!');
