import { PNG } from 'pngjs';
import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { formatDurationLabel, readVideoMetadataFromFile } from './video-metadata.js';
import type { TimedFrameFingerprint } from './media-identity.js';

export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface VideoVisualFingerprint {
  filePath: string;
  fileName: string;
  sha256: string;
  fileSizeBytes: number;
  /** Display-oriented dimensions reported by FFmpeg after applying track rotation; 0 means unavailable. */
  width: number;
  height: number;
  /** Track display rotation normalized to [0, 360), or null when no rotation metadata was reported. */
  rotationDegrees: number | null;
  durationSeconds: number;
  durationLabel: string;
  visualHash: string;          // 64-bit dHash of full frame
  squareVisualHash: string;    // 64-bit dHash of center square crop (for Instagram gallery matching)
  dominantColors: number[];    // 3x3 average RGB samples [r0, g0, b0, ..., r8, g8, b8]
  thumbnailBase64?: string;
  frames: TimedFrameFingerprint[];
}

/**
 * Computes a 64-bit difference hash (dHash) from a PNG buffer.
 * If `crop` is provided, samples exclusively within that bounding box.
 */
export function computeImageDHash(pngBuffer: Buffer, crop?: CropRect): string {
  const png = PNG.sync.read(pngBuffer);

  const x0 = Math.max(0, Math.floor(crop ? crop.x : 0));
  const y0 = Math.max(0, Math.floor(crop ? crop.y : 0));
  const w = Math.min(png.width - x0, Math.floor(crop ? crop.width : png.width));
  const h = Math.min(png.height - y0, Math.floor(crop ? crop.height : png.height));

  if (w <= 0 || h <= 0) {
    return '0000000000000000';
  }

  // 9 horizontal samples, 8 vertical samples
  const lumGrid: number[][] = [];
  for (let row = 0; row < 8; row++) {
    const rRow: number[] = [];
    const sampleY = Math.min(png.height - 1, y0 + Math.floor(((row + 0.5) * h) / 8));
    for (let col = 0; col < 9; col++) {
      const sampleX = Math.min(png.width - 1, x0 + Math.floor(((col + 0.5) * w) / 9));
      const idx = (png.width * sampleY + sampleX) << 2;
      const r = png.data[idx] ?? 0;
      const g = png.data[idx + 1] ?? 0;
      const b = png.data[idx + 2] ?? 0;
      // Rec. 601 luma formula
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      rRow.push(luma);
    }
    lumGrid.push(rRow);
  }

  // Compare adjacent pixels across each row (64 comparisons total)
  let hashHex = '';
  for (let row = 0; row < 8; row++) {
    let byteVal = 0;
    const rowArr = lumGrid[row] ?? [];
    for (let col = 0; col < 8; col++) {
      const bit = (rowArr[col] ?? 0) > (rowArr[col + 1] ?? 0) ? 1 : 0;
      byteVal = (byteVal << 1) | bit;
    }
    hashHex += byteVal.toString(16).padStart(2, '0');
  }

  return hashHex;
}

/** Computes a 64-bit low-frequency perceptual hash (pHash) from a PNG frame. */
export function computeImagePHash(pngBuffer: Buffer, crop?: CropRect): string {
  const png = PNG.sync.read(pngBuffer);
  const x0 = Math.max(0, Math.floor(crop ? crop.x : 0));
  const y0 = Math.max(0, Math.floor(crop ? crop.y : 0));
  const width = Math.min(png.width - x0, Math.floor(crop ? crop.width : png.width));
  const height = Math.min(png.height - y0, Math.floor(crop ? crop.height : png.height));
  if (width <= 0 || height <= 0) return '0000000000000000';
  const size = 32;
  const pixels = new Float64Array(size * size);
  for (let y = 0; y < size; y += 1) {
    const sy0 = y0 + Math.floor((y * height) / size);
    const sy1 = Math.min(png.height, Math.max(sy0 + 1, y0 + Math.floor(((y + 1) * height) / size)));
    const stepY = Math.max(1, Math.floor((sy1 - sy0) / 4));
    for (let x = 0; x < size; x += 1) {
      const sx0 = x0 + Math.floor((x * width) / size);
      const sx1 = Math.min(png.width, Math.max(sx0 + 1, x0 + Math.floor(((x + 1) * width) / size)));
      const stepX = Math.max(1, Math.floor((sx1 - sx0) / 4));
      let sum = 0;
      let count = 0;
      for (let py = sy0; py < sy1; py += stepY) {
        for (let px = sx0; px < sx1; px += stepX) {
          const offset = (py * png.width + px) << 2;
          sum += 0.299 * (png.data[offset] ?? 0) + 0.587 * (png.data[offset + 1] ?? 0) + 0.114 * (png.data[offset + 2] ?? 0);
          count += 1;
        }
      }
      pixels[y * size + x] = count > 0 ? sum / count : 0;
    }
  }

  const cosines = Array.from({ length: 8 }, (_, frequency) =>
    Float64Array.from({ length: size }, (_, coordinate) => Math.cos(((2 * coordinate + 1) * frequency * Math.PI) / (2 * size))),
  );
  const coefficients: number[] = [];
  for (let v = 0; v < 8; v += 1) {
    for (let u = 0; u < 8; u += 1) {
      let coefficient = 0;
      for (let y = 0; y < size; y += 1) {
        const cosY = cosines[v]?.[y] ?? 0;
        for (let x = 0; x < size; x += 1) {
          coefficient += (pixels[y * size + x] ?? 0) * (cosines[u]?.[x] ?? 0) * cosY;
        }
      }
      coefficients.push(coefficient);
    }
  }

  const sorted = coefficients.slice(1).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
  let hash = '';
  for (let start = 0; start < 64; start += 8) {
    let byte = 0;
    for (let offset = start; offset < start + 8; offset += 1) byte = (byte << 1) | ((coefficients[offset] ?? 0) > median ? 1 : 0);
    hash += byte.toString(16).padStart(2, '0');
  }
  return hash;
}

/**
 * Hashes the central Instagram editor content band, where its persistent top
 * and bottom controls do not cover the selected video. `canvas` is an optional
 * pixel-space screenshot crop; source video frames use the entire image.
 */
export function computeInstagramEditorContentPHash(pngBuffer: Buffer, canvas?: CropRect): string {
  const png = PNG.sync.read(pngBuffer);
  const x = Math.max(0, Math.floor(canvas?.x ?? 0));
  const y = Math.max(0, Math.floor(canvas?.y ?? 0));
  const width = Math.min(png.width - x, Math.floor(canvas?.width ?? png.width));
  const height = Math.min(png.height - y, Math.floor(canvas?.height ?? png.height));
  if (width <= 0 || height <= 0) return '0000000000000000';
  const band = { x, y: y + Math.floor(height * 0.25), width, height: Math.max(1, Math.floor(height * 0.45)) };
  return computeImagePHash(pngBuffer, band);
}

/**
 * Computes dHash specifically for the center square crop of an image.
 * This is crucial for matching portrait (9:16) videos against Instagram's 1:1 gallery grid cells.
 */
export function computeCenterSquareDHash(pngBuffer: Buffer): string {
  const png = PNG.sync.read(pngBuffer);
  const size = Math.min(png.width, png.height);
  const x = Math.floor((png.width - size) / 2);
  const y = Math.floor((png.height - size) / 2);

  return computeImageDHash(pngBuffer, { x, y, width: size, height: size });
}

/**
 * Computes the Hamming distance (number of bit differences) between two 64-bit hex dHashes.
 * Range: 0 (identical) to 64 (maximum difference).
 */
export function computeHammingDistance(hashA: string, hashB: string): number {
  if (!hashA || !hashB || hashA.length !== 16 || hashB.length !== 16) {
    return 64;
  }

  let distance = 0;
  for (let i = 0; i < 16; i += 2) {
    const byteA = parseInt(hashA.slice(i, i + 2), 16) || 0;
    const byteB = parseInt(hashB.slice(i, i + 2), 16) || 0;
    let xor = byteA ^ byteB;
    while (xor > 0) {
      distance += xor & 1;
      xor >>= 1;
    }
  }
  return distance;
}

/**
 * Converts Hamming distance to a normalized similarity score from 0.0 to 1.0.
 * A score >= 0.82 (Hamming distance <= 11) is considered a confirmed match.
 */
export function computeVisualSimilarity(hashA: string, hashB: string): number {
  const dist = computeHammingDistance(hashA, hashB);
  return Math.max(0, Number((1 - dist / 64).toFixed(3)));
}

/**
 * Computes average RGB values across a 3x3 grid (9 color samples, 27 numbers).
 */
export function computeDominantColors(pngBuffer: Buffer, crop?: CropRect): number[] {
  const png = PNG.sync.read(pngBuffer);
  const x0 = Math.max(0, Math.floor(crop ? crop.x : 0));
  const y0 = Math.max(0, Math.floor(crop ? crop.y : 0));
  const w = Math.min(png.width - x0, Math.floor(crop ? crop.width : png.width));
  const h = Math.min(png.height - y0, Math.floor(crop ? crop.height : png.height));

  const colors: number[] = [];
  for (let row = 0; row < 3; row++) {
    const sampleY = Math.min(png.height - 1, y0 + Math.floor(((row + 0.5) * h) / 3));
    for (let col = 0; col < 3; col++) {
      const sampleX = Math.min(png.width - 1, x0 + Math.floor(((col + 0.5) * w) / 3));
      const idx = (png.width * sampleY + sampleX) << 2;
      colors.push(png.data[idx] ?? 0, png.data[idx + 1] ?? 0, png.data[idx + 2] ?? 0);
    }
  }
  return colors;
}

/**
 * Extracts a keyframe at 1.0 second from a video using ffmpeg, if available.
 * Returns a PNG Buffer, or null if ffmpeg fails or is not available.
 */
export async function extractVideoKeyframeWithFfmpeg(
  videoPath: string,
  timestampSeconds = 1.0,
  applyDisplayRotation = false,
): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const resolvedBin = process.env.FFMPEG_PATH?.trim() || 'ffmpeg';

    const args = [
      '-ss', String(timestampSeconds),
      // Fingerprints describe encoded content, not the display transform.
      // Applying track rotation here made the same frames hash differently
      // from an otherwise identical file without rotation metadata.
      ...(applyDisplayRotation ? [] : ['-noautorotate']),
      '-i', videoPath,
      '-vframes', '1',
      '-vf', 'scale=min(512\\,iw):-2',
      '-f', 'image2pipe',
      '-vcodec', 'png',
      'pipe:1',
    ];

    try {
      const proc = spawn(resolvedBin, args, { stdio: ['ignore', 'pipe', 'ignore'] });
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      let settled = false;
      const finish = (buffer: Buffer | null): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(buffer);
      };

      proc.stdout.on('data', (c: Buffer) => {
        totalBytes += c.length;
        if (totalBytes > 8 * 1024 * 1024) {
          try { proc.kill(); } catch {}
          finish(null);
          return;
        }
        chunks.push(c);
      });
      proc.on('close', (code) => {
        if (code === 0 && chunks.length > 0) {
          finish(Buffer.concat(chunks));
        } else {
          finish(null);
        }
      });
      proc.on('error', () => finish(null));

      // 15 second safety timeout so 4K HEVC mid-clip seeks do not drop frames
      const timer = setTimeout(() => {
        try { proc.kill(); } catch {}
        finish(null);
      }, 15_000);
    } catch {
      resolve(null);
    }
  });
}

/** Read effective frame geometry and display rotation from FFmpeg's decoded first frame. */
export async function probeVideoGeometryWithFfmpeg(
  videoPath: string,
): Promise<{ width: number; height: number; rotationDegrees: number | null } | null> {
  return new Promise(resolve => {
    const resolvedBin = process.env.FFMPEG_PATH?.trim() || 'ffmpeg';
    let settled = false;
    let diagnostic = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: { width: number; height: number; rotationDegrees: number | null } | null) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };
    try {
      const proc = spawn(resolvedBin, [
        '-hide_banner', '-loglevel', 'info', '-i', videoPath,
        '-map', '0:v:0', '-frames:v', '1', '-vf', 'showinfo', '-f', 'null', '-',
      ], { stdio: ['ignore', 'ignore', 'pipe'] });
      proc.stderr.on('data', (chunk: Buffer) => {
        diagnostic += chunk.toString();
        if (diagnostic.length > 512 * 1024) {
          try { proc.kill(); } catch {}
          finish(null);
        }
      });
      proc.on('error', () => finish(null));
      proc.on('close', code => {
        if (code !== 0) { finish(null); return; }
        const geometry = /\bs:(\d{2,5})x(\d{2,5})(?:\s|$)/u.exec(diagnostic);
        if (!geometry) { finish(null); return; }
        const width = Number(geometry[1]);
        const height = Number(geometry[2]);
        if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
          finish(null);
          return;
        }
        const rotationText = /displaymatrix:\s*rotation of\s*(-?\d+(?:\.\d+)?)\s*degrees/iu.exec(diagnostic)?.[1];
        const parsedRotation = rotationText === undefined ? null : Number(rotationText);
        const rotationDegrees = parsedRotation === null || !Number.isFinite(parsedRotation)
          ? null
          : ((Math.round(parsedRotation / 90) * 90) % 360 + 360) % 360;
        finish({ width, height, rotationDegrees });
      });
      timer = setTimeout(() => {
        try { proc.kill(); } catch {}
        finish(null);
      }, 10_000);
    } catch {
      finish(null);
    }
  });
}

/** Extracts a bounded temporal sample from the actual video stream. */
export async function extractTemporalFrameFingerprints(
  videoPath: string,
  durationSeconds: number,
  frameCount = 8,
): Promise<TimedFrameFingerprint[]> {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return [];
  const count = Math.max(3, Math.min(16, Math.floor(frameCount)));
  const frames: TimedFrameFingerprint[] = [];
  for (let index = 0; index < count; index += 1) {
    const atSeconds = durationSeconds * ((index + 0.5) / count);
    const pngBuffer = await extractVideoKeyframeWithFfmpeg(videoPath, atSeconds);
    if (!pngBuffer) continue;
    try {
      const png = PNG.sync.read(pngBuffer);
      const squareSize = Math.min(png.width, png.height);
      frames.push({
        atSeconds,
        hash: computeImageDHash(pngBuffer),
        pHash: computeImagePHash(pngBuffer),
        previewPHash: computeInstagramEditorContentPHash(pngBuffer),
        squarePHash: computeImagePHash(pngBuffer, {
          x: Math.floor((png.width - squareSize) / 2),
          y: Math.floor((png.height - squareSize) / 2),
          width: squareSize,
          height: squareSize,
        }),
        informative: isInformativeFrame(pngBuffer),
      });
    } catch {
      // Keep the missing sample visible in the incomplete frame count below.
    }
  }
  return frames;
}

/** Extracts temporal frames at 1-second intervals across the video stream for precise preview alignment. */
export async function extractVideoKeyframesAtIntegerSeconds(
  videoPath: string,
  durationSeconds: number,
  applyDisplayRotation = false,
): Promise<TimedFrameFingerprint[]> {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return [];
  const frames: TimedFrameFingerprint[] = [];
  for (let s = 0; s < durationSeconds; s += 1.0) {
    const pngBuffer = await extractVideoKeyframeWithFfmpeg(videoPath, s, applyDisplayRotation).catch(() => null);
    if (!pngBuffer) continue;
    try {
      const png = PNG.sync.read(pngBuffer);
      const squareSize = Math.min(png.width, png.height);
      frames.push({
        atSeconds: s,
        hash: computeImageDHash(pngBuffer),
        pHash: computeImagePHash(pngBuffer),
        previewPHash: computeInstagramEditorContentPHash(pngBuffer),
        squarePHash: computeImagePHash(pngBuffer, {
          x: Math.floor((png.width - squareSize) / 2),
          y: Math.floor((png.height - squareSize) / 2),
          width: squareSize,
          height: squareSize,
        }),
        informative: isInformativeFrame(pngBuffer),
      });
    } catch {
      // ignore decoding error
    }
  }
  return frames;
}

function isInformativeFrame(pngBuffer: Buffer): boolean {
  const png = PNG.sync.read(pngBuffer);
  let sum = 0;
  let sumSquares = 0;
  let samples = 0;
  const strideX = Math.max(1, Math.floor(png.width / 32));
  const strideY = Math.max(1, Math.floor(png.height / 32));
  for (let y = 0; y < png.height; y += strideY) {
    for (let x = 0; x < png.width; x += strideX) {
      const offset = (png.width * y + x) << 2;
      const luma = 0.299 * (png.data[offset] ?? 0) + 0.587 * (png.data[offset + 1] ?? 0) + 0.114 * (png.data[offset + 2] ?? 0);
      sum += luma;
      sumSquares += luma * luma;
      samples += 1;
    }
  }
  if (!samples) return false;
  const mean = sum / samples;
  const variance = Math.max(0, sumSquares / samples - mean * mean);
  return mean >= 8 && mean <= 247 && variance >= 4;
}

/**
 * Extracts a complete multi-layered visual fingerprint for a video file.
 * Supports passing an optional pre-computed thumbnail buffer (e.g. from Telegram).
 */
export async function extractVideoVisualFingerprint(
  filePath: string,
  explicitThumbBuffer?: Buffer,
): Promise<VideoVisualFingerprint> {
  const resolvedPath = path.resolve(filePath);
  const fileStat = await stat(resolvedPath);
  // Hash large source videos as a stream; do not retain a second full-size copy in RAM.
  const sha256 = await computeFileSha256(resolvedPath);

  // ffprobe reads container metadata without loading the media payload into memory.
  const metadata = await readVideoMetadataFromFile(resolvedPath).catch(() => null)
    ?? await probeVideoMetadataWithFfprobe(resolvedPath);
  const durationSeconds = metadata?.durationSeconds ?? 0;
  const durationLabel = metadata?.durationLabel ?? '0:00';
  const geometry = await probeVideoGeometryWithFfmpeg(resolvedPath);

  // 3. Visual Frame extraction
  let frameBuffer: Buffer | null = explicitThumbBuffer ?? null;
  if (!frameBuffer) {
    frameBuffer = await extractVideoKeyframeWithFfmpeg(resolvedPath, Math.min(1.0, durationSeconds > 0 ? durationSeconds * 0.2 : 0.5));
  }

  const temporalSampleCount = durationSeconds > 0 && durationSeconds <= 1.5 ? 16 : 8;
  const frames = await extractTemporalFrameFingerprints(resolvedPath, durationSeconds, temporalSampleCount);

  let visualHash = '';
  let squareVisualHash = '';
  let dominantColors: number[] = [];
  let thumbnailBase64: string | undefined;

  if (frameBuffer) {
    try {
      visualHash = computeImageDHash(frameBuffer);
      squareVisualHash = computeCenterSquareDHash(frameBuffer);
      dominantColors = computeDominantColors(frameBuffer);
      thumbnailBase64 = frameBuffer.toString('base64');
    } catch {
      // If frame decoding failed
      frameBuffer = null;
    }
  }

  // A content hash is not a visual fingerprint. Keep visual identity unknown
  // when frame extraction fails so callers can fail closed.
  if (!visualHash) {
    throw new Error(`Unable to extract a visual frame from ${path.basename(resolvedPath)}`);
  }

  return {
    filePath: resolvedPath,
    fileName: path.basename(resolvedPath),
    sha256,
    fileSizeBytes: fileStat.size,
    width: geometry?.width ?? 0,
    height: geometry?.height ?? 0,
    rotationDegrees: geometry?.rotationDegrees ?? null,
    durationSeconds,
    durationLabel,
    visualHash,
    squareVisualHash,
    dominantColors,
    thumbnailBase64,
    frames,
  };
}

export async function computeFileSha256(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  const stream = createReadStream(filePath);
  stream.on('data', chunk => hash.update(chunk));
  await once(stream, 'end');
  return hash.digest('hex');
}

async function probeVideoMetadataWithFfprobe(filePath: string): Promise<{ durationSeconds: number; durationLabel: string } | null> {
  const binary = process.env.FFPROBE_PATH?.trim() || (process.platform === 'win32' ? 'ffprobe' : '/usr/bin/ffprobe');
  return new Promise(resolve => {
    let settled = false;
    let stdout = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (value: { durationSeconds: number; durationLabel: string } | null) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(value);
    };
    let child;
    try {
      child = spawn(binary, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'json', filePath], {
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      finish(null);
      return;
    }
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
      if (stdout.length > 1024 * 1024) {
        child.kill();
        finish(null);
      }
    });
    child.on('error', () => finish(null));
    child.on('close', code => {
      if (code !== 0) { finish(null); return; }
      try {
        const parsed = JSON.parse(stdout) as { format?: { duration?: string } };
        const seconds = Number(parsed.format?.duration);
        finish(Number.isFinite(seconds) && seconds > 0 ? {
          durationSeconds: Math.round(seconds),
          durationLabel: formatDurationLabel(Math.round(seconds)),
        } : null);
      } catch { finish(null); }
    });
    timer = setTimeout(() => { child.kill(); finish(null); }, 8_000);
  });
}

