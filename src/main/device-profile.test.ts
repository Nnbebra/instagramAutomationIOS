import { describe, expect, it } from 'vitest';
import {
  calculateResponsiveCoords,
  getDeviceProfile,
  IPAD_5TH_GEN_PROFILE,
  IPHONE_7_PLUS_PROFILE,
} from './device-profile.js';

describe('Device Profile Architecture', () => {
  it('returns iPhone 11 Pro Max profile by default', () => {
    const profile = getDeviceProfile();
    expect(profile.model).toBe('iphone-7-plus');
    expect(profile.width).toBe(414);
    expect(profile.height).toBe(896);
    expect(profile.appiumDeviceName).toBe('iPhone 11 Pro Max');
  });

  it('returns iPad 5th generation profile when requested', () => {
    const profile = getDeviceProfile('ipad-5th-gen');
    expect(profile.model).toBe('ipad-5th-gen');
    expect(profile.type).toBe('ipad');
    expect(profile.width).toBe(1024);
    expect(profile.height).toBe(768);
    expect(profile.appiumDeviceName).toBe('iPad (5th generation)');
  });

  it('auto-detects iPad profile based on screen dimensions (>= 700 width)', () => {
    const profile = getDeviceProfile(undefined, { width: 768, height: 1024 });
    expect(profile.model).toBe('ipad-5th-gen');
  });

  it('keeps portrait iPhone geometry when height exceeds 700px and selects 414x736 for iPhone 7 Plus', () => {
    const detected = getDeviceProfile(undefined, { width: 414, height: 736 });
    expect(detected.model).toBe('iphone-7-plus');
    expect(detected.height).toBe(736);
    expect(detected.appiumDeviceName).toBe('iPhone 7 Plus');

    const targeted = getDeviceProfile('iphone-7-plus', undefined, 'iphone-7-plus');
    expect(targeted.height).toBe(736);
    expect(targeted.defaultUdid).toBe('28524b0cfd99874281c1f9cc998870c9f4137c2c');
  });

  it('supports both-devices mode returning default or detected profile', () => {
    const profileDefault = getDeviceProfile('both-devices');
    expect(profileDefault.model).toBe('iphone-7-plus');

    const profileDetected = getDeviceProfile('both-devices', { width: 1024, height: 768 });
    expect(profileDetected.model).toBe('ipad-5th-gen');
  });

  it('calculates accurate responsive coordinates for iPhone vs iPad', () => {
    const iphoneCoords = calculateResponsiveCoords(IPHONE_7_PLUS_PROFILE);
    expect(iphoneCoords.center.x).toBe(207);
    expect(iphoneCoords.center.y).toBe(448);

    // iPad in landscape (verified on-device: 1024x768 with left sidebar)
    const ipadLandscapeCoords = calculateResponsiveCoords(IPAD_5TH_GEN_PROFILE);
    expect(ipadLandscapeCoords.center.x).toBe(512);
    expect(ipadLandscapeCoords.center.y).toBe(384);
    expect(ipadLandscapeCoords.profileTabFallback.x).toBeLessThan(100);
    expect(ipadLandscapeCoords.profileTabFallback.y).toBeGreaterThan(500);

    // iPad in portrait (768x1024 with bottom bar)
    const ipadPortraitCoords = calculateResponsiveCoords(IPAD_5TH_GEN_PROFILE, { width: 768, height: 1024 });
    expect(ipadPortraitCoords.center.x).toBe(384);
    expect(ipadPortraitCoords.center.y).toBe(512);
    expect(ipadPortraitCoords.profileTabFallback.x).toBeGreaterThan(600);
    expect(ipadPortraitCoords.profileTabFallback.y).toBeGreaterThan(900);
  });
});
