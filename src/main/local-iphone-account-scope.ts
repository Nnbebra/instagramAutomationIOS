import type { RunConfig } from '../shared/types.js';
import { extractProfileFromSelector, profilesToSelectors, selectorsToProfiles } from '../shared/profile-utils.js';
import {
  getLocalAccountPolicy,
  getLocalDevicePreset,
  isLocalIphoneAccountAllowed,
  localIphoneRotationProfiles,
  normalizeInstagramHandle,
  type LocalDeviceKey,
} from '../shared/local-iphone-profiles.js';

export { isLocalIphoneAccountAllowed };

export function scopeLocalIphoneAccounts(config: RunConfig, localEdition = process.env.LOCAL_IPHONE_EDITION === '1'): RunConfig {
  if (!localEdition) return config;
  const policy = getLocalAccountPolicy(config.localDeviceTarget);
  const active = normalizeInstagramHandle(config.activeProfileId ?? '');
  if (active && !isLocalIphoneAccountAllowed(active, policy)) {
    throw new Error(`Локальная версия не имеет разрешения работать с аккаунтом @${config.activeProfileId}. Выберите один из трёх разрешённых аккаунтов.`);
  }
  if (!active && policy === 'strict-three' && config.activeProfileId !== '') {
    throw new Error(`Локальная версия не имеет разрешения работать с аккаунтом @${config.activeProfileId}. Выберите один из трёх разрешённых аккаунтов.`);
  }
  return {
    ...config,
    profileSelectors: config.profileSelectors.filter(selector =>
      isLocalIphoneAccountAllowed(extractProfileFromSelector(selector) ?? '', policy)),
  };
}

export function scopeLocalIphoneRun(config: RunConfig, localEdition = process.env.LOCAL_IPHONE_EDITION === '1'): RunConfig {
  if (!localEdition || config.scenario === 'connection') return scopeLocalIphoneAccounts(config, localEdition);

  const preset = getLocalDevicePreset(config.localDeviceTarget);
  const policy = preset.accountPolicy;
  const main = config.localMainProfileId ? normalizeInstagramHandle(config.localMainProfileId) : '';
  const isRotation = config.scenario === 'master-pipeline' && (Boolean(main) || !(config.validationSessionSeconds > 0));
  if (preset.requiresMainExclusion && !main && isRotation) {
    throw new Error('Укажите основной аккаунт перед запуском ротации.');
  }

  if (!isRotation) {
    const scoped = scopeLocalIphoneAccounts(config, localEdition);
    if (!main) return scoped;
    if (normalizeInstagramHandle(scoped.activeProfileId) === main) {
      throw new Error(`Основной аккаунт @${main} исключён из запуска.`);
    }
    return {
      ...scoped,
      profileSelectors: scoped.profileSelectors.filter(selector => extractProfileFromSelector(selector)?.toLowerCase() !== main),
    };
  }

  const profiles = localIphoneRotationProfiles(selectorsToProfiles(config.profileSelectors), main, policy);
  const firstProfile = profiles[0];
  if (!firstProfile) throw new Error('В очереди нет разрешённых профилей для ротации.');
  const active = normalizeInstagramHandle(config.activeProfileId);
  return {
    ...config,
    localMainProfileId: main,
    profileMode: 'rotate-all',
    profileSelectors: profilesToSelectors(profiles),
    activeProfileId: profiles.includes(active) ? active : firstProfile,
  };
}

/** A stale saved configuration may predate the local account restriction. */
export function displayLocalIphoneSettings(config: RunConfig, localEdition = process.env.LOCAL_IPHONE_EDITION === '1'): RunConfig {
  if (!localEdition) return config;
  const policy = getLocalAccountPolicy(config.localDeviceTarget);
  const profileSelectors = config.profileSelectors.filter(selector =>
    isLocalIphoneAccountAllowed(extractProfileFromSelector(selector) ?? '', policy));
  const allowedProfiles = selectorsToProfiles(profileSelectors);
  return {
    ...config,
    profileSelectors,
    activeProfileId: isLocalIphoneAccountAllowed(config.activeProfileId, policy)
      ? config.activeProfileId
      : allowedProfiles[0] ?? (policy === 'strict-three' ? 'wexblood3' : ''),
  };
}

export function filterLocalIphoneDiscoveredAccounts(
  accounts: string[],
  localEdition = process.env.LOCAL_IPHONE_EDITION === '1',
  deviceKey?: LocalDeviceKey | null,
): string[] {
  if (!localEdition) return accounts;
  const policy = getLocalAccountPolicy(deviceKey);
  return accounts.map(normalizeInstagramHandle).filter((handle, index, all) =>
    Boolean(handle) && all.indexOf(handle) === index && isLocalIphoneAccountAllowed(handle, policy));
}
