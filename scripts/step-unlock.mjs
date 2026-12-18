import { writeFile } from 'node:fs/promises';

const WDA = 'http://127.0.0.1:8100';
const PASSCODE = '635026';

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

  // 2. Click notification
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

  // 3. Click "Код-пароль"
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

  // 4. Secure field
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

  // 5. Index keys
  const keys = await req(`/session/${sid}/elements`, 'POST', {
    using: 'class name',
    value: 'XCUIElementTypeKey',
  });
  const keyMap = {};
  for (const k of keys.value || []) {
    const kid = k['element-6066-11e4-a52e-4f735466cecf'] || k.ELEMENT;
    const name = (await req(`/session/${sid}/element/${kid}/text`)).value;
    if (name) {
      keyMap[name] = kid;
      const rect = (await req(`/session/${sid}/element/${kid}/rect`)).value;
      console.log(`Key '${name}': id=${kid}, rect=${JSON.stringify(rect)}`);
    }
  }

  // 6. Enter passcode digits one by one
  console.log(`\nTyping passcode ${PASSCODE}...`);
  for (let i = 0; i < PASSCODE.length; i++) {
    const digit = PASSCODE[i];
    const kid = keyMap[digit];
    if (!kid) {
      console.error(`Key not found for digit ${digit}!`);
      continue;
    }
    console.log(`Step ${i + 1}: Clicking key '${digit}'...`);
    await req(`/session/${sid}/element/${kid}/click`, 'POST', {});
    await sleep(600);
    const val = await getSecVal();
    console.log(`  -> Value after digit ${i + 1} ('${digit}'):`, val);
  }

  // 7. Check post-passcode state
  console.log('\nChecking post-passcode state...');
  for (let wait = 1; wait <= 5; wait++) {
    await sleep(1000);
    const locked = await req(`/session/${sid}/wda/locked`);
    const activeApp = await req(`/session/${sid}/wda/activeAppInfo`);
    console.log(`After ${wait}s: locked=${locked.value}, activeApp=${activeApp.value?.bundleId || activeApp.value?.name}`);
    if (locked.value === false) {
      console.log('🎉 UNLOCKED!');
      break;
    }
  }

  const ss = await req(`/session/${sid}/screenshot`);
  if (ss.value) {
    await writeFile('artifacts/step_by_step_result.png', Buffer.from(ss.value, 'base64'));
    console.log('Saved artifacts/step_by_step_result.png');
  }
}

main().catch(console.error);
