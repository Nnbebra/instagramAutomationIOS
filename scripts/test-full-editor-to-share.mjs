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
  console.log('--- TESTING FULL CHAIN FROM GALLERY TO SHARE SCREEN ---');
  const sRes = await req('/session', 'POST', {
    capabilities: { alwaysMatch: { bundleId: 'com.burbn.instagram' } },
  });
  const sid = sRes.sessionId || sRes.value?.sessionId;

  // 1. Open Create (+) from Profile
  console.log('1. Tapping Create (+)...');
  await tap(sid, 22, 60);
  await new Promise(r => setTimeout(r, 2000));

  // 2. Tap "Публикация" (row 3 at y: 486)
  console.log('2. Tapping "Публикация" in action sheet...');
  await tap(sid, 200, 486);
  await new Promise(r => setTimeout(r, 2500));

  // 3. Select video cell in gallery
  console.log('3. Selecting video cell at (x: 345, y: 530)...');
  await tap(sid, 345, 530);
  await new Promise(r => setTimeout(r, 1500));

  // 4. Tap "Далее" at top-right (x: 372, y: 28)
  console.log('4. Tapping "Далее" (top-right)...');
  await tap(sid, 372, 28);
  await new Promise(r => setTimeout(r, 3000));
  await screenshot('full_01_editor_screen');

  // 5. Tap blue "Далее ->" at bottom-right (x: 355, y: 705)
  console.log('5. Tapping bottom-right "Далее ->" at (355, 705)...');
  await tap(sid, 355, 705);
  await new Promise(r => setTimeout(r, 4000));
  await screenshot('full_02_share_screen');

  // 6. Return back cleanly
  console.log('6. Returning back cleanly...');
  await tap(sid, 25, 28);
  await new Promise(r => setTimeout(r, 1500));
  await tap(sid, 207, 400); // Discard modal tap
  await new Promise(r => setTimeout(r, 1000));
  await tap(sid, 25, 28);
  await new Promise(r => setTimeout(r, 1000));

  console.log('--- FULL CHAIN SUCCESS ---');
}

run().catch(console.error);
