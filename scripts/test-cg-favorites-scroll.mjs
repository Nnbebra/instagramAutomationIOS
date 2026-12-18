import http from 'node:http';

function requestWda(pathStr, method = 'GET', body = null) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: 8100,
        path: pathStr,
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}),
        },
      },
      res => {
        let raw = '';
        res.on('data', chunk => (raw += chunk));
        res.on('end', () => {
          try {
            resolve(JSON.parse(raw));
          } catch (e) {
            resolve({ raw });
          }
        });
      },
    );
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function run() {
  console.log('Connecting to WDA session for CyberGhost favorites check...');
  const sessRes = await requestWda('/session', 'POST', {
    capabilities: {
      alwaysMatch: {
        bundleId: 'com.cyberghostsrl.cyberghostvpn',
        'appium:shouldTerminateApp': false,
      },
    },
  });
  const sid = sessRes.sessionId || sessRes.value?.sessionId;
  console.log('Session ID:', sid);
  await sleep(1500);

  // Activate CyberGhost
  await requestWda(`/session/${sid}/wda/apps/activate`, 'POST', { bundleId: 'com.cyberghostsrl.cyberghostvpn' });
  await sleep(2000);

  // Open table from main screen by tapping location pill at (218, 376)
  console.log('Opening server table from main screen...');
  await requestWda(`/session/${sid}/actions`, 'POST', {
    actions: [{
      type: 'pointer', id: 'open_table', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 218, y: 376 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }],
  });
  await sleep(2500);

  // Tap favorites tab
  console.log('Tapping Favorites tab at (335, 142)...');
  await requestWda(`/session/${sid}/actions`, 'POST', {
    actions: [{
      type: 'pointer', id: 'tap_fav', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 335, y: 142 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }],
  });
  await sleep(1500);

  const seenCities = new Set();

  for (let swipe = 0; swipe < 10; swipe++) {
    console.log(`--- Scan Pass ${swipe + 1} ---`);
    const elementsRes = await requestWda(`/session/${sid}/elements`, 'POST', {
      using: 'predicate string',
      value: 'type == "XCUIElementTypeStaticText" AND visible == 1',
    });
    console.log('elementsRes:', JSON.stringify(elementsRes).slice(0, 200));
    const elements = Array.isArray(elementsRes.value) ? elementsRes.value : [];
    for (const el of elements) {
      const elId = el.ELEMENT || el['element-6066-11e4-a52e-4f735466cecf'] || Object.values(el)[0];
      if (!elId) continue;
      const textRes = await requestWda(`/session/${sid}/element/${elId}/text`, 'GET');
      const rectRes = await requestWda(`/session/${sid}/element/${elId}/rect`, 'GET');
      const name = textRes.value || '';
      const rect = rectRes.value || {};
      if (rect.y >= 160 && rect.y <= 680 && name && name.length > 2 && !name.includes('VPN') && !name.includes('IP') && !name.includes('Сервер') && !name.includes('Все') && !name.includes('Избранное')) {
        if (!seenCities.has(name)) {
          seenCities.add(name);
          console.log(`Found server in Favorites: "${name}" at y=${rect.y}`);
        }
      }
    }

    // Smooth scroll down
    console.log(`Swiping down (Pass ${swipe + 1})...`);
    await requestWda(`/session/${sid}/actions`, 'POST', {
      actions: [{
        type: 'pointer', id: `scroll_${swipe}`, parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: 207, y: 550 },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 50 },
          { type: 'pointerMove', duration: 300, x: 207, y: 240 },
          { type: 'pointerUp', button: 0 },
        ],
      }],
    });
    await sleep(800);
  }

  console.log('=== All Discovered Servers in Favorites ===');
  for (const c of seenCities) {
    console.log(` - ${c}`);
  }

  // Rewind back to top
  console.log('Rewinding back to top of Favorites...');
  for (let r = 0; r < 8; r++) {
    await requestWda(`/session/${sid}/actions`, 'POST', {
      actions: [{
        type: 'pointer', id: `rewind_${r}`, parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: 207, y: 240 },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 30 },
          { type: 'pointerMove', duration: 200, x: 207, y: 550 },
          { type: 'pointerUp', button: 0 },
        ],
      }],
    });
    await sleep(250);
  }

  await requestWda(`/session/${sid}`, 'DELETE');
}

run().catch(console.error);
