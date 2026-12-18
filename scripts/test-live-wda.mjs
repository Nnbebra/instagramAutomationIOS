import { spawn, execSync } from 'node:child_process';
import http from 'node:http';

const UDID = '28524b0cfd99874281c1f9cc998870c9f4137c2c';
const WDA_BUNDLE = 'com.himaksim.WebDriverAgentRunner.xctrunner';

function checkStatus() {
  return new Promise((resolve) => {
    const req = http.get('http://127.0.0.1:8100/status', { timeout: 2500 }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          resolve({ ready: res.statusCode === 200, json });
        } catch {
          resolve({ ready: res.statusCode === 200, data });
        }
      });
    });
    req.on('error', (err) => resolve({ ready: false, error: err.message }));
    req.on('timeout', () => {
      req.destroy();
      resolve({ ready: false, error: 'timeout' });
    });
  });
}

async function main() {
  console.log('1. Checking current status...');
  let st = await checkStatus();
  console.log('Current status:', st);
  if (st.ready) return;

  console.log('2. Launching WDA Runner via tidevice launch...');
  try {
    execSync(`python -m tidevice -u ${UDID} launch ${WDA_BUNDLE}`);
  } catch (e) {
    console.log('Launch error:', e.message);
  }

  console.log('3. Starting relay...');
  const relay = spawn('python', ['-m', 'tidevice', '-u', UDID, 'relay', '8100', '8100'], {
    detached: true,
    stdio: 'ignore',
  });
  relay.unref();

  console.log('4. Waiting for WDA /status to respond...');
  for (let i = 0; i < 15; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    st = await checkStatus();
    if (st.ready) {
      console.log('✅ WDA IS READY!', st);
      return;
    }
    console.log(`Attempt ${i + 1}/15:`, st.error || 'not ready');
  }
}

main().catch(console.error);
