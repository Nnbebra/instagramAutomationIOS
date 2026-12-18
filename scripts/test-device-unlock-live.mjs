import { writeFile } from 'node:fs/promises';

const WDA_URL = 'http://127.0.0.1:8100';

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function request(pathUrl, method = 'GET', body = null) {
  const url = `${WDA_URL}${pathUrl}`;
  const opts = {
    method,
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(15_000),
  };
  if (body) opts.body = JSON.stringify(body);
  const res = await fetch(url, opts);
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text, status: res.status };
  }
}

async function main() {
  const status = await request('/status');
  let sessionId = status.sessionId;
  if (!sessionId) {
    const res = await request('/session', 'POST', {
      capabilities: { alwaysMatch: { platformName: 'iOS', udid: '28524b0cfd99874281c1f9cc998870c9f4137c2c' } },
    });
    sessionId = res.sessionId || res.value?.sessionId;
  }
  console.log('Session ID:', sessionId);

  console.log('1. Pressing Home button...');
  await request(`/session/${sessionId}/wda/pressButton`, 'POST', { name: 'home' });
  await sleep(1000);

  let ss = await request(`/session/${sessionId}/screenshot`);
  if (ss.value) await writeFile('artifacts/debug_01_wake.png', Buffer.from(ss.value, 'base64'));

  console.log('2. Tapping notification at (200, 360) via /wda/tap/0...');
  const tap1 = await request(`/session/${sessionId}/wda/tap/0`, 'POST', { x: 200, y: 360 });
  console.log('Tap 1 result:', tap1);
  await sleep(1500);

  ss = await request(`/session/${sessionId}/screenshot`);
  if (ss.value) await writeFile('artifacts/debug_02_after_notif.png', Buffer.from(ss.value, 'base64'));

  console.log('3. Tapping "Код-пароль" at (207, 440) via /wda/tap/0...');
  const tap2 = await request(`/session/${sessionId}/wda/tap/0`, 'POST', { x: 207, y: 440 });
  console.log('Tap 2 result:', tap2);
  await sleep(1500);

  ss = await request(`/session/${sessionId}/screenshot`);
  if (ss.value) await writeFile('artifacts/debug_03_after_passcode_btn.png', Buffer.from(ss.value, 'base64'));

  // Also query elements to see what is on screen
  const keys = await request(`/session/${sessionId}/elements`, 'POST', {
    using: 'class name',
    value: 'XCUIElementTypeKey',
  });
  console.log('XCUIElementTypeKey elements count:', keys.value?.length || 0);

  const buttons = await request(`/session/${sessionId}/elements`, 'POST', {
    using: 'class name',
    value: 'XCUIElementTypeButton',
  });
  console.log('XCUIElementTypeButton count:', buttons.value?.length || 0);
  if (buttons.value?.length) {
    for (const b of buttons.value.slice(0, 15)) {
      const id = b['element-6066-11e4-a52e-4f735466cecf'] || b.ELEMENT;
      const text = await request(`/session/${sessionId}/element/${id}/text`);
      console.log('Button:', id, '-> text:', text.value);
    }
  }
}

main().catch(console.error);
