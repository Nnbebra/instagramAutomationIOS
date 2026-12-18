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
  console.log('1. Activating CyberGhost...');
  await requestWda('/wda/apps/launch', 'POST', { bundleId: 'com.cyberghostsrl.cyberghostvpn' });
  await sleep(2000);

  let treeRes = await requestWda('/source?format=json', 'GET');
  let treeStr = JSON.stringify(treeRes);

  console.log('2. Checking if in Table/Cities or Main Screen...');
  if (!treeStr.includes('Стран') && !treeStr.includes('Соединенные Штаты Америки')) {
    console.log('Main screen detected. Tapping location selector at (207, 375)...');
    await requestWda('/wda/tap/nil', 'POST', { x: 207, y: 375 });
    await sleep(2000);
    treeRes = await requestWda('/source?format=json', 'GET');
    treeStr = JSON.stringify(treeRes);
  }

  const outDir = 'C:\\Users\\hi Maxim\\.gemini\\antigravity-ide\\brain\\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18\\.tempmediaStorage';

  // Save screenshot of countries table
  let ss = await requestWda('/screenshot', 'GET');
  fs.writeFileSync(path.join(outDir, 'cg_step_table.png'), Buffer.from(ss.value, 'base64'));
  console.log('Saved cg_step_table.png');

  // Fast scroll to USA
  console.log('3. Fast scrolling to USA...');
  let usaNode = null;
  for (let swipe = 0; swipe < 10; swipe++) {
    treeRes = await requestWda('/source?format=json', 'GET');
    const matches = findNodes(treeRes.value, n => (n.label && n.label.includes('Соединенные Штаты')) || (n.name && n.name.includes('Соединенные Штаты')));
    if (matches.length > 0) {
      usaNode = matches[0];
      console.log(`Found USA row on swipe ${swipe}:`, JSON.stringify(usaNode.rect));
      break;
    }
    await requestWda('/wda/dragfromtoforduration', 'POST', {
      fromX: 207, fromY: 580, toX: 207, toY: 180, duration: 0.15,
    });
    await sleep(400);
  }

  if (usaNode) {
    const centerY = Math.round(usaNode.rect.y + usaNode.rect.height / 2);
    console.log(`4. Tapping chevron at (x: 382, y: ${centerY})...`);
    await requestWda('/wda/tap/nil', 'POST', { x: 382, y: centerY });
    await sleep(2000);

    ss = await requestWda('/screenshot', 'GET');
    fs.writeFileSync(path.join(outDir, 'cg_step_cities.png'), Buffer.from(ss.value, 'base64'));
    console.log('Saved cg_step_cities.png');

    treeRes = await requestWda('/source?format=json', 'GET');
    const cityTexts = findNodes(treeRes.value, n => n.type === 'XCUIElementTypeStaticText' && n.rect?.y >= 100);
    console.log('=== US CITIES FOUND ===');
    for (const ct of cityTexts) {
      console.log(`- "${ct.name || ct.label}" at y=${ct.rect.y}`);
    }

    // Let's test tapping Washington or Miami
    const targetCity = cityTexts.find(ct => (ct.name || ct.label)?.includes('Washington') || (ct.name || ct.label)?.includes('Miami') || (ct.name || ct.label)?.includes('New York'));
    if (targetCity) {
      console.log(`5. Tapping target city: "${targetCity.name || targetCity.label}" at (x: 180, y: ${targetCity.rect.y + 15})...`);
      await requestWda('/wda/tap/nil', 'POST', { x: 180, y: targetCity.rect.y + 15 });
      await sleep(3000);

      ss = await requestWda('/screenshot', 'GET');
      fs.writeFileSync(path.join(outDir, 'cg_step_connected.png'), Buffer.from(ss.value, 'base64'));
      console.log('Saved cg_step_connected.png');
    }
  }
}

run().catch(console.error);
