export type NicheSubGenre =
  | 'pro-scene'
  | 'highlight-clip'
  | 'tutorial-settings'
  | 'skins-market'
  | 'meme-community'
  | 'generic-gameplay';

export interface WeightedKeyword {
  keyword: string;
  weight: number;
  core: boolean;
  subGenre?: NicheSubGenre;
  allowHandleSubstring?: boolean;
}

/**
 * Unambiguous CS2 Core Keywords (Weight: 10.0 - single hit establishes CS2 relevance)
 */
export const WEIGHTED_CORE_KEYWORDS: WeightedKeyword[] = [
  // Game titles & abbreviations
  { keyword: 'cs2', weight: 10.0, core: true, subGenre: 'generic-gameplay', allowHandleSubstring: true },
  { keyword: 'counterstrike', weight: 10.0, core: true, subGenre: 'generic-gameplay', allowHandleSubstring: true },
  { keyword: 'counter-strike', weight: 10.0, core: true, subGenre: 'generic-gameplay', allowHandleSubstring: true },
  { keyword: 'counter strike', weight: 10.0, core: true, subGenre: 'generic-gameplay' },
  { keyword: 'csgo', weight: 10.0, core: true, subGenre: 'generic-gameplay', allowHandleSubstring: true },
  { keyword: 'cs:go', weight: 10.0, core: true, subGenre: 'generic-gameplay' },
  { keyword: 'кс2', weight: 10.0, core: true, subGenre: 'generic-gameplay', allowHandleSubstring: true },
  { keyword: 'кс 2', weight: 10.0, core: true, subGenre: 'generic-gameplay' },
  { keyword: 'ксго', weight: 10.0, core: true, subGenre: 'generic-gameplay', allowHandleSubstring: true },
  { keyword: 'кс:го', weight: 10.0, core: true, subGenre: 'generic-gameplay' },

  // Tournaments & platforms
  { keyword: 'faceit', weight: 10.0, core: true, subGenre: 'pro-scene', allowHandleSubstring: true },
  { keyword: 'hltv', weight: 10.0, core: true, subGenre: 'pro-scene', allowHandleSubstring: true },
  { keyword: 'esea', weight: 8.0, core: true, subGenre: 'pro-scene' },
  { keyword: 'pgl', weight: 8.0, core: true, subGenre: 'pro-scene' },
  { keyword: 'katowice', weight: 8.0, core: true, subGenre: 'pro-scene' },
  { keyword: 'subtick', weight: 9.0, core: true, subGenre: 'generic-gameplay' },

  // Distinctive pro players
  { keyword: 's1mple', weight: 10.0, core: true, subGenre: 'pro-scene', allowHandleSubstring: true },
  { keyword: 'donk', weight: 10.0, core: true, subGenre: 'pro-scene', allowHandleSubstring: true },
  { keyword: 'monesy', weight: 10.0, core: true, subGenre: 'pro-scene', allowHandleSubstring: true },
  { keyword: 'm0nesy', weight: 10.0, core: true, subGenre: 'pro-scene', allowHandleSubstring: true },
  { keyword: 'zywoo', weight: 10.0, core: true, subGenre: 'pro-scene', allowHandleSubstring: true },
  { keyword: 'b1t', weight: 9.0, core: true, subGenre: 'pro-scene' },
  { keyword: 'sh1ro', weight: 9.0, core: true, subGenre: 'pro-scene' },
  { keyword: 'ropz', weight: 9.0, core: true, subGenre: 'pro-scene' },
  { keyword: 'twistzz', weight: 9.0, core: true, subGenre: 'pro-scene' },
  { keyword: 'karrigan', weight: 9.0, core: true, subGenre: 'pro-scene' },
  { keyword: 'dev1ce', weight: 9.0, core: true, subGenre: 'pro-scene' },
  { keyword: 'aleksib', weight: 9.0, core: true, subGenre: 'pro-scene' },
  { keyword: 'ohnepixel', weight: 10.0, core: true, subGenre: 'skins-market', allowHandleSubstring: true },

  // Teams with unique brand names
  { keyword: 'navi', weight: 10.0, core: true, subGenre: 'pro-scene', allowHandleSubstring: true },
  { keyword: 'natus vincere', weight: 10.0, core: true, subGenre: 'pro-scene' },
  { keyword: 'astralis', weight: 9.0, core: true, subGenre: 'pro-scene' },
  { keyword: 'faze', weight: 8.0, core: true, subGenre: 'pro-scene', allowHandleSubstring: true },
  { keyword: 'virtus.pro', weight: 9.0, core: true, subGenre: 'pro-scene' },
  { keyword: 'the mongolz', weight: 9.0, core: true, subGenre: 'pro-scene' },

  // Unique weapons, knives, mechanics
  { keyword: 'dust2', weight: 9.0, core: true, subGenre: 'generic-gameplay' },
  { keyword: 'awp', weight: 8.0, core: true, subGenre: 'highlight-clip', allowHandleSubstring: false },
  { keyword: 'deagle', weight: 8.0, core: true, subGenre: 'highlight-clip' },
  { keyword: 'karambit', weight: 9.0, core: true, subGenre: 'skins-market' },
  { keyword: 'crosshaircode', weight: 9.0, core: true, subGenre: 'tutorial-settings' },
  { keyword: 'fragmovie', weight: 9.0, core: true, subGenre: 'highlight-clip' },
];

/**
 * Contextual Keywords (Weights 2.0 - 4.5. Require aggregate weight >= 8.0 for CS2 candidacy)
 */
export const WEIGHTED_CONTEXTUAL_KEYWORDS: WeightedKeyword[] = [
  { keyword: 'valve', weight: 3.5, core: false, subGenre: 'generic-gameplay' },
  { keyword: 'steam', weight: 2.5, core: false, subGenre: 'generic-gameplay' },
  { keyword: 'major', weight: 3.0, core: false, subGenre: 'pro-scene' },
  { keyword: 'blast', weight: 3.0, core: false, subGenre: 'pro-scene' },
  { keyword: 'premier', weight: 3.0, core: false, subGenre: 'generic-gameplay' },
  { keyword: 'mirage', weight: 3.5, core: false, subGenre: 'generic-gameplay' },
  { keyword: 'inferno', weight: 3.5, core: false, subGenre: 'generic-gameplay' },
  { keyword: 'nuke', weight: 3.0, core: false, subGenre: 'generic-gameplay' },
  { keyword: 'anubis', weight: 3.5, core: false, subGenre: 'generic-gameplay' },
  { keyword: 'vertigo', weight: 3.0, core: false, subGenre: 'generic-gameplay' },
  { keyword: 'clutch', weight: 4.0, core: false, subGenre: 'highlight-clip' },
  { keyword: 'ace', weight: 3.5, core: false, subGenre: 'highlight-clip' },
  { keyword: 'headshot', weight: 3.5, core: false, subGenre: 'highlight-clip' },
  { keyword: 'lineup', weight: 4.0, core: false, subGenre: 'tutorial-settings' },
  { keyword: 'lineups', weight: 4.0, core: false, subGenre: 'tutorial-settings' },
  { keyword: 'sens', weight: 3.0, core: false, subGenre: 'tutorial-settings' },
  { keyword: 'case opening', weight: 4.5, core: false, subGenre: 'skins-market' },
  { keyword: 'knife', weight: 2.5, core: false, subGenre: 'skins-market' },
  { keyword: 'stickers', weight: 3.0, core: false, subGenre: 'skins-market' },
];
