import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import { PNG } from 'pngjs';
import {
  computeFileSha256,
  computeCenterSquareDHash,
  computeDominantColors,
  computeHammingDistance,
  computeInstagramEditorContentPHash,
  computeImageDHash,
  computeVisualSimilarity,
  extractVideoKeyframeWithFfmpeg,
  extractVideoKeyframesAtIntegerSeconds,
} from './video-visual-fingerprint.js';
import { createHash } from 'node:crypto';
import { unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

function createSyntheticPng(width: number, height: number, pattern: 'gradient' | 'checker' | 'solid'): Buffer {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (width * y + x) << 2;
      if (pattern === 'gradient') {
        png.data[idx] = Math.round((x / width) * 255);
        png.data[idx + 1] = Math.round((y / height) * 255);
        png.data[idx + 2] = 128;
        png.data[idx + 3] = 255;
      } else if (pattern === 'checker') {
        const val = ((Math.floor(x / 10) + Math.floor(y / 10)) % 2 === 0) ? 255 : 0;
        png.data[idx] = val;
        png.data[idx + 1] = val;
        png.data[idx + 2] = val;
        png.data[idx + 3] = 255;
      } else {
        png.data[idx] = 100;
        png.data[idx + 1] = 150;
        png.data[idx + 2] = 200;
        png.data[idx + 3] = 255;
      }
    }
  }
  return PNG.sync.write(png);
}

describe('VideoVisualFingerprint Engine', () => {
  it('computes the source SHA-256 through the file stream', async () => {
    const filePath = path.resolve('video-visual-stream-sha.fixture');
    const payload = Buffer.alloc(2 * 1024 * 1024 + 19, 0x5a);
    await writeFile(filePath, payload);
    try {
      expect(await computeFileSha256(filePath)).toBe(createHash('sha256').update(payload).digest('hex'));
    } finally {
      await unlink(filePath).catch(() => {});
    }
  });

  it('computes deterministic 64-bit dHash for synthetic frames', () => {
    const buf1 = createSyntheticPng(100, 100, 'gradient');
    const buf2 = createSyntheticPng(100, 100, 'gradient');
    const hash1 = computeImageDHash(buf1);
    const hash2 = computeImageDHash(buf2);

    expect(hash1).toHaveLength(16);
    expect(hash1).toBe(hash2);
    expect(computeHammingDistance(hash1, hash2)).toBe(0);
    expect(computeVisualSimilarity(hash1, hash2)).toBe(1.0);
  });

  it('hashes the Instagram editor content band without top and bottom controls', () => {
    const source = PNG.sync.read(createSyntheticPng(120, 200, 'checker'));
    const preview = new PNG({ width: source.width, height: source.height });
    source.data.copy(preview.data);
    for (let y = 0; y < preview.height; y += 1) {
      if (y >= 50 && y < 140) continue;
      for (let x = 0; x < preview.width; x += 1) {
        const offset = (y * preview.width + x) * 4;
        preview.data[offset] = y < 50 ? 240 : 12;
        preview.data[offset + 1] = y < 50 ? 20 : 232;
        preview.data[offset + 2] = y < 50 ? 120 : 32;
        preview.data[offset + 3] = 255;
      }
    }

    expect(computeInstagramEditorContentPHash(PNG.sync.write(preview)))
      .toBe(computeInstagramEditorContentPHash(createSyntheticPng(120, 200, 'checker')));
  });

  it('differentiates distinct patterns with significant Hamming distance', () => {
    const gradientBuf = createSyntheticPng(100, 100, 'gradient');
    const checkerBuf = createSyntheticPng(100, 100, 'checker');
    const hashGrad = computeImageDHash(gradientBuf);
    const hashCheck = computeImageDHash(checkerBuf);

    const dist = computeHammingDistance(hashGrad, hashCheck);
    expect(dist).toBeGreaterThan(15);
    expect(computeVisualSimilarity(hashGrad, hashCheck)).toBeLessThan(0.75);
  });

  it('supports center square crop matching on portrait 9:16 frames', () => {
    // 9:16 portrait image (e.g. 90x160)
    const portraitBuf = createSyntheticPng(90, 160, 'gradient');
    const squareDHash = computeCenterSquareDHash(portraitBuf);

    expect(squareDHash).toHaveLength(16);

    // Now extract the exact center square as a separate image and verify hashes match closely
    const centerPng = new PNG({ width: 90, height: 90 });
    const fullPng = PNG.sync.read(portraitBuf);
    const yOffset = Math.floor((160 - 90) / 2);

    for (let y = 0; y < 90; y++) {
      for (let x = 0; x < 90; x++) {
        const srcIdx = (90 * (y + yOffset) + x) << 2;
        const dstIdx = (90 * y + x) << 2;
        centerPng.data[dstIdx] = fullPng.data[srcIdx] ?? 0;
        centerPng.data[dstIdx + 1] = fullPng.data[srcIdx + 1] ?? 0;
        centerPng.data[dstIdx + 2] = fullPng.data[srcIdx + 2] ?? 0;
        centerPng.data[dstIdx + 3] = fullPng.data[srcIdx + 3] ?? 255;
      }
    }
    const centerBuf = PNG.sync.write(centerPng);
    const directDHash = computeImageDHash(centerBuf);

    // The center square hash computed on the full frame must match the direct crop
    const dist = computeHammingDistance(squareDHash, directDHash);
    expect(dist).toBeLessThanOrEqual(2);
    expect(computeVisualSimilarity(squareDHash, directDHash)).toBeGreaterThanOrEqual(0.95);
  });

  it('computes dominant color vectors across a 3x3 grid', () => {
    const solidBuf = createSyntheticPng(60, 60, 'solid');
    const colors = computeDominantColors(solidBuf);

    // 9 samples * 3 RGB values = 27 entries
    expect(colors).toHaveLength(27);
    expect(colors[0]).toBe(100);
    expect(colors[1]).toBe(150);
    expect(colors[2]).toBe(200);
  });

  it('computes accurate Hamming distance between edge cases', () => {
    expect(computeHammingDistance('0000000000000000', '0000000000000000')).toBe(0);
    expect(computeHammingDistance('0000000000000000', '0000000000000001')).toBe(1);
    expect(computeHammingDistance('ffffffffffffffff', '0000000000000000')).toBe(64);
    expect(computeVisualSimilarity('ffffffffffffffff', '0000000000000000')).toBe(0.0);
  });

  it('keeps raw encoded orientation by default and applies display rotation only when requested', async () => {
    const ffmpegBin = path.resolve('node_modules/ffmpeg-static/ffmpeg.exe');
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vvf-rot-'));
    const prevFfmpeg = process.env.FFMPEG_PATH;
    process.env.FFMPEG_PATH = ffmpegBin;
    try {
      const rawMov = path.join(tmpDir, 'raw.mov');
      const rotatedMov = path.join(tmpDir, 'rotated.mov');
      execFileSync(ffmpegBin, [
        '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=10:d=3',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', rawMov,
      ], { stdio: 'ignore' });
      execFileSync(ffmpegBin, [
        '-y', '-display_rotation:v:0', '-90', '-i', rawMov, '-c', 'copy', rotatedMov,
      ], { stdio: 'ignore' });

      const rawBuf = await extractVideoKeyframeWithFfmpeg(rotatedMov, 1, false);
      const rotBuf = await extractVideoKeyframeWithFfmpeg(rotatedMov, 1, true);
      expect(rawBuf).not.toBeNull();
      expect(rotBuf).not.toBeNull();
      const rawPng = PNG.sync.read(rawBuf!);
      const rotPng = PNG.sync.read(rotBuf!);
      expect(rawPng.width).toBeGreaterThan(rawPng.height);
      expect(rotPng.height).toBeGreaterThan(rotPng.width);

      const rotFrames = await extractVideoKeyframesAtIntegerSeconds(rotatedMov, 3, true);
      expect(rotFrames.length).toBe(3);
      expect(rotFrames.map(f => f.atSeconds)).toEqual([0, 1, 2]);
      expect(rotFrames.every(f => f.informative && f.pHash && f.previewPHash && f.squarePHash)).toBe(true);
    } finally {
      if (prevFfmpeg === undefined) delete process.env.FFMPEG_PATH;
      else process.env.FFMPEG_PATH = prevFfmpeg;
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 15_000);
});
