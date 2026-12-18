/**
 * Universal profile extraction and selector conversion utilities.
 * Handles Russian, English, predicate strings, and raw handles safely.
 */

const RESERVED_WORDS = new Set([
  'instagram',
  'profile',
  'профиль',
  'reels',
  'feed',
  'button',
  'cell',
  'xcuielementtypebutton',
  'xcuielementtypecell',
  'user-switch-title-button',
  'switch',
  'главная',
  'лента',
  'аккаунты',
  'active-profile',
  'default_profile',
  'default',
  'unknown',
  'add instagram account',
  'add account',
  'добавить аккаунт',
  'добавить',
  'войти',
  'log in',
  'create',
  'dismiss',
  'cancel',
  'отмена',
  'go to meta account settings',
  'settings',
  'настройки',
  'dimmed background',
  'bottom_sheet_background',
  'profile-tab',
  'reels-tab',
  'explore-tab',
  'direct-inbox-tab',
  'mainfeed-tab',
  'stories-tray',
  'story-tray-profile-picture',
  'feed-item-header-profile-picture',
  'user-detail-header-media-button',
  'user-detail-header-followers',
  'user-detail-header-following-button',
  'media-thumbnail-cell',
  'grid',
  'tagged',
  'photo by',
  'shadowbanned_acc',
  'qa_profile',
  'test-',
  'followers',
  'following',
  'explore',
  'close',
  'search',
  'activity',
  'camera',
  'direct',
  'notifications',
  'reels',
  'feed',
  'profile',
  'home',
  'edit profile',
  'share profile',
  'insights',
  'ad tools',
]);

function isInvalidUiToken(candidate: string): boolean {
  const lower = candidate.toLowerCase().trim();
  if (!lower || RESERVED_WORDS.has(lower)) return true;
  if (/^(?:ig_|sundial_|story_|reel_|media_|camera_|explore_|main_|tab_|nav_|user_|profile_|direct_|feed_|bottom_sheet|xcuielement)/iu.test(lower)) {
    return true;
  }
  if (/(?:_icon|_button|_tab|_cell|_filled|_outline|_tall|_header|_tray|_picker|_background)$/iu.test(lower)) {
    return true;
  }
  return false;
}

/**
 * Universal extraction of Instagram handle from any selector, header, accessibility label, or raw string.
 * Handles English/Russian Meta Accounts Center formats, localized drawer labels, and raw inputs.
 * Returns null if no valid Instagram handle can be extracted (never returns raw predicate strings or system words).
 */
export function extractProfileFromSelector(raw: string | undefined | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const lower = trimmed.toLowerCase();
  if (isInvalidUiToken(lower)) return null;

  // 0. Meta Accounts Center / English Instagram drawer format:
  // "INSTAGRAM profile, username" / "INSTAGRAM profile, username, 2 notifications" / "Профиль INSTAGRAM, username"
  const metaDrawerMatch = /^(?:INSTAGRAM\s+profile|Профиль\s+INSTAGRAM|Profile\s+INSTAGRAM)\s*,\s*@?([a-zA-Z0-9._]{2,30})(?:,|$|\s)/iu.exec(trimmed);
  if (metaDrawerMatch?.[1]) {
    const candidate = metaDrawerMatch[1].toLowerCase().trim();
    if (!isInvalidUiToken(candidate)) return candidate;
  }

  // 1. Direct regex for Russian & English localized labels:
  // "Профиль (INSTAGRAM), username" or "Profile (INSTAGRAM), username" or "Профиль, username" or "Profile, username"
  const localizedMatch = /(?:Профиль|Profile|[^\s,"]*INSTAGRAM)\s*(?:\([^)]*\))?\s*,\s*@?([a-zA-Z0-9._]{2,30})(?:,|$|\s)/iu.exec(trimmed);
  if (localizedMatch?.[1]) {
    const candidate = localizedMatch[1].toLowerCase().trim();
    if (!isInvalidUiToken(candidate)) return candidate;
  }

  // 2. Profile photo tray labels:
  // "username. Фото профиля" / "username. Profile picture" / "username. Profile photo"
  const photoTrayMatch = /^@?([a-zA-Z0-9._]{1,30})\.\s*(?:Фото профиля|Profile photo|Profile picture)/iu.exec(trimmed);
  if (photoTrayMatch?.[1]) {
    const candidate = photoTrayMatch[1].toLowerCase().trim();
    if (!isInvalidUiToken(candidate)) return candidate;
  }

  // 3. -ios predicate string or quoted selectors:
  // Extracts quoted portions e.g. name BEGINSWITH "INSTAGRAM profile, user" or name BEGINSWITH "Профиль (INSTAGRAM), user"
  const quotedMatches = trimmed.matchAll(/["']([^"']+)["']/gu);
  for (const match of quotedMatches) {
    const inner = match[1]?.trim() ?? '';
    const innerMeta = /^(?:INSTAGRAM\s+profile|Профиль\s+INSTAGRAM|Profile\s+INSTAGRAM)\s*,\s*@?([a-zA-Z0-9._]{2,30})(?:,|$|\s)/iu.exec(inner);
    if (innerMeta?.[1]) {
      const candidate = innerMeta[1].toLowerCase().trim();
      if (!isInvalidUiToken(candidate)) return candidate;
    }
    const commaMatch = /(?:Профиль|Profile|[^\s,"]*INSTAGRAM)\s*(?:\([^)]*\))?\s*,\s*@?([a-zA-Z0-9._]{2,30})/iu.exec(inner);
    if (commaMatch?.[1]) {
      const candidate = commaMatch[1].toLowerCase().trim();
      if (!isInvalidUiToken(candidate)) return candidate;
    }
    const innerClean = inner.replace(/^@+/u, '').toLowerCase().trim();
    if (/^[a-zA-Z0-9._]{2,30}$/u.test(innerClean) && !isInvalidUiToken(innerClean)) {
      return innerClean;
    }
  }

  // 4. Raw handle input (e.g. "@username" or "username")
  const rawClean = trimmed.replace(/^@+/u, '').toLowerCase().trim();
  if (/^[a-zA-Z0-9._]{1,30}$/u.test(rawClean) && !isInvalidUiToken(rawClean)) {
    return rawClean;
  }

  return null;
}

export const extractInstagramHandleFromUiString = extractProfileFromSelector;

/**
 * Normalizes an Instagram profile ID / handle from a label or header text.
 * Falls back to extractProfileFromSelector or empty string.
 */
export function normalizeProfileIdFromLabel(label: string): string {
  if (!label) return '';
  const extracted = extractProfileFromSelector(label);
  if (extracted) return extracted;
  return label
    .replace(/^(?:Профиль|Profile|[^\s,"]*INSTAGRAM)(?:\s*\([^)]*\))?,\s*/iu, '')
    .split(',')[0]
    ?.trim()
    .toLowerCase()
    ?? '';
}

/**
 * Parses an array of selector strings (Russian, English, or raw handles) into unique clean profile handles.
 */
export function selectorsToProfiles(selectors: string[]): string[] {
  const profiles = selectors
    .map(selector => extractProfileFromSelector(selector))
    .filter((item): item is string => Boolean(item));
  return [...new Set(profiles)];
}

/**
 * Converts a list of profile handles into iOS predicate selectors for the Instagram account switcher.
 * Uses exact prefix match on all iOS localized formats with visible == 1 constraint.
 */
export function profilesToSelectors(profiles: string[]): string[] {
  return profiles.map(
    profile =>
      `-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeCell") AND visible == 1 AND (name BEGINSWITH "INSTAGRAM profile, ${profile}" OR label BEGINSWITH "INSTAGRAM profile, ${profile}" OR name BEGINSWITH "Профиль (INSTAGRAM), ${profile}" OR label BEGINSWITH "Профиль (INSTAGRAM), ${profile}" OR name BEGINSWITH "Profile (INSTAGRAM), ${profile}" OR label BEGINSWITH "Profile (INSTAGRAM), ${profile}" OR name == "${profile}" OR label == "${profile}")`,
  );
}

/**
 * Validates and extracts a unique list of valid Instagram handles from multi-line text input.
 */
export function validProfiles(value: string): string[] {
  const lines = value.split(/\r?\n/u).map(item => item.trim()).filter(Boolean);
  const valid = lines
    .map(item => extractProfileFromSelector(item))
    .filter((item): item is string => typeof item === 'string' && /^[a-zA-Z0-9._]{1,30}$/u.test(item));
  return [...new Set(valid)];
}
