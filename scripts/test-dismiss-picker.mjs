import fs from 'node:fs';

async function req(p, method = 'GET', body = null) {
  const res = await fetch(`http://127.0.0.1:8100${p}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : null,
  });
  return res.json();
}

async function run() {
  const sRes = await req('/session', 'POST', {
    capabilities: { alwaysMatch: { bundleId: 'com.burbn.instagram' } },
  });
  const sid = sRes.sessionId || sRes.value?.sessionId;

  console.log('Tapping X at top left (28, 30) to close picker...');
  await req(`/session/${sid}/actions`, 'POST', {
    actions: [{
      type: 'pointer', id: 'touch_close', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 28, y: 30 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 150 },
        { type: 'pointerUp', button: 0 },
      ],
    }],
  });
  console.log('Done.');
}

run().catch(console.error);
