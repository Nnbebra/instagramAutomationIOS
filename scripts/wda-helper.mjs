import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SESSION_FILE = path.join(os.tmpdir(), 'wda-session.txt');
const [, , action, ...args] = process.argv;

function requestWda(path, method = 'GET', body = null) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request(
      { hostname: '127.0.0.1', port: 8100, path, method, headers: { 'Content-Type': 'application/json', ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) } },
      res => {
        let raw = '';
        res.on('data', chunk => (raw += chunk));
        res.on('end', () => {
          try {
            const parsed = JSON.parse(raw);
            if (parsed && parsed.error) reject(new Error(`${parsed.error}: ${parsed.message?.slice(0, 200)}`));
            else resolve(parsed);
          } catch { resolve({ raw }); }
        });
      },
    );
    req.on('error', reject);
    req.setTimeout(30_000, () => req.destroy(new Error('wda timeout')));
    if (data) req.write(data);
    req.end();
  });
}

async function getSession() {
  if (fs.existsSync(SESSION_FILE)) {
    const cached = fs.readFileSync(SESSION_FILE, 'utf8').trim();
    try {
      await requestWda(`/session/${cached}`, 'GET');
      return cached;
    } catch { /* stale */ }
  }
  const created = await requestWda('/session', 'POST', {
    capabilities: {
      alwaysMatch: {
        platformName: 'iOS',
        'appium:automationName': 'XCUITest',
        udid: '28524b0cfd99874281c1f9cc998870c9f4137c2c',
      },
    },
  });
  const id = created.value?.sessionId;
  if (!id) throw new Error(`no session id: ${JSON.stringify(created).slice(0, 200)}`);
  fs.writeFileSync(SESSION_FILE, id);
  return id;
}

async function main() {
  const session = await getSession();

  if (action === 'shot') {
    const ss = await requestWda(`/session/${session}/screenshot`, 'GET');
    fs.writeFileSync(args[0], Buffer.from(ss.value, 'base64'));
    console.log('saved', args[0]);
  } else if (action === 'tap') {
    const [x, y] = args.map(Number);
    await requestWda(`/session/${session}/wda/tap/0`, 'POST', { x, y });
    console.log('tapped', x, y);
  } else if (action === 'activate') {
    await requestWda(`/session/${session}/wda/apps/launch`, 'POST', { bundleId: args[0] });
    console.log('activated', args[0]);
  } else if (action === 'active') {
    const info = await requestWda(`/session/${session}/wda/activeAppInfo`, 'GET');
    console.log(JSON.stringify(info.value));
  } else if (action === 'source') {
    const src = await requestWda(`/session/${session}/source`, 'GET');
    fs.writeFileSync(args[0], typeof src.value === 'string' ? src.value : JSON.stringify(src.value, null, 2));
    console.log('saved source', args[0]);
  } else if (action === 'find') {
    const using = args[0];
    const selector = args.slice(1).join(' ');
    try {
      const el = await requestWda(`/session/${session}/element`, 'POST', { using, value: selector });
      console.log('FOUND', JSON.stringify(el.value));
    } catch (err) {
      console.log('NOT FOUND:', err.message.slice(0, 120));
    }
  } else if (action === 'clickel') {
    const using = args[0];
    const selector = args.slice(1).join(' ');
    const el = await requestWda(`/session/${session}/element`, 'POST', { using, value: selector });
    const id = el.value['element-6066-11e4-a52e-4f735466cecf'] ?? el.value.ELEMENT;
    await requestWda(`/session/${session}/element/${id}/click`, 'POST', {});
    console.log('clicked element', selector);
  } else if (action === 'swipe') {
    const [x1, y1, x2, y2, dur] = args.map(Number);
    await requestWda(`/session/${session}/wda/dragfromtoforduration`, 'POST', {
      fromX: x1, fromY: y1, toX: x2, toY: y2, duration: (dur ?? 300) / 1000,
    });
    console.log('swiped', x1, y1, '->', x2, y2);
  } else if (action === 'w3ctap') {
    const [x, y] = args.map(Number);
    await requestWda(`/session/${session}/actions`, 'POST', {
      actions: [{
        type: 'pointer',
        id: 'finger1',
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x, y },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 100 },
          { type: 'pointerUp', button: 0 },
        ],
      }],
    });
    console.log('w3c tapped', x, y);
  } else if (action === 'drag') {
    const [x1, y1, x2, y2] = args.map(Number);
    await requestWda(`/session/${session}/actions`, 'POST', {
      actions: [{
        type: 'pointer',
        id: 'finger1',
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x: x1, y: y1 },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 500 },
          { type: 'pointerMove', duration: 200, x: x1 + Math.round((x2 - x1) * 0.3), y: y1 + Math.round((y2 - y1) * 0.3) },
          { type: 'pointerMove', duration: 200, x: x1 + Math.round((x2 - x1) * 0.6), y: y1 + Math.round((y2 - y1) * 0.6) },
          { type: 'pointerMove', duration: 250, x: x2, y: y2 },
          { type: 'pause', duration: 300 },
          { type: 'pointerUp', button: 0 },
        ],
      }],
    });
    console.log('dragged', x1, y1, '->', x2, y2);
  } else if (action === 'keys') {
    await requestWda(`/session/${session}/wda/keys`, 'POST', { value: [args.join(' ')] });
    console.log('typed', args.join(' '));
  } else if (action === 'home') {
    await requestWda(`/session/${session}/wda/pressButton`, 'POST', { name: 'home' });
    console.log('pressed home');
  } else if (action === 'locked') {
    const res = await requestWda(`/session/${session}/wda/locked`, 'GET');
    console.log('locked:', res.value);
  } else {
    console.log('actions: shot|tap x y|activate bundleId|active|source file|find using selector|swipe x1 y1 x2 y2 dur|keys text|home|locked');
  }
}

main().catch(err => { console.error('ERROR:', err.message); process.exit(1); });
