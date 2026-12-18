import fs from 'node:fs';
import { PNG } from 'pngjs';

const p0 = PNG.sync.read(fs.readFileSync('test-results/clean-publish-styler/probe_badge_0_none.png'));
const p1 = PNG.sync.read(fs.readFileSync('test-results/clean-publish-styler/probe_badge_1_tap.png'));

let diffCount = 0;
let minX = 9999, maxX = 0, minY = 9999, maxY = 0;

for (let y = 0; y < p0.height; y++) {
  for (let x = 0; x < p0.width; x++) {
    const idx = (p0.width * y + x) << 2;
    const diff = Math.abs(p0.data[idx] - p1.data[idx]) +
                 Math.abs(p0.data[idx+1] - p1.data[idx+1]) +
                 Math.abs(p0.data[idx+2] - p1.data[idx+2]);
    if (diff > 30) {
      diffCount++;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
}

console.log(`Diff pixels: ${diffCount}`);
console.log(`Diff bounding box: x=[${minX}..${maxX}] (${minX/3}..${maxX/3} pt), y=[${minY}..${maxY}] (${minY/3}..${maxY/3} pt)`);
