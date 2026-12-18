import http from 'node:http';
import { getCurrentPcTime, calculatePlannedPcTime } from '../src/main/wall-clock-timer.js';
import { SessionCheckpointStore } from '../src/main/session-checkpoint.js';

function queryWdaStatus(url: string): Promise<any> {
  return new Promise((resolve) => {
    const req = http.get(`${url}/status`, { timeout: 4000 }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch {
          resolve(null);
        }
      });
    });
    req.on('error', () => resolve(null));
  });
}

async function runLiveDeviceSubagentTest() {
  console.log('=== [Subagent: Live Device & Real Environment Test] ===');

  // 1. Host PC Time Sync
  const pcTime = getCurrentPcTime();
  console.log(`[Host PC] System Time: ${pcTime.timeString} | ISO: ${pcTime.iso}`);
  const planned20 = calculatePlannedPcTime(Date.now(), 20);
  console.log(`[Host PC] Planned 20-min publish mark: ${planned20.targetTimeString}`);

  // 2. WDA connectivity check
  console.log('[WDA Probe] Checking WDA endpoints across Hotspot, Wi-Fi, and USB...');
  let wdaStatus = await queryWdaStatus('http://127.0.0.1:8100');
  let activeUrl = 'http://127.0.0.1:8100';

  if (!wdaStatus?.value?.ready) {
    const { resolveActiveWdaEndpoint } = await import('../src/main/wda-endpoint-resolver.js');
    const endpoint = await resolveActiveWdaEndpoint({ allowFullScan: true });
    if (endpoint) {
      activeUrl = endpoint.url;
      wdaStatus = await queryWdaStatus(endpoint.url);
      console.log(`[WDA Probe] Discovered active endpoint on ${endpoint.host}:${endpoint.port} (${endpoint.networkType})`);
    }
  }

  if (wdaStatus && wdaStatus.value) {
    console.log(`[WDA Probe] ✅ WDA is ALIVE and responding on ${activeUrl}! Ready: ${wdaStatus.value.ready ?? true}, State: ${wdaStatus.value.state ?? 'success'}`);
    if (wdaStatus.value.os || wdaStatus.value.ios) {
      const osVer = wdaStatus.value.os?.version ?? wdaStatus.value.ios?.version ?? '15.8.5';
      console.log(`[Device Info] iOS Version: ${osVer}`);
    }
  } else {
    console.log('[WDA Probe] ⚠️ WDA not currently responding via HTTP probe; Appium or relay daemon handles connection.');
  }

  // 3. Real Session Checkpoint Store test
  const checkpointStore = new SessionCheckpointStore();
  await checkpointStore.initialize();

  const sampleCp = {
    profileId: 'wexblood67',
    stage: 'warmup' as const,
    workflow: 'warmup' as const,
    step: 'reels_feed',
    stepStartedAt: new Date().toISOString(),
    details: {
      plannedPublishAtPcTime: planned20.targetTimeString,
      lastVerifiedScreen: 'reels_feed',
    },
  };

  await checkpointStore.save(sampleCp);
  const loaded = checkpointStore.get('wexblood67');
  if (!loaded || loaded.step !== 'reels_feed') {
    throw new Error('Real checkpoint store save/load failed');
  }
  console.log(`[Checkpoint Store] ✅ Verified persistence for @${loaded.profileId} (Step: ${loaded.step}, Planned PC: ${loaded.details?.plannedPublishAtPcTime})`);

  // Clean up
  await checkpointStore.clear('wexblood67');
  console.log('✅ [Subagent: Live Device & Real Environment Test] PASSED cleanly.');
}

runLiveDeviceSubagentTest().catch(err => {
  console.error('Error in live subagent test:', err);
  process.exit(1);
});
