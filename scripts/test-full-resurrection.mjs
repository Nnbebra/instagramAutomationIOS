import { directWdaUnlock } from '../src/main/device-unlock.js';
import { probeWdaReady, reviveWda } from '../src/main/wda-guard.js';
import { execSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';

const WDA = 'http://127.0.0.1:8100';
const DEVICE_UDID = '28524b0cfd99874281c1f9cc998870c9f4137c2c';

async function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function takeSnapshot(name) {
  try {
    const res = await fetch(`${WDA}/screenshot`, { signal: AbortSignal.timeout(5000) });
    const json = await res.json();
    if (json.value) {
      await writeFile(`/home/manavoid228/traficAutomationSoftware/artifacts/${name}`, Buffer.from(json.value, 'base64'));
      console.log(`[Snapshot] Saved artifacts/${name}`);
    }
  } catch (err) {
    console.warn(`[Snapshot] Failed to save ${name}:`, err.message);
  }
}

async function run() {
  console.log('====================================================');
  console.log('🧪 TEST 1: Direct Unlock with Primary Passcode 635026');
  console.log('====================================================');

  console.log('1.1. Locking phone via WDA...');
  await fetch(`${WDA}/wda/lock`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  await sleep(1500);

  const lockState1 = await (await fetch(`${WDA}/wda/locked`)).json();
  console.log('1.2. Phone lock state:', lockState1.value);
  if (lockState1.value !== true) {
    throw new Error('Expected phone to be locked!');
  }

  console.log('1.3. Calling directWdaUnlock() (defaults to 635026)...');
  const t0 = Date.now();
  const unlockResult = await directWdaUnlock(WDA, {
    log: (lvl, msg) => console.log(`  [UNLOCK ${lvl.toUpperCase()}] ${msg}`),
  });
  const elapsedSec = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`1.4. directWdaUnlock result: ${unlockResult} (${elapsedSec}s)`);

  const finalLock1 = await (await fetch(`${WDA}/wda/locked`)).json();
  console.log('1.5. Final /wda/locked:', finalLock1.value);
  if (finalLock1.value !== false) {
    throw new Error('TEST 1 FAILED: Phone is still locked!');
  }
  console.log('✅ TEST 1 PASSED: Unlocked on first attempt with 635026!\n');
  await takeSnapshot('test1_unlocked_635026.png');

  console.log('====================================================');
  console.log('🧪 TEST 2: Hard Kill & Complete WDA Resurrection');
  console.log('====================================================');

  console.log('2.1. Locking phone again before killing WDA...');
  await fetch(`${WDA}/wda/lock`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  await sleep(1000);

  console.log('2.2. Simulating CRITICAL CRASH: killing all tidevice & WDA processes...');
  try {
    execSync('fuser -k -9 8100/tcp 2>/dev/null || true');
    execSync('pkill -9 -f "tidevice" 2>/dev/null || true');
  } catch {}
  await sleep(1500);

  console.log('2.3. Probing WDA status (must be DOWN)...');
  const probeDown = await probeWdaReady(1500);
  console.log('Probe down result:', probeDown);
  if (probeDown.ready) {
    throw new Error('WDA is unexpectedly still responding!');
  }
  console.log('Confirmed: WDA is completely DEAD ☠️');

  console.log('\n2.4. Triggering reviveWda() with auto-unlock ladder...');
  const tRevive = Date.now();
  const revived = await reviveWda(
    (lvl, msg) => console.log(`  [REVIVE ${lvl.toUpperCase()}] ${msg}`),
    {
      agentBootDelayMs: 6000,
      totalBudgetMs: 60000,
      autoUnlock: true,
      passcode: '635026',
    }
  );
  const reviveElapsed = ((Date.now() - tRevive) / 1000).toFixed(1);
  console.log(`2.5. reviveWda result: ${revived} (${reviveElapsed}s)`);

  if (!revived) {
    throw new Error('TEST 2 FAILED: reviveWda returned false!');
  }

  console.log('2.6. Verifying WDA health & lock state after resurrection...');
  const probeHealthy = await probeWdaReady(3000);
  console.log('Probe healthy result:', probeHealthy);

  const lockStateAfterRevive = await (await fetch(`${WDA}/wda/locked`)).json();
  console.log('Phone lock state after revive:', lockStateAfterRevive.value);

  await takeSnapshot('test2_resurrected_and_unlocked.png');

  if (probeHealthy.ready && lockStateAfterRevive.value === false) {
    console.log('\n🎉🎉🎉 ALL TESTS PASSED! WDA RESURRECTION & 635026 AUTO-UNLOCK ARE 100% OPERATIONAL! 🎉🎉🎉');
  } else {
    throw new Error(`TEST 2 FAILED: ready=${probeHealthy.ready}, locked=${lockStateAfterRevive.value}`);
  }
}

run().catch((err) => {
  console.error('❌ Test suite failed:', err);
  process.exit(1);
});
