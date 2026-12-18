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

async function main() {
  const st = await req('/status');
  let sid = st.sessionId;
  if (!sid) {
    const sRes = await req('/session', 'POST', { capabilities: {} });
    sid = sRes.sessionId;
  }

  // Wake screen (press home 1)
  console.log('Pressing Home (1st time to wake)...');
  await req(`/session/${sid}/wda/pressButton`, 'POST', { name: 'home' });
  await new Promise((r) => setTimeout(r, 1000));

  // Press home 2nd time
  console.log('Pressing Home (2nd time to trigger passcode)...');
  await req(`/session/${sid}/wda/pressButton`, 'POST', { name: 'home' });
  await new Promise((r) => setTimeout(r, 1000));

  const ss = await req(`/session/${sid}/screenshot`);
  if (ss.value) {
    await writeFile('/home/manavoid228/traficAutomationSoftware/artifacts/after_home2.png', Buffer.from(ss.value, 'base64'));
    console.log('Saved after_home2.png');
  }

  const keys = await req(`/session/${sid}/elements`, 'POST', {
    using: 'class name',
    value: 'XCUIElementTypeKey',
  });
  console.log('Key elements count after 2nd home:', keys.value?.length || 0);

  const texts = await req(`/session/${sid}/elements`, 'POST', {
    using: 'class name',
    value: 'XCUIElementTypeStaticText',
  });
  console.log('Texts:');
  for (const t of texts.value || []) {
    const tid = t['element-6066-11e4-a52e-4f735466cecf'] || t.ELEMENT;
    const txt = (await req(`/session/${sid}/element/${tid}/text`)).value;
    if (txt) console.log('  -', JSON.stringify(txt));
  }
}

main().catch(console.error);
