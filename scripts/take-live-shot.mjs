import { writeFile } from 'node:fs/promises';
import path from 'node:path';

const ip = '192.168.137.165';
console.log(`Taking live screenshot from iPhone at http://${ip}:8100/screenshot...`);

const res = await fetch(`http://${ip}:8100/screenshot`, { signal: AbortSignal.timeout(10000) });
const json = await res.json();

if (!json.value) {
  console.error('Failed to get screenshot base64:', json);
  process.exit(1);
}

const buffer = Buffer.from(json.value, 'base64');
const targetFile = 'C:/Users/Costa Del Sol/.gemini/antigravity-ide/brain/f3673b7e-5a03-4904-9c86-66f495b6d102/live_phone_screen_1.png';
await writeFile(targetFile, buffer);
console.log(`Saved screenshot to ${targetFile} (${buffer.length} bytes)`);
