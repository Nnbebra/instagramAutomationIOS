import fs from 'node:fs';
import { PNG } from 'pngjs';

const png = PNG.sync.read(fs.readFileSync('test-results/clean-publish-styler/probe_badge_1_tap.png'));

let minX = 9999, maxX = 0, minY = 9999, maxY = 0;
let count = 0;

for (let y = 0; y < png.height; y++) {
  for (let x = 0; x < png.width; x++) {
    const idx = (png.width * y + x) << 2;
    const r = png.data[idx];
    const g = png.data[idx + 1];
    const b = png.data[idx + 2];
    if (r > 240 && g > 240 && b > 240) {
      count++;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
}

console.log(`Total white pixels: ${count}`);
console.log(`Bounding box: x=[${minX}..${maxX}] (${minX/3}..${maxX/3} pt), y=[${minY}..${maxY}] (${minY/3}..${maxY/3} pt)`);
