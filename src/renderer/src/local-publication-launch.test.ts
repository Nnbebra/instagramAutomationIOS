import { describe, expect, it } from 'vitest';
import type { RunConfig } from '../../shared/types';
import { createLocalPublicationOnlyRunConfig } from './local-publication-launch';

function config(overrides: Partial<RunConfig> = {}): RunConfig {
  return {
    localDeviceTarget: 'iphone-7-plus',
    mediaPath: 'C:\\isolated\\video-queue\\local-publication-test.mp4',
    operationMode: 'warmup-publish',
    iphoneOperationMode: 'warmup-publish',
    iphonePublishConfirmed: true,
    activeProfileId: 'wexblood67',
    scenario: 'master-pipeline',
    profileMode: 'rotate-all',
    ...overrides,
  } as RunConfig;
}

describe('createLocalPublicationOnlyRunConfig', () => {
  it('creates a single-account media-publish run without warmup scheduling', () => {
    const result = createLocalPublicationOnlyRunConfig(config(), '@WexBlood67');
    expect(result).toMatchObject({
      scenario: 'media-publish',
      profileMode: 'single',
      activeProfileId: 'wexblood67',
      operationMode: 'warmup-publish',
    });
  });

  it.each([
    ['wrong device', { localDeviceTarget: 'iphone-11-pro-max' as const }],
    ['non-fixture media', { mediaPath: 'C:\\isolated\\video-queue\\other.mp4' }],
    ['unconfirmed publishing', { iphonePublishConfirmed: false, publishConfirmed: false }],
    ['warmup-only mode', { operationMode: 'pure-warmup' as const, iphoneOperationMode: 'pure-warmup' as const }],
  ])('does not expose the publication action for %s', (_reason, overrides) => {
    expect(createLocalPublicationOnlyRunConfig(config(overrides), 'wexblood67')).toBeNull();
  });

  it('requires an explicitly selected account', () => {
    expect(createLocalPublicationOnlyRunConfig(config(), '')).toBeNull();
  });
});
