import { writeFile } from 'node:fs/promises';

const WDA_URL = 'http://127.0.0.1:8100';
const PASSCODE = '649153';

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

async function tapCoords(sessionId, x, y, duration = 60) {
  await request(`/session/${sessionId}/actions`, 'POST', {
    actions: [{
      type: 'pointer',
      id: `tap-${Math.round(x)}-${Math.round(y)}`,
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(x), y: Math.round(y) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration },
        { type: 'pointerUp', button: 0 },
      ],
    }],
  });
  await request(`/session/${sessionId}/actions`, 'DELETE').catch(() => {});
}

async function clickElement(sessionId, elId) {
  return request(`/session/${sessionId}/element/${elId}/click`, 'POST', {});
}

async function main() {
  const status = await request('/status');
  let sessionId = status.sessionId;
  if (!sessionId) {
    const res = await request('/session', 'POST', {
      capabilities: {
        alwaysMatch: {
          platformName: 'iOS',
          'appium:automationName': 'XCUITest',
          udid: '28524b0cfd99874281c1f9cc998870c9f4137c2c',
        },
      },
    });
    sessionId = res.sessionId || res.value?.sessionId;
  }
  console.log('[Exact Unlock] Session:', sessionId);

  // 1. Wake screen
  console.log('[Exact Unlock] Step 1: Waking screen with Home button...');
  await request(`/session/${sessionId}/wda/pressButton`, 'POST', { name: 'home' });
  await sleep(1000);

  // 2. Find notification button or tap notification area
  console.log('[Exact Unlock] Step 2: Triggering notification tap...');
  const buttons = await request(`/session/${sessionId}/elements`, 'POST', {
    using: 'class name',
    value: 'XCUIElementTypeButton',
  });

  let notifClicked = false;
  if (buttons.value?.length) {
    for (const b of buttons.value) {
      const id = b['element-6066-11e4-a52e-4f735466cecf'] || b.ELEMENT;
      const textRes = await request(`/session/${sessionId}/element/${id}/text`);
      const label = (textRes.value || '').toUpperCase();
      if (label.includes('TIKTOK') || label.includes('INSTAGRAM') || label.includes('TELEGRAM')) {
        console.log(`[Exact Unlock] Clicking notification button (${label.slice(0, 30)}...):`, id);
        await clickElement(sessionId, id);
        notifClicked = true;
        break;
      }
    }
  }

  if (!notifClicked) {
    console.log('[Exact Unlock] Fallback: tapping notification coords (200, 200)...');
    await tapCoords(sessionId, 200, 200);
  }
  await sleep(1500);

  // 3. Click "Код‑пароль" button
  console.log('[Exact Unlock] Step 3: Looking for "Код‑пароль" button...');
  const buttonsAfterNotif = await request(`/session/${sessionId}/elements`, 'POST', {
    using: 'class name',
    value: 'XCUIElementTypeButton',
  });

  let passcodeClicked = false;
  if (buttonsAfterNotif.value?.length) {
    for (const b of buttonsAfterNotif.value) {
      const id = b['element-6066-11e4-a52e-4f735466cecf'] || b.ELEMENT;
      const textRes = await request(`/session/${sessionId}/element/${id}/text`);
      const text = textRes.value || '';
      if (text.includes('Код') || text.toLowerCase().includes('passcode')) {
        console.log('[Exact Unlock] Found "Код‑пароль" button! Clicking:', id);
        await clickElement(sessionId, id);
        passcodeClicked = true;
        break;
      }
    }
  }

  if (!passcodeClicked) {
    console.log('[Exact Unlock] Fallback: tapping "Код‑пароль" coords (207, 440)...');
    await tapCoords(sessionId, 207, 440);
  }
  await sleep(1500);

  // 4. Find all XCUIElementTypeKey elements!
  console.log('[Exact Unlock] Step 4: Finding XCUIElementTypeKey keypad elements...');
  const keyEls = await request(`/session/${sessionId}/elements`, 'POST', {
    using: 'class name',
    value: 'XCUIElementTypeKey',
  });

  console.log(`[Exact Unlock] Found ${keyEls.value?.length || 0} XCUIElementTypeKey elements!`);
  const keyMap = {};
  if (keyEls.value?.length) {
    for (const k of keyEls.value) {
      const id = k['element-6066-11e4-a52e-4f735466cecf'] || k.ELEMENT;
      const nameRes = await request(`/session/${sessionId}/element/${id}/text`);
      const name = nameRes.value;
      if (name) {
        keyMap[name] = id;
      }
    }
  }
  console.log('[Exact Unlock] Key map:', Object.keys(keyMap));

  // Fallback coordinates if elements couldn't be indexed:
  const KEYPAD_COORDS = {
    '1': { x: 92, y: 270 },
    '2': { x: 207, y: 270 },
    '3': { x: 322, y: 270 },
    '4': { x: 92, y: 367 },
    '5': { x: 207, y: 367 },
    '6': { x: 322, y: 367 },
    '7': { x: 92, y: 465 },
    '8': { x: 207, y: 465 },
    '9': { x: 322, y: 465 },
    '0': { x: 207, y: 562 },
  };

  // 5. Enter digits for passcode 649153
  console.log(`[Exact Unlock] Step 5: Typing passcode digits [${PASSCODE}]...`);
  for (const digit of PASSCODE.split('')) {
    if (keyMap[digit]) {
      const clickRes = await clickElement(sessionId, keyMap[digit]);
      console.log(`  -> Clicked native key '${digit}' (${keyMap[digit]}) result:`, clickRes);
    } else {
      const pt = KEYPAD_COORDS[digit];
      console.log(`  -> Tapping coordinate for '${digit}' (${pt.x}, ${pt.y})`);
      await tapCoords(sessionId, pt.x, pt.y);
    }
    await sleep(400);
  }

  console.log('[Exact Unlock] Step 6: Waiting 2.5s for iOS unlock transition...');
  await sleep(2500);

  const ssFinal = await request(`/session/${sessionId}/screenshot`);
  if (ssFinal.value) await writeFile('artifacts/flow_success_proof.png', Buffer.from(ssFinal.value, 'base64'));

  const lockCheck = await request(`/session/${sessionId}/wda/locked`);
  console.log('[Exact Unlock] Final lock state:', lockCheck.value);

  if (lockCheck.value === false) {
    console.log('🎉🎉🎉 SUCCESS: PHONE UNLOCKED COMPLETELY (locked = false)! 🎉🎉🎉');
  } else {
    console.log('❌ Still locked.');
  }
}

main().catch(console.error);
