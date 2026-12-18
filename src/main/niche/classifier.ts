import type { ContentPriorityTier } from '../content-keyword-filter.js';
import { extractStaticTexts, filterContentTexts } from '../content-keyword-filter.js';
import { WEIGHTED_CORE_KEYWORDS, WEIGHTED_CONTEXTUAL_KEYWORDS, type NicheSubGenre, type WeightedKeyword } from './lexicon.js';
import { analyzeLanguage, type LanguageResult } from './language.js';

export interface NicheVerdict {
  tier: ContentPriorityTier;
  confidence: number;
  subType?: NicheSubGenre | 'ru-cs2' | 'gaming-general';
  language: LanguageResult;
  matchedKeywords: string[];
  coreMatches: string[];
  contextualMatches: string[];
  totalScore: number;
  languageUnverified?: boolean;
}

export class NicheClassifierV2 {
  private readonly keywords: WeightedKeyword[];

  constructor(customKeywords: string[] = []) {
    const combined: WeightedKeyword[] = [
      ...WEIGHTED_CORE_KEYWORDS,
      ...WEIGHTED_CONTEXTUAL_KEYWORDS,
    ];

    for (const kw of customKeywords) {
      const clean = kw.trim().toLowerCase();
      if (clean && !combined.some(k => k.keyword === clean)) {
        combined.push({ keyword: clean, weight: 10.0, core: true, subGenre: 'generic-gameplay' });
      }
    }
    this.keywords = combined;
  }

  classify(source: string): NicheVerdict {
    const visibleTexts = extractStaticTexts(source);
    const contentTexts = filterContentTexts(visibleTexts);
    const textPool = contentTexts.length > 0 ? contentTexts : visibleTexts;

    const lang = analyzeLanguage(textPool);

    const coreMatches = new Set<string>();
    const contextualMatches = new Set<string>();
    const subGenreCounts: Record<string, number> = {};
    let totalScore = 0.0;

    for (const text of textPool) {
      const lowerText = text.toLowerCase();
      const isHandleLike = !/\s/u.test(text);

      for (const kw of this.keywords) {
        let matched = false;

        // Word-boundary pattern supporting both Latin and Cyrillic
        const escaped = kw.keyword.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
        const regex = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'iu');
        if (regex.test(lowerText)) {
          matched = true;
        } else if (isHandleLike && kw.allowHandleSubstring) {
          const normText = lowerText.replace(/[^\p{L}\p{N}]/gu, '');
          const normKw = kw.keyword.replace(/[^\p{L}\p{N}]/gu, '');
          if (normKw && normText.includes(normKw)) {
            matched = true;
          }
        }

        if (matched) {
          totalScore += kw.weight;
          if (kw.core) {
            coreMatches.add(kw.keyword);
          } else {
            contextualMatches.add(kw.keyword);
          }
          if (kw.subGenre) {
            subGenreCounts[kw.subGenre] = (subGenreCounts[kw.subGenre] ?? 0) + 1;
          }
        }
      }
    }

    const hasCore = coreMatches.size > 0;
    const hasStrongContext = contextualMatches.size >= 2 || totalScore >= 7.0;
    const isCs2Candidate = hasCore || hasStrongContext;

    // Determine leading subGenre
    let topSubGenre: NicheSubGenre | undefined;
    let maxCount = 0;
    for (const [genre, count] of Object.entries(subGenreCounts)) {
      if (count > maxCount) {
        maxCount = count;
        topSubGenre = genre as NicheSubGenre;
      }
    }

    let tier: ContentPriorityTier = 'non-target';
    let subType: NicheVerdict['subType'] = topSubGenre;
    let confidence = 0.5;
    let languageUnverified = false;

    if (isCs2Candidate) {
      if (lang.lang === 'ru') {
        // CS2 content with Russian language -> Tier 3 non-target (skipped to protect algorithm from RU recommendations),
        // but flagged as 'ru-cs2' for analytics and recovery
        tier = 'non-target';
        subType = 'ru-cs2';
        confidence = 0.90;
      } else if (lang.lang === 'en') {
        tier = 'english-cs2';
        confidence = Math.min(0.98, 0.70 + (totalScore * 0.02));
      } else {
        // Language unverified (short text or handle only)
        tier = 'english-cs2';
        languageUnverified = true;
        confidence = 0.65;
      }
    } else if (lang.lang === 'en') {
      tier = 'english-general';
      confidence = 0.85;
      subType = 'gaming-general';
    } else {
      tier = 'non-target';
      confidence = lang.lang === 'ru' ? 0.95 : 0.70;
    }

    return {
      tier,
      confidence,
      subType,
      language: lang,
      matchedKeywords: [...coreMatches, ...contextualMatches],
      coreMatches: [...coreMatches],
      contextualMatches: [...contextualMatches],
      totalScore,
      languageUnverified,
    };
  }
}
