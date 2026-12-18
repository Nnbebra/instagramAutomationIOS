import http from 'node:http';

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

async function run() {
  const sessRes = await requestWda('/session', 'POST', {
    capabilities: {
      alwaysMatch: {
        bundleId: 'com.burbn.instagram',
        'appium:shouldTerminateApp': false,
      },
    },
  });
  const sid = sessRes.sessionId || sessRes.value?.sessionId;

  const treeRes = await requestWda(`/session/${sid}/source?format=json`, 'GET');
  const texts = findNodes(treeRes.value, n => n.rect?.y > 250);
  console.log('=== DRAWER NODES (y > 250) ===');
  for (const t of texts) {
    console.log(`- type=[${t.type}] name="${t.name}" label="${t.label}" value="${t.value}" rect=${JSON.stringify(t.rect)}`);
  }

  await requestWda(`/session/${sid}`, 'DELETE');
}

run().catch(console.error);
