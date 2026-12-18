import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';
import { PNG } from 'pngjs';
import { compareMediaIdentity, MEDIA_IDENTITY_ALGORITHM } from './media-identity.js';
import { extractVideoVisualFingerprint } from './video-visual-fingerprint.js';

const execFileAsync = promisify(execFile);
const previousFfmpegPath = process.env.FFMPEG_PATH;
// ffmpeg-static ships a CommonJS module declaration that TypeScript treats as
// a namespace under this project's NodeNext settings; at runtime it exports a
// string path (or null when the platform has no binary).
const ffmpegBinaryPath = ffmpegPath as unknown as string | null;

describe('temporal identity on real FFmpeg video fixtures', () => {
  let directory = '';
  let originalPath = '';
  let rotatedPath = '';
  let reencodedPath = '';
  let acceleratedPath = '';
  let unrelatedPath = '';
  let sharedCoverPath = '';
  let croppedPath = '';
  let textOverlayPath = '';
  let blackIntroPath = '';
  let shortClipPath = '';
  let veryShortClipPath = '';
  let shortSharedSegmentPath = '';

  beforeAll(async () => {
    if (!ffmpegBinaryPath) throw new Error('ffmpeg-static did not provide a platform binary');
    process.env.FFMPEG_PATH = ffmpegBinaryPath;
    directory = await mkdtemp(path.join(os.tmpdir(), 'video-identity-ffmpeg-'));
    originalPath = path.join(directory, 'original.mp4');
    rotatedPath = path.join(directory, 'rotated.mp4');
    reencodedPath = path.join(directory, 'renamed-reencoded.mp4');
    acceleratedPath = path.join(directory, 'accelerated.mp4');
    unrelatedPath = path.join(directory, 'unrelated.mp4');
    sharedCoverPath = path.join(directory, 'shared-cover-unrelated-tail.mp4');
    croppedPath = path.join(directory, 'center-cropped.mp4');
    textOverlayPath = path.join(directory, 'text-overlay.mp4');
    blackIntroPath = path.join(directory, 'black-intro.mp4');
    shortClipPath = path.join(directory, 'short-clip.mp4');
    veryShortClipPath = path.join(directory, 'very-short-clip.mp4');
    shortSharedSegmentPath = path.join(directory, 'short-shared-segment.mp4');
    const overlayPath = path.join(directory, 'text-overlay.png');
    await execFileAsync(ffmpegBinaryPath, [
      '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i',
      'testsrc2=size=320x240:rate=12:duration=5',
      '-an', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', originalPath,
    ], { timeout: 30_000 });
    await execFileAsync(ffmpegBinaryPath, [
      '-hide_banner', '-loglevel', 'error', '-display_rotation', '90', '-i', originalPath, '-c', 'copy', rotatedPath,
    ], { timeout: 30_000 });
    await execFileAsync(ffmpegBinaryPath, [
      '-hide_banner', '-loglevel', 'error', '-i', originalPath, '-an', '-vf', 'scale=288:216',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '18', '-pix_fmt', 'yuv420p', reencodedPath,
    ], { timeout: 30_000 });
    await execFileAsync(ffmpegBinaryPath, [
      '-hide_banner', '-loglevel', 'error', '-i', originalPath, '-an', '-vf', 'setpts=0.8*PTS,scale=240:180',
      '-fps_mode', 'passthrough', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '18', '-pix_fmt', 'yuv420p', acceleratedPath,
    ], { timeout: 30_000 });
    await execFileAsync(ffmpegBinaryPath, [
      '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=12:duration=5',
      '-an', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', unrelatedPath,
    ], { timeout: 30_000 });
    await execFileAsync(ffmpegBinaryPath, [
      '-hide_banner', '-loglevel', 'error', '-i', originalPath, '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=12:duration=5',
      '-filter_complex', '[0:v]trim=start=0:duration=0.5,setpts=PTS-STARTPTS[a];[1:v]trim=start=0:duration=4.5,setpts=PTS-STARTPTS[b];[a][b]concat=n=2:v=1:a=0[v]',
      '-map', '[v]', '-an', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', sharedCoverPath,
    ], { timeout: 30_000 });
    await execFileAsync(ffmpegBinaryPath, [
      '-hide_banner', '-loglevel', 'error', '-i', originalPath, '-an', '-vf', 'crop=304:228:8:6,scale=288:216',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '18', '-pix_fmt', 'yuv420p', croppedPath,
    ], { timeout: 30_000 });
    const textOverlay = new PNG({ width: 320, height: 240 });
    textOverlay.data.fill(0);
    const glyphRows = [
      [31, 4, 4, 4, 4], [31, 16, 30, 16, 31], [31, 16, 30, 1, 31], [31, 4, 4, 4, 4],
    ];
    glyphRows.forEach((rows, glyphIndex) => rows.forEach((bits, row) => {
      for (let column = 0; column < 5; column += 1) {
        if ((bits & (1 << (4 - column))) === 0) continue;
        for (let y = 0; y < 4; y += 1) for (let x = 0; x < 4; x += 1) {
          const offset = (((row * 4 + y + 12) * textOverlay.width) + glyphIndex * 24 + column * 4 + x + 12) * 4;
          textOverlay.data[offset] = 255; textOverlay.data[offset + 1] = 255; textOverlay.data[offset + 2] = 255; textOverlay.data[offset + 3] = 220;
        }
      }
    }));
    await writeFile(overlayPath, PNG.sync.write(textOverlay));
    await execFileAsync(ffmpegBinaryPath, [
      '-hide_banner', '-loglevel', 'error', '-i', originalPath, '-loop', '1', '-i', overlayPath,
      '-filter_complex', '[0:v][1:v]overlay=x=0:y=0:shortest=1[v]', '-map', '[v]', '-an',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '18', '-pix_fmt', 'yuv420p', textOverlayPath,
    ], { timeout: 30_000 });
    await execFileAsync(ffmpegBinaryPath, [
      '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=320x240:r=12:d=0.5',
      '-i', originalPath, '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]', '-map', '[v]', '-an',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', blackIntroPath,
    ], { timeout: 30_000 });
    await execFileAsync(ffmpegBinaryPath, [
      '-hide_banner', '-loglevel', 'error', '-ss', '2', '-i', originalPath, '-t', '1.0', '-an',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', shortClipPath,
    ], { timeout: 30_000 });
    await execFileAsync(ffmpegBinaryPath, [
      '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=24:duration=0.6',
      '-an', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '1', '-pix_fmt', 'yuv420p', veryShortClipPath,
    ], { timeout: 30_000 });
    await execFileAsync(ffmpegBinaryPath, [
      '-hide_banner', '-loglevel', 'error', '-i', originalPath, '-f', 'lavfi', '-i', 'smptebars=size=320x240:rate=12:duration=4.5',
      '-filter_complex', '[0:v]trim=start=2:duration=0.8,setpts=PTS-STARTPTS[a];[1:v]trim=start=0:duration=4.5,setpts=PTS-STARTPTS[b];[a][b]concat=n=2:v=1:a=0[v]',
      '-map', '[v]', '-an', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', shortSharedSegmentPath,
    ], { timeout: 30_000 });
  }, 90_000);

  afterAll(async () => {
    if (previousFfmpegPath === undefined) delete process.env.FFMPEG_PATH;
    else process.env.FFMPEG_PATH = previousFfmpegPath;
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  it('matches an actual renamed, resized, re-encoded copy using ordered pHash evidence', async () => {
    const original = await extractVideoVisualFingerprint(originalPath);
    const copy = await extractVideoVisualFingerprint(reencodedPath);
    expect({ width: original.width, height: original.height, rotation: original.rotationDegrees }).toEqual({
      width: 320, height: 240, rotation: null,
    });
    expect({ width: copy.width, height: copy.height, rotation: copy.rotationDegrees }).toEqual({
      width: 288, height: 216, rotation: null,
    });
    expect(original.frames.filter(frame => frame.informative).length, JSON.stringify(original.frames)).toBeGreaterThanOrEqual(3);
    expect(copy.frames.filter(frame => frame.informative).length, JSON.stringify(copy.frames)).toBeGreaterThanOrEqual(3);
    expect(original.sha256).not.toBe(copy.sha256);
    const result = compareMediaIdentity(
      { durationSeconds: original.durationSeconds, frames: original.frames, coverage: 'complete' },
      { durationSeconds: copy.durationSeconds, frames: copy.frames, coverage: 'complete' },
    );
    expect(result.verdict, JSON.stringify(result)).toBe('match');
  }, 90_000);

  it('records display-oriented dimensions and track rotation from a rotated MP4', async () => {
    const rotated = await extractVideoVisualFingerprint(rotatedPath);
    expect({ width: rotated.width, height: rotated.height }).toEqual({ width: 240, height: 320 });
    expect([90, 270]).toContain(rotated.rotationDegrees);
  }, 30_000);

  it('matches the synthetic MP4 against fingerprints captured from a physical iPad', async () => {
    const fixture = path.resolve('src/main/fixtures/ipad-identity-fixture.mp4');
    const observed = JSON.parse(await readFile(path.resolve('src/main/fixtures/ipad-identity-observation.json'), 'utf8'));
    const source = await extractVideoVisualFingerprint(fixture);
    const result = compareMediaIdentity(
      { durationSeconds: source.durationSeconds, frames: source.frames, coverage: 'complete' },
      { durationSeconds: observed.durationSeconds, frames: observed.frames, coverage: 'complete' },
    );
    expect(result.verdict, JSON.stringify(result)).toBe('match');
    expect(result.matchedFrameCount).toBe(8);
  }, 90_000);

  it('matches an accelerated re-encode using temporal alignment', async () => {
    const original = await extractVideoVisualFingerprint(originalPath);
    const accelerated = await extractVideoVisualFingerprint(acceleratedPath);
    expect(accelerated.sha256).not.toBe(original.sha256);
    const result = compareMediaIdentity(
      { durationSeconds: original.durationSeconds, frames: original.frames, coverage: 'complete' },
      { durationSeconds: accelerated.durationSeconds, frames: accelerated.frames, coverage: 'complete' },
    );
    expect(result.verdict, JSON.stringify(result)).toBe('match');
  }, 90_000);

  it('collects dense, distinct temporal evidence from a sub-second moving clip', async () => {
    const short = await extractVideoVisualFingerprint(veryShortClipPath);
    const informative = short.frames.filter(frame => frame.informative);
    expect(short.durationSeconds).toBeLessThanOrEqual(1.5);
    expect(short.frames.length).toBeGreaterThan(8);
    expect(new Set(informative.map(frame => frame.hash)).size).toBeGreaterThanOrEqual(3);
    const identity = { durationSeconds: short.durationSeconds, frames: short.frames, coverage: 'complete' as const };
    expect(compareMediaIdentity(identity, identity).verdict).toBe('match');
  }, 90_000);

  it('does not report an unrelated real video fixture as a duplicate', async () => {
    const original = await extractVideoVisualFingerprint(originalPath);
    const unrelated = await extractVideoVisualFingerprint(unrelatedPath);
    const result = compareMediaIdentity(
      { durationSeconds: original.durationSeconds, frames: original.frames, coverage: 'complete' },
      { durationSeconds: unrelated.durationSeconds, frames: unrelated.frames, coverage: 'complete' },
    );
    expect(result.verdict, JSON.stringify(result)).not.toBe('match');
  }, 90_000);

  it('does not call a clip a duplicate when only its opening cover frame is shared', async () => {
    const original = await extractVideoVisualFingerprint(originalPath);
    const sharedCover = await extractVideoVisualFingerprint(sharedCoverPath);
    const result = compareMediaIdentity(
      { durationSeconds: original.durationSeconds, frames: original.frames, coverage: 'complete' },
      { durationSeconds: sharedCover.durationSeconds, frames: sharedCover.frames, coverage: 'complete' },
    );
    expect(result.verdict, JSON.stringify(result)).not.toBe('match');
  }, 90_000);

  it('does not call two long videos duplicates based on a short shared segment', async () => {
    const original = await extractVideoVisualFingerprint(originalPath);
    const mixed = await extractVideoVisualFingerprint(shortSharedSegmentPath);
    const result = compareMediaIdentity(
      { durationSeconds: original.durationSeconds, frames: original.frames, coverage: 'complete' },
      { durationSeconds: mixed.durationSeconds, frames: mixed.frames, coverage: 'complete' },
    );
    expect(result.verdict, JSON.stringify(result)).not.toBe('match');
  }, 90_000);

  it('matches a resized center-cropped copy across full-frame and square pHash views', async () => {
    const original = await extractVideoVisualFingerprint(originalPath);
    const cropped = await extractVideoVisualFingerprint(croppedPath);
    const result = compareMediaIdentity(
      { durationSeconds: original.durationSeconds, frames: original.frames, coverage: 'complete' },
      { durationSeconds: cropped.durationSeconds, frames: cropped.frames, coverage: 'complete' },
    );
    expect(result.verdict, JSON.stringify(result)).toBe('match');
  }, 90_000);

  it('reports confusion counts across a labeled synthetic transformation matrix', async () => {
    const labeled = [
      { name: 'original', filePath: originalPath, family: 'source' },
      { name: 'rotated', filePath: rotatedPath, family: 'source' },
      { name: 'reencoded-renamed', filePath: reencodedPath, family: 'source' },
      { name: 'accelerated', filePath: acceleratedPath, family: 'source' },
      { name: 'center-cropped', filePath: croppedPath, family: 'source' },
      { name: 'text-overlay', filePath: textOverlayPath, family: 'source' },
      { name: 'black-intro', filePath: blackIntroPath, family: 'source' },
      { name: 'short-clip', filePath: shortClipPath, family: 'source' },
      { name: 'unrelated', filePath: unrelatedPath, family: 'unrelated' },
      { name: 'short-shared-segment', filePath: shortSharedSegmentPath, family: 'short-shared-segment' },
      // This fixture shares its long tail with the `unrelated` testsrc clip;
      // the relation between those two is a duplicate, while both remain
      // different from the source whose opening frame was reused.
      { name: 'shared-cover-only', filePath: sharedCoverPath, family: 'unrelated' },
    ];
    const fingerprints = await Promise.all(labeled.map(async item => ({
      ...item,
      fingerprint: await extractVideoVisualFingerprint(item.filePath),
    })));
    const counts = { truePositive: 0, falseNegative: 0, falsePositive: 0, trueNegative: 0, ambiguousPositive: 0, ambiguousNegative: 0, unavailable: 0 };
    const pairs: Array<{ left: string; right: string; actualDuplicate: boolean; verdict: string;
      matchedFrameCount: number; meanHammingDistance: number | null; reason: string }> = [];
    for (let left = 0; left < fingerprints.length; left += 1) {
      for (let right = left + 1; right < fingerprints.length; right += 1) {
        const a = fingerprints[left]!;
        const b = fingerprints[right]!;
        const actualDuplicate = a.family === b.family;
        const comparison = compareMediaIdentity(
          { durationSeconds: a.fingerprint.durationSeconds, frames: a.fingerprint.frames, coverage: 'complete' },
          { durationSeconds: b.fingerprint.durationSeconds, frames: b.fingerprint.frames, coverage: 'complete' },
        );
        if (comparison.verdict === 'unavailable') counts.unavailable += 1;
        else if (actualDuplicate && comparison.verdict === 'match') counts.truePositive += 1;
        else if (actualDuplicate && comparison.verdict === 'ambiguous') counts.ambiguousPositive += 1;
        else if (actualDuplicate) counts.falseNegative += 1;
        else if (comparison.verdict === 'match') counts.falsePositive += 1;
        else if (comparison.verdict === 'ambiguous') counts.ambiguousNegative += 1;
        else counts.trueNegative += 1;
        pairs.push({ left: a.name, right: b.name, actualDuplicate, verdict: comparison.verdict,
          matchedFrameCount: comparison.matchedFrameCount, meanHammingDistance: comparison.meanHammingDistance,
          reason: comparison.reason });
      }
    }
    console.info(`[synthetic identity confusion matrix] ${JSON.stringify({ algorithm: MEDIA_IDENTITY_ALGORITHM, counts, pairCount: pairs.length,
      falsePositives: pairs.filter(pair => !pair.actualDuplicate && pair.verdict === 'match'),
      ambiguousPositives: pairs.filter(pair => pair.actualDuplicate && pair.verdict === 'ambiguous').map(({ left, right, reason }) => ({ left, right, reason })),
      ambiguousNegatives: pairs.filter(pair => !pair.actualDuplicate && pair.verdict === 'ambiguous').map(({ left, right, reason }) => ({ left, right, reason })) })}`);
    expect(pairs).toHaveLength(55);
    expect(counts.falseNegative).toBe(0);
    expect(counts.falsePositive).toBe(0);
    expect(counts.trueNegative).toBe(25);
    expect(counts.ambiguousNegative).toBeLessThanOrEqual(1);
    expect(counts.ambiguousPositive).toBeLessThanOrEqual(14);
    expect(counts.unavailable).toBe(0);
    expect(counts.falsePositive, JSON.stringify(pairs.filter(pair => !pair.actualDuplicate && pair.verdict === 'match'))).toBe(0);
    expect(counts.unavailable).toBe(0);
  }, 180_000);
});
