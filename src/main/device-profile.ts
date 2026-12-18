export type DeviceModel = 'iphone-7-plus' | 'ipad-5th-gen' | 'both-devices';
export type DeviceType = 'iphone' | 'ipad';

export interface DeviceGeometry {
  name: string;
  model: DeviceModel;
  type: DeviceType;
  width: number;
  height: number;
  scale: number;
  defaultUdid: string;
  defaultIosVersion: string;
  appiumDeviceName: string;
  center: { x: number; y: number };
  profileTabFallback: { xRatio: number; yRatio: number };
  closeDrawerFallback: { xRatio: number; yRatio: number };
  vpnCenterRatio: number;
  styleToolbarRatio: number;
}

export const IPHONE_7_PLUS_PROFILE: DeviceGeometry = {
  // The persisted model key is retained for compatibility with existing settings.
  name: 'iPhone 11 Pro Max',
  model: 'iphone-7-plus',
  type: 'iphone',
  width: 414,
  height: 896,
  scale: 3,
  defaultUdid: '00008030-001C042222A2802E',
  defaultIosVersion: '27.2.1',
  appiumDeviceName: 'iPhone 11 Pro Max',
  center: { x: 207, y: 448 },
  profileTabFallback: { xRatio: 0.88, yRatio: 0.96 },
  closeDrawerFallback: { xRatio: 0.50, yRatio: 0.15 },
  vpnCenterRatio: 0.50,
  styleToolbarRatio: 0.519,
};

export const IPAD_5TH_GEN_PROFILE: DeviceGeometry = {
  name: 'iPad (5-го поколения)',
  model: 'ipad-5th-gen',
  type: 'ipad',
  width: 1024,
  height: 768,
  scale: 2,
  defaultUdid: 'f4c8e7b9bf415c1347bdfe7c2a8cecd89acda53a',
  defaultIosVersion: '16.7.12',
  appiumDeviceName: 'iPad (5th generation)',
  center: { x: 512, y: 384 },
  profileTabFallback: { xRatio: 0.036, yRatio: 0.72 },
  closeDrawerFallback: { xRatio: 0.50, yRatio: 0.45 },
  vpnCenterRatio: 0.305,
  styleToolbarRatio: 0.485,
};

export const DEVICE_PROFILES: Record<DeviceModel, DeviceGeometry> = {
  'iphone-7-plus': IPHONE_7_PLUS_PROFILE,
  'ipad-5th-gen': IPAD_5TH_GEN_PROFILE,
  'both-devices': IPHONE_7_PLUS_PROFILE,
};

export const IPHONE_7_PLUS_ACTUAL_PROFILE: DeviceGeometry = {
  name: 'iPhone 7 Plus',
  model: 'iphone-7-plus',
  type: 'iphone',
  width: 414,
  height: 736,
  scale: 3,
  defaultUdid: '28524b0cfd99874281c1f9cc998870c9f4137c2c',
  defaultIosVersion: '15.8.5',
  appiumDeviceName: 'iPhone 7 Plus',
  center: { x: 207, y: 368 },
  profileTabFallback: { xRatio: 0.90, yRatio: 0.96 },
  closeDrawerFallback: { xRatio: 0.50, yRatio: 0.15 },
  vpnCenterRatio: 0.50,
  styleToolbarRatio: 0.519,
};

/**
 * Returns the device profile by model or auto-detects from screen dimensions.
 */
export function getDeviceProfile(
  model?: DeviceModel | string | null,
  detectedSize?: { width: number; height: number },
  localDeviceKey?: 'iphone-11-pro-max' | 'iphone-7-plus',
): DeviceGeometry {
  if (model === 'ipad-5th-gen' || model === 'ipad') {
    return IPAD_5TH_GEN_PROFILE;
  }
  if (detectedSize) {
    const shortAxis = Math.min(detectedSize.width, detectedSize.height);
    const longAxis = Math.max(detectedSize.width, detectedSize.height);
    if (shortAxis >= 700) {
      return IPAD_5TH_GEN_PROFILE;
    }
    if (longAxis > 650 && longAxis <= 780 && shortAxis < 500) {
      return IPHONE_7_PLUS_ACTUAL_PROFILE;
    }
  }
  if (localDeviceKey === 'iphone-7-plus') {
    return IPHONE_7_PLUS_ACTUAL_PROFILE;
  }
  if (model === 'iphone-7-plus' || model === 'iphone') {
    return IPHONE_7_PLUS_PROFILE;
  }

  return IPHONE_7_PLUS_PROFILE;
}

/**
 * Calculates responsive coordinates for the given device profile.
 */
export function calculateResponsiveCoords(
  profile: DeviceGeometry,
  actualSize?: { width: number; height: number },
) {
  const w = actualSize?.width || profile.width;
  const h = actualSize?.height || profile.height;
  const isTablet = profile.type === 'ipad' || Math.min(w, h) >= 600;
  const isLandscape = w > h;

  // On iPad in landscape mode, Instagram uses a left vertical sidebar (width ~74pt).
  // On Face ID iPhones (height >= 812, e.g. iPhone 11 Pro Max 414x896), the bottom 34pt is the
  // Home Indicator safe-area inset, so tab icons sit at ~93.2% height; on Home-button iPhones (736pt) at ~96%.
  const isTallFaceIdIphone = !isTablet && h >= 812;
  const bottomBarY = Math.round(h * (isTallFaceIdIphone ? 0.932 : 0.96));
  const profileX = isTablet && isLandscape
    ? Math.round(w * 0.036) // Left sidebar: x ≈ 37
    : Math.round(w * (profile.profileTabFallback?.xRatio && !isTablet ? profile.profileTabFallback.xRatio : 0.90));
  const profileY = isTablet && isLandscape
    ? Math.round(h * 0.72) // Left sidebar: y ≈ 552
    : bottomBarY;

  return {
    center: { x: Math.round(w * 0.5), y: Math.round(h * 0.5) },
    profileTabFallback: {
      x: profileX,
      y: profileY,
    },
    homeTabFallback: {
      x: isTablet && isLandscape ? Math.round(w * 0.036) : Math.round(w * 0.10),
      y: isTablet && isLandscape ? Math.round(h * 0.08) : bottomBarY,
    },
    // Modern Instagram iOS 5-tab bar order: Home (10%) | Reels (30%) | Direct (50%) | Search/Explore (70%) | Profile (90%)
    reelsTabFallback: {
      x: isTablet && isLandscape ? Math.round(w * 0.036) : Math.round(w * 0.30),
      y: isTablet && isLandscape ? Math.round(h * 0.44) : bottomBarY,
    },
    exploreTabFallback: {
      x: isTablet && isLandscape ? Math.round(w * 0.036) : Math.round(w * 0.70),
      y: isTablet && isLandscape ? Math.round(h * 0.22) : bottomBarY,
    },
    notificationsFallback: {
      x: Math.round(w * 0.85),
      y: Math.round(h * (isTallFaceIdIphone ? 0.082 : 0.065)),
    },
    closeDrawerFallback: {
      x: Math.round(w * profile.closeDrawerFallback.xRatio),
      y: Math.round(h * profile.closeDrawerFallback.yRatio),
    },
    vpnConnectButton: {
      x: Math.round(w * (isTablet && isLandscape ? 0.305 : profile.vpnCenterRatio)),
      y: Math.round(h * (isTablet && isLandscape ? 0.517 : 0.284)),
    },
    vpnLocationCard: {
      x: Math.round(w * (isTablet && isLandscape ? 0.696 : 0.526)),
      y: Math.round(h * (isTablet && isLandscape ? 0.353 : 0.51)),
    },
    vpnFavoritesTab: {
      x: Math.round(w * (isTablet && isLandscape ? 0.537 : 0.81)),
      y: Math.round(h * (isTablet && isLandscape ? 0.194 : 0.19)),
    },
    vpnScrollVector: {
      x: Math.round(w * (isTablet && isLandscape ? 0.33 : 0.5)),
      fromY: Math.round(h * 0.74),
      toY: Math.round(h * 0.34),
    },
    styleToolbarY: Math.round(h * profile.styleToolbarRatio),
  };
}
