import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { evaluateManualMediaIdentityHoldout, type CalibrationReport, type ManualHoldoutManifest } from '../src/main/media-identity-holdout-evaluation.js';

const [calibrationArg, labelsArg, outputArg, sourceDirArg] = process.argv.slice(2);
if (!calibrationArg || !labelsArg || !outputArg) {
  throw new Error('Usage: npx tsx scripts/evaluate-media-identity-manual-holdout.ts <calibration.json> <manual-labels.json> <output.json> [source-dir]');
}

const calibrationPath = path.resolve(calibrationArg);
const labelsPath = path.resolve(labelsArg);
const outputPath = path.resolve(outputArg);
const sourceDir = path.resolve(sourceDirArg ?? 'video-queue');
const calibration = JSON.parse(await readFile(calibrationPath, 'utf8')) as CalibrationReport;
const manifest = JSON.parse(await readFile(labelsPath, 'utf8')) as ManualHoldoutManifest;

for (const source of manifest.holdoutSources) {
  const bytes = await readFile(path.join(sourceDir, source.fileName));
  const actualSha256 = createHash('sha256').update(bytes).digest('hex');
  if (actualSha256 !== source.sha256) throw new Error(`Holdout source hash changed since manual review: ${source.fileName}`);
}

const evaluated = evaluateManualMediaIdentityHoldout(calibration, manifest);
const result = {
  ...evaluated,
  sourceEvidence: {
    calibrationFile: path.relative(process.cwd(), calibrationPath),
    calibrationSha256: createHash('sha256').update(await readFile(calibrationPath)).digest('hex'),
    manualLabelsFile: path.relative(process.cwd(), labelsPath),
    manualLabelsSha256: createHash('sha256').update(await readFile(labelsPath)).digest('hex'),
    sourceDirectory: path.relative(process.cwd(), sourceDir),
    sourceHashesVerified: manifest.holdoutSources.length,
  },
};
await writeFile(outputPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
console.log(JSON.stringify({
  outputPath,
  holdoutFamilies: result.holdoutFamilies.length,
  sourcePairLabels: result.sourcePairLabelCount,
  counts: result.counts,
  metrics: result.metrics,
  sourceHashesVerified: result.sourceEvidence.sourceHashesVerified,
}, null, 2));
