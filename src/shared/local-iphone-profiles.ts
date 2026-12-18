export type LocalDeviceKey = 'iphone-11-pro-max' | 'iphone-7-plus';
export type LocalAccountPolicy = 'strict-three' | 'all-discovered';

export interface LocalDevicePreset {
  key: LocalDeviceKey;
  label: string;
  shortLabel: string;
  productType: 'iPhone12,5' | 'iPhone9,4';
  width: number;
  height: number;
  scale: number;
  defaultUdid: string;
  defaultIosVersion: string;
  defaultRunnerBundleId: string;
  defaultMediaSeederBundleId: string;
  accountPolicy: LocalAccountPolicy;
  requiresMainExclusion: boolean;
}

export const LOCAL_IPHONE_DEVICES: Record<LocalDeviceKey, LocalDevicePreset> = {
  'iphone-11-pro-max': {
    key: 'iphone-11-pro-max',
    label: 'iPhone 11 Pro Max',
    shortLabel: '11 Pro Max',
    productType: 'iPhone12,5',
    width: 414,
    height: 896,
    scale: 3,
    defaultUdid: '00008030-001C042222A2802E',
    defaultIosVersion: '27.2.1',
    defaultRunnerBundleId: 'com.iphone11local.wda2590527eff6748a9a60e359e26a0b2b5.xctrunner',
    defaultMediaSeederBundleId: 'com.iphone11local.mediaseederd1cf633bb34b4f44a70397826b224165',
    accountPolicy: 'strict-three',
    requiresMainExclusion: true,
  },
  'iphone-7-plus': {
    key: 'iphone-7-plus',
    label: 'iPhone 7 Plus',
    shortLabel: '7 Plus',
    productType: 'iPhone9,4',
    width: 414,
    height: 736,
    scale: 3,
    defaultUdid: '28524b0cfd99874281c1f9cc998870c9f4137c2c',
    defaultIosVersion: '15.8.5',
    defaultRunnerBundleId: 'com.himaksim.WebDriverAgentRunner.xctrunner',
    defaultMediaSeederBundleId: 'com.himaksim.MediaSeeder.N78P6TQSJA',
    accountPolicy: 'all-discovered',
    requiresMainExclusion: false,
  },
};

const authorizedProfiles = new Set(['wexbloood322', 'wexbloodsoftware', 'wexblood3']);
const validInstagramHandle = /^[a-z0-9._]{1,30}$/u;

export function normalizeLocalDeviceKey(value?: string | null): LocalDeviceKey {
  return value === 'iphone-7-plus' ? 'iphone-7-plus' : 'iphone-11-pro-max';
}

export function getLocalDevicePreset(deviceKey?: string | null): LocalDevicePreset {
  return LOCAL_IPHONE_DEVICES[normalizeLocalDeviceKey(deviceKey)];
}

export function getLocalAccountPolicy(deviceKey?: string | null): LocalAccountPolicy {
  return getLocalDevicePreset(deviceKey).accountPolicy;
}

export function normalizeInstagramHandle(value: string): string {
  return value.trim().replace(/^@+/u, '').toLowerCase();
}

export function isLocalIphoneAccountAllowed(profileId: string, policy: LocalAccountPolicy = 'strict-three'): boolean {
  const normalized = normalizeInstagramHandle(profileId);
  if (!validInstagramHandle.test(normalized)) return false;
  return policy === 'all-discovered' ? true : authorizedProfiles.has(normalized);
}

export function localIphoneRotationProfiles(
  profiles: string[],
  mainProfileId = '',
  policy: LocalAccountPolicy = 'strict-three',
): string[] {
  const excluded = normalizeInstagramHandle(mainProfileId);
  return [...new Set(profiles.map(normalizeInstagramHandle))]
    .filter(profile => isLocalIphoneAccountAllowed(profile, policy) && (!excluded || profile !== excluded));
}
