import {
  WallClockTracker,
  calculatePlannedPcTime,
  getCurrentPcTime,
} from '../src/main/wall-clock-timer.js';

async function runPcTimerSubagentTest() {
  console.log('=== [Subagent: PC Wall-Clock & Sleep Protection Test] Starting tests ===');

  // 1. Current PC host time
  const pcNow = getCurrentPcTime();
  console.log(`Current host PC time: ${pcNow.timeString} (ISO: ${pcNow.iso}, ms: ${pcNow.timestampMs})`);
  if (!pcNow.timeString || pcNow.timeString.length !== 8) {
    throw new Error('Invalid host PC time string format');
  }

  // 2. Planned PC schedule calculation
  const startMs = Date.now();
  const planned15m = calculatePlannedPcTime(startMs, 15);
  console.log(`Planned 15-minute action target PC time: ${planned15m.targetTimeString} (remaining: ${planned15m.remainingMinutes} min)`);
  if (planned15m.remainingMinutes !== 15) {
    throw new Error(`Expected 15 remaining minutes, got ${planned15m.remainingMinutes}`);
  }

  // 3. WallClockTracker normal progression
  const tracker = new WallClockTracker({
    suspensionThresholdMs: 20_000,
    maxCreditedGapSeconds: 5,
  });

  // Small delay
  await new Promise(r => setTimeout(r, 200));
  const normalTick = tracker.tick();
  console.log(`Normal tick: creditedActiveSeconds = ${normalTick.creditedActiveSeconds}s, isSuspensionDetected = ${normalTick.isSuspensionDetected}`);
  if (normalTick.isSuspensionDetected) {
    throw new Error('Unexpected suspension detected on normal tick');
  }

  // 4. Simulated Lid-Close / Sleep Jump (e.g. 15 minutes = 900,000 ms elapsed during sleep)
  // We simulate by monkey-patching Date.now
  const realDateNow = Date.now;
  try {
    const jumpMs = 900_000; // 15 minutes of sleep
    Date.now = () => realDateNow() + jumpMs;

    const sleepTick = tracker.tick();
    console.log(`Sleep tick: gapSeconds = ${sleepTick.gapSeconds}s, creditedActiveSeconds = ${sleepTick.creditedActiveSeconds}s, isSuspensionDetected = ${sleepTick.isSuspensionDetected}`);

    if (!sleepTick.isSuspensionDetected) {
      throw new Error('Suspension was not detected despite 15m gap');
    }
    if (sleepTick.creditedActiveSeconds > 5) {
      throw new Error(`Phantom credit was not capped! Credited: ${sleepTick.creditedActiveSeconds}s (max allowed 5s)`);
    }

    console.log('✅ Sleep drift guard correctly prevented false warmup skipping!');
  } finally {
    Date.now = realDateNow;
  }

  console.log('✅ [Subagent: PC Wall-Clock & Sleep Protection Test] ALL CHECKS PASSED.');
}

runPcTimerSubagentTest().catch(err => {
  console.error('Error in subagent test:', err);
  process.exit(1);
});
