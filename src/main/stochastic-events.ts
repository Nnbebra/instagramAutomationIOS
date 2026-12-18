import type { EnduranceRuntimeConfig } from '../shared/types.js';
import { randomInteger } from './random.js';

export interface EnduranceEventPlan {
  runSearchProbe: boolean;
  validateLikeControl: boolean;
  validateRepostControl: boolean;
  exerciseCommentsModal: boolean;
  viewDurationSec: number;
  searchQuery: string;
}

export function createEnduranceEventPlan(
  config: EnduranceRuntimeConfig,
  random: () => number,
): EnduranceEventPlan {
  const queryIndex = randomInteger(0, config.searchQueries.length - 1, random);
  return {
    runSearchProbe: random() < config.searchProbability,
    validateLikeControl: random() < config.likeProbability,
    validateRepostControl: random() < config.repostProbability,
    exerciseCommentsModal: random() < config.commentModalProbability,
    viewDurationSec: randomInteger(
      config.viewDurationRangeSec[0],
      config.viewDurationRangeSec[1],
      random,
    ),
    searchQuery: config.searchQueries[queryIndex] ?? config.searchQueries[0]!,
  };
}
