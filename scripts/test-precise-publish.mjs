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

  console.log('1. Restarting Instagram...');
  await req(`/session/${sid}/wda/apps/terminate`, 'POST', { bundleId: 'com.burbn.instagram' }).catch(() => {});
  await new Promise(r => setTimeout(r, 1500));
  await req(`/session/${sid}/wda/apps/activate`, 'POST', { bundleId: 'com.burbn.instagram' });
  await new Promise(r => setTimeout(r, 4000));

  // 2. Open Profile Tab
  console.log('2. Navigating to Profile Tab (x: 375, y: 705)...');
  await tap(sid, 375, 705);
  await new Promise(r => setTimeout(r, 2500));

  // 3. Tap Create (+) at top-left (22, 60)
  console.log('3. Tapping Create (+)...');
  await tap(sid, 22, 60);
  await new Promise(r => setTimeout(r, 2500));

  // 4. Find and click "Публикация" or "Видео Reels" element
  console.log('4. Finding and clicking "Публикация" cell in action sheet...');
  // Tap Row 3 ("Публикация") at x: 200, y: 590 pt
  await tap(sid, 200, 590);
  await new Promise(r => setTimeout(r, 3000));
  await screenshot('dry2_03_gallery_opened');

  // 5. Select video cell (e.g. 4th cell in grid: x: 100, y: 520)
  console.log('5. Selecting video cell at (100, 520)...');
  await tap(sid, 100, 520);
  await new Promise(r => setTimeout(r, 2000));
  await screenshot('dry2_04_video_selected');

  // 6. Tap "Далее" at top-right (x: 372, y: 28)
  console.log('6. Tapping top-right "Далее" at (372, 28)...');
  await tap(sid, 372, 28);
  await new Promise(r => setTimeout(r, 3500));
  await screenshot('dry2_05_editor_screen');

  // 7. Tap "Далее" at top-right (x: 372, y: 28) to advance to Share screen
  console.log('7. Tapping "Далее" on Editor screen at (372, 28)...');
  await tap(sid, 372, 28);
  await new Promise(r => setTimeout(r, 3500));
  await screenshot('dry2_06_share_screen');

  // 8. Return back cleanly
  console.log('8. Returning back to clean state...');
  await tap(sid, 25, 28);
  await new Promise(r => setTimeout(r, 1500));
  await tap(sid, 207, 400); // Discard if prompt
  await new Promise(r => setTimeout(r, 1500));

  console.log('--- TEST COMPLETE ---');
}

run().catch(console.error);
