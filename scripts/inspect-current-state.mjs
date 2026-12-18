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
  const outDir = 'C:\\Users\\hi Maxim\\.gemini\\antigravity-ide\\brain\\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18\\.tempmediaStorage';
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

  console.log('=== 1. INSPECTING CYBERGHOST ===');
  const cgSess = await requestWda('/session', 'POST', {
    capabilities: {
      alwaysMatch: {
        bundleId: 'com.cyberghostsrl.cyberghostvpn',
        'appium:shouldTerminateApp': false,
      },
    },
  });
  const cgSid = cgSess.sessionId || cgSess.value?.sessionId;
  await sleep(1000);

  let ss = await requestWda(`/session/${cgSid}/screenshot`, 'GET');
  fs.writeFileSync(path.join(outDir, 'live_cg_state.png'), Buffer.from(ss.value, 'base64'));

  let tree = await requestWda(`/session/${cgSid}/source?format=json`, 'GET');
  let nodes = findNodes(tree.value, n => n.rect && (n.name || n.label));
  console.log('--- CG Nodes ---');
  for (const n of nodes) {
    console.log(`- [${n.type}] name="${n.name}" label="${n.label}" rect=${JSON.stringify(n.rect)}`);
  }

  await requestWda(`/session/${cgSid}`, 'DELETE');

  console.log('\n=== 2. INSPECTING INSTAGRAM ===');
  const igSess = await requestWda('/session', 'POST', {
    capabilities: {
      alwaysMatch: {
        bundleId: 'com.burbn.instagram',
        'appium:shouldTerminateApp': false,
      },
    },
  });
  const igSid = igSess.sessionId || igSess.value?.sessionId;
  await sleep(1500);

  ss = await requestWda(`/session/${igSid}/screenshot`, 'GET');
  fs.writeFileSync(path.join(outDir, 'live_ig_state.png'), Buffer.from(ss.value, 'base64'));

  tree = await requestWda(`/session/${igSid}/source?format=json`, 'GET');
  nodes = findNodes(tree.value, n => n.rect && (n.name || n.label));
  console.log('--- IG Nodes ---');
  for (const n of nodes) {
    console.log(`- [${n.type}] name="${n.name}" label="${n.label}" rect=${JSON.stringify(n.rect)}`);
  }

  await requestWda(`/session/${igSid}`, 'DELETE');
}

run().catch(console.error);
