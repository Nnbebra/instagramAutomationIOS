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

// Search for profile-tab using accessibility id
console.log('Looking for accessibility id "profile-tab"...');
const tabRes = await request(`/session/${sessionId}/element`, {
  method: 'POST',
  body: JSON.stringify({ using: 'accessibility id', value: 'profile-tab' }),
});

console.log('profile-tab element response:', tabRes);
const elId = tabRes.value?.ELEMENT || Object.values(tabRes.value || {})[0];

if (elId) {
  console.log(`Clicking profile-tab (element ${elId})...`);
  await request(`/session/${sessionId}/element/${elId}/click`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
} else {
  // Let's get the position of the tab by querying all buttons in the app
  console.log('Querying buttons...');
  const buttons = await request(`/session/${sessionId}/elements`, {
    method: 'POST',
    body: JSON.stringify({ using: 'class name', value: 'XCUIElementTypeButton' }),
  });
  console.log('Buttons count:', buttons.value?.length);
}

console.log('Waiting 3s for Profile screen...');
await new Promise(r => setTimeout(r, 3000));
await takeShot('live_phone_profile_screen_verified');

console.log('✅ Done!');
