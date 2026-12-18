import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SESSION_FILE = path.join(os.tmpdir(), 'wda-session.txt');
const sessionId = fs.readFileSync(SESSION_FILE, 'utf8').trim();

function req(urlPath, method = 'GET', body = null) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const request = http.request(
      {
        hostname: '127.0.0.1',
        port: 8100,
        path: urlPath,
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}),
        },
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => (raw += chunk));
        res.on('end', () => {
          try {
            resolve(JSON.parse(raw));
          } catch {
            resolve({ raw });
          }
        });
      }
    );
    request.on('error', reject);
    request.setTimeout(60000, () => request.destroy(new Error('timeout')));
    if (data) request.write(data);
    request.end();
  });
}

async function main() {
  console.log(`Setting screenshotQuality: 1 on session ${sessionId}...`);
  const setRes = await req(`/session/${sessionId}/appium/settings`, 'POST', {
    settings: { screenshotQuality: 1 }
  });
  console.log('Settings response:', setRes.value?.screenshotQuality);

  console.log('Requesting screenshot...');
  const start = Date.now();
  const ss = await req(`/session/${sessionId}/screenshot`, 'GET');
  const elapsed = ((Date.now() - start) / 1000).toFixed(1);

  if (ss.value) {
    const buf = Buffer.from(ss.value, 'base64');
    const outFile = 'C:/Users/Costa Del Sol/.gemini/antigravity-ide/brain/f3673b7e-5a03-4904-9c86-66f495b6d102/live_phone_screen_1.png';
    fs.writeFileSync(outFile, buf);
    console.log(`DONE in ${elapsed}s! Saved screenshot (${buf.length} bytes) to ${outFile}`);
  } else {
    console.error('Failed:', ss);
  }
}

main().catch((err) => {
  console.error('Error:', err);
  process.exit(1);
});
