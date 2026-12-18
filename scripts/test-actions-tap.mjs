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

  // Let's test tapping ic clear white using WDA actions
  console.log('Tapping ic clear white at (362, 376)...');
  await requestWda(`/session/${sid}/actions`, 'POST', {
    actions: [{
      type: 'pointer', id: 'tap_clear', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 362, y: 376 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }],
  });
  await sleep(1500);

  let treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  let nodes = findNodes(treeRes.value, n => n.rect);
  console.log('After clear tap nodes:');
  for (const n of nodes) {
    if (n.name || n.label) console.log(`- [${n.type}] name="${n.name}" label="${n.label}" rect=${JSON.stringify(n.rect)}`);
  }

  // If still on main screen, let's tap the button at (207, 672)
  console.log('Tapping bottom button at (207, 672)...');
  await requestWda(`/session/${sid}/actions`, 'POST', {
    actions: [{
      type: 'pointer', id: 'tap_bottom', parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: 207, y: 672 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerUp', button: 0 },
      ],
    }],
  });
  await sleep(2000);

  treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  console.log('Has Стран after bottom tap:', JSON.stringify(treeRes).includes('Стран'));

  const outDir = 'C:\\Users\\hi Maxim\\.gemini\\antigravity-ide\\brain\\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18\\.tempmediaStorage';
  let ss = await requestWda(`/session/${sid}/screenshot`, 'GET');
  fs.writeFileSync(path.join(outDir, 'cg_after_actions_tap.png'), Buffer.from(ss.value, 'base64'));

  await requestWda(`/session/${sid}`, 'DELETE');
}

run().catch(console.error);
