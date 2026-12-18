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

function findNodes(node, matchFn, acc = []) {
  if (!node) return acc;
  if (matchFn(node)) acc.push(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) findNodes(child, matchFn, acc);
  }
  return acc;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function tapPoint(sid, x, y, dur = 80) {
  await requestWda(`/session/${sid}/actions`, 'POST', {
    actions: [{
      type: 'pointer', id: `tap_${Date.now()}_${Math.random()}`, parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x, y },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: dur },
        { type: 'pointerUp', button: 0 },
      ],
    }],
  });
}

async function swipe(sid, fromX, fromY, toX, toY, dur = 150) {
  await requestWda(`/session/${sid}/actions`, 'POST', {
    actions: [{
      type: 'pointer', id: `swipe_${Date.now()}_${Math.random()}`, parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: fromX, y: fromY },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 20 },
        { type: 'pointerMove', duration: dur, x: toX, y: toY },
        { type: 'pointerUp', button: 0 },
      ],
    }],
  });
}

async function run() {
  const sessRes = await requestWda('/session', 'POST', {
    capabilities: {
      alwaysMatch: {
        bundleId: 'com.cyberghostsrl.cyberghostvpn',
        'appium:shouldTerminateApp': false,
      },
    },
  });
  const sid = sessRes.sessionId || sessRes.value?.sessionId;

  // Open table
  await tapPoint(sid, 218, 376);
  await sleep(2000);

  // Swipe 3 times to reach USA
  for (let s = 0; s < 3; s++) {
    await swipe(sid, 207, 580, 207, 200, 150);
    await sleep(350);
  }

  // Find USA row
  let treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  let usaRow = findNodes(treeRes.value, n => (n.name === 'Соединенные Штаты Америки' || n.label === 'Соединенные Штаты Америки') && n.rect?.x > 20 && n.rect?.y >= 168)[0];
  if (!usaRow) {
    // try 1 more swipe
    await swipe(sid, 207, 580, 207, 200, 150);
    await sleep(350);
    treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
    usaRow = findNodes(treeRes.value, n => (n.name === 'Соединенные Штаты Америки' || n.label === 'Соединенные Штаты Америки') && n.rect?.x > 20 && n.rect?.y >= 168)[0];
  }

  console.log('USA row:', JSON.stringify(usaRow?.rect));

  // Tap chevron
  const centerY = Math.round(usaRow.rect.y + (usaRow.rect.height || 20) / 2);
  await tapPoint(sid, 382, centerY);
  await sleep(2000);

  // Now dump all nodes on cities screen
  treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  const allNodes = findNodes(treeRes.value, n => (n.name || n.label) && n.rect && n.rect.y >= 100);
  console.log('=== NODES IN US CITIES SCREEN ===');
  for (const n of allNodes) {
    console.log(`- [${n.type}] name="${n.name}" label="${n.label}" rect=${JSON.stringify(n.rect)}`);
  }

  await requestWda(`/session/${sid}`, 'DELETE');
}

run().catch(console.error);
