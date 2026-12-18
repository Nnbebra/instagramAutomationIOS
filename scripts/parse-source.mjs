import fs from 'node:fs';

const file = process.argv[2];
const xml = fs.readFileSync(file, 'utf8');

const decode = s => s
  .replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
  .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

console.log('=== ALL CELLS ===');
for (const m of xml.matchAll(/<XCUIElementTypeCell\b[^>]*>/gu)) {
  const tag = m[0];
  const name = decode(tag.match(/\bname="((?:[^"]|\\")*)"/u)?.[1] ?? '');
  const label = decode(tag.match(/\blabel="((?:[^"]|\\")*)"/u)?.[1] ?? '');
  const x = tag.match(/\bx="(\d+)"/u)?.[1];
  const y = tag.match(/\by="(\d+)"/u)?.[1];
  const w = tag.match(/\bwidth="(\d+)"/u)?.[1];
  console.log(`CELL name=[${name}] label=[${label}] pos=(${x},${y}) w=${w}`);
}

console.log('\n=== BUTTONS ===');
for (const m of xml.matchAll(/<XCUIElementTypeButton\b[^>]*>/gu)) {
  const tag = m[0];
  const name = decode(tag.match(/\bname="((?:[^"]|\\")*)"/u)?.[1] ?? '');
  const label = decode(tag.match(/\blabel="((?:[^"]|\\")*)"/u)?.[1] ?? '');
  const x = tag.match(/\bx="(\d+)"/u)?.[1];
  const y = tag.match(/\by="(\d+)"/u)?.[1];
  console.log(`BTN name=[${name}] label=[${label}] pos=(${x},${y})`);
}
