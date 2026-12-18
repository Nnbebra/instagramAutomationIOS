import { describe, expect, it } from 'vitest';
import { compareMediaIdentity, compareMediaIdentityForInstagramPreview, type MediaIdentityInput } from './media-identity.js';

function frames(hashes: string[], step = 1) {
  return hashes.map((hash, index) => ({ atSeconds: index * step, hash, informative: true }));
}

function source(hashList: string[], coverage: MediaIdentityInput['coverage'] = 'complete'): MediaIdentityInput {
  return { durationSeconds: Math.max(1, hashList.length - 1), frames: frames(hashList), coverage };
}

describe('temporal media identity', () => {
  it('recognizes an ordered multi-frame match after re-encoding changes a few bits', () => {
    const original = source(['0000000000000000', '1111111111111111', '00000000ffffffff', 'ffffffff00000000']);
    const reencoded = source(['0000000000000001', '1111111111111113', '00000000fffffffe', 'fffffffe00000000']);
    const result = compareMediaIdentity(original, reencoded);
    expect(result.verdict).toBe('match');
    expect(result.matchedFrameCount).toBeGreaterThanOrEqual(3);
  });

  it('returns ambiguous when repeated visual sequences create tied distinct alignments', () => {
    const excerpt = source([
      '0000000000000000', '1111111111111111', '00000000ffffffff', 'ffffffff00000000',
    ]);
    const repeated = source([
      '0000000000000000', '1111111111111111', '00000000ffffffff', 'ffffffff00000000',
      '0000000000000000', '1111111111111111', '00000000ffffffff', 'ffffffff00000000',
    ]);

    const result = compareMediaIdentity(excerpt, repeated);
    expect(result.verdict).toBe('ambiguous');
    expect(result.secondBestMeanHammingDistance).not.toBeNull();
    expect(result.reason).toContain('Multiple distinct ordered mappings');
  });

  it('does not treat a shared cover frame as identity', () => {
    const a = source(['0000000000000000', '1111111111111111', '00000000ffffffff', 'ffffffff00000000']);
    const b = source(['0000000000000000', '0000000000000000', 'ffffffffffffffff', '0000000000000000']);
    expect(compareMediaIdentity(a, b).verdict).not.toBe('match');
  });

  it('requires complete coverage even when sampled frames look identical', () => {
    const a = source(['0000000000000000', '1111111111111111', '00000000ffffffff', 'ffffffff00000000']);
    const b = source(['0000000000000001', '1111111111111113', '00000000fffffffe', 'fffffffe00000000'], 'partial');
    expect(compareMediaIdentity(a, b).verdict).toBe('ambiguous');
  });

  it('returns unavailable when frame evidence cannot be collected', () => {
    expect(compareMediaIdentity(source([], 'unavailable'), source([], 'complete')).verdict).toBe('unavailable');
  });

  it('does not treat repeated still frames or repeated timestamps as independent content evidence', () => {
    const still = source(['0123456789abcdef', '0123456789abcdef', '0123456789abcdef']);
    expect(compareMediaIdentity(still, still).verdict).toBe('ambiguous');
    const varied = source(['0000000000000000', '1111111111111111', 'ffffffffffffffff']);
    const sameTimestamp = { ...varied, frames: varied.frames.map(frame => ({ ...frame, atSeconds: 1 })) };
    expect(compareMediaIdentity(varied, sameTimestamp).verdict).toBe('ambiguous');
  });

  it('does not declare different from one distant frame and three close frames', () => {
    const a = source(['0000000000000000', '1111111111111111', '00000000ffffffff', 'ffffffff00000000']);
    const b = { ...a, frames: a.frames.map((frame, index) => ({
      ...frame,
      hash: (BigInt(`0x${frame.hash}`) ^ (index === 3 ? 0xffffffffffffffffn : 0x3ffn)).toString(16).padStart(16, '0'),
    })) };
    expect(compareMediaIdentity(a, b).verdict).toBe('ambiguous');
  });

  it('uses all visual hash channels when one perceptual channel stays stable', () => {
    const visualFrames = [
      { atSeconds: 0.3, hash: '1510202d56485011', pHash: 'a2f73304f11dc89d', squarePHash: 'a6f2264cf00dd99d', informative: true },
      { atSeconds: 1.0, hash: '1110200056000008', pHash: 'a2f73304f11dc89d', squarePHash: 'a6f2260cf80dd99d', informative: true },
      { atSeconds: 1.7, hash: '2110200056000008', pHash: 'a2f73304f11dc89d', squarePHash: 'a6f2260cf00dd99d', informative: true },
    ];
    const identity = { durationSeconds: 2, frames: visualFrames, coverage: 'complete' as const };
    expect(compareMediaIdentity(identity, identity).verdict).toBe('match');
    const still = visualFrames.map(frame => ({ ...frame, hash: visualFrames[0]!.hash,
      squarePHash: visualFrames[0]!.squarePHash, atSeconds: frame.atSeconds }));
    expect(compareMediaIdentity({ ...identity, frames: still }, { ...identity, frames: still }).verdict).toBe('ambiguous');
  });

  it('uses only a syntactically valid SHA-256 as exact content proof', () => {
    const a: MediaIdentityInput = { sha256: 'a'.repeat(64), frames: [], coverage: 'complete' };
    expect(compareMediaIdentity(a, { ...a }).verdict).toBe('match');
    expect(compareMediaIdentity(a, { ...a, sha256: 'A'.repeat(64) }).exactHash).toBe(true);
    expect(compareMediaIdentity(a, { ...a, coverage: 'partial' }).verdict).toBe('ambiguous');
    const malformed = { ...a, sha256: 'abc' };
    expect(compareMediaIdentity(malformed, { ...malformed }).exactHash).toBe(false);
    expect(compareMediaIdentity(malformed, { ...malformed }).verdict).toBe('ambiguous');
  });

  it('does not match when only the center-square perceptual view is shared', () => {
    const sharedSquare = '0123456789abcdef';
    const left = {
      durationSeconds: 3,
      coverage: 'complete' as const,
      frames: [
        { atSeconds: 0, hash: '0123456789abcdef', pHash: '0000000000000000', squarePHash: sharedSquare, informative: true },
        { atSeconds: 1, hash: '1123456789abcdef', pHash: '1111111111111111', squarePHash: sharedSquare, informative: true },
        { atSeconds: 2, hash: '2123456789abcdef', pHash: '2222222222222222', squarePHash: sharedSquare, informative: true },
      ],
    };
    const right = {
      ...left,
      frames: [
        { ...left.frames[0]!, hash: '3123456789abcdef', pHash: 'ffffffffffffffff' },
        { ...left.frames[1]!, hash: '4123456789abcdef', pHash: 'eeeeeeeeeeeeeeee' },
        { ...left.frames[2]!, hash: '5123456789abcdef', pHash: 'dddddddddddddddd' },
      ],
    };
    const result = compareMediaIdentity(left, right);
    expect(result.verdict).not.toBe('match');
    expect(result.meanHammingDistance).toBeGreaterThan(10);
  });

  it('matches ordered frame sequences across cyclic loop boundary in editor preview', () => {
    // 4-second source video with 4 distinct frames
    const sourceVideo: MediaIdentityInput = {
      durationSeconds: 4,
      coverage: 'complete',
      frames: [
        { atSeconds: 0.0, hash: '0000000000000000', pHash: '1111111111111111', squarePHash: '1111111111111111', informative: true },
        { atSeconds: 1.0, hash: '2222222222222222', pHash: '3333333333333333', squarePHash: '3333333333333333', informative: true },
        { atSeconds: 2.0, hash: '4444444444444444', pHash: '5555555555555555', squarePHash: '5555555555555555', informative: true },
        { atSeconds: 3.0, hash: '6666666666666666', pHash: '7777777777777777', squarePHash: '7777777777777777', informative: true },
      ],
    };

    // Preview starts at t=2.0s, plays to t=4.0s (loops), then plays t=0.0s to t=2.0s.
    // Captured frames at preview timestamps 0.1s (source 2s), 1.1s (source 3s), 2.1s (source 0s), 3.1s (source 1s).
    const loopingPreview: MediaIdentityInput = {
      durationSeconds: 4,
      coverage: 'complete',
      frames: [
        { atSeconds: 0.1, hash: '4444444444444445', pHash: '5555555555555554', squarePHash: '5555555555555554', informative: true },
        { atSeconds: 1.1, hash: '6666666666666667', pHash: '7777777777777776', squarePHash: '7777777777777776', informative: true },
        { atSeconds: 2.1, hash: '0000000000000001', pHash: '1111111111111112', squarePHash: '1111111111111112', informative: true },
        { atSeconds: 3.1, hash: '2222222222222223', pHash: '3333333333333334', squarePHash: '3333333333333334', informative: true },
      ],
    };

    const result = compareMediaIdentityForInstagramPreview(sourceVideo, loopingPreview);
    expect(result.verdict).toBe('match');
    expect(result.matchedFrameCount).toBe(4);
    expect(result.meanHammingDistance).toBeLessThanOrEqual(5);
  });

  it('rejects visually distinct video playing in cyclic preview', () => {
    const sourceVideo: MediaIdentityInput = {
      durationSeconds: 4,
      coverage: 'complete',
      frames: [
        { atSeconds: 0.0, hash: '0000000000000000', pHash: '1111111111111111', squarePHash: '1111111111111111', informative: true },
        { atSeconds: 1.0, hash: '2222222222222222', pHash: '3333333333333333', squarePHash: '3333333333333333', informative: true },
        { atSeconds: 2.0, hash: '4444444444444444', pHash: '5555555555555555', squarePHash: '5555555555555555', informative: true },
        { atSeconds: 3.0, hash: '6666666666666666', pHash: '7777777777777777', squarePHash: '7777777777777777', informative: true },
      ],
    };

    const differentVideo: MediaIdentityInput = {
      durationSeconds: 4,
      coverage: 'complete',
      frames: [
        { atSeconds: 0.1, hash: 'ffffffffffffffff', pHash: 'eeeeeeeeeeeeeeee', squarePHash: 'eeeeeeeeeeeeeeee', informative: true },
        { atSeconds: 1.1, hash: 'dddddddddddddddd', pHash: 'cccccccccccccccc', squarePHash: 'cccccccccccccccc', informative: true },
        { atSeconds: 2.1, hash: 'bbbbbbbbbbbbbbbb', pHash: 'aaaaaaaaaaaaaaaa', squarePHash: 'aaaaaaaaaaaaaaaa', informative: true },
        { atSeconds: 3.1, hash: '9999999999999999', pHash: '8888888888888888', squarePHash: '8888888888888888', informative: true },
      ],
    };

    const result = compareMediaIdentityForInstagramPreview(sourceVideo, differentVideo);
    expect(result.verdict).toBe('different');
    expect(result.meanHammingDistance).toBeGreaterThanOrEqual(20);
  });

  it('evaluates saved live preview frames of Tile 12 against IMG_2689.MOV', async () => {
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    const summaryPath = path.resolve('test-results/picker-tile-12-deep-1794621824676/tile-12-deep-summary.json');
    const summaryRaw = await fs.readFile(summaryPath, 'utf8').catch(() => null);
    if (!summaryRaw) return; // skip if file not present

    const summary = JSON.parse(summaryRaw);
    const candidateVideo: MediaIdentityInput = {
      durationSeconds: 27.47,
      coverage: 'complete',
      frames: [
        { atSeconds: 1.69, hash: '600293e690ac9c00', pHash: 'd3568d6736f0218d', squarePHash: 'd2d0c0c2cbf8eac7', informative: true },
        { atSeconds: 5.06, hash: '80035ab9b1322237', pHash: 'c74a1a7ca360bcc7', squarePHash: 'c1cada17c7433ab4', informative: true },
        { atSeconds: 8.44, hash: '0082c60f05a95996', pHash: '9c4a6334bd687237', squarePHash: '9cca43879dcac687', informative: true },
        { atSeconds: 11.81, hash: '008233cc660293d3', pHash: '934e67b93075249b', squarePHash: '9b46c69adf46829a', informative: true },
        { atSeconds: 15.19, hash: '0002088957362d52', pHash: '9a5c6539bc253378', squarePHash: '9ac463d2ac9693d3', informative: true },
        { atSeconds: 18.56, hash: '180212562be9cd9a', pHash: 'da076682d86d7636', squarePHash: '9bc74692c98987c7', informative: true },
        { atSeconds: 21.94, hash: '50820a3555d763ae', pHash: 'db47679269617238', squarePHash: '9b47d69ac986c698', informative: true },
        { atSeconds: 25.31, hash: '50021a22851ba1d6', pHash: '974367906b61f619', squarePHash: '934bc69acba4d893', informative: true },
      ],
    };

    const preview: MediaIdentityInput = {
      durationSeconds: 24.6,
      frames: summary.previewFrames,
      coverage: 'complete',
    };

    const result = compareMediaIdentityForInstagramPreview(candidateVideo, preview);
    console.log('Tile 12 Deep Live Evaluation Result:', {
      verdict: result.verdict,
      matchedFrameCount: result.matchedFrameCount,
      meanHammingDistance: result.meanHammingDistance,
      reason: result.reason,
    });
    expect(result.matchedFrameCount).toBeGreaterThanOrEqual(3);
  });

  it('evaluates saved live preview frames of IMG_2688.MOV against live captured frames', async () => {
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    const ffmpegStatic = await import('ffmpeg-static');
    if (ffmpegStatic.default) process.env.FFMPEG_PATH = String(ffmpegStatic.default);
    const { extractVideoVisualFingerprint, extractVideoKeyframesAtIntegerSeconds } = await import('./video-visual-fingerprint.js');
    const framesPath = path.resolve('test-results/live-publish-attempt-1794693905591/preview-evidence-frames.json');
    const framesRaw = await fs.readFile(framesPath, 'utf8').catch(() => null);
    if (!framesRaw) return;

    const previewFrames = JSON.parse(framesRaw);
    const candidatePath = path.resolve('video-queue/IMG_2688.MOV');
    const candidateFp = await extractVideoVisualFingerprint(candidatePath);
    const dense = await extractVideoKeyframesAtIntegerSeconds(candidatePath, candidateFp.durationSeconds).catch(() => []);
    if (dense.length >= 6) candidateFp.frames = dense;

    const candidateInput: MediaIdentityInput = {
      ...candidateFp,
      coverage: 'complete',
    };

    const preview: MediaIdentityInput = {
      durationSeconds: 23,
      frames: previewFrames,
      coverage: 'complete',
    };

    const result = compareMediaIdentityForInstagramPreview(candidateInput, preview);
    console.log('IMG_2688.MOV Live Evaluation Result:', {
      verdict: result.verdict,
      matchedFrameCount: result.matchedFrameCount,
      meanHammingDistance: result.meanHammingDistance,
      secondBestMeanHammingDistance: result.secondBestMeanHammingDistance,
      reason: result.reason,
    });
    expect(result.verdict).toBe('match');
    expect(result.matchedFrameCount).toBeGreaterThanOrEqual(3);
  }, 60000);

  it('matches dense 20-frame live preview with >=50% ordered coverage across full clip while keeping brief partial overlap ambiguous', () => {
    const distinctHashes = Array.from({ length: 20 }, (_, i) => {
      const a = ((i * 3 + 1) % 15 + 1).toString(16);
      const b = ((i * 5 + 2) % 15 + 1).toString(16);
      return `${a.repeat(8)}${b.repeat(8)}`;
    });
    const source: MediaIdentityInput = {
      durationSeconds: 25,
      coverage: 'complete',
      frames: distinctHashes.map((h, i) => ({
        atSeconds: i * 1.25,
        hash: h,
        pHash: h,
        squarePHash: h,
        informative: true,
      })),
    };
    const densePreview: MediaIdentityInput = {
      durationSeconds: 25,
      coverage: 'complete',
      frames: distinctHashes.map((h, i) => {
        // Every 3rd frame (7/20 = 35% mismatch, 13/20 = 65% match) is midpoint-shifted.
        const shifted = i % 3 === 1 ? 'ffffffffffffffff' : h;
        return {
          atSeconds: i * 1.25,
          hash: '0000000000000000',
          pHash: '0000000000000000',
          squarePHash: shifted,
          informative: true,
        };
      }),
    };
    const matched = compareMediaIdentityForInstagramPreview(source, densePreview);
    expect(matched.verdict).toBe('match');
    expect(matched.matchedFrameCount).toBeGreaterThanOrEqual(6);

    // A clip matching only the first 5/20 frames (<25% duration) must remain ambiguous.
    const briefOverlap: MediaIdentityInput = {
      durationSeconds: 25,
      coverage: 'complete',
      frames: distinctHashes.map((h, i) => ({
        atSeconds: i * 1.25,
        hash: i < 5 ? h : 'ffffffffffffffff',
        pHash: i < 5 ? h : 'ffffffffffffffff',
        squarePHash: i < 5 ? h : 'ffffffffffffffff',
        informative: true,
      })),
    };
    const rejected = compareMediaIdentityForInstagramPreview(source, briefOverlap);
    expect(rejected.verdict).not.toBe('match');
  });
});
