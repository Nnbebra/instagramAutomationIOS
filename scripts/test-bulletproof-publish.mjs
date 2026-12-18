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
  console.log('--- STARTING BULLETPROOF PUBLICATION DRY-RUN TEST ---');
  const sRes = await req('/session', 'POST', {
    capabilities: { alwaysMatch: { bundleId: 'com.burbn.instagram' } },
  });
  const sid = sRes.sessionId || sRes.value?.sessionId;

  // 1. Restart Instagram to clear any stuck state
  console.log('1. Restarting Instagram...');
  await req(`/session/${sid}/wda/apps/terminate`, 'POST', { bundleId: 'com.burbn.instagram' }).catch(() => {});
  await new Promise(r => setTimeout(r, 1500));
  await req(`/session/${sid}/wda/apps/activate`, 'POST', { bundleId: 'com.burbn.instagram' });
  await new Promise(r => setTimeout(r, 4000));

  // 2. Open Profile Tab (x: 375, y: 705)
  console.log('2. Navigating to Profile Tab...');
  await tap(sid, 375, 705);
  await new Promise(r => setTimeout(r, 2500));
  await screenshot('dry_01_profile_tab');

  // 3. Tap Create (+) at top-left (x: 28, y: 60)
  console.log('3. Tapping Create (+)...');
  await tap(sid, 28, 60);
  await new Promise(r => setTimeout(r, 2500));
  await screenshot('dry_02_create_sheet');

  // 4. In "Создать" action sheet, tap "Публикация" (row 3 at y: 655) or "Видео Reels"
  console.log('4. Tapping "Публикация" (row 3 at x: 150, y: 655)...');
  await tap(sid, 150, 655);
  await new Promise(r => setTimeout(r, 3000));
  await screenshot('dry_03_gallery_opened');

  // 5. Select queued video from gallery (e.g. cell at col 3 row 2 in grid: x: 345, y: 530)
  console.log('5. Selecting video cell at (345, 530)...');
  await tap(sid, 345, 530);
  await new Promise(r => setTimeout(r, 2000));
  await screenshot('dry_04_video_selected');

  // 6. Tap "Далее" at top-right (x: 372, y: 28)
  console.log('6. Tapping top-right "Далее" at (372, 28)...');
  await tap(sid, 372, 28);
  await new Promise(r => setTimeout(r, 3500));
  await screenshot('dry_05_editor_screen');

  // 7. Tap "Далее" at top-right (x: 372, y: 28) to advance to Share screen
  console.log('7. Tapping "Далее" on Editor screen at (372, 28)...');
  await tap(sid, 372, 28);
  await new Promise(r => setTimeout(r, 3500));
  await screenshot('dry_06_share_screen');

  // 8. Dismiss cleanly by tapping Back (<) at (28, 28) twice
  console.log('8. Returning back to clean state...');
  await tap(sid, 28, 28);
  await new Promise(r => setTimeout(r, 1500));
  // If "Сбросить публикацию?" modal appears, tap "Сбросить" (x: 207, y: 400)
  await tap(sid, 207, 400);
  await new Promise(r => setTimeout(r, 1500));

  console.log('--- TEST COMPLETE ---');
}

run().catch(console.error);
