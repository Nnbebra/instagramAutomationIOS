import { describe, expect, it } from 'vitest';
import { ContentKeywordFilter, extractStaticTexts, isLikelyEnglishText } from './content-keyword-filter.js';

const source = `
  <XCUIElementTypeStaticText name="NAVI vs. Valve" label="NAVI vs. Valve" value="CS2 highlights"/>
  <XCUIElementTypeButton name="like-button" label="Нравится"/>
  <XCUIElementTypeStaticText name="Обычный пост" label="Обычный пост"/>
`;

describe('ContentKeywordFilter', () => {
  it('extracts all UI element accessibility attributes', () => {
    expect(extractStaticTexts(source)).toEqual([
      'NAVI vs. Valve',
      'CS2 highlights',
      'like-button',
      'Нравится',
      'Обычный пост',
    ]);
  });

  it('matches keywords case-insensitively', () => {
    const result = new ContentKeywordFilter(['cs2', 'navi', 'missing']).inspectPageSource(source);
    expect(result.matchedKeywords).toEqual(expect.arrayContaining(['cs2', 'navi']));
    expect(result.matchedKeywords).not.toContain('missing');
    expect(result.matchedTexts).toContain('CS2 highlights');
    expect(result.isLikelyEnglishTarget).toBe(true);
  });

  it('distinguishes English target metadata from non-English context', () => {
    expect(isLikelyEnglishText(['CS2 frag highlight by NAVI'])).toBe(true);
    expect(isLikelyEnglishText(['CS2 лучший момент и яркий фрагмент матча'])).toBe(false);
  });

  it('classifies CS2 gaming clips as Priority #1 (english-cs2)', () => {
    const filter = new ContentKeywordFilter();
    const cs2Source = `<XCUIElementTypeStaticText name="INSANE MAGIXX 1V4" label="this might be the clutch of the MAJOR 🤯"/>`;
    const inspection = filter.inspectPageSource(cs2Source);
    expect(inspection.tier).toBe('english-cs2');
    expect(inspection.isLikelyEnglishTarget).toBe(true);
  });

  it('classifies general English content as Priority #2 (english-general)', () => {
    const filter = new ContentKeywordFilter();
    const generalSource = `<XCUIElementTypeStaticText name="Daily Workout Routine" label="Best exercises for staying fit at home"/>`;
    const inspection = filter.inspectPageSource(generalSource);
    expect(inspection.tier).toBe('english-general');
  });

  it('classifies Russian CS2 clips as Priority #3 (non-target) and rejects Priority #1', () => {
    const filter = new ContentKeywordFilter();
    const ruCs2Source = `<XCUIElementTypeStaticText name="tatyankt" label="16 тыщ у тебя, Вась 🥲 CS2 лучший клатч"/>`;
    const inspection = filter.inspectPageSource(ruCs2Source);
    expect(inspection.tier).toBe('non-target');
    expect(inspection.isLikelyEnglishTarget).toBe(false);

    const ruCs2Source2 = `<XCUIElementTypeStaticText name="cs2_ru" label="Симпл развалил на мираже! Подпишись на канал"/>`;
    const inspection2 = filter.inspectPageSource(ruCs2Source2);
    expect(inspection2.tier).toBe('non-target');
    expect(inspection2.isLikelyEnglishTarget).toBe(false);

    const ruCs2Source3 = `<XCUIElementTypeStaticText name="donk_clips" label="Донк выдал нереальный хайлайт в финале мажора"/>`;
    const inspection3 = filter.inspectPageSource(ruCs2Source3);
    expect(inspection3.tier).toBe('non-target');
    expect(inspection3.isLikelyEnglishTarget).toBe(false);
  });

  it('correctly classifies diverse English CS2 pro matches and gameplay as Priority #1', () => {
    const filter = new ContentKeywordFilter();
    const s1mpleSource = `<XCUIElementTypeStaticText name="eslcs" label="s1mple AWP flick shot on Dust2 against FaZe Clan!"/>`;
    expect(filter.inspectPageSource(s1mpleSource).tier).toBe('english-cs2');

    const donkSource = `<XCUIElementTypeStaticText name="betboom_cs" label="donk with an unbelievable ace on Anubis during the BLAST Premier tournament"/>`;
    expect(filter.inspectPageSource(donkSource).tier).toBe('english-cs2');

    const nikoSource = `<XCUIElementTypeStaticText name="counterstrike" label="NiKo deagle 1v4 ace on Inferno - best moment of the tournament"/>`;
    expect(filter.inspectPageSource(nikoSource).tier).toBe('english-cs2');
  });

  it('correctly classifies English CS2 reel framed by Russian Instagram UI buttons as Priority #1', () => {
    const filter = new ContentKeywordFilter();
    const russianFramedEnglishCs2 = `
      <XCUIElementTypeStaticText name="rmlopti" label="rmlopti"/>
      <XCUIElementTypeStaticText name="Your PC can push way more frames than you ..." label="Your PC can push way more frames than you ... #cs2 #fps"/>
      <XCUIElementTypeButton name="1 317 отметок &quot;Нравится&quot;" label="1 317 отметок &quot;Нравится&quot;"/>
      <XCUIElementTypeButton name="114 комментариев" label="114 комментариев"/>
      <XCUIElementTypeButton name="45 репостов" label="45 репостов"/>
      <XCUIElementTypeButton name="394 поделились" label="394 поделились"/>
      <XCUIElementTypeButton name="Не интересует" label="Не интересует"/>
      <XCUIElementTypeButton name="Интересует" label="Интересует"/>
      <XCUIElementTypeStaticText name="Для вас" label="Для вас"/>
      <XCUIElementTypeStaticText name="Друзья" label="Друзья"/>
      <XCUIElementTypeStaticText name="Нет SIM" label="Нет SIM"/>
    `;
    const inspection = filter.inspectPageSource(russianFramedEnglishCs2);
    expect(inspection.tier).toBe('english-cs2');
    expect(inspection.isLikelyEnglishTarget).toBe(true);
    expect(inspection.isEnglish).toBe(true);
  });

  it('correctly classifies real iPhone captured CS2 reels with тыс. counters as Priority #1', () => {
    const filter = new ContentKeywordFilter();
    const xantaresRealPayload = `
      <XCUIElementTypeStaticText name="Knk XANTARES" label="Knk XANTARES"/>
      <XCUIElementTypeStaticText name="kaccowcs2" label="kaccowcs2"/>
      <XCUIElementTypeStaticText name="Yaslandi Falan Filar" label="XANTARES YASLANMIS YAAAA ... #cs2"/>
      <XCUIElementTypeButton name="16,9 тыс." label="16,9 тыс."/>
      <XCUIElementTypeButton name="134 комментария" label="134 комментария"/>
      <XCUIElementTypeButton name="568 репостов" label="568 репостов"/>
      <XCUIElementTypeButton name="3 717" label="3 717"/>
      <XCUIElementTypeButton name="Подписаться" label="Подписаться"/>
      <XCUIElementTypeButton name="Не интересует" label="Не интересует"/>
      <XCUIElementTypeButton name="Интересует" label="Интересует"/>
      <XCUIElementTypeStaticText name="Для вас" label="Для вас"/>
      <XCUIElementTypeStaticText name="Друзья" label="Друзья"/>
    `;
    const inspection = filter.inspectPageSource(xantaresRealPayload);
    expect(inspection.tier).toBe('english-cs2');
    expect(inspection.isLikelyEnglishTarget).toBe(true);

    const lamborghiniRealPayload = `
      <XCUIElementTypeStaticText name="cs2proplayers" label="cs2proplayers"/>
      <XCUIElementTypeStaticText name="A factory-new Lamborghini Printstream" label="A factory-new Lamborghini Printstream #cs2"/>
      <XCUIElementTypeButton name="30,5 тыс." label="30,5 тыс."/>
      <XCUIElementTypeButton name="230" label="230"/>
      <XCUIElementTypeButton name="1 002" label="1 002"/>
      <XCUIElementTypeButton name="21,2 тыс." label="21,2 тыс."/>
      <XCUIElementTypeButton name="Подписаться" label="Подписаться"/>
      <XCUIElementTypeButton name="Не интересует" label="Не интересует"/>
      <XCUIElementTypeButton name="Интересует" label="Интересует"/>
      <XCUIElementTypeStaticText name="Для вас" label="Для вас"/>
      <XCUIElementTypeStaticText name="Друзья" label="Друзья"/>
    `;
    const inspection2 = filter.inspectPageSource(lamborghiniRealPayload);
    expect(inspection2.tier).toBe('english-cs2');
    expect(inspection2.isLikelyEnglishTarget).toBe(true);
  });

  it('prevents false-positive CS2 matches on UI tokens and common English words', () => {
    const filter = new ContentKeywordFilter();
    // 'image-view' contains 'im', but should not match short keyword 'im'
    const uiSource = `
      <XCUIElementTypeCell name="media-thumbnail-cell" label="media-thumbnail-cell"/>
      <XCUIElementTypeOther name="image-view" label="image-view"/>
      <XCUIElementTypeStaticText name="cooking_mama" label="Quick 5-minute breakfast recipe"/>
    `;
    const inspection = filter.inspectPageSource(uiSource);
    expect(inspection.matchedKeywords).not.toContain('im');
    expect(inspection.matchedKeywords).not.toContain('g2');
    expect(inspection.tier).toBe('english-general');
  });

  it('correctly handles "Автор видео:" iOS prefix with English CS2 caption', () => {
    const filter = new ContentKeywordFilter();
    const sourceWithAuthor = `
      <XCUIElementTypeStaticText name="Автор видео: shroud." label="Автор видео: shroud."/>
      <XCUIElementTypeStaticText name="shroud with another insane CS2 smoke lineup on Mirage!" label="shroud with another insane CS2 smoke lineup on Mirage!"/>
      <XCUIElementTypeButton name="Подписаться" label="Подписаться"/>
    `;
    const inspection = filter.inspectPageSource(sourceWithAuthor);
    expect(inspection.tier).toBe('english-cs2');
    expect(inspection.isLikelyEnglishTarget).toBe(true);
  });

  it('correctly classifies real iPhone screenshot captures from user session as Priority #1', () => {
    const filter = new ContentKeywordFilter(['cs2', 'counterstrike', 's1mple', 'valve', 'navi']);

    // Case 1: faceitcs2 & donk Major caption
    const faceitDonkPayload = `
      <XCUIElementTypeStaticText name="faceitcs2" label="faceitcs2"/>
      <XCUIElementTypeButton name="Подписаться" label="Подписаться"/>
      <XCUIElementTypeStaticText name="Since the Major ended, donk has gained +99 ..." label="Since the Major ended, donk has gained +99 ..."/>
      <XCUIElementTypeButton name="10,2 тыс." label="10,2 тыс."/>
      <XCUIElementTypeButton name="52" label="52"/>
      <XCUIElementTypeButton name="1 011" label="1 011"/>
    `;
    expect(filter.inspectPageSource(faceitDonkPayload).tier).toBe('english-cs2');

    // Case 2: notcounterstrike96 meme
    const notcounterstrikePayload = `
      <XCUIElementTypeStaticText name="notcounterstrike96" label="notcounterstrike96"/>
      <XCUIElementTypeStaticText name="your teammate &quot;helping&quot; you on site" label="your teammate &quot;helping&quot; you on site"/>
      <XCUIElementTypeButton name="Подписаться" label="Подписаться"/>
    `;
    expect(filter.inspectPageSource(notcounterstrikePayload).tier).toBe('english-cs2');

    // Case 3: loss.cfg FPS Boost in CS2
    const fpsBoostPayload = `
      <XCUIElementTypeStaticText name="loss.cfg" label="loss.cfg"/>
      <XCUIElementTypeStaticText name="Free FPS Boost in CS2 💀🔥 ..." label="Free FPS Boost in CS2 💀🔥 ..."/>
      <XCUIElementTypeButton name="8 657" label="8 657"/>
    `;
    expect(filter.inspectPageSource(fpsBoostPayload).tier).toBe('english-cs2');

    // Case 4: Only CS players can relate this
    const onlyCsPayload = `
      <XCUIElementTypeStaticText name="mdtanvir1020" label="mdtanvir1020"/>
      <XCUIElementTypeStaticText name="Only CS players can relate this 🟡" label="Only CS players can relate this 🟡"/>
      <XCUIElementTypeButton name="Подписаться" label="Подписаться"/>
    `;
    expect(filter.inspectPageSource(onlyCsPayload).tier).toBe('english-cs2');

    // Case 5: Sir Bloody Miami Darryl agent skin
    const darrylPayload = `
      <XCUIElementTypeStaticText name="excitemee" label="excitemee"/>
      <XCUIElementTypeStaticText name="Sir Bloody Miami Darryl ❓ ..." label="Sir Bloody Miami Darryl ❓ ..."/>
      <XCUIElementTypeButton name="Подписаться" label="Подписаться"/>
    `;
    expect(filter.inspectPageSource(darrylPayload).tier).toBe('english-cs2');

    // Case 6: Russian text with COUNTER STRIKE 2 image -> non-target
    const ruCounterStrikePayload = `
      <XCUIElementTypeStaticText name="cosmos.ck" label="cosmos.ck"/>
      <XCUIElementTypeStaticText name="Как выглядит жизнь пацанов, которые не изменяют своим девушкам" label="Как выглядит жизнь пацанов, которые не изменяют своим девушкам"/>
      <XCUIElementTypeButton name="Подписаться" label="Подписаться"/>
    `;
    expect(filter.inspectPageSource(ruCounterStrikePayload).tier).toBe('non-target');

    // Case 7: Progress over perfection -> english-general
    const progressPayload = `
      <XCUIElementTypeStaticText name="Progress over perfection." label="Progress over perfection."/>
      <XCUIElementTypeButton name="Подписаться" label="Подписаться"/>
    `;
    expect(filter.inspectPageSource(progressPayload).tier).toBe('english-general');

    // Case 8: This dream wasn't bad with Russian UI compound pill -> english-general
    const dreamPayload = `
      <XCUIElementTypeStaticText name="jedddegenerous" label="jedddegenerous"/>
      <XCUIElementTypeStaticText name="Смотреть • How I run fast" label="Смотреть • How I run fast"/>
      <XCUIElementTypeStaticText name="This dream wasn't bad, normally it's 5 of my ..." label="This dream wasn't bad, normally it's 5 of my ..."/>
      <XCUIElementTypeButton name="Подписаться" label="Подписаться"/>
    `;
    expect(filter.inspectPageSource(dreamPayload).tier).toBe('english-general');

    // Case 9: DONK CLUTCH 1V4 with follower preview tag -> english-cs2
    const donkClutchPayload = `
      <XCUIElementTypeStaticText name="cs2clutchzone2026" label="cs2clutchzone2026"/>
      <XCUIElementTypeStaticText name="DONK CLUTCH 1V4 TO WIN MAP 2" label="DONK CLUTCH 1V4 TO WIN MAP 2"/>
      <XCUIElementTypeStaticText name="During a high-tension professional match in ..." label="During a high-tension professional match in ..."/>
      <XCUIElementTypeStaticText name="Подписаны: cs2proplayers и ещё 2" label="Подписаны: cs2proplayers и ещё 2"/>
      <XCUIElementTypeButton name="Подписаться" label="Подписаться"/>
    `;
    expect(filter.inspectPageSource(donkClutchPayload).tier).toBe('english-cs2');
  });

  it('classifies empty reels or emoji-only reels as Priority #3 (non-target)', () => {
    const filter = new ContentKeywordFilter();
    const emptySource = `<XCUIElementTypeCell name="sundial-viewer-video-cell"/>`;
    expect(filter.inspectPageSource(emptySource).tier).toBe('non-target');

    const emojiSource = `<XCUIElementTypeStaticText label="🔥😂💯🤷‍♂️"/>`;
    expect(filter.inspectPageSource(emojiSource).tier).toBe('non-target');
  });

  it('does not classify generic English reels as CS2 because of one ambiguous word', () => {
    const filter = new ContentKeywordFilter();
    // Each caption contains a single contextual keyword that used to substring-match.
    const falsePositiveSources = [
      `<XCUIElementTypeStaticText label="Training hard every single day #fitness"/>`,
      `<XCUIElementTypeStaticText label="My new phone case unboxing!"/>`,
      `<XCUIElementTypeStaticText label="The place to be this summer"/>`,
      `<XCUIElementTypeStaticText label="Email marketing tips for beginners"/>`,
      `<XCUIElementTypeStaticText label="A major life update everyone should see"/>`,
      `<XCUIElementTypeStaticText label="Rainy day vibes in the city"/>`,
      `<XCUIElementTypeStaticText label="Skincare routine that actually works"/>`,
      `<XCUIElementTypeStaticText label="New device day is always exciting"/>`,
      `<XCUIElementTypeStaticText label="Cooking pasta in my tiny kitchen"/>`,
      `<XCUIElementTypeStaticText label="Morning surf session at the beach"/>`,
    ];
    for (const falsePositiveSource of falsePositiveSources) {
      const inspection = filter.inspectPageSource(falsePositiveSource);
      expect(inspection.tier, falsePositiveSource).toBe('english-general');
      expect(inspection.isLikelyEnglishTarget, falsePositiveSource).toBe(false);
    }
  });

  it("does not match keywords embedded inside ordinary words", () => {
    const filter = new ContentKeywordFilter();
    const source = `
      <XCUIElementTypeStaticText name="brain" label="Train your brain with simple daily puzzles"/>
      <XCUIElementTypeStaticText name="showcase" label="Art showcase from our community"/>
    `;
    const inspection = filter.inspectPageSource(source);
    expect(inspection.tier).toBe('english-general');
    expect(inspection.coreMatches).toEqual([]);
    expect(inspection.isLikelyEnglishTarget).toBe(false);
  });

  it("still matches CS2 handles glued into usernames", () => {
    const filter = new ContentKeywordFilter();
    const handleOnlySource = `
      <XCUIElementTypeStaticText name="cs2proplayers" label="cs2proplayers"/>
      <XCUIElementTypeButton name="Подписаться" label="Подписаться"/>
    `;
    expect(filter.inspectPageSource(handleOnlySource).tier).toBe('english-cs2');

    const kaccowSource = `
      <XCUIElementTypeStaticText name="kaccowcs2" label="kaccowcs2"/>
      <XCUIElementTypeStaticText name="Yaslandi Falan Filar" label="XANTARES YASLANMIS YAAAA ... #cs2"/>
    `;
    expect(filter.inspectPageSource(kaccowSource).tier).toBe('english-cs2');

    const notCounterStrikeSource = `
      <XCUIElementTypeStaticText name="notcounterstrike96" label="notcounterstrike96"/>
      <XCUIElementTypeStaticText name="your teammate helping you on site" label="your teammate helping you on site"/>
    `;
    expect(filter.inspectPageSource(notCounterStrikeSource).tier).toBe('english-cs2');
  });

  it('uses three distinct contextual words to detect scene content without core markers', () => {
    const filter = new ContentKeywordFilter();
    const contextualSource = `<XCUIElementTypeStaticText label="Insane clutch on inferno after a smart smoke"/>`;
    expect(filter.inspectPageSource(contextualSource).tier).toBe('english-cs2');

    const weakSource = `<XCUIElementTypeStaticText label="One clutch away from the playoffs"/>`;
    expect(filter.inspectPageSource(weakSource).tier).toBe('english-general');
  });
});
