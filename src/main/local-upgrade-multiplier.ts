import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { readVideoMetadataFromFile } from './video-metadata.js';

const run = promisify(execFile);

interface OcrFrame {
  name: string;
  width: number;
  height: number;
  lines: Array<{ text: string; words: Array<{ text: string; x: number; y: number; w: number; h: number }> }>;
}

export interface LocalUpgradeResult {
  stake: number;
  prize: number;
  chance: number;
  multiplier: number;
  resultAt: number;
}

// The main Upgrade gauge on these recordings uses 90 × stake / target.
// Check the gauge against two OCR prices before trusting either amount.
export function readConfirmedLocalUpgrade(frames: readonly OcrFrame[]): LocalUpgradeResult | null {
  const observations = frames.flatMap(frame => {
    const time = /^(\d+(?:\.\d+)?)-\d+\.jpg$/u.exec(frame.name);
    if (!time) return [];
    const odds = frame.lines.flatMap(line => {
      const chance = /^(\d{1,2}\.\d{3})\s*%$/u.exec(line.text.trim());
      const word = line.words[0];
      if (!chance || !word || word.h < frame.width * 0.023 || word.x < frame.width * 0.11
        || word.x + word.w > frame.width * 0.94 || word.y > frame.height * 0.8) return [];
      const value = Number(chance[1]);
      return value > 0 && value < 85 ? [value] : [];
    });
    const result = frame.lines.some(line => /^UPGRADED$/iu.test(line.text.trim())
      && line.words.some(word => word.h >= frame.width * 0.023));
    const prices = frame.lines.flatMap(line => {
      if (/\b(?:min|balance)\b/iu.test(line.text)) return [];
      return [...line.text.matchAll(/\$\s*(\d{1,4}\.\d{2})(?!\d)/gu)]
        .map(match => Number(match[1])).filter(price => price >= 1);
    });
    return [{ at: Number(time[1]), odds, result, prices }];
  });
  const successes = [...new Set(observations.filter(frame => frame.result).map(frame => frame.at))].sort((a, b) => a - b);
  if (!successes.length) return null;
  let resultAt = successes.at(-1)!;
  for (let i = successes.length - 2; i >= 0 && resultAt - successes[i]! <= 1.7; i -= 1) resultAt = successes[i]!;
  const oddsTimes = new Map<number, Set<number>>();
  for (const frame of observations) {
    if (frame.at < resultAt - 6 || frame.at >= resultAt) continue;
    for (const chance of frame.odds) {
      const times = oddsTimes.get(chance) ?? new Set<number>();
      times.add(frame.at);
      oddsTimes.set(chance, times);
    }
  }
  const repeated = [...oddsTimes.entries()].filter(([, times]) => times.size >= 2)
    .sort((a, b) => Math.max(...b[1]) - Math.max(...a[1]));
  const chance = repeated[0]?.[0];
  if (!chance || (repeated[1] && Math.max(...repeated[1][1]) === Math.max(...repeated[0]![1]))) return null;

  const pool = (from: number, to: number) => [...new Set(observations
    .filter(frame => frame.at >= from && frame.at <= to).flatMap(frame => frame.prices))];
  const stakes = pool(Math.max(0, resultAt - 24), resultAt);
  const prizes = pool(resultAt - 8, resultAt + 4);
  const pairs = stakes.flatMap(stake => prizes.flatMap(prize => {
    const error = Math.abs(prize - stake * 90 / chance);
    return prize > stake && error <= 0.04 ? [{ stake, prize, error }] : [];
  })).sort((a, b) => a.error - b.error);
  if (pairs.length !== 1) return null;
  const { stake, prize } = pairs[0]!;
  return { stake, prize, chance, multiplier: prize / stake, resultAt };
}

export function localUpgradeOverlays(result: LocalUpgradeResult) {
  const multiplier = (Math.round(result.multiplier * 10) / 10).toString();
  return { topText: `${multiplier}x Upgrade`, bottomText: 'Brutal' };
}

export async function analyzeLocalUpgradeVideo(videoPath: string, signal?: AbortSignal): Promise<LocalUpgradeResult | null> {
  const metadata = await readVideoMetadataFromFile(videoPath);
  if (!metadata || !Number.isFinite(metadata.durationSeconds) || metadata.durationSeconds < 2) return null;
  const duration = metadata.durationSeconds;
  const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
  const script = path.join(process.env.LOCAL_IPHONE_RESOURCES_ROOT || process.cwd(), 'scripts', 'local-video-ocr.ps1');
  const temp = await mkdtemp(path.join(os.tmpdir(), 'local-cs2-ocr-'));
  const recognize = async (timeout: number) => {
    const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-File', script, '-ImageDirectory', temp],
      { windowsHide: true, signal, timeout, maxBuffer: 8 * 1024 * 1024 });
    return readConfirmedLocalUpgrade(JSON.parse(stdout) as OcrFrame[]);
  };
  try {
    const finalSecond = Math.floor(duration - 0.4);
    const lateStart = Math.max(0, finalSecond - 11);
    const early = Math.round(duration * 0.16);
    const ranges = early < lateStart ? [{ start: early, count: 1 }] : [];
    ranges.push({ start: lateStart, count: finalSecond - lateStart + 1 });
    for (const { start, count } of ranges) {
      signal?.throwIfAborted();
      await run(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-threads', '4',
        '-ss', String(start), '-i', videoPath, '-map', '0:v:0', '-filter_threads', '1',
        '-vf', count === 1 ? 'scale=1080:-1' : 'fps=1:round=up:start_time=0,scale=1080:-1',
        '-frames:v', String(count), '-threads', '1', '-start_number', String(start), path.join(temp, '%d-0.jpg'),
      ], { windowsHide: true, signal, timeout: 120_000 });
    }
    const straight = await recognize(60_000);
    if (straight) return straight;

    // At a result transition the FPS filter can choose the previous frame.
    // Seek precisely around the reveal before asking OCR to try other angles.
    for (let time = Math.max(lateStart, finalSecond - 4); time <= finalSecond; time += 1) {
      await run(ffmpeg, ['-nostdin', '-y', '-hide_banner', '-loglevel', 'error', '-threads', '4',
        '-ss', String(time), '-i', videoPath, '-map', '0:v:0', '-filter_threads', '1',
        '-vf', 'scale=1080:-1', '-frames:v', '1', '-threads', '1', path.join(temp, `${time}-0.jpg`),
      ], { windowsHide: true, signal, timeout: 35_000 });
    }
    const reveal = await recognize(60_000);
    if (reveal) return reveal;

    const angles = [12, 23, 34, 43];
    const correction = angles.map(angle =>
      `[a${angle}]rotate=-${angle}*PI/180,eq=contrast=1.18:brightness=0.07[r${angle}]`).join(';');
    for (const { start, count } of ranges) {
      signal?.throwIfAborted();
      await run(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-threads', '1',
        '-start_number', String(start), '-i', path.join(temp, '%d-0.jpg'), '-filter_complex_threads', '1',
        '-filter_complex', `[0:v]split=${angles.length}${angles.map(angle => `[a${angle}]`).join('')};${correction}`,
        ...angles.flatMap(angle => ['-map', `[r${angle}]`, '-frames:v', String(count), '-threads', '1',
          '-start_number', String(start), path.join(temp, `%d-${angle}.jpg`)]),
      ], { windowsHide: true, signal, timeout: 35_000 });
    }
    return await recognize(120_000);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
