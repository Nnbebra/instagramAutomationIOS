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

  const sessRes = await requestWda('/session', 'POST', {
    capabilities: {
      alwaysMatch: {
        bundleId: 'com.cyberghostsrl.cyberghostvpn',
        'appium:shouldTerminateApp': false,
      },
    },
  });
  const sid = sessRes.sessionId || sessRes.value?.sessionId;
  await sleep(1500);

  let tree = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  let locBtns = findNodes(tree.value, n => n.name === 'Лучшее местоположение' || n.label === 'Лучшее местоположение' || n.name === 'Smart Location');
  console.log('Found loc buttons on main screen:', locBtns.map(b => ({ name: b.name, rect: b.rect })));

  if (locBtns.length > 0) {
    const b = locBtns[0];
    const tapX = Math.round(b.rect.x + b.rect.width / 2);
    const tapY = Math.round(b.rect.y + b.rect.height / 2);
    console.log(`Tapping location button at (${tapX}, ${tapY})...`);
    await tapPoint(sid, tapX, tapY);
    await sleep(2500);
  } else {
    console.log('Tapping (218, 376)...');
    await tapPoint(sid, 218, 376);
    await sleep(2500);
  }

  let ss = await requestWda(`/session/${sid}/screenshot`, 'GET');
  fs.writeFileSync(path.join(outDir, 'cg_after_pill_tap_debug.png'), Buffer.from(ss.value, 'base64'));

  tree = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  let allNodes = findNodes(tree.value, n => (n.name || n.label) && n.rect);
  console.log('=== NODES AFTER PILL TAP ===');
  for (const n of allNodes) {
    console.log(`- [${n.type}] name="${n.name}" label="${n.label}" rect=${JSON.stringify(n.rect)}`);
  }

  await requestWda(`/session/${sid}`, 'DELETE');
}

run().catch(console.error);
