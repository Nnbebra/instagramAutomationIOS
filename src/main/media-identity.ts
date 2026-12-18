import { computeHammingDistance } from './video-visual-fingerprint.js';

export const MEDIA_IDENTITY_ALGORITHM = 'temporal-dhash-phash-v3';

export interface TimedFrameFingerprint {
  /** Position in the source clip, in seconds. */
  atSeconds: number;
  hash: string;
  /** Optional low-frequency perceptual hash, available on v2 frame extractors. */
  pHash?: string;
  /** Center-square view, used to tolerate aspect/crop differences conservatively. */
  squarePHash?: string;
  /** Instagram editor content band, excluding its top and bottom chrome. */
  previewPHash?: string;
  /** False for black, blank, corrupted, or otherwise uninformative frames. */
  informative: boolean;
}

export interface MediaIdentityInput {
  sha256?: string;
  durationSeconds?: number;
  frames: TimedFrameFingerprint[];
  coverage: 'complete' | 'partial' | 'unavailable';
}

export type MediaIdentityVerdict = 'match' | 'different' | 'ambiguous' | 'unavailable';

export interface MediaIdentityResult {
  algorithm: typeof MEDIA_IDENTITY_ALGORITHM;
  verdict: MediaIdentityVerdict;
  exactHash: boolean;
  informativeFrameCount: number;
  matchedFrameCount: number;
  sourceFrameCount: number;
  candidateFrameCount: number;
  meanHammingDistance: number | null;
  secondBestMeanHammingDistance: number | null;
  reason: string;
}

export interface CompareMediaIdentityOptions {
  /** Enables cyclic/looping timeline alignment for looping video preview players. */
  cyclic?: boolean;
  /** Optional override for minimum aligned-frame match ratio (defaults to 0.75). */
  minMatchingRatio?: number;
  /** Optional override for minimum distinct ordered matches (defaults to 3). */
  minDistinctMatches?: number;
  /** Optional override for minimum shorter-asset timeline coverage (defaults to 0.25). */
  minShorterAssetCoverage?: number;
}

const MIN_INFORMATIVE_FRAMES = 3;
const MAX_MATCH_HAMMING_DISTANCE = 10;
// Permit one view to account for crop/scale shifts only when the other view
// still provides moderate corroboration. Neither full nor center-square pHash
// can independently match a pair whose companion view is materially distant.
const MAX_CORROBORATING_HAMMING_DISTANCE = 20;
const MIN_DIFFERENCE_HAMMING_DISTANCE = 20;
const MAX_TIED_ALIGNMENT_DISTANCE_GAP = 2;
// A brief shared intro/outro in two otherwise unrelated long videos must not
// prove identity. A trimmed short copy is still eligible when its own timeline
// is substantially covered by the ordered matches.
const MIN_SHORTER_ASSET_MATCH_COVERAGE = 0.25;

/**
 * Compares temporal frame fingerprints without treating a cover/first frame as
 * proof of identity. Similarity numbers are bit distances, never probabilities.
 * Partial enumeration can only produce an inconclusive verdict.
 */
export function compareMediaIdentity(
  source: MediaIdentityInput,
  candidate: MediaIdentityInput,
  options?: CompareMediaIdentityOptions,
): MediaIdentityResult {
  const sourceFrames = validFrames(source.frames);
  const candidateFrames = validFrames(candidate.frames);
  const sourceSha256 = validSha256(source.sha256);
  const candidateSha256 = validSha256(candidate.sha256);
  const base = {
    algorithm: MEDIA_IDENTITY_ALGORITHM,
    exactHash: Boolean(sourceSha256 && candidateSha256 && sourceSha256 === candidateSha256),
    informativeFrameCount: Math.min(sourceFrames.length, candidateFrames.length),
    sourceFrameCount: sourceFrames.length,
    candidateFrameCount: candidateFrames.length,
  } as const;

  if (base.exactHash && source.coverage === 'complete' && candidate.coverage === 'complete') {
    return { ...base, verdict: 'match', matchedFrameCount: base.informativeFrameCount, meanHammingDistance: 0, secondBestMeanHammingDistance: null, reason: 'Exact SHA-256 and complete source evidence.' };
  }
  if (source.coverage === 'unavailable' || candidate.coverage === 'unavailable') {
    return { ...base, verdict: 'unavailable', matchedFrameCount: 0, meanHammingDistance: null, secondBestMeanHammingDistance: null, reason: 'At least one source could not provide identity evidence.' };
  }
  if (sourceFrames.length < MIN_INFORMATIVE_FRAMES || candidateFrames.length < MIN_INFORMATIVE_FRAMES) {
    return { ...base, verdict: 'ambiguous', matchedFrameCount: 0, meanHammingDistance: null, secondBestMeanHammingDistance: null, reason: `At least ${MIN_INFORMATIVE_FRAMES} informative frames per source are required.` };
  }
  // Repeated timestamps or a static image are not independent evidence of a
  // video sequence. Exact content hashes were handled above.
  if (!hasDistinctFrames(sourceFrames) || !hasDistinctFrames(candidateFrames)) {
    return { ...base, verdict: 'ambiguous', matchedFrameCount: 0, meanHammingDistance: null, secondBestMeanHammingDistance: null, reason: 'Each source needs at least three distinct frame timestamps and visual fingerprints.' };
  }

  // Estimate a linear time mapping to tolerate trimmed, sped-up and re-encoded
  // videos. Search bounded scale and offset; require ordered frame agreement.
  const sourceDuration = positiveDuration(source.durationSeconds, sourceFrames.at(-1)!.atSeconds);
  const candidateDuration = positiveDuration(candidate.durationSeconds, candidateFrames.at(-1)!.atSeconds);

  const cycleCount = options?.cyclic && sourceDuration > 0
    ? Math.max(2, Math.ceil(candidateDuration / sourceDuration) + 1) : 1;
  const comparisonSourceFrames: Array<TimedFrameFingerprint & { originalAtSeconds?: number; originalIndex?: number }> = [];
  for (let c = 0; c < cycleCount; c++) {
    for (let idx = 0; idx < sourceFrames.length; idx++) {
      const f = sourceFrames[idx]!;
      comparisonSourceFrames.push({
        ...f,
        atSeconds: f.atSeconds + c * sourceDuration,
        originalAtSeconds: f.atSeconds,
        originalIndex: idx,
      });
    }
  }

  const durationRatio = sourceDuration > 0 ? candidateDuration / sourceDuration : 1;
  const scales = new Set<number>([
    0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 1, durationRatio,
    0.70, 0.75, 0.80, 0.84, 0.85, 0.90, 0.95, 1.05, 1.10, 1.15, 1.20, 1.25, 1.3, 1.5,
  ]);

  const alignments: Array<{ scale: number; offset: number; mean: number; matchedMean: number | null; matches: number; distinctMatches: number; distinctDifferences: number; aligned: number; matchingRatio: number; shorterAssetCoverage: number; mapping: string }> = [];
  for (const scale of scales) {
    if (!Number.isFinite(scale) || scale < 0.1 || scale > 2.0) continue;
    const offsets = new Set<number>([0]);
    for (const a of comparisonSourceFrames) for (const b of candidateFrames) offsets.add(b.atSeconds - a.atSeconds * scale);
    for (const offset of offsets) {
      const distances: number[] = [];
      const matchedSourceHashes = new Set<string>();
      const matchedCandidateHashes = new Set<string>();
      const matchedSourceTimes = new Set<number>();
      const matchedCandidateTimes = new Set<number>();
      const differentSourceHashes = new Set<string>();
      const differentCandidateHashes = new Set<string>();
      const differentSourceTimes = new Set<number>();
      const differentCandidateTimes = new Set<number>();
      const matchedPairs: string[] = [];
      let lastCandidateIndex = -1;
      for (const [sourceIndex, frame] of comparisonSourceFrames.entries()) {
        const targetTime = frame.atSeconds * scale + offset;
        let bestIndex = -1;
        let bestDistance = Number.POSITIVE_INFINITY;
        candidateFrames.forEach((other, index) => {
          if (index <= lastCandidateIndex) return;
          const timeTolerance = Math.max(0.35, candidateDuration * 0.035);
          if (Math.abs(other.atSeconds - targetTime) > timeTolerance) return;
          const distance = frameDistance(frame, other);
          if (distance < bestDistance) { bestDistance = distance; bestIndex = index; }
        });
        if (bestIndex >= 0) {
          distances.push(bestDistance);
          const other = candidateFrames[bestIndex]!;
          if (bestDistance <= MAX_MATCH_HAMMING_DISTANCE) {
            matchedPairs.push(`${frame.originalIndex ?? sourceIndex}:${bestIndex}`);
            matchedSourceHashes.add(frameSignature(frame));
            matchedCandidateHashes.add(frameSignature(other));
            matchedSourceTimes.add(frame.originalAtSeconds ?? frame.atSeconds);
            matchedCandidateTimes.add(other.atSeconds);
          } else if (bestDistance >= MIN_DIFFERENCE_HAMMING_DISTANCE) {
            differentSourceHashes.add(frameSignature(frame));
            differentCandidateHashes.add(frameSignature(other));
            differentSourceTimes.add(frame.originalAtSeconds ?? frame.atSeconds);
            differentCandidateTimes.add(other.atSeconds);
          }
          lastCandidateIndex = bestIndex;
        }
      }
      if (distances.length) {
        const matchedDistances = distances.filter(distance => distance <= MAX_MATCH_HAMMING_DISTANCE);
        const sourceMatchSpan = timestampSpan(matchedSourceTimes);
        const candidateMatchSpan = timestampSpan(matchedCandidateTimes);
        const shorterAssetCoverage = sourceDuration <= candidateDuration
          ? sourceMatchSpan / sourceDuration
          : candidateMatchSpan / candidateDuration;
        alignments.push({
          scale,
          offset,
          mean: distances.reduce((a, b) => a + b, 0) / distances.length,
          matchedMean: matchedDistances.length ? matchedDistances.reduce((a, b) => a + b, 0) / matchedDistances.length : null,
          matches: matchedDistances.length,
          distinctMatches: Math.min(matchedSourceHashes.size, matchedCandidateHashes.size, matchedSourceTimes.size, matchedCandidateTimes.size),
          distinctDifferences: Math.min(differentSourceHashes.size, differentCandidateHashes.size, differentSourceTimes.size, differentCandidateTimes.size),
          aligned: distances.length,
          matchingRatio: distances.length ? matchedDistances.length / distances.length : 0,
          shorterAssetCoverage,
          mapping: matchedPairs.join(','),
        });
      }
    }
  }

  alignments.sort((a, b) => b.distinctMatches - a.distinctMatches
    || (a.matchedMean ?? Number.POSITIVE_INFINITY) - (b.matchedMean ?? Number.POSITIVE_INFINITY)
    || b.aligned - a.aligned || a.mean - b.mean);
  // Collapse parameter-search artifacts (alignments representing the same
  // temporal mapping) so that secondBest represents a genuinely distinct mapping.
  const distinctAlignments: typeof alignments = [];
  for (const alignment of alignments) {
    if (!alignment.mapping || alignment.distinctMatches < MIN_INFORMATIVE_FRAMES) continue;
    if (distinctAlignments.some(existing => isSameTemporalAlignment(existing, alignment))) continue;
    distinctAlignments.push(alignment);
  }
  const best = distinctAlignments[0] ?? alignments[0];
  const secondBest = distinctAlignments[1];
  const secondBestMeanHammingDistance = secondBest?.matchedMean == null ? null : round(secondBest.matchedMean);
  const minMatchingRatio = options?.minMatchingRatio ?? 0.75;
  const minDistinctMatches = options?.minDistinctMatches ?? MIN_INFORMATIVE_FRAMES;
  const minShorterAssetCoverage = options?.minShorterAssetCoverage ?? MIN_SHORTER_ASSET_MATCH_COVERAGE;
  const bestQualifiesAsMatch = Boolean(best && best.distinctMatches >= minDistinctMatches
    && best.matchingRatio > minMatchingRatio
    && best.shorterAssetCoverage >= minShorterAssetCoverage
    && (best.matchedMean ?? Number.POSITIVE_INFINITY) <= MAX_MATCH_HAMMING_DISTANCE);
  // A lower-ranked, genuinely different timeline mapping can still contain
  // strong ordered evidence of identity. Do not let a high-distance mapping
  // override that evidence and label independently captured copies as
  // different; keep the result inconclusive so duplicate gates fail closed.
  const competingMatchEvidence = distinctAlignments.some(alignment => alignment !== best
    && alignment.distinctMatches >= MIN_INFORMATIVE_FRAMES
    && alignment.matchingRatio > 0.75
    && alignment.shorterAssetCoverage >= MIN_SHORTER_ASSET_MATCH_COVERAGE
    && (alignment.matchedMean ?? Number.POSITIVE_INFINITY) <= MAX_MATCH_HAMMING_DISTANCE);
  const secondIsNearTie = Boolean(bestQualifiesAsMatch && secondBest
    && secondBest.distinctMatches === best!.distinctMatches
    && secondBest.matchingRatio > 0.75
    && secondBest.shorterAssetCoverage >= MIN_SHORTER_ASSET_MATCH_COVERAGE
    && secondBest.matchedMean != null && best!.matchedMean != null
    && secondBest.matchedMean - best!.matchedMean <= MAX_TIED_ALIGNMENT_DISTANCE_GAP);
  const complete = source.coverage === 'complete' && candidate.coverage === 'complete';

  if (!complete) {
    return { ...base, verdict: 'ambiguous', matchedFrameCount: best?.matches ?? 0, meanHammingDistance: best ? round(best.mean) : null, secondBestMeanHammingDistance, reason: 'Incomplete source coverage cannot establish identity or absence of a duplicate.' };
  }
  if (secondIsNearTie) {
    return { ...base, verdict: 'ambiguous', matchedFrameCount: best!.matches, meanHammingDistance: round(best!.matchedMean!), secondBestMeanHammingDistance, reason: 'Multiple distinct ordered mappings provide similarly strong evidence.' };
  }
  if (bestQualifiesAsMatch && best) {
    return { ...base, verdict: 'match', matchedFrameCount: best.matches, meanHammingDistance: round(best.matchedMean!), secondBestMeanHammingDistance, reason: 'Ordered multi-frame match. Candidate ranking must compare this result with competing catalog items.' };
  }
  if (competingMatchEvidence || (best && best.distinctMatches >= MIN_INFORMATIVE_FRAMES)) {
    return { ...base, verdict: 'ambiguous', matchedFrameCount: best?.matches ?? 0,
      meanHammingDistance: best ? round(best.mean) : null, secondBestMeanHammingDistance,
      reason: 'Conflicting temporal alignments include a plausible ordered match; identity cannot safely be ruled out.' };
  }
  if (best && best.distinctDifferences >= MIN_INFORMATIVE_FRAMES - 1
    && best.mean >= MIN_DIFFERENCE_HAMMING_DISTANCE) {
    return { ...base, verdict: 'different', matchedFrameCount: best.aligned, meanHammingDistance: round(best.mean), secondBestMeanHammingDistance, reason: 'Complete ordered evidence is materially different.' };
  }
  return { ...base, verdict: 'ambiguous', matchedFrameCount: best?.matches ?? 0, meanHammingDistance: best ? round(best.mean) : null, secondBestMeanHammingDistance,
    reason: best
      ? `Evidence is inconclusive for a safe decision (matching=${best.matches}/${best.aligned}, shorterAssetCoverage=${round(best.shorterAssetCoverage)}, meanDistance=${round(best.mean)}).`
      : 'Evidence is too sparse to compare safely.' };
}

/**
 * Instagram's editor screenshot is already cropped to the selected video
 * canvas. Compare that bounded preview against the source's center-normalized
 * frame while retaining the same ordered multi-frame, duration, and coverage
 * requirements as the general matcher. This policy is only for the selected
 * preview gate; profile-history duplicate matching uses compareMediaIdentity.
 */
export function compareMediaIdentityForInstagramPreview(
  source: MediaIdentityInput,
  preview: MediaIdentityInput,
  options?: CompareMediaIdentityOptions,
): MediaIdentityResult {
  const cyclic = options?.cyclic ?? true;
  const densePreview = preview.frames.filter(frame => frame.informative).length >= 10;
  const previewOptions: CompareMediaIdentityOptions = densePreview
    ? {
        cyclic,
        minMatchingRatio: options?.minMatchingRatio ?? 0.5,
        minDistinctMatches: options?.minDistinctMatches ?? 6,
        minShorterAssetCoverage: options?.minShorterAssetCoverage ?? 0.5,
      }
    : { ...options, cyclic };
  const views = (input: MediaIdentityInput): Array<Array<TimedFrameFingerprint>> => [
    input.frames,
    input.frames.map(frame => normalizeFrameView(frame, frame.pHash)),
    input.frames.map(frame => normalizeFrameView(frame, frame.squarePHash ?? frame.pHash)),
  ];
  const sourceViews = views(source);
  const previewViews = views(preview);
  const comparisons = sourceViews.flatMap(sourceFrames => previewViews.map(previewFrames =>
    compareMediaIdentity({ ...source, frames: sourceFrames }, { ...preview, frames: previewFrames }, previewOptions)));
  const match = comparisons.filter(result => result.verdict === 'match')
    .sort((a, b) => b.matchedFrameCount - a.matchedFrameCount
      || (a.meanHammingDistance ?? Number.POSITIVE_INFINITY) - (b.meanHammingDistance ?? Number.POSITIVE_INFINITY))[0];
  if (match) return { ...match, reason: `The ordered frames match in an Instagram preview canvas normalization. ${match.reason}` };
  return comparisons.sort((a, b) => (a.meanHammingDistance ?? Number.POSITIVE_INFINITY)
    - (b.meanHammingDistance ?? Number.POSITIVE_INFINITY))[0]!;
}

function normalizeFrameView(frame: TimedFrameFingerprint, perceptualHash: string | undefined): TimedFrameFingerprint {
  return perceptualHash ? { ...frame, pHash: perceptualHash, squarePHash: perceptualHash } : frame;
}

function validFrames(frames: TimedFrameFingerprint[]): TimedFrameFingerprint[] {
  return frames.filter(frame => frame.informative && Number.isFinite(frame.atSeconds) && frame.atSeconds >= 0 && /^[a-f0-9]{16}$/iu.test(frame.hash)).sort((a, b) => a.atSeconds - b.atSeconds);
}

function hasDistinctFrames(frames: TimedFrameFingerprint[]): boolean {
  return new Set(frames.map(frame => frame.atSeconds)).size >= MIN_INFORMATIVE_FRAMES
    && new Set(frames.map(frameSignature)).size >= MIN_INFORMATIVE_FRAMES;
}

function frameSignature(frame: TimedFrameFingerprint): string {
  const pHash = frame.pHash && /^[a-f0-9]{16}$/iu.test(frame.pHash) ? frame.pHash.toLowerCase() : '';
  const square = frame.squarePHash && /^[a-f0-9]{16}$/iu.test(frame.squarePHash) ? frame.squarePHash.toLowerCase() : '';
  return `${pHash}:${square}:${frame.hash.toLowerCase()}`;
}

function frameDistance(a: TimedFrameFingerprint, b: TimedFrameFingerprint): number {
  if (a.pHash && b.pHash && /^[a-f0-9]{16}$/iu.test(a.pHash) && /^[a-f0-9]{16}$/iu.test(b.pHash)) {
    const fullDistance = computeHammingDistance(a.pHash, b.pHash);
    if (a.squarePHash && b.squarePHash && /^[a-f0-9]{16}$/iu.test(a.squarePHash) && /^[a-f0-9]{16}$/iu.test(b.squarePHash)) {
      // A matching center crop can be shared UI, borders, or a persistent
      // overlay. Require the companion full-frame view to remain moderately
      // close; likewise, a full-frame match cannot ignore a materially
      // different center view. Within that corroborated region, use the
      // closer view to retain tolerance for crop/re-encode changes.
      const squareDistance = computeHammingDistance(a.squarePHash, b.squarePHash);
      if (fullDistance <= MAX_CORROBORATING_HAMMING_DISTANCE
          && squareDistance <= MAX_CORROBORATING_HAMMING_DISTANCE) {
        return Math.min(fullDistance, squareDistance);
      }
      return Math.max(fullDistance, squareDistance);
    }
    return fullDistance;
  }
  return computeHammingDistance(a.hash, b.hash);
}

function validSha256(value: string | undefined): string | null {
  return value && /^[a-f0-9]{64}$/iu.test(value) ? value.toLowerCase() : null;
}

function positiveDuration(duration: number | undefined, fallback: number): number {
  return duration && Number.isFinite(duration) && duration > 0 ? duration : fallback;
}

function timestampSpan(timestamps: Set<number>): number {
  if (timestamps.size < 2) return 0;
  const values = [...timestamps];
  return Math.max(...values) - Math.min(...values);
}

function round(value: number): number { return Math.round(value * 100) / 100; }

function isSameTemporalAlignment(
  a: { mapping: string; matches: number },
  b: { mapping: string; matches: number },
): boolean {
  if (a.mapping === b.mapping) return true;
  const parse = (mapping: string) => {
    const map = new Map<number, number>();
    for (const token of mapping.split(',')) {
      if (!token) continue;
      const [sStr, cStr] = token.split(':');
      if (sStr !== undefined && cStr !== undefined) {
        map.set(Number(cStr), Number(sStr));
      }
    }
    return map;
  };
  const mapA = parse(a.mapping);
  const mapB = parse(b.mapping);
  let overlappingCandidates = 0;
  let closeSourceMatches = 0;
  let identicalPairs = 0;
  for (const [c, sA] of mapA.entries()) {
    if (mapB.has(c)) {
      overlappingCandidates++;
      const sB = mapB.get(c)!;
      if (sA === sB) {
        identicalPairs++;
        closeSourceMatches++;
      } else if (Math.abs(sA - sB) <= 1) {
        closeSourceMatches++;
      }
    }
  }
  const minMatches = Math.min(mapA.size, mapB.size);
  if (minMatches === 0) return false;
  return (identicalPairs / minMatches >= 0.5) || (closeSourceMatches / minMatches >= 0.75);
}
