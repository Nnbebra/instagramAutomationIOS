import { applyDirectIosEco } from '../src/main/ios-device-eco-service.js';

async function main() {
  console.log('--- TEST 1: Applying Direct Eco Mode ON (0% Brightness, Dark Appearance) ---');
  const t0 = Date.now();
  const ecoOnRes = await applyDirectIosEco('http://127.0.0.1:8100', true, {
    log: (lvl, msg) => console.log(`[ECO-ON] [${lvl}] ${msg}`),
  });
  console.log('ECO ON completed in', Date.now() - t0, 'ms. Result:', ecoOnRes);

  await new Promise(r => setTimeout(r, 2000));

  console.log('--- TEST 2: Restoring Direct Normal Mode (50% Brightness) ---');
  const t1 = Date.now();
  const ecoOffRes = await applyDirectIosEco('http://127.0.0.1:8100', false, {
    normalRatio: 0.50,
    log: (lvl, msg) => console.log(`[ECO-OFF] [${lvl}] ${msg}`),
  });
  console.log('ECO OFF completed in', Date.now() - t1, 'ms. Result:', ecoOffRes);
}

main().catch(err => {
  console.error('Test error:', err);
  process.exit(1);
});
