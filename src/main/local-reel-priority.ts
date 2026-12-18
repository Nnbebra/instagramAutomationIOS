import { filterContentTexts, matchesKeyword, type ContentPriorityTier } from './content-keyword-filter.js';
import { parseXmlNodes, type IndexedXmlNode } from './dom/fast-xml-index.js';
import { WEIGHTED_CONTEXTUAL_KEYWORDS, WEIGHTED_CORE_KEYWORDS } from './niche/lexicon.js';
import { detectReelsAd } from './reels-ad-detector.js';

const titleMarkers = /(?<![\p{L}\p{N}])(?:cs[-\s]?2(?:clips|daily|community|news)?|cs[:\s-]?go|counter[-\s]?strike(?:[-\s]?2)?|faceit|hltv|кс[-\s]?2)(?![\p{L}\p{N}])/iu;
const corroboratedCoreKeywords = new Set(['pgl', 'katowice', 'navi', 'donk', 'faze', 'deagle', 'karambit']);
const strongCore = WEIGHTED_CORE_KEYWORDS.filter(({ keyword }) =>
  !corroboratedCoreKeywords.has(keyword) && !/^(?:faceit|hltv)$/u.test(keyword));
const ambiguousCore = WEIGHTED_CORE_KEYWORDS.filter(({ keyword }) =>
  corroboratedCoreKeywords.has(keyword));
const gameMoves = /\b(?:retake|clutch|headshot|flashbang|crosshair|wallbang|subtick|awp|1v[2-5])\b/iu;

/** Core English grammatical/structural stop words — rarely borrowed into Spanish/Russian/German ads. */
const englishCoreGrammarWords = new Set(
  'the this that these those your you are were was is am be been have has had what when where which who why how just after before with from into about over under through against between without because while until should would could can will dont cant wont im its youre theyre hes shes weve theyve my our his her their they he she it not but and for out off too very really actually literally'.split(' '),
);

/** Broad English vocabulary words (must be corroborated with core English grammar words). */
const englishWords = new Set([
  ...englishCoreGrammarWords,
  'watch', 'playing', 'played', 'funny', 'insane', 'incredible', 'clean', 'crazy', 'check',
  'got', 'one', 'wait', 'bro', 'best', 'never', 'always', 'only', 'first', 'last', 'time',
  'like', 'good', 'bad', 'game', 'play', 'win', 'won', 'lost', 'round', 'match', 'team',
  'clip', 'clips', 'shot', 'shots', 'kill', 'kills', 'ace', 'skin', 'skins', 'knife',
  'rank', 'premier', 'smoke', 'peek', 'rush', 'defuse', 'bomb', 'every', 'never', 'still',
  'going', 'doing', 'trying', 'making', 'getting', 'looking', 'knowing', 'knows', 'think',
  'thought', 'people', 'someone', 'everyone', 'nothing', 'something', 'moment', 'moments',
]);

const englishPrepPhrase = /\b(?:on|in|at|by|to|into|against|over|under|through)\s+(?:the|this|that|my|our|your|his|her|a|an|[\p{Script=Latin}]{4,})\b/iu;

/** Non-English Latin-script stop words (Spanish, Portuguese, French, German, Italian, Turkish, Polish). */
const otherWords = new Set(
  (
    // Spanish
    'que para por una uno unos unas como cuando donde porque pero todo todos toda todas nada algo muy mas aqui ahora siempre nunca solo mejor nuevo nueva hoy vida amor amigo amigos chicos mira ver hacer tiene tienes puede puedes sin con del los las este esta esto ese esa eso son fue ser hay tambien quien otra otro mucho poco tiempo casa mundo buenos dias buenas noches hola gracias quiero eres estoy estas esta tu tus mis sus nosotros vosotros ellos ellas sobre entre desde hasta despues antes cada cual donde hacia segun mientras aunque pues sino entonces asi claro vale bueno'
    + ' ' +
    // Portuguese
    'voce nao mais com uma isso aqui agora muito tudo obrigado tambem fazer quando onde porque mas para pelo pela dos das seu sua seus suas nosso nossa bem bom boa dia noite ola gente galera'
    + ' ' +
    // French
    'les une dans avec pour mais vous nous tout plus comme bien etre faire merci bonjour cette tres aussi toujours jamais sans chez sur sous par pas qui quoi quand comment pourquoi alors donc suis est sont avoir fait'
    + ' ' +
    // German
    'der die das den dem des ein eine einen einem einer und mit ich nicht ist sind war sein haben wird kann aber auch noch schon immer wenn weil oder sehr mehr hier jetzt mein dein alles bitte danke wie was wer'
    + ' ' +
    // Italian
    'che per nel nella gli non ciao grazie tutto anche sempre come quando dove perche questo questa sono siamo molto bene buono oggi vita casa amici tutti ogni solo ancora'
    + ' ' +
    // Turkish & Polish
    'bir icin cok ama ile olan gibi daha nasil neden evet hayir guzel senin benim jest nie tak dla jak przez oraz tylko teraz bardzo dzien dobry'
  ).split(' '),
);

/** Non-English Latin diacritics that strongly indicate ES/PT/FR/DE/IT/TR/PL text. */
const strongNonEnglishDiacritics = /[¡¿ñçßğşıłżźćśńãõ]/iu;
const generalLatinDiacritics = /[áéíóúüäöàèìòùâêîôû]/giu;

const playerChrome = /^(?:see translation|show translation|view translation|more|see more|original audio|follow(?:ing)?|like|comment|share|repost|save|for you|reels|friends|suggested for you|sponsored|paid partnership|shop now|learn more|install now|download(?: now)?|sign up|get offer|book now|order now|watch more|apply now|contact us|play game|open app|use app|buy now|get app|view shop|visit website|send message|watch again|view all comments|add a comment(?:\.\.\.)?|drop an emoji(?:\.\.\.)?|(?:[\d.,]+\s*[km]?\s*)?(?:likes|views|comments|reposts|shares))$/iu;
const captionId = /caption|reel[-_]description|sundial.*description/iu;

export interface LocalReelPriority {
  tier: ContentPriorityTier;
  language: 'en' | 'ru' | 'other' | 'unverified';
  matchedKeywords: string[];
  reason: 'english-cs2' | 'english-general' | 'other-language' | 'insufficient-text' | 'ad-detected';
}

function decodeText(node: IndexedXmlNode): string {
  return (node.label || node.value || node.name)
    .replace(/&#(?:10|13|x0?[ad]);/giu, ' ')
    .replace(/&#(?:32|160|x20|xa0);/giu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

function stripDiacritics(word: string): string {
  return word.normalize('NFD').replace(/[\u0300-\u036f]/gu, '');
}

function reelContent(source: string): string[] {
  const visible = parseXmlNodes(source).filter(node => node.visible);
  const window = visible.find(node => node.type === 'XCUIElementTypeWindow' && node.height > 0);
  const height = window?.height ?? 896;
  const centerY = (window?.y ?? 0) + height / 2;
  const activeCell = visible.find(node => node.name === 'sundial-viewer-video-cell'
    && node.height > 0 && node.y <= centerY && node.y + node.height > centerY);
  const captions = visible.filter(node => {
    if (activeCell && node.height && (node.centerY < activeCell.y || node.centerY >= activeCell.y + activeCell.height)) return false;
    return node.type === 'XCUIElementTypeStaticText' || captionId.test(node.name);
  });
  return [...new Set(filterContentTexts(captions.map(decodeText)))]
    .filter(text => !playerChrome.test(text) && !/^[\w]+[-_][\w_-]+$/u.test(text));
}

function classifyLanguage(texts: string[]): LocalReelPriority['language'] {
  const prose = texts.map(text => text.replace(/(?:^|\s)[#@][\p{L}\p{N}_.-]+/gu, ' ')).join(' ');
  const letters = prose.match(/\p{L}/gu) ?? [];
  if (letters.length < 4) return 'unverified';

  const cyrillic = letters.filter(letter => /\p{Script=Cyrillic}/u.test(letter)).length;
  const nonLatinNonCyrillic = letters.filter(letter => !/[\p{Script=Latin}\p{Script=Cyrillic}]/u.test(letter)).length;
  if (cyrillic / letters.length >= 0.25) return 'ru';
  if (nonLatinNonCyrillic / letters.length >= 0.25) return 'other';

  // Strong non-English Latin diacritics (e.g. Spanish ñ/¡/¿, German ß, Turkish ğ/ş/ı, Polish ł/ż)
  const diacriticMatches = prose.match(generalLatinDiacritics) ?? [];
  const hasStrongDiacritic = strongNonEnglishDiacritics.test(prose);

  const rawWords = prose.toLowerCase().match(/\p{L}+/gu) ?? [];
  const normalizedWords = new Set(rawWords.map(stripDiacritics));

  const englishCount = [...normalizedWords].filter(word => englishWords.has(word)).length;
  const coreGrammarCount = [...normalizedWords].filter(word => englishCoreGrammarWords.has(word)).length;
  const otherCount = [...normalizedWords].filter(word => otherWords.has(word)).length;

  // Reject non-English Latin languages strictly (ES/PT/FR/DE/IT/TR/PL)
  if (hasStrongDiacritic && coreGrammarCount < 3) return 'other';
  if (diacriticMatches.length >= 2 && otherCount >= 1) return 'other';
  if (otherCount >= 1 && otherCount >= englishCount) return 'other';
  if (otherCount >= 2 && coreGrammarCount < otherCount * 2) return 'other';

  const prepPhraseBonus = otherCount === 0 && diacriticMatches.length === 0 && englishPrepPhrase.test(prose) ? 1 : 0;
  // Require at least 2 English words AND at least 1 genuine English grammar/structural word
  // so single borrowed English loanwords ("game", "best", "play") in foreign captions never pass as EN.
  if (englishCount + prepPhraseBonus >= 2 && (coreGrammarCount >= 1 || prepPhraseBonus >= 1)) {
    return 'en';
  }
  return 'unverified';
}

/** Classify the visible reel by independent ad check, language, and topical evidence. */
export function inspectLocalReelPriority(source: string): LocalReelPriority {
  if (detectReelsAd(source).isAd) {
    return { tier: 'non-target', language: 'other', matchedKeywords: [], reason: 'ad-detected' };
  }

  const texts = reelContent(source);
  const language = classifyLanguage(texts);
  const core = strongCore.filter(({ keyword }) => texts.some(text => matchesKeyword(text, keyword)));
  const ambiguous = ambiguousCore.filter(({ keyword }) => texts.some(text => matchesKeyword(text, keyword)));
  const context = WEIGHTED_CONTEXTUAL_KEYWORDS.filter(({ keyword }) => texts.some(text => matchesKeyword(text, keyword)));
  const identifiedGame = texts.some(text => titleMarkers.test(text));
  const hasGameMove = texts.some(text => gameMoves.test(text));
  const distinctContexts = new Set(context.map(match => match.subGenre));
  const supportedContext = context.length >= 3 && distinctContexts.size >= 2 && hasGameMove;
  const corroboratedAmbiguous = ambiguous.length >= 2 || (ambiguous.length >= 1 && (context.length >= 1 || hasGameMove));
  const matchedKeywords = [
    ...(identifiedGame ? ['CS2'] : []),
    ...core.map(match => match.keyword),
    ...ambiguous.map(match => match.keyword),
    ...context.map(match => match.keyword),
  ];
  if (language === 'en') {
    const target = identifiedGame || core.length > 0 || supportedContext || corroboratedAmbiguous;
    const tier = target ? 'english-cs2' : 'english-general';
    return { tier, language, matchedKeywords, reason: tier };
  }
  return { tier: 'non-target', language, matchedKeywords, reason: language === 'unverified' ? 'insufficient-text' : 'other-language' };
}
