import { describe, expect, it } from 'vitest';
import { normalizeRunConfig } from './config.js';
import { buildMasterPipelinePlan } from './master-pipeline.js';

describe('Master Pipeline plan', () => {
  it('contains connection, activation and account matrix stages', () => {
    expect(buildMasterPipelinePlan(normalizeRunConfig({ mediaPath: '' }))).toEqual([
      'connection',
      'activate-target',
      'account-matrix',
    ]);
  });

  it('adds one media validation stage when a file is selected', () => {
    expect(buildMasterPipelinePlan(normalizeRunConfig({ mediaPath: 'C:\\queue\\qa.mp4' })))
      .toContain('media-validation');
  });
});
