import { writeFile } from 'node:fs/promises';

const WDA = 'http://127.0.0.1:8100';

async function req(path, method = 'GET', body = null) {
  const res = await fetch(WDA + path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : null,
  });
  return res.json().catch(() => ({}));
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function main() {
  const st = await req('/status');
  const sid = st.sessionId;

  // 1. Wake
  console.log('1. Wake with Home...');
  await req(`/session/${sid}/wda/pressButton`, 'POST', { name: 'home' });
  await sleep(1000);

  // 2. Swipe up to reveal Notification Center
  console.log('2. Swipe up to reveal notifications...');
  await req(`/session/${sid}/actions`, 'POST', {
    actions: [{
      type: 'pointer',
      id: 'swipe-nc',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 207, y: 650 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerMove', duration: 250, x: 207, y: 200 },
        { type: 'pointerUp', button: 0 },
      ],
    }],
  });
  await req(`/session/${sid}/actions`, 'DELETE').catch(() => {});
  await sleep(1200);

  // 3. Find any notification button
  console.log('3. Finding notification button...');
  const btns = await req(`/session/${sid}/elements`, 'POST', {
    using: 'class name',
    value: 'XCUIElementTypeButton',
  });

  let notifClicked = false;
  for (const b of (btns.value || [])) {
    const id = b['element-6066-11e4-a52e-4f735466cecf'] || b.ELEMENT;
    const txt = (await req(`/session/${sid}/element/${id}/text`)).value || '';
    const upper = txt.toUpperCase();
    if (upper.includes('WALLAPOP') || upper.includes('DISCORD') || upper.includes('DUOLINGO') || upper.includes('INSTAGRAM') || upper.includes('TIKTOK') || upper.includes('TELEGRAM')) {
      console.log('Clicking notification:', txt.slice(0, 30));
      await req(`/session/${sid}/element/${id}/click`, 'POST', {});
      notifClicked = true;
      break;
    }
  }

  if (!notifClicked) {
    console.log('No specific notification found, clicking first button with length > 20...');
    for (const b of (btns.value || [])) {
      const id = b['element-6066-11e4-a52e-4f735466cecf'] || b.ELEMENT;
      const txt = (await req(`/session/${sid}/element/${id}/text`)).value || '';
      if (txt.length > 20 && !txt.includes('Очистить')) {
        console.log('Clicking fallback notification:', txt.slice(0, 30));
        await req(`/session/${sid}/element/${id}/click`, 'POST', {});
        notifClicked = true;
        break;
      }
    }
  }
  await sleep(1500);

  // 4. Click "Код-пароль"
  console.log('4. Finding "Код-пароль" button...');
  const btnsPass = await req(`/session/${sid}/elements`, 'POST', {
    using: 'class name',
    value: 'XCUIElementTypeButton',
  });
  for (const b of (btnsPass.value || [])) {
    const id = b['element-6066-11e4-a52e-4f735466cecf'] || b.ELEMENT;
    const txt = (await req(`/session/${sid}/element/${id}/text`)).value || '';
    if (txt.includes('Код') || txt.toLowerCase().includes('passcode')) {
      console.log('Clicking passcode button:', txt);
      await req(`/session/${sid}/element/${id}/click`, 'POST', {});
      break;
    }
  }
  await sleep(1500);

  // 5. Index keys
  const keys = await req(`/session/${sid}/elements`, 'POST', {
    using: 'class name',
    value: 'XCUIElementTypeKey',
  });
  console.log('Found keys count:', keys.value?.length || 0);

  const keyMap = {};
  for (const k of (keys.value || [])) {
    const id = k['element-6066-11e4-a52e-4f735466cecf'] || k.ELEMENT;
    const name = (await req(`/session/${sid}/element/${id}/text`)).value;
    if (name) keyMap[name] = id;
  }
  console.log('Key map keys:', Object.keys(keyMap));

  // 6. Enter passcode 635026
  console.log('6. Typing passcode 635026...');
  for (const d of '635026'.split('')) {
    if (keyMap[d]) {
      await req(`/session/${sid}/element/${keyMap[d]}/click`, 'POST', {});
    }
    await sleep(350);
  }

  await sleep(2000);

  const lockCheck = await req('/wda/locked');
  console.log('Lock check after passcode:', lockCheck.value);

  const ss = await req(`/session/${sid}/screenshot`);
  await writeFile('/home/manavoid228/traficAutomationSoftware/artifacts/swipe_flow_result.png', Buffer.from(ss.value, 'base64'));
}

main().catch(console.error);
