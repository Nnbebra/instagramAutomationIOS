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

  // 1. Restart Instagram cleanly
  console.log('Terminating and reactivating Instagram...');
  await req(`/session/${sid}/wda/apps/terminate`, 'POST', { bundleId: 'com.burbn.instagram' }).catch(() => {});
  await new Promise(r => setTimeout(r, 1500));
  await req(`/session/${sid}/wda/apps/activate`, 'POST', { bundleId: 'com.burbn.instagram' });
  await new Promise(r => setTimeout(r, 4000));

  // 2. Open Gallery via Profile -> (+) -> Видео Reels OR Home (+)
  console.log('Tapping Create (+) at top left (22, 60)...');
  await req(`/session/${sid}/actions`, 'POST', {
    actions: [{
      type: 'pointer', id: 'tap_plus', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 22, y: 60 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 150 },
        { type: 'pointerUp', button: 0 },
      ],
    }],
  });
  await new Promise(r => setTimeout(r, 2500));

  const json1 = await req('/screenshot');
  fs.writeFileSync('C:/Users/hi Maxim/.gemini/antigravity-ide/brain/bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18/.tempmediaStorage/step1_gallery_open.png', Buffer.from(json1.value, 'base64'));
  console.log('Saved step1_gallery_open.png');

  // 3. In Gallery, swipe bottom mode pill from "ПУБЛИКАЦИЯ" to "ВИДЕО REELS" (drag left at y = 705)
  console.log('Switching bottom mode pill to ВИДЕО REELS...');
  await req(`/session/${sid}/actions`, 'POST', {
    actions: [{
      type: 'pointer', id: 'swipe_mode', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 300, y: 705 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerMove', duration: 300, x: 100, y: 705 },
        { type: 'pointerUp', button: 0 },
      ],
    }],
  });
  await new Promise(r => setTimeout(r, 2000));

  const json2 = await req('/screenshot');
  fs.writeFileSync('C:/Users/hi Maxim/.gemini/antigravity-ide/brain/bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18/.tempmediaStorage/step2_reels_mode.png', Buffer.from(json2.value, 'base64'));
  console.log('Saved step2_reels_mode.png');
}

run().catch(console.error);
