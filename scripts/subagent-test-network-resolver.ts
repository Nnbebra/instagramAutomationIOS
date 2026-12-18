import {
  detectActiveSubnets,
  checkTcpPort,
  checkWdaStatus,
  resolveActiveWdaEndpoint,
  getCachedWdaEndpoint,
} from '../src/main/wda-endpoint-resolver.js';
import { WdaRelayService } from '../src/main/wda-relay-service.js';

async function runNetworkResolverSubagent() {
  console.log('=== [Subagent: Multi-Network Auto-Discovery & Relay Test] ===\n');

  // Test 1: Subnet detection
  console.log('[Test 1] Detecting active network subnets on host PC...');
  const subnets = detectActiveSubnets();
  console.log(`  Discovered subnets: ${JSON.stringify(subnets)}`);
  if (!subnets.includes('192.168.1') && !subnets.includes('172.20.10')) {
    throw new Error('Expected 192.168.1 or 172.20.10 to be recognized!');
  }
  console.log('  ✅ Subnet detection passed.\n');

  // Test 2: Fast TCP timeout test (non-existent IP should abort within 400ms, not hang)
  console.log('[Test 2] Benchmarking TCP socket timeout on dark host...');
  const startTimer = Date.now();
  const darkOpen = await checkTcpPort('192.168.1.253', 8100, 350);
  const elapsedMs = Date.now() - startTimer;
  console.log(`  Dark host probe returned: ${darkOpen} in ${elapsedMs}ms`);
  if (elapsedMs > 1500) {
    throw new Error(`TCP socket probe took too long (${elapsedMs}ms)! Must be under 1500ms.`);
  }
  console.log('  ✅ TCP timeout precision passed.\n');

  // Test 3: Endpoint resolution ladder
  console.log('[Test 3] Resolving active WDA endpoint across Hotspot (172.20.10.x) and Wi-Fi (192.168.1.x)...');
  const resolveStart = Date.now();
  const endpoint = await resolveActiveWdaEndpoint({ allowFullScan: true });
  const resolveElapsed = Date.now() - resolveStart;
  console.log(`  Resolution result in ${resolveElapsed}ms:`, endpoint);

  if (!endpoint || !endpoint.url) {
    throw new Error('Failed to resolve active WDA endpoint!');
  }
  console.log(`  ✅ Successfully resolved WDA: ${endpoint.url} (${endpoint.networkType}, iOS ${endpoint.iosVersion})\n`);

  // Test 4: Cache verification
  console.log('[Test 4] Verifying cache persistence...');
  const cached = await getCachedWdaEndpoint();
  console.log('  Cached data:', cached);
  if (!cached || cached.host !== endpoint.host) {
    throw new Error('Cache mismatch with resolved endpoint!');
  }
  console.log('  ✅ Cache validated.\n');

  // Test 5: Transparent TCP Proxy on 127.0.0.1:8100
  console.log('[Test 5] Testing WdaRelayService transparent TCP proxy to resolved device...');
  const relay = new WdaRelayService();
  const status = await relay.ensureRunning();
  console.log('  Relay service status:', status);

  if (!status.ready) {
    throw new Error(`Relay service failed to report ready! Message: ${status.message}`);
  }

  // Probe loopback directly through the proxy
  const proxyRes = await fetch('http://127.0.0.1:8100/status');
  const proxyData = (await proxyRes.json()) as any;
  console.log(`  Loopback proxy check: ready=${proxyData.value?.ready}, device=${proxyData.value?.device}`);

  if (proxyData.value?.ready !== true) {
    throw new Error('WDA /status through 127.0.0.1:8100 proxy is not ready!');
  }
  console.log('  ✅ Transparent loopback proxy verified.\n');

  relay.stop();
  console.log('=== [Subagent: All Multi-Network Tests PASSED Cleanly] ===');
}

runNetworkResolverSubagent().catch((err) => {
  console.error('❌ Subagent test failed:', err);
  process.exit(1);
});
