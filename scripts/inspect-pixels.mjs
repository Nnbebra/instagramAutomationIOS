import fs from 'node:fs';
import { PNG } from 'pngjs';

const png = PNG.sync.read(fs.readFileSync('test-results/clean-publish-styler/probe_badge_1_tap.png'));
console.log('Image dimensions:', png.width, png.height);

for (let y = 780; y <= 830; y += 10) {
  for (let x = 500; x <= 750; x += 50) {
    const idx = (png.width * y + x) << 2;
    const r = png.data[idx];
    const g = png.data[idx + 1];
    const b = png.data[idx + 2];
    console.log(`x=${x}, y=${y} -> R=${r} G=${g} B=${b}`);
  }
}
