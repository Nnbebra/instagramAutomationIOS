export type ContentPriorityTier = 'english-cs2' | 'english-general' | 'non-target';

export interface KeywordInspectionResult {
  tier: ContentPriorityTier;
  matchedKeywords: string[];
  coreMatches: string[];
  contextualMatches: string[];
  matchedTexts: string[];
  visibleTexts: string[];
  isEnglish: boolean;
  isLikelyEnglishTarget: boolean;
}

/**
 * CORE keywords are unambiguous CS2-scene markers. A single hit is enough to
 * classify a reel as Priority #1. Long core keywords and digit-bearing ones
 * are additionally matched inside username-like handles ("cs2proplayers",
 * "faceitcs2", "notcounterstrike96").
 */
export const CS2_CORE_KEYWORDS = [
  // Titles & abbreviations
  'cs2', 'cs 2', 'csgo', 'cs:go', 'cs-2', 'cs', 'counterstrike', 'counter-strike', 'counter strike',
  'counterstrike 2', 'counterstrike2', 'source 2', 'source2',

  // Tournaments, leagues & platforms
  'faceit', 'esea', 'hltv', 'pgl', 'iem', 'esl', 'katowice',
  'subtick', '128tick', '64tick',

  // Pro teams & clubs (unambiguous names only)
  'navi', 'natus vincere', 'faze', 'vitality', 'mouz', 'astralis', 'virtus.pro',
  'eternal fire', 'the mongolz', 'mongolz', 'flyquest', 'pain gaming', 'm80',

  // Pro players & creators (unique handles/nicks)
  's1mple', 'donk', 'donk666', 'monesy', 'm0nesy', 'zywoo', 'b1t', 'sh1ro', 'ropz', 'twistzz',
  'dev1ce', 'broky', 'karrigan', 'aleksib', 'flamez', 'w0nderful',
  'siuhy', 'torzsi', 'jimpphat', 'brollan', 'spinx', 'magisk', 'dupreeh', 'tabsen',
  'xantares', 'woxic', 'hallzerk', 'magixx', 'zonixx', 'ohne', 'ohnepixel',
  'flom', 'gaules', 'warowl', 'nadeking', 'darryl', 'sir bloody miami darryl',

  // Scoreline slang
  '1v5', '1v4', '1v3', '1v2', '1v1',

  // Maps (unambiguous)
  'dust2', 'dust 2',

  // Weapons, knives & skins (unambiguous)
  'awp', 'ak47', 'ak-47', 'm4a4', 'm4a1-s', 'm4a1', 'deagle', 'desert eagle',
  'mp9', 'famas', 'ssg08', 'mac10', 'cz75', 'p250', 'five-seven', 'tec9',
  'karambit', 'butterfly knife', 'm9 bayonet', 'skeleton knife', 'dragon lore',

  // Gameplay mechanics & settings (unambiguous)
  'crosshair', 'crosshaircode', 'flashbang', 'he grenade', 'awper', 'igl',
  'cfg', 'autoexec', 'aimbot', 'bhop', 'bunnyhop', 'fragmovie',
  'cs2clips', 'csgoclips', 'cs2daily', 'cs2community', 'cs2news', 'cs2update',
];

/**
 * CONTEXTUAL keywords are generic English words that also exist in the CS2
 * scene. They never trigger Priority #1 alone; only several DISTINCT
 * contextual hits on the same reel can.
 */
export const CONTEXTUAL_HITS_REQUIRED_FOR_CS2 = 3;

export const CS2_CONTEXTUAL_KEYWORDS = [
  // Scene-adjacent generic words
  'valve', 'steam', 'major', 'blast', 'premier', 'matchmaking', 'elo', 'epl',

  // Teams with common-word names
  'g2', 'spirit', 'team spirit', 'liquid', 'heroic', 'falcons', 'furia', 'complexity',
  'apex', 'chopper', 'anomaly', 'tarik', 'sparkles', 'jame', 'niko',

  // Cities / events
  'cologne', 'shanghai', 'copenhagen', 'paris',

  // Players with common-word nicks
  'simple', 'device', 'rain', 'frozen', 'wonderful',

  // Maps with common-word names
  'mirage', 'dust', 'inferno', 'nuke', 'anubis', 'ancient', 'vertigo', 'overpass',
  'train', 'cache', 'cobblestone', 'office',

  // Weapons & gear with common-word names
  'usp', 'glock', 'galil', 'scout', 'zeus', 'knife', 'bayonet', 'butterfly',
  'howl', 'glove', 'gloves', 'case', 'cases', 'skins', 'skin', 'sticker', 'stickers',
  'capsule', 'agent', 'miami',

  // Gameplay slang shared with everyday English
  'clutch', 'ace', 'headshot', 'lineup', 'lineups', 'smoke', 'smokes', 'flash',
  'molotov', 'retake', 'entry', 'anchor', 'lurk', 'banana', 'catwalk', 'connector',
  'fps', 'sens', 'sensitivity', 'resolution', 'stretched', 'aim', 'movement',
  'surf', 'montage', 'highlights', 'frags', 'moly',
];

export const BUILTIN_CS2_KEYWORDS = [...CS2_CORE_KEYWORDS, ...CS2_CONTEXTUAL_KEYWORDS];

/** Short iconic tags that are safe to match inside handles despite their length. */
const HANDLE_SUBSTRING_EXTRA = new Set(['navi', 'faze', 'mouz', 'csgo']);

const KEYWORD_PART_SEPARATOR = '[\\s\\-_.:,·!*]*';
const KEYWORD_SPLIT_PATTERN = /[\s\-_.:,·!]+/u;

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

function buildKeywordPattern(keyword: string): RegExp {
  const parts = keyword.split(KEYWORD_SPLIT_PATTERN).filter(Boolean).map(escapeRegex);
  return new RegExp(`(?<![a-z0-9])${parts.join(KEYWORD_PART_SEPARATOR)}(?![a-z0-9])`, 'iu');
}

function normalizeHandle(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/gu, '');
}

function keywordSupportsHandleSubstring(keyword: string): boolean {
  return /\d/u.test(keyword) || keyword.length >= 5 || HANDLE_SUBSTRING_EXTRA.has(keyword);
}

/**
 * Word-boundary aware keyword matching:
 * - token matches respect boundaries ("training" does not match "rain");
 * - separators inside a keyword flexibly match punctuation/spacing
 *   ("counter-strike", "counterstrike", "CS:GO" all match);
 * - distinctive core keywords additionally match inside compact handles.
 */
export function matchesKeyword(text: string, keyword: string, allowHandleSubstring = false): boolean {
  const cleanKeyword = keyword.trim().toLowerCase();
  if (!cleanKeyword) return false;
  if (buildKeywordPattern(cleanKeyword).test(text.toLowerCase())) return true;

  if (allowHandleSubstring && keywordSupportsHandleSubstring(cleanKeyword)) {
    return normalizeHandle(text).includes(normalizeHandle(cleanKeyword));
  }
  return false;
}

export const SYSTEM_RUSSIAN_UI_PATTERNS: RegExp[] = [
  // Numeric counters with optional commas, dots, and тыс./млн.
  /^(?:\d+[\s\d.,]*(?:тыс|млн)?\.?)?\s*(?:отметок|отметки|отметка)?\s*["«']?нравится["»']?(?:[.,]\s*кнопка)?$/iu,
  /^(?:\d+[\s\d.,]*(?:тыс|млн)?\.?)?\s*комментари(?:ев|я|й|и)?(?:[.,]\s*кнопка)?$/iu,
  /^(?:\d+[\s\d.,]*(?:тыс|млн)?\.?)?\s*репост(?:ов|а)?(?:[.,]\s*кнопка)?$/iu,
  /^(?:\d+[\s\d.,]*(?:тыс|млн)?\.?)?\s*(?:поделились|пересылок)(?:[.,]\s*кнопка)?$/iu,
  /^(?:\d+[\s\d.,]*(?:тыс|млн)?\.?)?\s*просмотр(?:ов|а)?(?:[.,]\s*кнопка)?$/iu,
  /^(?:\d+[\s\d.,]*(?:тыс|млн)?\.?)?\s*подписчик(?:ов|а)?(?:[.,]\s*кнопка)?$/iu,
  /^(?:\d+[\s\d.,]*(?:тыс|млн)?\.?)?\s*подписо?к(?:[.,]\s*кнопка)?$/iu,
  /^\d+[\s\d.,]*(?:тыс|млн)\.?$/iu,

  // UI buttons, headers & system labels
  /оригинальн(?:ая|ое)\s*(?:аудиодорожка|аудио|звук)/iu,
  /(?:перейти\s*в\s*профиль|фото\s*профиля|аватарка)/iu,
  /^подписаться(?:\s*на\s*.*)?(?:[.,]\s*кнопка)?$/iu,
  /^подписки(?:[.,]\s*кнопка)?$/iu,
  /^вы\s*подписаны$/iu,
  /^отправить\s*сообщение$/iu,
  /^(?:показать|скрыть|посмотреть)\s*перевод$/iu,
  /^переведено\s*с\s*английского$/iu,
  /^комментировать(?:\.\.\.)?$/iu,
  /^не\s*интересует(?:[.,]\s*кнопка)?$/iu,
  /^интересует(?:[.,]\s*кнопка)?$/iu,
  /^жалоба$/iu,
  /^поделиться(?:\s*в\s*\.\.\.)?$/iu,
  /^копировать\s*ссылку$/iu,
  /^сохранить$/iu,
  /^нет\s*sim$/iu,
  /^нет\s*сети$/iu,
  /^для\s*вас(?:[.,]\s*(?:вкладка|кнопка|\d+\s*из\s*\d+))?$/iu,
  /^друзья(?:[.,]\s*(?:вкладка|кнопка|\d+\s*из\s*\d+))?$/iu,
  /^reels(?:[.,]\s*(?:вкладка|кнопка|заголовок))?$/iu,
  /^публикация\s*скрыта$/iu,
  /^мы\s*будем\s*показывать\s*меньше\s*таких\s*(?:публикаций|видео)\.?$/iu,
  /^дополнительные\s*настройки$/iu,
  /^отменить$/iu,
  /^в\s*эфире$/iu,
  /^обычный\s*пост$/iu,
  /^в\s*тренде$/iu,
  /^рекомендации$/iu,
  /^поиск$/iu,
  /^главная$/iu,
  /^интересное$/iu,
  /^лента$/iu,
  /^профиль$/iu,
  /^редактировать\s*профиль$/iu,
  /^входящие$/iu,
  /^аккаунты$/iu,
  /^сообщения$/iu,
  /^папка$/iu,
  /^вызовы$/iu,
  /^подробнее$/iu,
  /^узнать\s*больше$/iu,
  /^смотреть(?:\s*ещ[её])?$/iu,
  /^установить$/iu,
  /^скачать$/iu,
  /^реклама$/iu,
  /^спонсировано$/iu,
  /^ещ[её]$/iu,
  /^закрыть$/iu,
  /^назад$/iu,
  /^звук$/iu,
  /^аудиодорожка$/iu,
  /^не\s*персонализированное$/iu,
  /^действия\s*для\s*публикации$/iu,
  /^параметры$/iu,
  /^кнопка$/iu,
  /^вкладка$/iu,
  /^(?:media-thumbnail-cell|image-view|video-view|sundial-viewer-video-cell|view|cell|author|caption)$/iu,
  /^(?:instagram|reels)$/iu,

  // Compound Instagram UI strings (follower previews, audio pills, templates, translation indicators)
  /(?:подписаны|подписан|подписана|нравится|отметки\s*«нравится»|просмотрено):\s*.*$/iu,
  /^.*(?:и\s*ещ[её]\s*\d+.*)$/iu,
  /^(?:смотреть|создано|опубликовано|переведено|исходное\s*видео)\s*[•·:-]\s*.*$/iu,
  /^(?:создано\s*с\s*помощью|эффект\s*от|шаблон\s*от)\s*.*$/iu,
  /^(?:аудиодорожка|звук|музыка|трек)\s*[•·:-]\s*.*$/iu,
];

export function isSystemUiText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  return SYSTEM_RUSSIAN_UI_PATTERNS.some(pattern => pattern.test(trimmed));
}

export function cleanContentText(text: string): string {
  return text
    .replace(/^автор(?:\s*видео)?:\s*/iu, '')
    .replace(/^(?:смотреть|создано|опубликовано)\s*[•·:-]\s*/iu, '')
    .trim();
}

export function filterContentTexts(texts: string[]): string[] {
  return texts
    .filter(text => !isSystemUiText(text))
    .map(text => cleanContentText(text))
    .filter(text => text.length > 0 && !isSystemUiText(text));
}

export function isTextPredominantlyCyrillic(text: string): boolean {
  const letters = text.match(/\p{L}/gu) ?? [];
  if (letters.length === 0) return false;
  const cyrillicCount = letters.filter(l => /[а-яА-ЯёЁ]/u.test(l)).length;
  return cyrillicCount / letters.length >= 0.60;
}

export function isTextPredominantlyLatin(text: string): boolean {
  const letters = text.match(/\p{L}/gu) ?? [];
  if (letters.length === 0) return false;
  const latinCount = letters.filter(l => /[A-Za-z]/u.test(l)).length;
  return latinCount / letters.length >= 0.50;
}

export function hasCyrillicText(texts: string[]): boolean {
  const contentTexts = filterContentTexts(texts);
  return contentTexts.some(text => isTextPredominantlyCyrillic(text));
}

interface CompiledKeyword {
  keyword: string;
  core: boolean;
  pattern: RegExp;
  handleSubstring: boolean;
}

const ENGLISH_TRANSLATION_INDICATOR_PATTERN =
  /переведено\s*с\s*английского|see\s*translation/iu;

const LATIN_HASHTAG_PATTERN = /(^|\s)#[a-z0-9_]{2,}/iu;

export class ContentKeywordFilter {
  private readonly keywords: CompiledKeyword[];

  constructor(keywords: string[] = []) {
    // The builtin precision engine always runs; user-provided keywords are
    // merged in as additional core-level markers.
    const seen = new Set<string>();
    const compiled: CompiledKeyword[] = [];
    const push = (rawKeyword: string, core: boolean): void => {
      const keyword = rawKeyword.trim().toLowerCase();
      if (!keyword || seen.has(keyword)) return;
      seen.add(keyword);
      compiled.push({
        keyword,
        core,
        pattern: buildKeywordPattern(keyword),
        handleSubstring: keywordSupportsHandleSubstring(keyword),
      });
    };
    CS2_CORE_KEYWORDS.forEach(keyword => push(keyword, true));
    CS2_CONTEXTUAL_KEYWORDS.forEach(keyword => push(keyword, false));
    keywords.forEach(keyword => push(keyword, true));
    this.keywords = compiled;
  }

  inspectPageSource(source: string): KeywordInspectionResult {
    const visibleTexts = extractStaticTexts(source);
    const contentTexts = filterContentTexts(visibleTexts);
    const textPool = contentTexts.length > 0 ? contentTexts : visibleTexts;

    const coreMatches = new Set<string>();
    const contextualMatches = new Set<string>();

    for (const text of textPool) {
      const isHandleLike = !/\s/u.test(text);
      for (const compiled of this.keywords) {
        let matched = compiled.pattern.test(text);
        if (!matched && isHandleLike && compiled.core && compiled.handleSubstring) {
          matched = normalizeHandle(text).includes(normalizeHandle(compiled.keyword));
        }
        if (matched) {
          (compiled.core ? coreMatches : contextualMatches).add(compiled.keyword);
        }
      }
    }

    // A single unambiguous marker is enough; otherwise require several distinct
    // contextual markers so generic English words cannot fake Priority #1.
    const isCs2Candidate = coreMatches.size > 0
      || contextualMatches.size >= CONTEXTUAL_HITS_REQUIRED_FOR_CS2;

    // Explicit Russian sentence caption (excluding system strings and usernames).
    const russianSentence = contentTexts.find(text =>
      text.includes(' ') && text.length > 8 && isTextPredominantlyCyrillic(text) && !isTextPredominantlyLatin(text),
    );
    const hasRussianSentenceCaption = Boolean(russianSentence);

    // Explicit English sentence caption.
    const englishSentence = contentTexts.find(text =>
      text.includes(' ') && text.length > 8 && isTextPredominantlyLatin(text) && !isTextPredominantlyCyrillic(text),
    );
    const hasEnglishSentenceCaption = Boolean(englishSentence);

    // Additional English evidence: latin hashtags or Instagram's own
    // "Переведено с английского" indicator.
    const hasEnglishHashtags = contentTexts.some(text =>
      isTextPredominantlyLatin(text) && LATIN_HASHTAG_PATTERN.test(text),
    );
    const hasTranslationIndicator = visibleTexts.some(text =>
      ENGLISH_TRANSLATION_INDICATOR_PATTERN.test(text),
    );
    const englishSignal = hasEnglishSentenceCaption || hasEnglishHashtags || hasTranslationIndicator;
    const russianOverridesEnglish = hasRussianSentenceCaption && !hasEnglishSentenceCaption;

    let tier: ContentPriorityTier = 'non-target';

    if (isCs2Candidate && !russianOverridesEnglish) {
      // Pure English CS2 gaming niche content (Priority #1)
      tier = 'english-cs2';
    } else if (!isCs2Candidate && englishSignal && !hasRussianSentenceCaption) {
      // General English content (Priority #2)
      tier = 'english-general';
    } else {
      // Russian or non-target content (Priority #3)
      tier = 'non-target';
    }

    const matchedKeywords = [
      ...coreMatches,
      ...contextualMatches,
    ];
    const matchedTexts = textPool.filter(text =>
      this.keywords.some(compiled =>
        compiled.pattern.test(text)
        || (!/\s/u.test(text) && compiled.core && compiled.handleSubstring
          && normalizeHandle(text).includes(normalizeHandle(compiled.keyword))),
      ),
    );

    const isEnglish = tier === 'english-cs2' || tier === 'english-general';

    return {
      tier,
      matchedKeywords,
      coreMatches: [...coreMatches],
      contextualMatches: [...contextualMatches],
      matchedTexts,
      visibleTexts,
      isEnglish,
      isLikelyEnglishTarget: tier === 'english-cs2',
    };
  }
}

export function isLikelyEnglishText(texts: string[]): boolean {
  const contentTexts = filterContentTexts(texts);
  const target = contentTexts.length > 0 ? contentTexts : texts;
  const letters = target.join(' ').match(/\p{L}/gu) ?? [];
  if (letters.length === 0) return false;
  const latinLetters = letters.filter(letter => /[A-Za-z]/u.test(letter)).length;
  const cyrillicLetters = letters.filter(letter => /[а-яА-ЯёЁ]/u.test(letter)).length;
  if (latinLetters === 0) return false;
  return latinLetters >= cyrillicLetters && (latinLetters / letters.length >= 0.50);
}

export function extractStaticTexts(source: string): string[] {
  const values = new Set<string>();
  // Match label, name, and value across all XML elements in the UI tree
  for (const attributeMatch of source.matchAll(/\b(?:label|name|value)="([^"]*)"/gu)) {
    const raw = attributeMatch[1]?.trim();
    if (!raw) continue;
    // Exclude raw numeric coordinates, bundle ids, and empty values
    if (/^\d+(?:\.\d+)?$/u.test(raw)) continue;
    if (raw.startsWith('com.apple.') || raw.startsWith('com.burbn.')) continue;
    const decoded = decodeXml(raw).trim();
    if (decoded && decoded.length > 1) values.add(decoded);
  }
  return [...values];
}

function decodeXml(value: string): string {
  return value
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
    .replace(/&#(\d+);/gu, (_match, code: string) => String.fromCodePoint(Number(code)));
}
