import fs from 'node:fs';

const outDir = 'C:/Users/hi Maxim/.gemini/antigravity-ide/brain/bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18/.tempmediaStorage';

async function req(p, method = 'GET', body = null) {
  const res = await fetch(`http://127.0.0.1:8100${p}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : null,
  });
  return res.json();
}

async function tap(sid, x, y, dur = 120) {
  await req(`/session/${sid}/actions`, 'POST', {
    actions: [{
      type: 'pointer', id: `tap_${Math.round(x)}_${Math.round(y)}`, parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(x), y: Math.round(y) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: dur },
        { type: 'pointerUp', button: 0 },
      ],
    }],
  });
}

async function screenshot(name) {
  const json = await req('/screenshot');
  fs.writeFileSync(`${outDir}/${name}.png`, Buffer.from(json.value, 'base64'));
  console.log(`Saved ${name}.png`);
}

async function run() {
  const sRes = await req('/session', 'POST', {
    capabilities: { alwaysMatch: { bundleId: 'com.burbn.instagram' } },
  });
  const sid = sRes.sessionId || sRes.value?.sessionId;

  console.log('Tapping Далее -> on Audio sheet (355, 705)...');
  await tap(sid, 355, 705);
  await new Promise(r => setTimeout(r, 3500));
  await screenshot('full_03_after_audio');

  console.log('Tapping Далее -> on Editor if present (355, 705)...');
  await tap(sid, 355, 705);
  await new Promise(r => setTimeout(r, 3500));
  await screenshot('full_04_share_final');
}

run().catch(console.error);
