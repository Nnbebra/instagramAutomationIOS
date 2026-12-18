export interface LanguageResult {
  lang: 'en' | 'ru' | 'other' | 'unverified';
  confidence: number;
  hasTranslationIndicator: boolean;
  isPredominantlyCyrillic: boolean;
  isPredominantlyLatin: boolean;
}

const TRANSLATION_INDICATORS = [
  /переведено\s*с\s*английского/iu,
  /see\s*translation/iu,
  /show\s*translation/iu,
  /view\s*translation/iu,
  /показать\s*перевод/iu,
];

/**
 * Accurately analyzes text language based on letter scripts and Instagram translation signals.
 */
export function analyzeLanguage(textOrTexts: string | string[]): LanguageResult {
  const combined = Array.isArray(textOrTexts) ? textOrTexts.join(' ') : textOrTexts;
  const trimmed = combined.trim();

  if (!trimmed || trimmed.length < 3) {
    return {
      lang: 'unverified',
      confidence: 0.1,
      hasTranslationIndicator: false,
      isPredominantlyCyrillic: false,
      isPredominantlyLatin: false,
    };
  }

  const hasTranslationIndicator = TRANSLATION_INDICATORS.some(pat => pat.test(trimmed));

  const allLetters = trimmed.match(/\p{L}/gu) ?? [];
  if (allLetters.length === 0) {
    return {
      lang: 'unverified',
      confidence: 0.2,
      hasTranslationIndicator,
      isPredominantlyCyrillic: false,
      isPredominantlyLatin: false,
    };
  }

  const cyrillicCount = allLetters.filter(l => /[а-яА-ЯёЁ]/u.test(l)).length;
  const latinCount = allLetters.filter(l => /[a-zA-Z]/u.test(l)).length;

  const cyrillicRatio = cyrillicCount / allLetters.length;
  const latinRatio = latinCount / allLetters.length;

  const isPredominantlyCyrillic = cyrillicRatio >= 0.50;
  const isPredominantlyLatin = latinRatio >= 0.55;

  if (hasTranslationIndicator) {
    return {
      lang: 'en',
      confidence: 0.95,
      hasTranslationIndicator: true,
      isPredominantlyCyrillic,
      isPredominantlyLatin: true,
    };
  }

  // Single handles without whitespace or very short text (< 15 chars) lack full sentence prose
  const hasSpaces = /\s/u.test(trimmed);
  if (!hasSpaces || trimmed.length < 15) {
    if (isPredominantlyCyrillic) {
      return {
        lang: 'ru',
        confidence: 0.85,
        hasTranslationIndicator: false,
        isPredominantlyCyrillic: true,
        isPredominantlyLatin: false,
      };
    }
    return {
      lang: 'unverified',
      confidence: 0.40,
      hasTranslationIndicator: false,
      isPredominantlyCyrillic: false,
      isPredominantlyLatin,
    };
  }

  if (isPredominantlyCyrillic) {
    return {
      lang: 'ru',
      confidence: Number(cyrillicRatio.toFixed(2)),
      hasTranslationIndicator: false,
      isPredominantlyCyrillic: true,
      isPredominantlyLatin: false,
    };
  }

  if (isPredominantlyLatin) {
    return {
      lang: 'en',
      confidence: Number(latinRatio.toFixed(2)),
      hasTranslationIndicator: false,
      isPredominantlyCyrillic: false,
      isPredominantlyLatin: true,
    };
  }

  return {
    lang: 'other',
    confidence: 0.5,
    hasTranslationIndicator: false,
    isPredominantlyCyrillic: false,
    isPredominantlyLatin: false,
  };
}
