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
  console.log('Testing connecting to Washington in CyberGhost Favorites...');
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
  await sleep(1000);

  // Activate CyberGhost
  await requestWda(`/session/${sid}/wda/apps/activate`, 'POST', { bundleId: 'com.cyberghostsrl.cyberghostvpn' });
  await sleep(2000);

  // Check if favorites or all tab is visible
  const favCheck = await requestWda(`/session/${sid}/elements`, 'POST', {
    using: 'predicate string',
    value: 'type == "XCUIElementTypeButton" AND (name == "Избранное" OR label == "Избранное") AND visible == 1',
  });
  const isTableOpen = Array.isArray(favCheck.value) && favCheck.value.length > 0;
  console.log('Is Favorites tab currently visible:', isTableOpen);

  if (!isTableOpen) {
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
  }

  // Tap Favorites tab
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

  // Target: Washington
  const keywords = ['Washington', 'Вашингтон', 'District of Columbia'];
  let connected = false;

  for (let swipe = 0; swipe < 8; swipe++) {
    console.log(`Checking visible elements for Washington (Swipe ${swipe})...`);
    const elementsRes = await requestWda(`/session/${sid}/elements`, 'POST', {
      using: 'predicate string',
      value: 'type == "XCUIElementTypeStaticText" AND (name CONTAINS[c] "Washington" OR label CONTAINS[c] "Washington") AND visible == 1',
    });
    const elements = Array.isArray(elementsRes.value) ? elementsRes.value : [];
    console.log(`Found ${elements.length} candidates for Washington`);

    for (const el of elements) {
      const elId = el.ELEMENT || el['element-6066-11e4-a52e-4f735466cecf'] || Object.values(el)[0];
      const textRes = await requestWda(`/session/${sid}/element/${elId}/text`, 'GET');
      const rectRes = await requestWda(`/session/${sid}/element/${elId}/rect`, 'GET');
      const text = textRes.value || '';
      const rect = rectRes.value || {};
      console.log(`Candidate: "${text}" at rect:`, rect);
      if (rect.y >= 180 && rect.y <= 660) {
        console.log(`Found Washington at y=${rect.y}! Tapping at safe (x: 180, y: ${Math.round(rect.y + 12)})...`);
        await requestWda(`/session/${sid}/actions`, 'POST', {
          actions: [{
            type: 'pointer', id: 'tap_washington', parameters: { pointerType: 'touch' },
            actions: [
              { type: 'pointerMove', duration: 0, x: 180, y: Math.round(rect.y + 12) },
              { type: 'pointerDown', button: 0 },
              { type: 'pause', duration: 80 },
              { type: 'pointerUp', button: 0 },
            ],
          }],
        });
        connected = true;
        break;
      }
    }

    if (connected) break;

    // Scroll down smoothly
    console.log('Washington not in current viewport, swiping down...');
    await requestWda(`/session/${sid}/actions`, 'POST', {
      actions: [{
        type: 'pointer', id: `scroll_down_${swipe}`, parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: 207, y: 550 },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 40 },
          { type: 'pointerMove', duration: 350, x: 207, y: 250 },
          { type: 'pointerUp', button: 0 },
        ],
      }],
    });
    await sleep(1000);
  }

  if (connected) {
    console.log('Waiting for connection to Washington to establish...');
    for (let w = 0; w < 10; w++) {
      await sleep(1000);
      const statusRes = await requestWda(`/session/${sid}/elements`, 'POST', {
        using: 'predicate string',
        value: 'type == "XCUIElementTypeStaticText" AND (label CONTAINS[c] "Защищено" OR label CONTAINS[c] "Подключено") AND visible == 1',
      });
      if (Array.isArray(statusRes.value) && statusRes.value.length > 0) {
        console.log('SUCCESS! CyberGhost VPN is CONNECTED to Washington! 🟢');
        break;
      }
    }
  }

  await requestWda(`/session/${sid}`, 'DELETE');
}

run().catch(console.error);
