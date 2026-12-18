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

async function run() {
  console.log('Tapping CyberGhost icon at (255, 485)...');
  await requestWda('/wda/tap/nil', 'POST', { x: 255, y: 485 });
  await new Promise(r => setTimeout(r, 2500));

  let treeRes = await requestWda('/source?format=json', 'GET');
  let treeJson = JSON.stringify(treeRes);

  let ss = await requestWda('/screenshot', 'GET');
  fs.writeFileSync('C:/Users/hi Maxim/.gemini/antigravity-ide/brain/bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18/.tempmediaStorage/cg_main.png', Buffer.from(ss.value, 'base64'));
  console.log('Saved cg_main.png');

  if (!treeJson.includes('Стран')) {
    if (treeJson.includes('Защищено:')) {
      console.log('Disconnecting first at (207, 209)...');
      await requestWda('/wda/tap/nil', 'POST', { x: 207, y: 209 });
      await new Promise(r => setTimeout(r, 2000));
    }
    console.log('Tapping location selector at (207, 375)...');
    await requestWda('/wda/tap/nil', 'POST', { x: 207, y: 375 });
    await new Promise(r => setTimeout(r, 2000));
  }

  // Scroll to "Соединенные Штаты"
  console.log('Scrolling to USA...');
  let usaNode = null;
  for (let i = 0; i < 7; i++) {
    treeRes = await requestWda('/source?format=json', 'GET');
    const matches = findNodes(treeRes.value, n => (n.label && n.label.includes('Соединенные Штаты')) || (n.name && n.name.includes('Соединенные Штаты')));
    if (matches.length > 0) {
      usaNode = matches[0];
      console.log('Found USA node:', JSON.stringify(usaNode));
      break;
    }
    await requestWda('/wda/dragfromtoforduration', 'POST', {
      fromX: 200,
      fromY: 550,
      toX: 200,
      toY: 250,
      duration: 0.3,
    });
    await new Promise(r => setTimeout(r, 1200));
  }

  ss = await requestWda('/screenshot', 'GET');
  fs.writeFileSync('C:/Users/hi Maxim/.gemini/antigravity-ide/brain/bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18/.tempmediaStorage/cg_table.png', Buffer.from(ss.value, 'base64'));
  console.log('Saved cg_table.png');

  if (usaNode) {
    const usaY = usaNode.rect?.y ?? 300;
    const usaH = usaNode.rect?.height ?? 44;
    const clickY = Math.round(usaY + usaH / 2);
    // Right side arrow is at X ~ 380
    console.log(`Tapping arrow next to star at (x: 380, y: ${clickY})...`);
    await requestWda('/wda/tap/nil', 'POST', { x: 380, y: clickY });
    await new Promise(r => setTimeout(r, 2000));

    ss = await requestWda('/screenshot', 'GET');
    fs.writeFileSync('C:/Users/hi Maxim/.gemini/antigravity-ide/brain/bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18/.tempmediaStorage/cg_cities.png', Buffer.from(ss.value, 'base64'));
    console.log('Saved cg_cities.png');

    const citiesTree = await requestWda('/source?format=json', 'GET');
    const texts = findNodes(citiesTree.value, n => n.type === 'XCUIElementTypeStaticText' || n.type === 'XCUIElementTypeCell');
    console.log('Cities found:');
    for (const t of texts) {
      if (t.label || t.name) {
        console.log(`[${t.type}] label="${t.label}" name="${t.name}" rect=${JSON.stringify(t.rect)}`);
      }
    }
  }
}

run().catch(console.error);
