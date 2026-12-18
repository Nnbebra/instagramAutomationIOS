export interface Point {
  x: number;
  y: number;
}

export interface ScreenDimensions {
  width: number;
  height: number;
}

export interface ElementRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DeadzoneCheckResult {
  inDeadzone: boolean;
  reason?: string;
  recommendedPoint?: Point;
}

export interface SwipeCorridor {
  start: Point;
  end: Point;
}

/**
 * Geometric definition of dangerous UI interaction zones on Instagram Reels
 * expressed as normalized ratios (0.0 - 1.0) of screen width and height.
 */
export const REELS_DEADZONES = {
  // Top header (Status bar, Search, Camera shortcut, Reels dropdown)
  TOP_HEADER: { minY: 0.0, maxY: 0.12, minX: 0.0, maxX: 1.0, name: 'Top Header Bar' },
  // Bottom TabBar (Home, Search, Reels, Shop, Profile)
  BOTTOM_TABBAR: { minY: 0.86, maxY: 1.0, minX: 0.0, maxX: 1.0, name: 'Bottom TabBar' },
  // Right side engagement rail (Like, Comment, Share, More, Audio Vinyl)
  RIGHT_ENGAGEMENT_RAIL: { minY: 0.35, maxY: 0.86, minX: 0.82, maxX: 1.0, name: 'Right Action Rail (Like/Comment/Share)' },
  // Bottom-left creator info & audio tag (Avatar, Username link, Audio pill, Follow button, Sponsor CTA)
  BOTTOM_LEFT_CREATOR_INFO: { minY: 0.72, maxY: 0.86, minX: 0.0, maxX: 0.42, name: 'Bottom-Left Creator & Audio Tags' },
  // Left screen edge (triggers iOS edge-back popViewController swipe if touched too close to border)
  LEFT_EDGE_SWIPE_ZONE: { minY: 0.10, maxY: 0.90, minX: 0.0, maxX: 0.08, name: 'Left Edge iOS Navigation Swipe Zone' },
  // Right screen edge (triggers iOS edge gesture / notifications / camera swipe)
  RIGHT_EDGE_SWIPE_ZONE: { minY: 0.10, maxY: 0.90, minX: 0.94, maxX: 1.0, name: 'Right Edge iOS Gesture Zone' },
} as const;

/**
 * Checks whether a given touch coordinate falls within a known danger zone.
 */
export function isPointInDeadzone(
  x: number,
  y: number,
  width: number,
  height: number,
): DeadzoneCheckResult {
  if (width <= 0 || height <= 0) {
    return { inDeadzone: false };
  }

  const rx = x / width;
  const ry = y / height;

  if (ry >= REELS_DEADZONES.TOP_HEADER.minY && ry <= REELS_DEADZONES.TOP_HEADER.maxY) {
    return { inDeadzone: true, reason: REELS_DEADZONES.TOP_HEADER.name };
  }
  if (ry >= REELS_DEADZONES.BOTTOM_TABBAR.minY && ry <= REELS_DEADZONES.BOTTOM_TABBAR.maxY) {
    return { inDeadzone: true, reason: REELS_DEADZONES.BOTTOM_TABBAR.name };
  }
  if (
    ry >= REELS_DEADZONES.RIGHT_ENGAGEMENT_RAIL.minY &&
    ry <= REELS_DEADZONES.RIGHT_ENGAGEMENT_RAIL.maxY &&
    rx >= REELS_DEADZONES.RIGHT_ENGAGEMENT_RAIL.minX
  ) {
    return { inDeadzone: true, reason: REELS_DEADZONES.RIGHT_ENGAGEMENT_RAIL.name };
  }
  if (
    ry >= REELS_DEADZONES.BOTTOM_LEFT_CREATOR_INFO.minY &&
    ry <= REELS_DEADZONES.BOTTOM_LEFT_CREATOR_INFO.maxY &&
    rx <= REELS_DEADZONES.BOTTOM_LEFT_CREATOR_INFO.maxX
  ) {
    return { inDeadzone: true, reason: REELS_DEADZONES.BOTTOM_LEFT_CREATOR_INFO.name };
  }
  if (rx <= REELS_DEADZONES.LEFT_EDGE_SWIPE_ZONE.maxX) {
    return { inDeadzone: true, reason: REELS_DEADZONES.LEFT_EDGE_SWIPE_ZONE.name };
  }
  if (rx >= REELS_DEADZONES.RIGHT_EDGE_SWIPE_ZONE.minX) {
    return { inDeadzone: true, reason: REELS_DEADZONES.RIGHT_EDGE_SWIPE_ZONE.name };
  }

  return { inDeadzone: false };
}

/**
 * Clamps any arbitrary coordinate into the Safe Central Engagement Core:
 * X: 20% to 75% width
 * Y: 16% to 68% height
 */
export function clampToSafeZone(
  point: Point,
  width: number,
  height: number,
): Point {
  const minX = Math.round(width * 0.20);
  const maxX = Math.round(width * 0.75);
  const minY = Math.round(height * 0.16);
  const maxY = Math.round(height * 0.68);

  return {
    x: Math.min(Math.max(point.x, minX), maxX),
    y: Math.min(Math.max(point.y, minY), maxY),
  };
}

/**
 * Returns a mathematically safe swipe corridor guaranteed to avoid all deadzones.
 * Swipe start: X in safe right-of-center corridor (46%..64%), Y in lower center (58%..70%)
 * Swipe end: X in safe right-of-center corridor (46%..64%), Y in upper center (18%..26%)
 */
export function getSafeSwipeCorridor(
  width: number,
  height: number,
  randomJitter = true,
): SwipeCorridor {
  const safeW = Math.max(width, 320);
  const safeH = Math.max(height, 480);

  // Center-right corridor: 46% - 62% (strictly avoids left creator info and right action buttons)
  const jitterX = randomJitter ? (Math.random() * 0.12 - 0.06) : 0;
  const startXRatio = 0.54 + jitterX;
  const endXRatio = startXRatio + (randomJitter ? (Math.random() * 0.04 - 0.02) : 0);

  // Vertical movement
  const startYJitter = randomJitter ? (Math.random() * 0.08 - 0.04) : 0;
  const endYJitter = randomJitter ? (Math.random() * 0.06 - 0.03) : 0;

  const startYRatio = 0.64 + startYJitter; // ~60% - 68% height
  const endYRatio = 0.22 + endYJitter;     // ~19% - 25% height

  return {
    start: {
      x: Math.round(safeW * Math.min(Math.max(startXRatio, 0.46), 0.64)),
      y: Math.round(safeH * Math.min(Math.max(startYRatio, 0.58), 0.70)),
    },
    end: {
      x: Math.round(safeW * Math.min(Math.max(endXRatio, 0.46), 0.64)),
      y: Math.round(safeH * Math.min(Math.max(endYRatio, 0.16), 0.28)),
    },
  };
}

/**
 * Calculates a human-like randomized click point inside an element bounding box,
 * ensuring the point is at least 15% inset from the element borders to avoid missing.
 */
export function calculateElementTouchTarget(
  rect: ElementRect,
  screenWidth: number,
  screenHeight: number,
): Point {
  const insetX = rect.width * 0.18;
  const insetY = rect.height * 0.18;

  const minX = rect.x + insetX;
  const maxX = rect.x + rect.width - insetX;
  const minY = rect.y + insetY;
  const maxY = rect.y + rect.height - insetY;

  const targetX = Math.round(minX + Math.random() * Math.max(maxX - minX, 1));
  const targetY = Math.round(minY + Math.random() * Math.max(maxY - minY, 1));

  // Ensure within screen boundaries
  return {
    x: Math.min(Math.max(targetX, 4), screenWidth - 4),
    y: Math.min(Math.max(targetY, 4), screenHeight - 4),
  };
}
