import WebSocket from 'ws';

async function main() {
  const listRes = await fetch('http://127.0.0.1:9223/json');
  const targets = await listRes.json();
  const pageTarget = targets.find(t => t.type === 'page');

  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise(resolve => ws.on('open', resolve));

  let id = 1;
  function call(method, params = {}) {
    return new Promise((resolve, reject) => {
      const msgId = id++;
      const handler = (data) => {
        const msg = JSON.parse(data.toString());
        if (msg.id === msgId) {
          ws.off('message', handler);
          if (msg.error) reject(msg.error);
          else resolve(msg.result);
        }
      };
      ws.on('message', handler);
      ws.send(JSON.stringify({ id: msgId, method, params }));
    });
  }

  const res = await call('Runtime.evaluate', {
    expression: `(async () => {
      try {
        const snapshot = await window.testStand.snapshot();
        const settings = await window.testStand.getSettings();
        const mediaQueue = await window.testStand.getMediaQueue();
        return JSON.stringify({
          engineState: snapshot.engineState,
          currentStage: snapshot.currentStage,
          currentAction: snapshot.currentAction,
          wdaReady: snapshot.wda.ready,
          appiumRunning: snapshot.appium.running,
          profileMode: settings.profileMode,
          operationMode: settings.operationMode,
          activeProfileId: settings.activeProfileId,
          profiles: settings.profileSelectors,
          mediaPath: settings.mediaPath,
          queueLength: mediaQueue.length,
          queuedVideos: mediaQueue.filter(m => m.status === 'queued').map(m => m.name)
        });
      } catch (err) {
        return JSON.stringify({ error: err.message, stack: err.stack });
      }
    })()`,
    awaitPromise: true,
    returnByValue: true,
  });

  console.log('App Status via testStand API:');
  console.log(JSON.parse(res.result.value));
  ws.close();
}

main().catch(console.error);
