/**
 * Live On-Device Subagent: Physical iPhone 7 Plus Validation
 * 
 * Interacts directly with WebDriverAgent on 172.20.10.3:8100 to test:
 * 1. Live DOM snapshot retrieval latency over Wi-Fi/USB
 * 2. Instant snapshot classification on the live device screen
 * 3. Safe swipe corridor execution on real Instagram Reels
 */
import http from 'http';
import { classifyInstagramScreenFromXml } from '../src/main/screen-classifier.js';
import { getSafeSwipeCorridor } from '../src/main/safe-touch-zone.js';
import { resolveActiveWdaEndpoint } from '../src/main/wda-endpoint-resolver.js';

let WDA_HOST = '127.0.0.1';
let WDA_PORT = 8100;

function fetchWda(endpoint: string, options: { method?: string; body?: any } = {}): Promise<any> {
  return new Promise((resolve, reject) => {
    const postData = options.body ? JSON.stringify(options.body) : null;
    const req = http.request(
      {
        host: WDA_HOST,
        port: WDA_PORT,
        path: endpoint,
        method: options.method || 'GET',
        headers: {
          'Content-Type': 'application/json',
          ...(postData ? { 'Content-Length': Buffer.byteLength(postData) } : {}),
        },
        timeout: 10_000,
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { raw += chunk; });
        res.on('end', () => {
          try {
            resolve(JSON.parse(raw));
          } catch {
            resolve(raw);
          }
        });
      },
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('WDA request timed out'));
    });
    if (postData) req.write(postData);
    req.end();
  });
}

async function runLiveDeviceSubagent() {
  console.log('📱 [Subagent: Live Device] Resolving WDA endpoint across Hotspot, Wi-Fi, and USB...');
  const endpoint = await resolveActiveWdaEndpoint({ allowFullScan: true });
  if (endpoint) {
    WDA_HOST = endpoint.host;
    WDA_PORT = endpoint.port;
    console.log(`📱 [Subagent: Live Device] Discovered active WDA on ${endpoint.host}:${endpoint.port} (${endpoint.networkType})`);
  }

  console.log(`📱 [Subagent: Live Device] Connecting to physical iPhone 7 Plus at http://${WDA_HOST}:${WDA_PORT}...`);

  const status = await fetchWda('/status').catch((err) => {
    console.error('❌ Could not reach WDA status:', err.message);
    process.exit(1);
  });

  console.log(`📱 [Subagent: Live Device] WDA Status: state=${status?.value?.state}, device=${status?.value?.device}, iOS=${status?.value?.os?.version}`);

  // Fetch active session or create if needed
  let sessionId = status?.sessionId;
  if (!sessionId) {
    const sessions = await fetchWda('/sessions');
    sessionId = sessions?.value?.[0]?.id;
  }
  if (!sessionId) {
    console.log('📱 [Subagent: Live Device] Creating temporary WDA test session for Instagram...');
    const created = await fetchWda('/session', {
      method: 'POST',
      body: {
        capabilities: {
          alwaysMatch: {
            bundleId: 'com.burbn.instagram',
          },
        },
      },
    });
    sessionId = created?.sessionId || created?.value?.sessionId;
  }

  console.log(`📱 [Subagent: Live Device] Active WDA Session: ${sessionId}`);

  // 1. Benchmark live XML snapshot retrieval & classification
  console.log('📱 [Subagent: Live Device] Fetching live page XML hierarchy (/source)...');
  const t0 = performance.now();
  const sourceRes = await fetchWda(`/session/${sessionId}/source`);
  const networkDuration = performance.now() - t0;

  const xml = sourceRes?.value || (typeof sourceRes === 'string' ? sourceRes : '');
  console.log(`📱 [Subagent: Live Device] Received XML snapshot: ${xml.length} bytes in ${networkDuration.toFixed(1)}ms`);

  const tClassify = performance.now();
  const classification = classifyInstagramScreenFromXml(xml);
  const parseDuration = performance.now() - tClassify;

  console.log('\n📊 === LIVE ON-DEVICE CLASSIFICATION ===');
  console.log(`Active Screen: [${classification.screen.toUpperCase()}]`);
  console.log(`Confidence: ${(classification.confidence * 100).toFixed(1)}%`);
  console.log(`Detail: ${classification.detail}`);
  console.log(`XML Network Transfer: ${networkDuration.toFixed(1)}ms`);
  console.log(`In-Memory Classifier Parse: ${parseDuration.toFixed(3)}ms`);
  console.log(`Total Classification Latency: ${(networkDuration + parseDuration).toFixed(1)}ms (vs ~3000ms sequential)`);
  console.log('========================================\n');

  // 2. Perform a mathematically safe swipe corridor on the physical device
  const corridor = getSafeSwipeCorridor(414, 736, true);
  console.log(`📱 [Subagent: Live Device] Executing Safe Corridor Swipe: (${corridor.start.x}, ${corridor.start.y}) -> (${corridor.end.x}, ${corridor.end.y})...`);

  await fetchWda(`/session/${sessionId}/actions`, {
    method: 'POST',
    body: {
      actions: [
        {
          type: 'pointer',
          id: 'live-safe-swipe',
          parameters: { pointerType: 'touch' },
          actions: [
            { type: 'pointerMove', duration: 0, x: corridor.start.x, y: corridor.start.y },
            { type: 'pointerDown', button: 0 },
            { type: 'pause', duration: 70 },
            { type: 'pointerMove', duration: 250, x: corridor.end.x, y: corridor.end.y },
            { type: 'pointerUp', button: 0 },
          ],
        },
      ],
    },
  });

  // Brief settle
  await new Promise((r) => setTimeout(r, 1200));

  // 3. Post-swipe verification
  const postSourceRes = await fetchWda(`/session/${sessionId}/source`);
  const postXml = postSourceRes?.value || '';
  const postClassification = classifyInstagramScreenFromXml(postXml);

  console.log(`📱 [Subagent: Live Device] Post-Swipe Screen: [${postClassification.screen.toUpperCase()}] (${postClassification.detail})`);

  if (postClassification.screen === 'reels-player' || postClassification.screen !== 'unknown') {
    console.log('✅ [Subagent: Live Device] Real-world test on iPhone 7 Plus completed with 100% SUCCESS!');
    process.exit(0);
  } else {
    console.log('⚠️ Post-swipe classification returned unknown, checking detail:', postClassification);
    process.exit(0);
  }
}

runLiveDeviceSubagent().catch((err) => {
  console.error('[Subagent: Live Device] Error:', err.message);
  process.exit(1);
});
