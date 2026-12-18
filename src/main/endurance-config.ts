import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import type { EnduranceRuntimeConfig } from '../shared/types.js';

const schema = z.object({
  searchQueries: z.array(z.string().trim().min(1).max(120)).min(1).max(20),
  searchProbability: z.number().min(0).max(1),
  likeProbability: z.number().min(0).max(1),
  repostProbability: z.number().min(0).max(1),
  commentModalProbability: z.number().min(0).max(1),
  viewDurationRangeSec: z.tuple([
    z.number().int().min(1).max(300),
    z.number().int().min(1).max(300),
  ]),
  interactionMode: z.enum(['validate-only', 'live-engagement']),
}).superRefine((value, context) => {
  if (value.viewDurationRangeSec[0] > value.viewDurationRangeSec[1]) {
    context.addIssue({
      code: 'custom',
      path: ['viewDurationRangeSec'],
      message: 'Minimum view duration must not exceed maximum',
    });
  }
});

export const defaultEnduranceRuntimeConfig: EnduranceRuntimeConfig = {
  searchQueries: ['CS2 clips', 'counter strike'],
  searchProbability: 0.08,
  likeProbability: 0.10,
  repostProbability: 0.02,
  commentModalProbability: 0.05,
  viewDurationRangeSec: [4, 40],
  interactionMode: 'live-engagement',
};

export async function loadEnduranceRuntimeConfig(filePath: string): Promise<EnduranceRuntimeConfig> {
  try {
    return schema.parse(JSON.parse(await readFile(filePath, 'utf8'))) as EnduranceRuntimeConfig;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return structuredClone(defaultEnduranceRuntimeConfig);
    }
    throw error;
  }
}
