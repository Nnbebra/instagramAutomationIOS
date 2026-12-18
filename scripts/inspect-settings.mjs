import fs from 'node:fs/promises';

async function main() {
  const sid = '1CE69924-6C70-4F12-BED9-4AC17DED3731';
  const base = 'http://127.0.0.1:8100';

  // Take screenshot
  const scrRes = await fetch(`${base}/screenshot`);
  const scrData = await scrRes.json();
  if (scrData.value) {
    await fs.writeFile('/tmp/current_screen.png', Buffer.from(scrData.value, 'base64'));
    console.log('Saved /tmp/current_screen.png');
  }

  // Active app info
  const appRes = await fetch(`${base}/session/${sid}/wda/activeAppInfo`);
  console.log('Active app:', await appRes.json());

  // Get source
  const srcRes = await fetch(`${base}/session/${sid}/source`);
  const srcData = await srcRes.json();
  const xml = srcData.value || '';
  console.log('XML length:', xml.length);
  await fs.writeFile('/tmp/screen_source.xml', xml);
  console.log('Saved /tmp/screen_source.xml');

  // Print first 500 characters
  console.log('XML snippet:\n', xml.slice(0, 500));
}

main().catch(console.error);
