import type { RunConfig } from '../shared/types.js';
import type { ScenarioContext } from './scenarios/context.js';
import { runDailyQaCycle } from './daily-qa-runner.js';

export type MasterPipelineStage =
  | 'connection'
  | 'activate-target'
  | 'account-matrix'
  | 'media-validation';

export function buildMasterPipelinePlan(config: RunConfig): MasterPipelineStage[] {
  return [
    'connection',
    'activate-target',
    'account-matrix',
    ...(config.mediaPath ? ['media-validation' as const] : []),
  ];
}

export async function runMasterPipeline(context: ScenarioContext): Promise<number> {
  context.log('info', `Daily QA Pipeline started (${context.config.operationMode})`);
  const steps = await runDailyQaCycle(context);
  context.log('info', 'Daily QA Pipeline completed');
  return steps;
}
