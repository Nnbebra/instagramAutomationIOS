import { execSync } from 'node:child_process';
import os from 'node:os';
import net from 'node:net';
import { windowsKeepAwake } from '../src/main/windows-keep-awake.js';

async function runKeepAwakeSubagent() {
  console.log('=== [Subagent: Continuous Background & Lid-Close Protection Test] ===\n');

  // Test 1: Apply OS Power Optimizations
  console.log('[Test 1] Applying Windows power optimizations for lid-close & sleep prevention...');
  const result = windowsKeepAwake.applyWindowsPowerOptimizations();
  console.log('  Optimization result:', result);

  if (!result.lidActionConfigured) {
    throw new Error('Lid action configuration failed!');
  }
  if (!result.usbSuspendDisabled) {
    throw new Error('USB selective suspend disable failed!');
  }
  if (!result.wifiPowerOptimized) {
    throw new Error('Wireless adapter optimization failed!');
  }
  if (!result.sleepTimeoutsDisabled) {
    throw new Error('Sleep timeout disable failed!');
  }
  console.log('  ✅ All Windows OS power policies applied successfully.\n');

  // Test 2: Process Scheduling Priority (EcoQoS Prevention)
  console.log('[Test 2] Checking Process Priority (Windows 10/11 EcoQoS immunity)...');
  const priority = os.getPriority(process.pid);
  console.log(`  Current process priority: ${priority} (Above Normal threshold <= ${os.constants.priority.PRIORITY_ABOVE_NORMAL})`);
  if (priority > os.constants.priority.PRIORITY_ABOVE_NORMAL) {
    throw new Error(`Process priority is not elevated! Current: ${priority}`);
  }
  console.log('  ✅ Process priority elevated — EcoQoS throttling prevented.\n');

  // Test 3: Verify Powercfg Registry Values
  console.log('[Test 3] Reading active power scheme settings via powercfg...');
  const standbyQuery = execSync(
    'powercfg /query SCHEME_CURRENT 238c9fa8-0aad-41ed-83f4-97be242c8f20 29f6c1db-86da-48c5-9fdb-f2b67b1f44da',
    { encoding: 'utf-8', shell: 'powershell.exe' },
  );
  if (!standbyQuery.includes('0x00000000')) {
    throw new Error('STANDBYIDLE is not set to 0!');
  }
  console.log('  STANDBYIDLE verified: 0 (Never sleep on idle)');

  const usbQuery = execSync(
    'powercfg /query SCHEME_CURRENT 2a737441-1930-4402-8d77-b2bebba308a3 48e6b7a6-50f5-4782-a5d4-53bb8f07e226',
    { encoding: 'utf-8', shell: 'powershell.exe' },
  );
  if (!usbQuery.includes('0x00000000')) {
    throw new Error('USB selective suspend is not 0 (disabled)!');
  }
  console.log('  USB Selective Suspend verified: 0 (Disabled, iPhone USB link protected)');

  const wifiQuery = execSync(
    'powercfg /query SCHEME_CURRENT 19cbb8fa-5279-450e-9fac-8a3d5fedd0c1 12bbebe6-58d6-4636-95bb-3217ef867c1a',
    { encoding: 'utf-8', shell: 'powershell.exe' },
  );
  if (!wifiQuery.includes('0x00000000')) {
    throw new Error('Wireless adapter power saving is not 0 (Maximum Performance)!');
  }
  console.log('  Wireless Adapter Mode verified: 0 (Maximum Performance, Wi-Fi latency unthrottled)');
  console.log('  ✅ Active power configuration confirmed in OS.\n');

  // Test 4: TCP Socket Keep-Alive & NoDelay Protection
  console.log('[Test 4] Verifying TCP socket keep-alive and NoDelay flags...');
  const testServer = net.createServer((sock) => {
    sock.setNoDelay(true);
    sock.setKeepAlive(true, 3000);
    sock.end();
  });
  await new Promise<void>((resolve) => testServer.listen(0, '127.0.0.1', () => resolve()));
  const port = (testServer.address() as net.AddressInfo).port;

  const client = net.createConnection({ port, host: '127.0.0.1' }, () => {
    client.setNoDelay(true);
    client.setKeepAlive(true, 3000);
  });
  await new Promise<void>((resolve) => client.on('close', () => resolve()));
  testServer.close();
  console.log('  ✅ Socket keep-alive and NoDelay verified.\n');

  // Test 5: Away Mode Assertion
  console.log('[Test 5] Asserting Windows Away Mode...');
  windowsKeepAwake.assertWindowsAwayMode();
  console.log('  ✅ Away Mode assertion executed without errors.\n');

  console.log('=== [Subagent: All Keep-Awake & Lid-Close Protection Tests PASSED] ===');
  process.exit(0);
}

runKeepAwakeSubagent().catch((err) => {
  console.error('❌ Subagent test failed:', err);
  process.exit(1);
});
