import path from 'node:path';

/** Explicit opt-in for isolated, visibly labelled live publication tests. */
export function localPublicationTestEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.LOCAL_IPHONE_EDITION === '1' && env.LOCAL_IPHONE_PUBLICATION_TEST === '1';
}

export const LOCAL_PUBLICATION_FIXTURE = 'local-publication-test.mp4';

export function isLocalPublicationFixture(
  profile: string,
  mediaPath?: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  // The explicitly enabled fixture is scoped to the iPhone 7 Plus. That device
  // may use any currently selected account; account names from another phone
  // must never grant permission to publish the fixture there.
  const isIphone7Plus = env.LOCAL_IPHONE_DEVICE_KEY === 'iphone-7-plus';
  return localPublicationTestEnabled(env) && isIphone7Plus
    && Boolean(mediaPath && path.basename(mediaPath) === LOCAL_PUBLICATION_FIXTURE);
}

export interface LocalPublicationBaseline {
  profileId: string;
  deviceId: string;
  exactPostCount: number;
  capturedAt: string;
}

export function localPublicationTestContent() {
  return { caption: 'LOCAL SOFTWARE TEST', topText: '4.2x profit in 6s', bottomText: 'Brutal.' };
}
