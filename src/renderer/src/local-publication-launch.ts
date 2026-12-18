import type { RunConfig } from '../../shared/types';

/** Build a one-account, publication-only run config for the isolated iPhone 7 fixture. */
export function createLocalPublicationOnlyRunConfig(
  config: RunConfig,
  targetProfile: string,
): RunConfig | null {
  const profile = targetProfile.replace(/^@+/u, '').trim().toLowerCase();
  const operationMode = config.iphoneOperationMode ?? config.operationMode;
  const isFixture = /(?:^|[\\/])local-publication-test\.mp4$/iu.test(config.mediaPath ?? '');
  if (config.localDeviceTarget !== 'iphone-7-plus' || !isFixture || !profile
    || operationMode !== 'warmup-publish' || config.operationMode !== 'warmup-publish'
    || !(config.iphonePublishConfirmed || config.publishConfirmed)) {
    return null;
  }
  return {
    ...config,
    scenario: 'media-publish',
    profileMode: 'single',
    activeProfileId: profile,
  };
}
