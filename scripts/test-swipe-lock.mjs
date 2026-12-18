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
  const sid = st.sessionId;

  // Wake
  console.log('1. Pressing home...');
  await req(`/session/${sid}/wda/pressButton`, 'POST', { name: 'home' });
  await new Promise(r => setTimeout(r, 1000));

  // Screenshot after wake
  let ss = await req(`/session/${sid}/screenshot`);
  await writeFile('/home/manavoid228/traficAutomationSoftware/artifacts/swipe_01_wake.png', Buffer.from(ss.value, 'base64'));

  // Swipe up
  console.log('2. Swiping up...');
  await req(`/session/${sid}/actions`, 'POST', {
    actions: [{
      type: 'pointer',
      id: 'swipe-test',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 207, y: 700 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerMove', duration: 300, x: 207, y: 150 },
        { type: 'pointerUp', button: 0 },
      ],
    }],
  });
  await req(`/session/${sid}/actions`, 'DELETE').catch(() => {});
  await new Promise(r => setTimeout(r, 1000));

  ss = await req(`/session/${sid}/screenshot`);
  await writeFile('/home/manavoid228/traficAutomationSoftware/artifacts/swipe_02_after_swipe.png', Buffer.from(ss.value, 'base64'));

  // What elements are present?
  const keys = await req(`/session/${sid}/elements`, 'POST', { using: 'class name', value: 'XCUIElementTypeKey' });
  console.log('Keys count after swipe:', keys.value?.length || 0);

  const btns = await req(`/session/${sid}/elements`, 'POST', { using: 'class name', value: 'XCUIElementTypeButton' });
  console.log('Buttons count after swipe:', btns.value?.length || 0);
  for (const b of (btns.value || [])) {
    const id = b['element-6066-11e4-a52e-4f735466cecf'] || b.ELEMENT;
    const txt = (await req(`/session/${sid}/element/${id}/text`)).value;
    console.log('  Button:', id, JSON.stringify(txt));
  }
}

main().catch(console.error);
