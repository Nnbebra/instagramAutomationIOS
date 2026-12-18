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
  console.log('1. Launching CyberGhost...');
  await requestWda('/wda/apps/launch', 'POST', { bundleId: 'com.cyberghostsrl.cyberghostvpn' });
  await sleep(1500);

  const outDir = 'C:\\Users\\hi Maxim\\.gemini\\antigravity-ide\\brain\\bc0b1ad1-ff9c-4593-ac38-3a2877fa0d18\\.tempmediaStorage';

  // Step 1: Tap clear button [X]
  console.log('2. Tapping [X] to clear selected location...');
  await requestWda('/wda/tap/nil', 'POST', { x: 370, y: 375 });
  await sleep(1500);

  let ss = await requestWda('/screenshot', 'GET');
  fs.writeFileSync(path.join(outDir, 'cg_after_clear_x.png'), Buffer.from(ss.value, 'base64'));

  // Step 2: Now tap "Лучшее местоположение"
  console.log('3. Tapping "Лучшее местоположение" at (x: 200, y: 375)...');
  await requestWda('/wda/tap/nil', 'POST', { x: 200, y: 375 });
  await sleep(2500);

  ss = await requestWda('/screenshot', 'GET');
  fs.writeFileSync(path.join(outDir, 'cg_after_pill_tap.png'), Buffer.from(ss.value, 'base64'));

  let treeRes = await requestWda('/source?format=json', 'GET');
  let treeStr = JSON.stringify(treeRes);
  console.log('Has "Стран":', treeStr.includes('Стран'));

  // Step 3: Fast scroll to USA
  console.log('4. Fast scrolling to USA in table...');
  let usaNode = null;
  for (let swipe = 0; swipe < 10; swipe++) {
    treeRes = await requestWda('/source?format=json', 'GET');
    const matches = findNodes(treeRes.value, n => (n.label?.includes('Соединенные Штаты') || n.name?.includes('Соединенные Штаты')) && n.rect?.y >= 140);
    if (matches.length > 0) {
      usaNode = matches[0];
      console.log(`Found USA row at y=${usaNode.rect.y}`);
      break;
    }
    await requestWda('/wda/dragfromtoforduration', 'POST', {
      fromX: 207, fromY: 580, toX: 207, toY: 180, duration: 0.15,
    });
    await sleep(350);
  }

  if (usaNode) {
    const centerY = Math.round(usaNode.rect.y + usaNode.rect.height / 2);
    console.log(`5. Tapping chevron at (x: 382, y: ${centerY})...`);
    await requestWda('/wda/tap/nil', 'POST', { x: 382, y: centerY });
    await sleep(2000);

    ss = await requestWda('/screenshot', 'GET');
    fs.writeFileSync(path.join(outDir, 'cg_real_us_cities.png'), Buffer.from(ss.value, 'base64'));

    treeRes = await requestWda('/source?format=json', 'GET');
    const cityTexts = findNodes(treeRes.value, n => n.type === 'XCUIElementTypeStaticText' && n.rect?.y >= 100);
    console.log('=== REAL US CITIES FOUND ===');
    for (const ct of cityTexts) {
      console.log(`- "${ct.name || ct.label}" at y=${ct.rect.y}`);
    }

    // Connect to Washington
    const wash = cityTexts.find(ct => (ct.name || ct.label)?.includes('Washington'));
    if (wash) {
      console.log(`6. Tapping Washington at (x: 180, y: ${wash.rect.y + 15})...`);
      await requestWda('/wda/tap/nil', 'POST', { x: 180, y: wash.rect.y + 15 });
      await sleep(3500);

      ss = await requestWda('/screenshot', 'GET');
      fs.writeFileSync(path.join(outDir, 'cg_connected_washington.png'), Buffer.from(ss.value, 'base64'));
      console.log('Saved cg_connected_washington.png!');
    }
  }
}

run().catch(console.error);
