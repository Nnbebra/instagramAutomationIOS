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
  return new Promise((r) => setTimeout(r, ms));
}

async function tapCoords(sessionId, x, y, duration = 80) {
  await req(`/session/${sessionId}/actions`, 'POST', {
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
  await req(`/session/${sessionId}/actions`, 'DELETE').catch(() => {});
}

async function main() {
  const st = await req('/status');
  let sid = st.sessionId;
  if (!sid) {
    const sRes = await req('/session', 'POST', { capabilities: {} });
    sid = sRes.sessionId;
  }
  console.log('Session:', sid);

  // 1. Wake
  console.log('1. Pressing Home button...');
  await req(`/session/${sid}/wda/pressButton`, 'POST', { name: 'home' });
  await sleep(1000);

  // 2. Tap notification
  console.log('2. Finding and clicking notification...');
  const notifEls = await req(`/session/${sid}/elements`, 'POST', {
    using: 'class name',
    value: 'XCUIElementTypeButton',
  });
  for (const b of notifEls.value || []) {
    const id = b['element-6066-11e4-a52e-4f735466cecf'] || b.ELEMENT;
    const txt = (await req(`/session/${sid}/element/${id}/text`)).value || '';
    if (txt.toUpperCase().includes('TIKTOK') || txt.toUpperCase().includes('INSTAGRAM') || txt.toUpperCase().includes('TELEGRAM')) {
      console.log('Clicking notification:', txt.slice(0, 30));
      await req(`/session/${sid}/element/${id}/click`, 'POST', {});
      break;
    }
  }
  await sleep(1500);

  // 3. Find and click "Код-пароль"
  console.log('3. Finding and clicking "Код-пароль"...');
  const btns = await req(`/session/${sid}/elements`, 'POST', {
    using: 'class name',
    value: 'XCUIElementTypeButton',
  });
  for (const b of btns.value || []) {
    const id = b['element-6066-11e4-a52e-4f735466cecf'] || b.ELEMENT;
    const txt = (await req(`/session/${sid}/element/${id}/text`)).value || '';
    if (txt.includes('Код') || txt.toLowerCase().includes('passcode')) {
      console.log('Clicking passcode button:', txt);
      await req(`/session/${sid}/element/${id}/click`, 'POST', {});
      break;
    }
  }
  await sleep(1500);

  // 4. Check SecureTextField
  const secEls = await req(`/session/${sid}/elements`, 'POST', {
    using: 'class name',
    value: 'XCUIElementTypeSecureTextField',
  });
  const secId = secEls.value?.[0]?.[Object.keys(secEls.value[0])[0]];
  console.log('SecureTextField ID:', secId);

  const getSecVal = async () => {
    if (!secId) return 'NO_SEC_ID';
    const attr = await req(`/session/${sid}/element/${secId}/attribute/value`);
    return attr.value;
  };

  console.log('Initial value:', await getSecVal());

  // 5. Find keys
  const keys = await req(`/session/${sid}/elements`, 'POST', {
    using: 'class name',
    value: 'XCUIElementTypeKey',
  });
  console.log('Found keys count:', keys.value?.length);

  let key6 = null;
  for (const k of keys.value || []) {
    const kid = k['element-6066-11e4-a52e-4f735466cecf'] || k.ELEMENT;
    const name = (await req(`/session/${sid}/element/${kid}/text`)).value;
    if (name === '6') key6 = kid;
  }

  // Test clickElement on key '6'
  if (key6) {
    console.log('Testing clickElement on key 6...');
    const res = await req(`/session/${sid}/element/${key6}/click`, 'POST', {});
    console.log('Click result:', res);
    await sleep(600);
    console.log('Value after clickElement(6):', await getSecVal());
  }

  // Test coordinate tap on key '4' (92, 367)
  console.log('Testing tapCoords on key 4 at (92, 367)...');
  await tapCoords(sid, 92, 367);
  await sleep(600);
  console.log('Value after tapCoords(4):', await getSecVal());

  // Check rect of key 6 to see its actual bounds!
  if (key6) {
    const rect = await req(`/session/${sid}/element/${key6}/rect`);
    console.log('Rect of key 6:', rect);
  }
}

main().catch(console.error);
