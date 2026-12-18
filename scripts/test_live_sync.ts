import { WdaDirectClient, discoverDeviceAccountsDetailed } from '../src/main/account-recap-harvester.js';
import { RecapDatabase } from '../src/main/recap-database.js';
import { directWdaUnlock } from '../src/main/device-unlock.js';

async function run() {
  console.log('=== STARTING LIVE ACCOUNT DISCOVERY & SYNC TEST ===');
  const wdaUrl = 'http://127.0.0.1:8100';

  // 1. Unlock device
  console.log('1. Checking device lock status...');
  await directWdaUnlock(wdaUrl, { log: (_lvl, msg) => console.log(`   [unlock] ${msg}`) });

  // 2. Discover accounts
  console.log('2. Running discoverDeviceAccountsDetailed...');
  const wda = new WdaDirectClient(wdaUrl);
  const screenshotDir = '/home/manavoid228/sync_screenshots';
  const discovery = await discoverDeviceAccountsDetailed(
    wda,
    (msg) => console.log(`   [discovery] ${msg}`),
    screenshotDir
  );

  console.log('\n--- DISCOVERY RESULT ---');
  console.log('Drawer opened successfully:', discovery.drawerOpenedSuccessfully);
  console.log('Active account detected:', discovery.activeAccount);
  console.log('Total accounts found:', discovery.accounts.length);
  console.log('Raw handles:', discovery.rawHandles);
  for (const acc of discovery.accounts) {
    console.log(`  • @${acc.handle} (active: ${acc.isActive}, label: "${acc.label}")`);
  }

  // 3. Sync with RecapDatabase
  console.log('\n3. Syncing with RecapDatabase SQLite...');
  const recapDb = new RecapDatabase('/home/manavoid228/traficAutomationSoftware/data/recap_analytics.sqlite');
  await recapDb.initialize();

  const diff = await recapDb.syncDeviceAccounts('iphone-7-plus', discovery.rawHandles, 'live_test_sync');
  console.log('\n--- SYNC DIFF RESULT ---');
  console.log('Added:', diff.added);
  console.log('Retained:', diff.retained);
  console.log('Removed:', diff.removed);
  console.log('Total active:', diff.totalActive);

  // 4. Query accounts table
  const activeInDb = await recapDb.getRegisteredAccounts('iphone-7-plus');
  console.log('\n--- ACTIVE ACCOUNTS IN SQLITE ---');
  console.log('Registered accounts in DB:', activeInDb);

  console.log('\n=== TEST COMPLETED SUCCESSFULLY ===');
}

run().catch(err => {
  console.error('FAILED:', err);
  process.exit(1);
});
