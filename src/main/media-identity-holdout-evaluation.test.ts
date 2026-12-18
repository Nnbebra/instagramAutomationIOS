import { describe, expect, it } from 'vitest';
import { evaluateManualMediaIdentityHoldout, type CalibrationReport, type ManualHoldoutManifest } from './media-identity-holdout-evaluation.js';

const calibration: CalibrationReport = {
  schemaVersion: 1,
  algorithm: 'temporal-dhash-phash-v2',
  groups: [{
    name: 'holdout', sourceFamilies: ['A.mov', 'B.mov'], pairCount: 6,
    pairs: [
      { leftFamily: 'A.mov', leftVariant: 'source', rightFamily: 'A.mov', rightVariant: 'reencode', verdict: 'match', reason: '', matchedFrameCount: 8, meanHammingDistance: 0 },
      { leftFamily: 'A.mov', leftVariant: 'source', rightFamily: 'A.mov', rightVariant: 'speed', verdict: 'ambiguous', reason: '', matchedFrameCount: 4, meanHammingDistance: 11 },
      { leftFamily: 'A.mov', leftVariant: 'reencode', rightFamily: 'A.mov', rightVariant: 'speed', verdict: 'match', reason: '', matchedFrameCount: 8, meanHammingDistance: 0 },
      { leftFamily: 'A.mov', leftVariant: 'source', rightFamily: 'B.mov', rightVariant: 'source', verdict: 'different', reason: '', matchedFrameCount: 0, meanHammingDistance: 30 },
      { leftFamily: 'A.mov', leftVariant: 'source', rightFamily: 'B.mov', rightVariant: 'reencode', verdict: 'ambiguous', reason: '', matchedFrameCount: 4, meanHammingDistance: 14 },
      { leftFamily: 'A.mov', leftVariant: 'speed', rightFamily: 'B.mov', rightVariant: 'speed', verdict: 'match', reason: '', matchedFrameCount: 8, meanHammingDistance: 2 },
    ],
  }],
};
const manifest: ManualHoldoutManifest = {
  schemaVersion: 1,
  holdoutSources: [{ fileName: 'A.mov', sha256: 'a' }, { fileName: 'B.mov', sha256: 'b' }],
  sourcePairLabels: [{ leftFamily: 'A.mov', rightFamily: 'B.mov', relation: 'different-content', rationale: 'Different content progression.' }],
};

describe('manual media identity holdout evaluation', () => {
  it('uses source-family labels for every transformed pair and counts abstentions separately', () => {
    const result = evaluateManualMediaIdentityHoldout(calibration, manifest);
    expect(result.counts).toEqual({
      truePositive: 2, falseNegative: 0, falsePositive: 1, trueNegative: 1,
      ambiguousPositive: 1, ambiguousNegative: 1, unavailable: 0,
    });
    expect(result.metrics.decisionCoverage).toBeCloseTo(4 / 6, 6);
    expect(result.pairs.every(pair => 'groundTruth' in pair)).toBe(true);
  });

  it('maps exact-SHA family IDs to manually labeled source names for current calibrations', () => {
    const familyId = { 'A.mov': 'a'.repeat(64), 'B.mov': 'b'.repeat(64) };
    const currentCalibration: CalibrationReport = {
      ...calibration,
      algorithm: 'temporal-dhash-phash-v3',
      groups: calibration.groups.map(group => ({
        ...group,
        sourceFamilies: group.sourceFamilies,
        sourceFamilyIds: group.sourceFamilies.map(name => familyId[name as keyof typeof familyId]),
        pairs: group.pairs.map(pair => ({
          ...pair,
          leftFamily: familyId[pair.leftFamily as keyof typeof familyId],
          rightFamily: familyId[pair.rightFamily as keyof typeof familyId],
        })),
      })),
    };
    const currentManifest = {
      ...manifest,
      holdoutSources: [
        { fileName: 'A.mov', sha256: familyId['A.mov'] },
        { fileName: 'B.mov', sha256: familyId['B.mov'] },
      ],
    };
    const result = evaluateManualMediaIdentityHoldout(currentCalibration, currentManifest);
    expect(result.holdoutFamilies).toEqual(['A.mov', 'B.mov']);
    expect(result.algorithm).toBe('temporal-dhash-phash-v3');
    expect(result.pairs[0]).toMatchObject({
      leftFamily: 'A.mov',
      rightFamily: 'A.mov',
      leftFamilyId: familyId['A.mov'],
      groundTruth: 'duplicate',
    });
  });

  it('rejects a source split that does not match the manual manifest', () => {
    expect(() => evaluateManualMediaIdentityHoldout(calibration, { ...manifest, holdoutSources: [{ fileName: 'A.mov', sha256: 'a' }] }))
      .toThrow('do not exactly match');
  });

  it('rejects incomplete or duplicate source-pair labels', () => {
    expect(() => evaluateManualMediaIdentityHoldout(calibration, { ...manifest, sourcePairLabels: [] }))
      .toThrow('cover every distinct');
    expect(() => evaluateManualMediaIdentityHoldout(calibration, { ...manifest, sourcePairLabels: [...manifest.sourcePairLabels, manifest.sourcePairLabels[0]!] }))
      .toThrow('Duplicate manual source-pair label');
  });

  it('rejects pair labels without a rationale', () => {
    expect(() => evaluateManualMediaIdentityHoldout(calibration, {
      ...manifest, sourcePairLabels: [{ ...manifest.sourcePairLabels[0]!, rationale: ' ' }],
    })).toThrow('written rationale');
  });
});
