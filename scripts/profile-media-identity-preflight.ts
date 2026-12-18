import { mkdir, readdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import ffmpegPath from 'ffmpeg-static';
import { extractVideoVisualFingerprint } from '../src/main/video-visual-fingerprint.js';

const ffmpegBinary = ffmpegPath as unknown as string | null;
if (!ffmpegBinary) throw new Error('ffmpeg-static did not provide a platform binary');
process.env.FFMPEG_PATH = ffmpegBinary;

/**
 * Read-only cold/warm profiling of the real fingerprint extractor.
 * The source directory is never modified; only a compact summary is written.
 */
const sourceDir = path.resolve(process.argv[2] ?? 'video-queue');
const outputPath = path.resolve(process.argv[3] ?? 'test-results/media-identity-preflight-profile.json');
const files = (await readdir(sourceDir, { withFileTypes: true }))
  .filter(entry => entry.isFile() && /\.(mov|mp4|m4v)$/iu.test(entry.name))
  .map(entry => path.join(sourceDir, entry.name))
  .sort((a, b) => path.basename(a).localeCompare(path.basename(b), 'en'));
if (files.length === 0) throw new Error(`No supported videos in ${sourceDir}`);

const passes: Array<Record<string, unknown>> = [];
for (const label of ['cold-cache', 'warm-cache'] as const) {
  const started = performance.now();
  const cpuBefore = process.cpuUsage();
  const usageBefore = process.resourceUsage();
  const fingerprints: Array<{ file: string; bytes: number; frameCount: number; informativeFrames: number }> = [];
  const errors: Array<{ file: string; message: string }> = [];
  for (const file of files) {
    try {
      const fingerprint = await extractVideoVisualFingerprint(file);
      // Approximate the persisted temporal identity record, excluding the
      // transient base64 thumbnail, which is stored separately by the vault.
      const evidence = {
        sha256: fingerprint.sha256,
        durationSeconds: fingerprint.durationSeconds,
        width: fingerprint.width,
        height: fingerprint.height,
        rotationDegrees: fingerprint.rotationDegrees,
        visualHash: fingerprint.visualHash,
        squareVisualHash: fingerprint.squareVisualHash,
        dominantColors: fingerprint.dominantColors,
        frames: fingerprint.frames,
      };
      fingerprints.push({ file: path.basename(file), bytes: Buffer.byteLength(JSON.stringify(evidence)),
        frameCount: fingerprint.frames.length, informativeFrames: fingerprint.frames.filter(frame => frame.informative).length });
    } catch (error) {
      errors.push({ file: path.basename(file), message: error instanceof Error ? error.message : String(error) });
    }
  }
  const cpu = process.cpuUsage(cpuBefore);
  const usageAfter = process.resourceUsage();
  const elapsedMs = Math.round(performance.now() - started);
  const successful = fingerprints.length;
  const frameCount = fingerprints.reduce((sum, entry) => sum + entry.frameCount, 0);
  const informativeFrameCount = fingerprints.reduce((sum, entry) => sum + entry.informativeFrames, 0);
  passes.push({
    label,
    elapsedMs,
    videosSeen: files.length,
    videosFingerprintComplete: successful,
    videosFailed: errors.length,
    temporalFramesDecoded: frameCount,
    informativeFrames: informativeFrameCount,
    evidenceBytesEstimate: fingerprints.reduce((sum, entry) => sum + entry.bytes, 0),
    nodeCpuMs: Math.round((cpu.user + cpu.system) / 1000),
    nodeCpuPercentOfOneCore: elapsedMs > 0 ? Number((((cpu.user + cpu.system) / 1000 / elapsedMs) * 100).toFixed(1)) : 0,
    nodePeakRssBytes: usageAfter.maxRSS * 1024,
    nodePeakRssDeltaBytes: Math.max(0, usageAfter.maxRSS - usageBefore.maxRSS) * 1024,
    platform: `${os.platform()} ${os.release()}`,
    logicalCpuCount: os.cpus().length,
    errors,
    videos: fingerprints,
  });
}

const summary = {
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  sourceDirectory: path.relative(process.cwd(), sourceDir),
  sourceVideoCount: files.length,
  methodology: 'Serial read-only fingerprint extraction, first pass then immediate repeated pass. OS filesystem cache is not explicitly flushed; cold-cache means first process pass, not a guaranteed physical-disk cold cache. CPU/RSS fields cover the Node process only and exclude FFmpeg child processes.',
  passes,
};
await mkdir(path.dirname(outputPath), { recursive: true });
await writeFile(outputPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
console.log(JSON.stringify({ outputPath, sourceVideoCount: files.length, passes: passes.map(pass => ({
  label: pass.label, elapsedMs: pass.elapsedMs, videosSeen: pass.videosSeen,
  videosFingerprintComplete: pass.videosFingerprintComplete, videosFailed: pass.videosFailed,
  temporalFramesDecoded: pass.temporalFramesDecoded, evidenceBytesEstimate: pass.evidenceBytesEstimate,
  nodeCpuMs: pass.nodeCpuMs, nodePeakRssBytes: pass.nodePeakRssBytes,
})) }));
