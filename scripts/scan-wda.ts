import { resolveActiveWdaEndpoint } from '../src/main/wda-endpoint-resolver.js';

console.log('Scanning all interfaces and known subnets for active WDA...');
const start = Date.now();
const endpoint = await resolveActiveWdaEndpoint({ allowFullScan: true });
console.log(`Scan completed in ${(Date.now() - start)}ms.`);
if (endpoint) {
  console.log('✅ FOUND ACTIVE WDA ENDPOINT:', endpoint);
} else {
  console.log('❌ No active WDA endpoint detected on any network interface.');
}
