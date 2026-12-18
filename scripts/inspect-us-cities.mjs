import http from 'node:http';
import fs from 'node:fs';

function requestWda(path, method = 'GET', body = null) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: 8100,
        path,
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

  // Tap server location card at (x: 207, y: 375)
  console.log('Tapping server location card to open country list...');
  await requestWda(`/session/${sid}/actions`, 'POST', {
    actions: [{
      type: 'pointer', id: 'tap_loc', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 207, y: 375 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp', button: 0 },
      ],
    }],
  });
  await sleep(1500);

  // Fast scroll down 6 times to find USA
  console.log('Scrolling down to USA...');
  for (let i = 0; i < 7; i++) {
    await requestWda(`/session/${sid}/actions`, 'POST', {
      actions: [{
        type: 'pointer', id: `scroll_${i}`, parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: 207, y: 580 },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 30 },
          { type: 'pointerMove', duration: 150, x: 207, y: 180 },
          { type: 'pointerUp', button: 0 },
        ],
      }],
    });
    await sleep(250);
  }
  await sleep(1000);

  let treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  let usaNodes = findNodes(treeRes.value, n => n.name?.includes('Соединенные Штаты') || n.label?.includes('Соединенные Штаты'));
  console.log('USA nodes:', usaNodes.map(n => ({ type: n.type, name: n.name, label: n.label, rect: n.rect })));

  if (usaNodes.length > 0) {
    const usa = usaNodes[0];
    const centerY = Math.round(usa.rect.y + usa.rect.height / 2);
    console.log(`Tapping chevron at (x: 382, y: ${centerY})...`);
    await requestWda(`/session/${sid}/actions`, 'POST', {
      actions: [{
        type: 'pointer', id: 'tap_chev', parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: 382, y: centerY },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 80 },
          { type: 'pointerUp', button: 0 },
        ],
      }],
    });
    await sleep(2000);

    // Dump cities in USA list
    treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
    const cityNodes = findNodes(treeRes.value, n => (n.type === 'XCUIElementTypeCell' || n.type === 'XCUIElementTypeStaticText') && (n.label || n.name) && n.rect?.y >= 100);
    console.log('=== US CITIES IN LIST ===');
    for (const c of cityNodes) {
      console.log(`- [${c.type}] name="${c.name}" label="${c.label}" rect=${JSON.stringify(c.rect)}`);
    }
  }

  await requestWda(`/session/${sid}`, 'DELETE');
}

run().catch(console.error);
