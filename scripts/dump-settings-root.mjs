import fs from 'node:fs/promises';

async function main() {
  const base = 'http://127.0.0.1:8100';

  const statusRes = await fetch(`${base}/status`).then(r => r.json());
  let sid = statusRes.sessionId || statusRes.value?.sessionId;
  if (!sid) {
    const s = await fetch(`${base}/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        capabilities: {
          alwaysMatch: {
            platformName: 'iOS',
            'appium:automationName': 'XCUITest',
            udid: '28524b0cfd99874281c1f9cc998870c9f4137c2c',
          },
        },
      }),
    }).then(r => r.json());
    sid = s.sessionId || s.value?.sessionId;
  }

  // Terminate & launch
  await fetch(`${base}/session/${sid}/wda/apps/terminate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ bundleId: 'com.apple.Preferences' }),
  });
  await new Promise(r => setTimeout(r, 600));

  await fetch(`${base}/session/${sid}/wda/apps/launch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ bundleId: 'com.apple.Preferences' }),
  });
  await new Promise(r => setTimeout(r, 1200));

  // Get source
  const src = await fetch(`${base}/session/${sid}/source`).then(r => r.json());
  const xml = src.value || '';

  // Extract all cells
  const regex = /<XCUIElementTypeCell[^>]+name="([^"]+)"[^>]+x="([^"]+)"[^>]+y="([^"]+)"/g;
  let m;
  console.log('--- ROOT PREFERENCES CELLS ---');
  while ((m = regex.exec(xml)) !== null) {
    console.log(`Cell: "${m[1]}" at y=${m[3]}`);
  }

  // Scroll down once
  console.log('\n--- SCROLLING DOWN ONCE ---');
  await fetch(`${base}/session/${sid}/actions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      actions: [{
        type: 'pointer',
        id: 'scroll1',
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: 207, y: 550 },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 100 },
          { type: 'pointerMove', duration: 300, x: 207, y: 250 },
          { type: 'pointerUp', button: 0 },
        ],
      }],
    }),
  });
  await new Promise(r => setTimeout(r, 800));

  const src2 = await fetch(`${base}/session/${sid}/source`).then(r => r.json());
  const xml2 = src2.value || '';
  let m2;
  while ((m2 = regex.exec(xml2)) !== null) {
    console.log(`Cell: "${m2[1]}" at y=${m2[3]}`);
  }
}

main().catch(console.error);
