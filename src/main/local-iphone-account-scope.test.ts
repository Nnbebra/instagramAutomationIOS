import { describe, expect, it } from 'vitest';
import { normalizeRunConfig } from './config.js';
import { displayLocalIphoneSettings, filterLocalIphoneDiscoveredAccounts, scopeLocalIphoneAccounts, scopeLocalIphoneRun } from './local-iphone-account-scope.js';
import { profilesToSelectors, selectorsToProfiles } from '../shared/profile-utils.js';

describe('local iPhone account scope', () => {
  const config = normalizeRunConfig({
    activeProfileId: 'wexblood3',
    profileMode: 'rotate-all',
    profileSelectors: profilesToSelectors(['wexblood3', 'wexbloodsoftware', 'wexbloood322', '_manavoid__']),
  });

  it('keeps exactly the three authorized accounts for local rotation', () => {
    expect(selectorsToProfiles(scopeLocalIphoneAccounts(config, true).profileSelectors)).toEqual([
      'wexblood3', 'wexbloodsoftware', 'wexbloood322',
    ]);
    expect(filterLocalIphoneDiscoveredAccounts(['_manavoid__', 'wexblood3'], true)).toEqual(['wexblood3']);
  });

  it('refuses an unauthorized active account instead of silently switching to another', () => {
    expect(() => scopeLocalIphoneAccounts({ ...config, activeProfileId: '_manavoid__' }, true)).toThrow(/не имеет разрешения/u);
    const shown = displayLocalIphoneSettings({ ...config, activeProfileId: '_manavoid__' }, true);
    expect(shown.activeProfileId).toBe('wexblood3');
    expect(selectorsToProfiles(shown.profileSelectors)).toHaveLength(3);
  });

  it('rotates all authorized targets except the main account, even with a legacy single-profile setting', () => {
    const saved = { ...config, scenario: 'master-pipeline' as const, profileMode: 'single' as const, localMainProfileId: '@WEXBLOOD3' };
    const scoped = scopeLocalIphoneRun(saved, true);
    expect(scoped.profileMode).toBe('rotate-all');
    expect(scoped.activeProfileId).toBe('wexbloodsoftware');
    expect(selectorsToProfiles(scoped.profileSelectors)).toEqual(['wexbloodsoftware', 'wexbloood322']);
    expect(selectorsToProfiles(displayLocalIphoneSettings(saved, true).profileSelectors)).toContain('wexblood3');
    expect(scopeLocalIphoneRun(scoped, true)).toEqual(scoped);
  });

  it('keeps the authorized queue when the main account is separate from those profiles', () => {
    const scoped = scopeLocalIphoneRun({ ...config, scenario: 'master-pipeline', localMainProfileId: 'personal.main' }, true);
    expect(selectorsToProfiles(scoped.profileSelectors)).toEqual(['wexblood3', 'wexbloodsoftware', 'wexbloood322']);
  });

  it('blocks a missing exclusion or empty queue before starting a normal rotation', () => {
    const rotation = { ...config, scenario: 'master-pipeline' as const, validationSessionSeconds: 0 };
    expect(() => scopeLocalIphoneRun(rotation, true)).toThrow(/Укажите основной аккаунт/u);
    expect(() => scopeLocalIphoneRun({
      ...rotation,
      localMainProfileId: 'wexblood3',
      profileSelectors: profilesToSelectors(['wexblood3', 'wrxblood4']),
    }, true)).toThrow(/нет разрешённых профилей/u);
  });

  it('does not allow a standalone run on the excluded account', () => {
    expect(() => scopeLocalIphoneRun({ ...config, scenario: 'media-publish', localMainProfileId: 'WEXBLOOD3' }, true))
      .toThrow(/Основной аккаунт @wexblood3 исключён/u);
  });

  it('does not restrict the separate server edition', () => {
    expect(scopeLocalIphoneAccounts(config, false)).toBe(config);
  });

  it('allows all discovered accounts on iPhone 7 Plus with optional main-profile exclusion', () => {
    const sevenPlusConfig = normalizeRunConfig({
      localDeviceTarget: 'iphone-7-plus',
      scenario: 'master-pipeline',
      activeProfileId: 'wexblood67',
      profileMode: 'rotate-all',
      profileSelectors: profilesToSelectors(['wexblood67', 'leah742621', 'rosyfairy8']),
    });
    expect(filterLocalIphoneDiscoveredAccounts(['wexblood67', 'leah742621', 'rosyfairy8'], true, 'iphone-7-plus')).toEqual([
      'wexblood67', 'leah742621', 'rosyfairy8',
    ]);
    const scopedAll = scopeLocalIphoneRun(sevenPlusConfig, true);
    expect(selectorsToProfiles(scopedAll.profileSelectors)).toEqual(['wexblood67', 'leah742621', 'rosyfairy8']);
    expect(scopedAll.activeProfileId).toBe('wexblood67');

    const scopedWithExclusion = scopeLocalIphoneRun({ ...sevenPlusConfig, localMainProfileId: 'rosyfairy8' }, true);
    expect(selectorsToProfiles(scopedWithExclusion.profileSelectors)).toEqual(['wexblood67', 'leah742621']);
  });
});
