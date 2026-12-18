import { spawn } from 'node:child_process';
import http from 'node:http';

function checkWda() {
  return new Promise(resolve => {
    const req = http.get('http://127.0.0.1:8100/status', { timeout: 2000 }, res => {
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

async function run() {
  console.log('Checking WDA at http://127.0.0.1:8100/status ...');
  let ok = await checkWda();
  if (!ok) {
    console.log('WDA not responding. Launching tidevice relay 8100 8100 ...');
    try {
      spawn('py', ['-m', 'tidevice', '-u', '28524b0cfd99874281c1f9cc998870c9f4137c2c', 'relay', '8100', '8100'], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      }).unref();
    } catch {
      spawn('tidevice', ['-u', '28524b0cfd99874281c1f9cc998870c9f4137c2c', 'relay', '8100', '8100'], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      }).unref();
    }
    await new Promise(r => setTimeout(r, 2000));
    ok = await checkWda();
  }
  console.log('WDA status is OK:', ok);
}

run().catch(console.error);
