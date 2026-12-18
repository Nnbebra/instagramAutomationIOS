import { directWdaUnlock } from '../src/main/device-unlock.js';

const WDA = 'http://127.0.0.1:8100';

async function main() {
  console.log('--- TEST 1: Locking device ---');
  const lockRes = await fetch(`${WDA}/wda/lock`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  console.log('Lock HTTP status:', lockRes.status);
  await new Promise(r => setTimeout(r, 1000));

  const lockedCheck = await (await fetch(`${WDA}/wda/locked`)).json();
  console.log('Is device locked?:', lockedCheck.value);

  console.log('\n--- TEST 2: Calling directWdaUnlock() ---');
  const unlocked = await directWdaUnlock(WDA, {
    passcode: '649153',
    fallbackPasscode: '635026',
    log: (level, msg) => console.log(`[LOG ${level.toUpperCase()}] ${msg}`),
  });

  console.log('\n--- TEST 3: Result verification ---');
  console.log('directWdaUnlock returned:', unlocked);

  const finalLock = await (await fetch(`${WDA}/wda/locked`)).json();
  console.log('Final /wda/locked:', finalLock.value);

  if (unlocked && finalLock.value === false) {
    console.log('🎉🎉🎉 E2E TEST PASSED COMPLETELY! 🎉🎉🎉');
  } else {
    console.error('❌ Test failed.');
    process.exit(1);
  }
}

main().catch(console.error);
