export type ManualPairLabel = {
  leftFamily: string;
  rightFamily: string;
  relation: 'same-content' | 'different-content' | 'unresolved';
  rationale: string;
};

export type ManualHoldoutManifest = {
  schemaVersion: number;
  holdoutSources: Array<{ fileName: string; sha256: string }>;
  sourcePairLabels: ManualPairLabel[];
  unresolvedPairs?: ManualPairLabel[];
  labelingProtocol?: string;
  createdAt?: string;
};

type CalibrationPair = {
  leftFamily: string;
  leftVariant: string;
  rightFamily: string;
  rightVariant: string;
  verdict: 'match' | 'different' | 'ambiguous' | 'unavailable';
  reason: string;
  matchedFrameCount: number;
  meanHammingDistance: number | null;
};

export type CalibrationReport = {
  schemaVersion: number;
  algorithm: string;
  groups: Array<{
    name: string;
    sourceFamilies: string[];
    sourceFamilyIds?: string[];
    pairCount: number;
    pairs: CalibrationPair[];
  }>;
};

type ConfusionCounts = {
  truePositive: number;
  falseNegative: number;
  falsePositive: number;
  trueNegative: number;
  ambiguousPositive: number;
  ambiguousNegative: number;
  unavailable: number;
};

function familyPairKey(left: string, right: string): string {
  return [left, right].sort((a, b) => a.localeCompare(b, 'en')).join('\u0000');
}

function ratio(numerator: number, denominator: number): number | null {
  return denominator === 0 ? null : Number((numerator / denominator).toFixed(6));
}

/** Re-scores a frozen calibration run against independently reviewed source-family labels. */
export function evaluateManualMediaIdentityHoldout(
  calibration: CalibrationReport,
  manifest: ManualHoldoutManifest,
) {
  if (manifest.schemaVersion !== 1) throw new Error(`Unsupported manual label schema: ${manifest.schemaVersion}`);
  const group = calibration.groups.find(item => item.name === 'holdout');
  if (!group) throw new Error('Calibration report has no holdout group.');

  const groupFamilies = [...new Set(group.sourceFamilies)].sort((a, b) => a.localeCompare(b, 'en'));
  const labeledFamilies = manifest.holdoutSources.map(item => item.fileName).sort((a, b) => a.localeCompare(b, 'en'));
  const familyNameById = new Map(manifest.holdoutSources.map(item => [item.sha256.toLowerCase(), item.fileName]));
  const calibrationFamilyIds = group.sourceFamilyIds
    ? [...new Set(group.sourceFamilyIds)].sort((a, b) => a.localeCompare(b, 'en'))
    : null;
  if (calibrationFamilyIds) {
    const labeledFamilyIds = manifest.holdoutSources.map(item => item.sha256.toLowerCase()).sort((a, b) => a.localeCompare(b, 'en'));
    if (JSON.stringify(calibrationFamilyIds) !== JSON.stringify(labeledFamilyIds)
      || groupFamilies.some(family => !labeledFamilies.includes(family))) {
      throw new Error('Manual label source families do not exactly match the calibration holdout group.');
    }
  } else if (JSON.stringify(groupFamilies) !== JSON.stringify(labeledFamilies)) {
    throw new Error('Manual label source families do not exactly match the calibration holdout group.');
  }
  const familyName = (family: string) => familyNameById.get(family) ?? family;

  const labels = new Map<string, ManualPairLabel>();
  for (const label of manifest.sourcePairLabels) {
    if (label.leftFamily === label.rightFamily) throw new Error('Manual source-pair labels must contain two distinct families.');
    const key = familyPairKey(label.leftFamily, label.rightFamily);
    if (labels.has(key)) throw new Error('Duplicate manual source-pair label.');
    if (!groupFamilies.includes(label.leftFamily) || !groupFamilies.includes(label.rightFamily)) {
      throw new Error('Manual label refers to a family outside the holdout group.');
    }
    if (!label.rationale.trim()) throw new Error('Manual pair labels require a written rationale.');
    labels.set(key, label);
  }

  const requiredNegativePairs = new Set<string>();
  for (let i = 0; i < groupFamilies.length; i += 1) {
    for (let j = i + 1; j < groupFamilies.length; j += 1) {
      requiredNegativePairs.add(familyPairKey(groupFamilies[i]!, groupFamilies[j]!));
    }
  }
  if (labels.size !== requiredNegativePairs.size || [...requiredNegativePairs].some(key => !labels.has(key))) {
    throw new Error('Manual labels must cover every distinct holdout source-family pair exactly once.');
  }
  if (group.pairCount !== group.pairs.length) throw new Error('Calibration holdout pair count does not match its pair rows.');

  const counts: ConfusionCounts = {
    truePositive: 0, falseNegative: 0, falsePositive: 0, trueNegative: 0,
    ambiguousPositive: 0, ambiguousNegative: 0, unavailable: 0,
  };
  const scoredPairs = group.pairs.map(pair => {
    const leftFamily = familyName(pair.leftFamily);
    const rightFamily = familyName(pair.rightFamily);
    const sameFamily = pair.leftFamily === pair.rightFamily || leftFamily === rightFamily;
    const label = sameFamily ? undefined : labels.get(familyPairKey(leftFamily, rightFamily));
    const actualDuplicate = sameFamily ? true : label?.relation === 'same-content' ? true : label?.relation === 'different-content' ? false : null;
    const groundTruth = actualDuplicate === null ? 'unresolved' : actualDuplicate ? 'duplicate' : 'different';

    if (actualDuplicate === null) return { ...pair, leftFamily, rightFamily, groundTruth, labelRationale: label?.rationale ?? null };
    if (pair.verdict === 'unavailable') counts.unavailable += 1;
    else if (actualDuplicate && pair.verdict === 'match') counts.truePositive += 1;
    else if (actualDuplicate && pair.verdict === 'ambiguous') counts.ambiguousPositive += 1;
    else if (actualDuplicate) counts.falseNegative += 1;
    else if (pair.verdict === 'match') counts.falsePositive += 1;
    else if (pair.verdict === 'ambiguous') counts.ambiguousNegative += 1;
    else counts.trueNegative += 1;
    return {
      ...pair,
      leftFamily,
      rightFamily,
      ...(pair.leftFamily !== leftFamily ? { leftFamilyId: pair.leftFamily } : {}),
      ...(pair.rightFamily !== rightFamily ? { rightFamilyId: pair.rightFamily } : {}),
      groundTruth,
      labelRationale: label?.rationale ?? 'Known same-source family transformation.',
    };
  });

  const labeledCount = counts.truePositive + counts.falseNegative + counts.falsePositive + counts.trueNegative
    + counts.ambiguousPositive + counts.ambiguousNegative + counts.unavailable;
  const decidedCount = counts.truePositive + counts.falseNegative + counts.falsePositive + counts.trueNegative;
  return {
    schemaVersion: 1,
    algorithm: calibration.algorithm,
    sourceCalibrationCompletedAt: (calibration as CalibrationReport & { completedAt?: string }).completedAt ?? null,
    manualLabelsCreatedAt: manifest.createdAt ?? null,
    labelingProtocol: manifest.labelingProtocol ?? '',
    holdoutFamilies: groupFamilies,
    sourcePairLabelCount: labels.size,
    counts,
    metrics: {
      totalPairs: group.pairCount,
      scoredPairs: labeledCount,
      decidedPairs: decidedCount,
      decisionCoverage: ratio(decidedCount, group.pairCount),
      precisionOnDecidedPairs: ratio(counts.truePositive, counts.truePositive + counts.falsePositive),
      recallOnDecidedPositives: ratio(counts.truePositive, counts.truePositive + counts.falseNegative),
      trueNegativeRateOnDecidedNegatives: ratio(counts.trueNegative, counts.trueNegative + counts.falsePositive),
    },
    pairs: scoredPairs,
  };
}
