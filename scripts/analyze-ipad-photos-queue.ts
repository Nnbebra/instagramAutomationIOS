import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import ffmpegPath from 'ffmpeg-static';
import { extractVideoVisualFingerprint } from '../src/main/video-visual-fingerprint.js';
import { matchVideoToPhotosInventory, validateManifest } from '../src/main/device-media-inventory.js';
import { compareMediaIdentity } from '../src/main/media-identity.js';

const inventoryPath = path.resolve(process.argv[2]
  ?? 'test-results/codex-ipad-live-20261108-after-reboot/photos-inventory-recovered.json');
const queueDir = path.resolve(process.argv[3] ?? 'video-queue');
const outputPath = path.resolve(process.argv[4] ?? 'test-results/codex-ipad-live-20261108-after-reboot/queue-vs-photos-full-audit.json');
const inventory = validateManifest(JSON.parse(await readFile(inventoryPath, 'utf8')));
const ffmpegBinaryPath = ffmpegPath as unknown as string | null;
if (!ffmpegBinaryPath) throw new Error('ffmpeg-static did not provide a platform binary');
process.env.FFMPEG_PATH = ffmpegBinaryPath;
const names = (await readdir(queueDir)).filter(name => /\.(mov|mp4|m4v)$/iu.test(name)).sort();
const startedAt = new Date().toISOString();
const started = performance.now();
const results = [];

for (const name of names) {
  const videoPath = path.join(queueDir, name);
  const fingerprintStarted = performance.now();
  try {
    const fingerprint = await extractVideoVisualFingerprint(videoPath);
    const fingerprintMs = performance.now() - fingerprintStarted;
    const matchStarted = performance.now();
    const match = matchVideoToPhotosInventory({
      sha256: fingerprint.sha256,
      durationSeconds: fingerprint.durationSeconds,
      frames: fingerprint.frames,
      coverage: 'complete',
    }, inventory);
    const nonCollected = inventory.assets.filter(asset => asset.fingerprintStatus !== 'collected');
    const forensicSignals = nonCollected.flatMap(asset => {
      const evidenceFrames = asset.fingerprintEvidence?.frameFingerprints ?? asset.frameFingerprints;
      if (evidenceFrames.length < 3) return [];
      // Diagnostic only: retain every hash but ignore the quality flag solely
      // to prioritize manual review. This signal never changes the gate verdict.
      const diagnostic = compareMediaIdentity(
        { durationSeconds: fingerprint.durationSeconds, frames: fingerprint.frames.map(frame => ({ ...frame, informative: true })), coverage: 'complete' },
        { durationSeconds: asset.fingerprintEvidence?.durationSeconds ?? asset.durationSeconds,
          frames: evidenceFrames.map(frame => ({ ...frame, informative: true })), coverage: 'complete' },
      );
      return [{ localIdentifier: asset.localIdentifier, result: diagnostic }];
    });
    results.push({ name, bytes: fingerprint.fileSizeBytes, sha256: fingerprint.sha256,
      durationSeconds: fingerprint.durationSeconds, informativeFrames: fingerprint.frames.filter(frame => frame.informative).length,
      fingerprintMs: Math.round(fingerprintMs), comparisonMs: Math.round(performance.now() - matchStarted), ...match,
      nonAuthoritativeUninformativeAssetSignals: forensicSignals });
  } catch (error) {
    results.push({ name, error: error instanceof Error ? error.message : String(error),
      fingerprintMs: Math.round(performance.now() - fingerprintStarted) });
  }
  console.log(JSON.stringify({ completed: results.length, total: names.length, name, verdict: results.at(-1)?.verdict ?? 'error' }));
}

const summary = {
  source: { inventoryPath, inventoryRunId: inventory.inventoryRunId, scannedAt: inventory.scannedAt,
    authorization: inventory.authorization, coverage: inventory.coverage, enumerationEvidence: inventory.enumerationEvidence,
    libraryStable: inventory.libraryStable, observedCount: inventory.observedCount, expectedCount: inventory.expectedCount,
    fingerprintedAssets: inventory.assets.filter(asset => asset.fingerprintStatus === 'collected').length },
  queueDir, startedAt, elapsedMs: Math.round(performance.now() - started),
  counts: Object.fromEntries(['match', 'different', 'ambiguous', 'unavailable', 'error'].map(verdict =>
    [verdict, results.filter(result => (result as { verdict?: string }).verdict === verdict || ('error' in result && verdict === 'error')).length])),
  limitation: 'This is a read-only comparison against a saved Photos snapshot. It is not an independent labeled holdout and does not prove Instagram publication history or picker selection.',
  forensicSignalLimitation: 'nonAuthoritativeUninformativeAssetSignals ignore frame informative flags only for manual triage. They are never used by the normal gate and cannot authorize a match, uniqueness or publication.',
  results,
};
await writeFile(outputPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
console.log(JSON.stringify({ outputPath, elapsedMs: summary.elapsedMs, counts: summary.counts }));
