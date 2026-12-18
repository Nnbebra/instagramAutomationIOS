import path from 'node:path';
import fs from 'node:fs';

const outDir = 'C:/Users/hi Maxim/.gemini/antigravity-ide/brain/bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18/.tempmediaStorage';

async function req(path, method = 'GET', body = null) {
  const res = await fetch(`http://127.0.0.1:8100${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : null,
  });
  return res.json();
}

async function run() {
  const sessionRes = await req('/session', 'POST', {
    capabilities: { alwaysMatch: { bundleId: 'com.burbn.instagram' } },
  });
  const sid = sessionRes.sessionId || sessionRes.value?.sessionId;
  console.log('Session ID:', sid);

  console.log('Tapping Reels icon (2nd tab) with active session...');
  await req(`/session/${sid}/wda/tap/nil`, 'POST', { x: 124, y: 705 });
  await new Promise(r => setTimeout(r, 2500));

  const json = await req('/screenshot');
  const buf = Buffer.from(json.value, 'base64');
  const filepath = path.join(outDir, 'live_11_reels_active_session.png');
  fs.writeFileSync(filepath, buf);
  console.log('Saved: live_11_reels_active_session.png');
}

run().catch(console.error);
