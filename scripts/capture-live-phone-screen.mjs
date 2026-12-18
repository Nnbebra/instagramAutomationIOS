import http from 'node:http';
import fs from 'node:fs';

const WDA_HOST = '192.168.137.165';
const WDA_PORT = 8100;

function getScreenshot() {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: WDA_HOST,
        port: WDA_PORT,
        path: '/screenshot',
        method: 'GET',
        headers: { 'Accept': 'application/json' },
      },
      (res) => {
        let raw = '';
        res.on('data', chunk => raw += chunk);
        res.on('end', () => {
          try {
            resolve(JSON.parse(raw));
          } catch (e) {
            reject(e);
          }
        });
      }
    );
    req.on('error', reject);
    req.setTimeout(15000, () => req.destroy(new Error('Timeout')));
    req.end();
  });
}

async function main() {
  console.log(`Querying screenshot from http://${WDA_HOST}:${WDA_PORT}/screenshot ...`);
  const start = Date.now();
  const res = await getScreenshot();
  console.log(`Response received in ${Date.now() - start}ms`);
  if (res.value) {
    const buf = Buffer.from(res.value, 'base64');
    fs.writeFileSync('test-results/current_device_screen.png', buf);
    console.log(`Saved screenshot: ${buf.length} bytes to test-results/current_device_screen.png`);
  } else {
    console.error('Failed to get screenshot:', res);
  }
}

main().catch(console.error);
