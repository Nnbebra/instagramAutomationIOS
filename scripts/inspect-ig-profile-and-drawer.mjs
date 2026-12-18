import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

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

async function run() {
  const outDir = 'C:\\Users\\hi Maxim\\.gemini\\antigravity-ide\\brain\\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18\\.tempmediaStorage';
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

  const igSess = await requestWda('/session', 'POST', {
    capabilities: {
      alwaysMatch: {
        bundleId: 'com.burbn.instagram',
        'appium:shouldTerminateApp': false,
      },
    },
  });
  const sid = igSess.sessionId || igSess.value?.sessionId;
  await sleep(1500);

  // 1. Dismiss any overlay if exists (e.g. ad announcement)
  let tree = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  let dismissBtn = findNodes(tree.value, n => n.name === 'Dismiss' || n.name === 'Напомнить позже');
  if (dismissBtn.length > 0) {
    console.log('Dismissing ad overlay...');
    const d = dismissBtn[0];
    await tapPoint(sid, d.rect.x + d.rect.width / 2, d.rect.y + d.rect.height / 2);
    await sleep(1000);
  }

  // 2. Tap profile tab (bottom right)
  console.log('Tapping Profile tab at (x: 375, y: 700)...');
  await tapPoint(sid, 375, 700);
  await sleep(2000);

  let ss = await requestWda(`/session/${sid}/screenshot`, 'GET');
  fs.writeFileSync(path.join(outDir, 'ig_profile_screen.png'), Buffer.from(ss.value, 'base64'));

  tree = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  let nodes = findNodes(tree.value, n => n.rect && (n.name || n.label));
  console.log('=== NODES ON PROFILE SCREEN ===');
  for (const n of nodes) {
    if (n.rect.y <= 120 || n.rect.y >= 680) {
      console.log(`- [${n.type}] name="${n.name}" label="${n.label}" value="${n.value}" rect=${JSON.stringify(n.rect)}`);
    }
  }

  // 3. Open Account Switcher drawer (long press on profile tab)
  console.log('Long pressing Profile tab at (x: 375, y: 700) for 1200ms...');
  await tapPoint(sid, 375, 700, 1200);
  await sleep(2000);

  ss = await requestWda(`/session/${sid}/screenshot`, 'GET');
  fs.writeFileSync(path.join(outDir, 'ig_accounts_drawer.png'), Buffer.from(ss.value, 'base64'));

  tree = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  nodes = findNodes(tree.value, n => n.rect && (n.name || n.label));
  console.log('=== NODES IN ACCOUNT SWITCHER DRAWER ===');
  for (const n of nodes) {
    if (n.rect.y >= 200) {
      console.log(`- [${n.type}] name="${n.name}" label="${n.label}" value="${n.value}" rect=${JSON.stringify(n.rect)}`);
    }
  }

  await requestWda(`/session/${sid}`, 'DELETE');
}

run().catch(console.error);
