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

async function getOrCreateSession() {
  const status = await request('/status');
  if (status.sessionId) return status.sessionId;
  const res = await request('/session', 'POST', {
    capabilities: {
      alwaysMatch: {
        platformName: 'iOS',
        'appium:automationName': 'XCUITest',
        udid: '28524b0cfd99874281c1f9cc998870c9f4137c2c',
      },
    },
  });
  return res.sessionId || res.value?.sessionId;
}

async function clickElement(sessionId, elId) {
  return request(`/session/${sessionId}/element/${elId}/click`, 'POST', {});
}

async function main() {
  const sessionId = await getOrCreateSession();
  console.log('[Native Unlock] Session:', sessionId);

  const initialLock = await request(`/session/${sessionId}/wda/locked`);
  console.log('[Native Unlock] Initial locked state:', initialLock.value);
  if (initialLock.value === false) {
    console.log('[Native Unlock] Phone is already unlocked!');
    return;
  }

  // 1. Wake screen
  console.log('[Native Unlock] 1. Waking screen with Home button...');
  await request(`/session/${sessionId}/wda/pressButton`, 'POST', { name: 'home' });
  await sleep(1000);

  // Take screenshot
  let ss = await request(`/session/${sessionId}/screenshot`);
  if (ss.value) await writeFile('artifacts/native_01_wake.png', Buffer.from(ss.value, 'base64'));

  // 2. Find notification button to trigger passcode prompt
  console.log('[Native Unlock] 2. Looking for NotificationCell or any notification button...');
  const notifs = await request(`/session/${sessionId}/elements`, 'POST', {
    using: '-ios predicate string',
    value: 'name CONTAINS[c] "NotificationCell" OR label CONTAINS[c] "TELEGRAM" OR label CONTAINS[c] "INSTAGRAM" OR label CONTAINS[c] "TIKTOK"',
  });
  console.log('[Native Unlock] Notifications found:', notifs.value?.length || 0);

  if (notifs.value?.length) {
    const notifId = notifs.value[0]['element-6066-11e4-a52e-4f735466cecf'] || notifs.value[0].ELEMENT;
    console.log('[Native Unlock] Clicking notification:', notifId);
    await clickElement(sessionId, notifId);
    await sleep(1500);
  } else {
    // If no notification, press home a 2nd time or tap center
    console.log('[Native Unlock] No notification elements found, pressing Home 2nd time...');
    await request(`/session/${sessionId}/wda/pressButton`, 'POST', { name: 'home' });
    await sleep(1500);
  }

  ss = await request(`/session/${sessionId}/screenshot`);
  if (ss.value) await writeFile('artifacts/native_02_after_notif_click.png', Buffer.from(ss.value, 'base64'));

  // 3. Look for "Код‑пароль" / "Passcode" button
  console.log('[Native Unlock] 3. Looking for "Код‑пароль" button...');
  const passcodeBtn = await request(`/session/${sessionId}/element`, 'POST', {
    using: '-ios predicate string',
    value: 'name CONTAINS "Код" OR label CONTAINS "Код" OR name CONTAINS[c] "Passcode" OR label CONTAINS[c] "Passcode"',
  });

  if (passcodeBtn.value && !passcodeBtn.value.error) {
    const btnId = passcodeBtn.value['element-6066-11e4-a52e-4f735466cecf'] || passcodeBtn.value.ELEMENT;
    console.log('[Native Unlock] Found "Код‑пароль" button! Clicking:', btnId);
    await clickElement(sessionId, btnId);
    await sleep(1500);
  } else {
    console.log('[Native Unlock] "Код‑пароль" button not found by predicate.');
  }

  ss = await request(`/session/${sessionId}/screenshot`);
  if (ss.value) await writeFile('artifacts/native_03_keypad.png', Buffer.from(ss.value, 'base64'));

  // 4. Enter digits for passcode [649153]
  console.log(`[Native Unlock] 4. Entering passcode [${PASSCODE}] digits...`);
  // Calibrated coordinates fallback for iPhone 7 Plus
  const KEYPAD_COORDS = {
    '1': { x: 104, y: 265 },
    '2': { x: 207, y: 265 },
    '3': { x: 310, y: 265 },
    '4': { x: 104, y: 365 },
    '5': { x: 207, y: 365 },
    '6': { x: 310, y: 365 },
    '7': { x: 104, y: 465 },
    '8': { x: 207, y: 465 },
    '9': { x: 310, y: 465 },
    '0': { x: 207, y: 565 },
  };

  for (const digit of PASSCODE.split('')) {
    let tapped = false;
    try {
      const keyEl = await request(`/session/${sessionId}/element`, 'POST', {
        using: '-ios predicate string',
        value: `name == "${digit}" OR label == "${digit}"`,
      });
      if (keyEl.value && !keyEl.value.error) {
        const keyId = keyEl.value['element-6066-11e4-a52e-4f735466cecf'] || keyEl.value.ELEMENT;
        await clickElement(sessionId, keyId);
        console.log(`  -> Clicked digit '${digit}' via element`);
        tapped = true;
      }
    } catch {}

    if (!tapped) {
      const pt = KEYPAD_COORDS[digit];
      console.log(`  -> Tapping digit '${digit}' via coords (${pt.x}, ${pt.y})`);
      await request(`/session/${sessionId}/actions`, 'POST', {
        actions: [{
          type: 'pointer',
          id: `digit-${digit}`,
          parameters: { pointerType: 'touch' },
          actions: [
            { type: 'pointerMove', duration: 0, x: pt.x, y: pt.y },
            { type: 'pointerDown', button: 0 },
            { type: 'pause', duration: 60 },
            { type: 'pointerUp', button: 0 },
          ],
        }],
      });
      await request(`/session/${sessionId}/actions`, 'DELETE');
    }
    await sleep(350);
  }

  console.log('[Native Unlock] Waiting 2s for unlock animation...');
  await sleep(2000);

  // 5. Press Home to go to SpringBoard
  await request(`/session/${sessionId}/wda/pressButton`, 'POST', { name: 'home' });
  await sleep(1500);

  ss = await request(`/session/${sessionId}/screenshot`);
  if (ss.value) await writeFile('artifacts/native_04_final.png', Buffer.from(ss.value, 'base64'));

  // 6. Verify lock state
  const finalLock = await request(`/session/${sessionId}/wda/locked`);
  console.log('[Native Unlock] Final locked state:', finalLock.value);
  if (finalLock.value === false) {
    console.log('🎉🎉🎉 SUCCESS: PHONE UNLOCKED! 🎉🎉🎉');
  } else {
    console.log('❌ Failed: Phone is still locked.');
  }
}

main().catch(console.error);
