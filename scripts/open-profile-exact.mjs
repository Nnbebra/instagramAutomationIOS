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

// 1. Find the 5th tab (Profile) in the TabBar
console.log('Finding Profile button in TabBar...');
const elemRes = await request(`/session/${sessionId}/element`, {
  method: 'POST',
  body: JSON.stringify({
    using: 'class chain',
    value: '**/XCUIElementTypeTabBar/XCUIElementTypeButton[5]',
  }),
});

console.log('Element query result:', elemRes);
const elementId = elemRes.value?.ELEMENT || Object.values(elemRes.value || {})[0];

if (elementId) {
  console.log(`Clicking Profile element ${elementId}...`);
  await request(`/session/${sessionId}/element/${elementId}/click`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
} else {
  console.log('Falling back to direct tap at (373, 712)...');
  await request(`/session/${sessionId}/wda/tap/nil`, {
    method: 'POST',
    body: JSON.stringify({ x: 373, y: 712 }),
  });
}

console.log('Waiting 3s for Profile screen...');
await new Promise(r => setTimeout(r, 3000));
await takeShot('live_phone_instagram_profile_opened');

console.log('✅ Done!');
