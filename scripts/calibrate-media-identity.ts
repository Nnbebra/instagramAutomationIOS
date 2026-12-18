import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import ffmpegPath from 'ffmpeg-static';
import { compareMediaIdentity, MEDIA_IDENTITY_ALGORITHM } from '../src/main/media-identity.js';
import { computeFileSha256, extractVideoVisualFingerprint } from '../src/main/video-visual-fingerprint.js';

const execFileAsync = promisify(execFile);
const ffmpegBinary = ffmpegPath as unknown as string | null;
if (!ffmpegBinary) throw new Error('ffmpeg-static did not provide a platform binary');
process.env.FFMPEG_PATH = ffmpegBinary;

const queueDir = path.resolve(process.argv[2] ?? 'video-queue');
const outputPath = path.resolve(process.argv[3] ?? 'test-results/media-identity-calibration.json');
const frozenHoldoutManifestPath = process.argv[4] ? path.resolve(process.argv[4]) : null;
const holdoutOnly = process.argv[5] === '--holdout-only';
const allSources = (await readdir(queueDir, { withFileTypes: true }))
  .filter(item => item.isFile() && /\.(mov|mp4|m4v)$/iu.test(item.name))
  .map(item => path.join(queueDir, item.name))
  .sort((a, b) => path.basename(a).localeCompare(path.basename(b), 'en'));
if (allSources.length < 6) throw new Error(`At least 6 source files are required to create nontrivial calibration and holdout groups; found ${allSources.length}`);

// Assign entire source families before generating variants. Neither a source
// nor one of its transforms can appear in both groups.
const familyBySource = new Map<string, string>();
for (const source of allSources) familyBySource.set(source, await computeFileSha256(source));
const familyIds = [...new Set(familyBySource.values())].sort();
let holdoutSet: Set<string>;
let frozenHoldoutSources: Array<{ fileName: string; sha256: string }> | null = null;
if (frozenHoldoutManifestPath) {
  const manifest = JSON.parse(await readFile(frozenHoldoutManifestPath, 'utf8')) as {
    holdoutSources?: Array<{ fileName?: string; sha256?: string }>;
  };
  if (!Array.isArray(manifest.holdoutSources) || manifest.holdoutSources.length < 2) {
    throw new Error('Frozen holdout manifest must identify at least two exact-SHA source families.');
  }
  frozenHoldoutSources = manifest.holdoutSources.map(item => ({ fileName: String(item.fileName), sha256: String(item.sha256).toLowerCase() }));
  const sourceByName = new Map(allSources.map(source => [path.basename(source), source]));
  holdoutSet = new Set<string>();
  for (const item of manifest.holdoutSources) {
    const source = typeof item.fileName === 'string' ? sourceByName.get(item.fileName) : undefined;
    if (!source || typeof item.sha256 !== 'string' || familyBySource.get(source) !== item.sha256.toLowerCase()) {
      throw new Error(`Frozen holdout source is missing or its SHA-256 changed: ${item.fileName ?? '(unknown)'}`);
    }
    holdoutSet.add(familyBySource.get(source)!);
  }
  if (holdoutSet.size !== manifest.holdoutSources.length) throw new Error('Frozen holdout contains repeated source families.');
} else {
  const ranked = familyIds.map(familyId => ({ familyId, rank: createHash('sha256').update(`media-identity-holdout-v1:${familyId}`).digest('hex') }))
    .sort((a, b) => a.rank.localeCompare(b.rank));
  const holdoutCount = Math.max(2, Math.ceil(ranked.length * 0.3));
  holdoutSet = new Set(ranked.slice(0, holdoutCount).map(item => item.familyId));
}
const groups = [
  ...(!holdoutOnly ? [{ name: 'calibration', sources: allSources.filter(source => !holdoutSet.has(familyBySource.get(source)!)) }] : []),
  { name: 'holdout', sources: allSources.filter(source => holdoutSet.has(familyBySource.get(source)!)) },
];
if (groups.at(-1)?.sources.length !== holdoutSet.size) throw new Error('Holdout source coverage does not match its exact-SHA family set.');

const scratch = await mkdtemp(path.join(os.tmpdir(), 'media-identity-project-calibration-'));
const entries: Array<{ group: string; family: string; variant: string; filePath: string; sha256: string; durationSeconds: number; frames: Awaited<ReturnType<typeof extractVideoVisualFingerprint>>['frames'] }> = [];
const errors: Array<{ file: string; stage: string; message: string }> = [];
const startedAt = new Date().toISOString();
try {
  for (const group of groups) {
    for (const source of group.sources) {
      const family = familyBySource.get(source)!;
      const sourceName = path.basename(source);
      const variantDir = path.join(scratch, group.name, createHash('sha1').update(family).digest('hex').slice(0, 12));
      await mkdir(variantDir, { recursive: true });
      const reencoded = path.join(variantDir, 'resized-reencoded-renamed.mp4');
      const accelerated = path.join(variantDir, 'accelerated-reencoded.mp4');
      try {
        const meta = await extractVideoVisualFingerprint(source);
        await execFileAsync(ffmpegBinary, ['-hide_banner', '-loglevel', 'error', '-y', '-i', source, '-an', '-vf', 'scale=iw*0.75:ih*0.75:flags=lanczos', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '22', '-pix_fmt', 'yuv420p', reencoded], { timeout: 180_000 });
        await execFileAsync(ffmpegBinary, ['-hide_banner', '-loglevel', 'error', '-y', '-i', source, '-an', '-vf', 'setpts=0.8*PTS,scale=iw*0.75:ih*0.75:flags=lanczos', '-fps_mode', 'passthrough', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '22', '-pix_fmt', 'yuv420p', accelerated], { timeout: 180_000 });
        for (const [variant, filePath] of [['source', source], ['resized-reencoded-renamed', reencoded], ['accelerated-reencoded', accelerated]] as const) {
          const fingerprint = variant === 'source' ? meta : await extractVideoVisualFingerprint(filePath);
          entries.push({ group: group.name, family, variant, filePath: variant === 'source' ? path.relative(process.cwd(), filePath) : path.basename(filePath),
            sha256: fingerprint.sha256, durationSeconds: fingerprint.durationSeconds, frames: fingerprint.frames });
        }
        console.log(JSON.stringify({ group: group.name, completedFamilies: entries.filter(entry => entry.group === group.name && entry.variant === 'source').length, totalFamilies: group.sources.length, family }));
      } catch (error) {
        errors.push({ file: sourceName, stage: 'variant-generation-or-fingerprinting', message: error instanceof Error ? error.message : String(error) });
      }
    }
  }

  const results = groups.map(group => {
    const members = entries.filter(entry => entry.group === group.name);
    const groupFamilyIds = [...new Set(group.sources.map(source => familyBySource.get(source)!))];
    const sourceNameByFamilyId = new Map(groupFamilyIds.map(familyId => [
      familyId,
      frozenHoldoutSources?.find(source => source.sha256 === familyId)?.fileName
        ?? path.basename(group.sources.find(source => familyBySource.get(source) === familyId)!),
    ]));
    const counts = { truePositive: 0, falseNegative: 0, falsePositive: 0, trueNegative: 0, ambiguousPositive: 0, ambiguousNegative: 0, unavailable: 0 };
    const pairs: Array<{ leftFamily: string; leftVariant: string; rightFamily: string; rightVariant: string; actualDuplicate: boolean; verdict: string; reason: string; matchedFrameCount: number; meanHammingDistance: number | null }> = [];
    for (let left = 0; left < members.length; left += 1) for (let right = left + 1; right < members.length; right += 1) {
      const a = members[left]!;
      const b = members[right]!;
      const actualDuplicate = a.family === b.family;
      const comparison = compareMediaIdentity(
        { sha256: a.sha256, durationSeconds: a.durationSeconds, frames: a.frames, coverage: 'complete' },
        { sha256: b.sha256, durationSeconds: b.durationSeconds, frames: b.frames, coverage: 'complete' },
      );
      if (comparison.verdict === 'unavailable') counts.unavailable += 1;
      else if (actualDuplicate && comparison.verdict === 'match') counts.truePositive += 1;
      else if (actualDuplicate && comparison.verdict === 'ambiguous') counts.ambiguousPositive += 1;
      else if (actualDuplicate) counts.falseNegative += 1;
      else if (comparison.verdict === 'match') counts.falsePositive += 1;
      else if (comparison.verdict === 'ambiguous') counts.ambiguousNegative += 1;
      else counts.trueNegative += 1;
      pairs.push({ leftFamily: a.family, leftVariant: a.variant, rightFamily: b.family, rightVariant: b.variant, actualDuplicate,
        verdict: comparison.verdict, reason: comparison.reason, matchedFrameCount: comparison.matchedFrameCount, meanHammingDistance: comparison.meanHammingDistance });
    }
    return {
      name: group.name,
      sourceFamilies: groupFamilyIds.map(familyId => sourceNameByFamilyId.get(familyId)!),
      sourceFamilyIds: groupFamilyIds,
      sourceFiles: group.sources.map(source => path.basename(source)),
      counts,
      pairCount: pairs.length,
      pairs: pairs.map(pair => ({
        ...pair,
        leftFamilyFile: sourceNameByFamilyId.get(pair.leftFamily) ?? pair.leftFamily,
        rightFamilyFile: sourceNameByFamilyId.get(pair.rightFamily) ?? pair.rightFamily,
      })),
    };
  });
  const report = {
    schemaVersion: 1,
    algorithm: MEDIA_IDENTITY_ALGORITHM,
    startedAt,
    completedAt: new Date().toISOString(),
    sourceDirectory: path.relative(process.cwd(), queueDir),
    sourceCount: allSources.length,
    transformationProtocol: ['original clip', 'scale to 75% and H.264 CRF 22 re-encode under a new filename', 'same-family 1.25x playback speed plus 75% resize and H.264 CRF 22 re-encode'],
    splitProtocol: frozenHoldoutManifestPath
      ? `Frozen holdout from ${path.relative(process.cwd(), frozenHoldoutManifestPath)}; source names are verified against exact streaming SHA-256 before processing. ${holdoutOnly ? 'Only the holdout group was processed; calibration was fixed previously.' : 'All non-holdout exact-SHA families remain in calibration.'}`
      : 'Compute exact streaming SHA-256 for each source first, group byte-identical paths, then deterministic SHA-256 rank; 70/30 by exact-content family before variant generation. All exact copies and their transformed variants stay in one group. Non-byte-identical pre-existing variants are not inferred as the same family by this script.',
    labeling: 'Same exact-SHA family transformations are positive pairs. Different queue exact-SHA families are treated as negative pairs for exploratory evaluation only; no independent manual label audit is performed by this script.',
    interpretation: 'This is an exploratory project-media evaluation, not a threshold-tuning result or independent gold-standard holdout. Do not promote cutoffs based on these metrics alone.',
    errors,
    groups: results,
  };
  await mkdir(path.dirname(outputPath), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({ outputPath, sourceCount: allSources.length, groups: results.map(({ name, sourceFamilies, counts, pairCount }) => ({ name, families: sourceFamilies.length, pairCount, counts })), errors: errors.length }));
} finally {
  await rm(scratch, { recursive: true, force: true });
}
