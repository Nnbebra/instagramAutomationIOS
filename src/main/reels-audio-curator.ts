import {
  clickDisplayed,
  delay,
  firstDisplayedSelector,
  tapPoint,
  type ScenarioContext,
} from './scenarios/context.js';
import { withUiWatchdog } from './ui-watchdog.js';
import { saveVisualQaScreenshot } from './visual-qa.js';
import { parseXmlNodes, type IndexedXmlNode } from './dom/fast-xml-index.js';
import { activeAppInfo } from './target-app-activator.js';
import { dismissSystemAlertSafely } from './device-unlock.js';
import { computeHammingDistance } from './video-visual-fingerprint.js';
import type { TimedFrameFingerprint } from './media-identity.js';

export const CS2_NICHE_AUDIO_SEARCH_QUERIES = [
  'phonk',
  'drift phonk',
  'brazilian phonk',
  'montagem',
  'kordhell',
  'dvrst',
  'cs2',
  'rave phonk',
  'gaming bass',
] as const;

export const CS2_AUDIO_KEYWORDS_REGEX =
  /(phonk|cs2|csgo|drift|montage|brazil|rave|gaming|speed|bass|kordhell|dvrst|playa|dxrk|memphis|valkyrie|sigma|shadow|nightcore)/i;

export interface AudioCuratorResult {
  applied: boolean;
  trackName?: string;
  source: 'recommendation-match' | 'curated-search' | 'skipped';
  details: string;
}

export interface ReelsAudioClip {
  durationSeconds: number;
  frames?: readonly TimedFrameFingerprint[];
}

export function cs2AudioClipPace(clip: ReelsAudioClip): 'fast' | 'steady' {
  const hashes = (clip.frames ?? []).filter(frame => frame.informative && frame.pHash).map(frame => frame.pHash!);
  const cuts = hashes.slice(1).filter((hash, index) => computeHammingDistance(hashes[index]!, hash) >= 18).length;
  return clip.durationSeconds <= 12 || (hashes.length >= 4 && cuts >= Math.ceil((hashes.length - 1) / 2)) ? 'fast' : 'steady';
}

function visibleControl(node: IndexedXmlNode): boolean {
  return node.visible && node.enabled && node.width > 0 && node.height > 0;
}

/** Music catalog rows expose a title button and an artist/duration line. */
export function rankLocalCs2AudioTracks(xml: string, clip: ReelsAudioClip) {
  if (!Number.isFinite(clip.durationSeconds) || clip.durationSeconds <= 0) return [];
  const nodes = parseXmlNodes(xml).filter(visibleControl);
  const pace = cs2AudioClipPace(clip);
  const counts = new Map<string, number>();
  const titles = nodes.filter(node => node.type === 'XCUIElementTypeButton' && node.label
    && node.label !== 'Save' && node.label !== 'Original audio');
  for (const title of titles) counts.set(title.label, (counts.get(title.label) ?? 0) + 1);
  return nodes.filter(row => row.type === 'XCUIElementTypeCell' && row.name.startsWith('music-browser-audio-track-'))
    .flatMap(row => {
      const buttons = titles.filter(node => node.y >= row.y && node.y + node.height <= row.y + row.height
        && node.x >= row.x && node.x + node.width <= row.x + row.width);
      if (buttons.length !== 1) return [];
      const title = buttons[0]!;
      if (counts.get(title.label) !== 1 || /\bexplicit\b|[\p{Script=Cyrillic}]/iu.test(title.label)) return [];
      const credits = nodes.filter(node => (node.type === 'XCUIElementTypeOther' || node.type === 'XCUIElementTypeStaticText') && node.y > title.y
        && node.y + node.height <= row.y + row.height && Math.abs(node.x - title.x) < 36)
        .map(node => /^(.+?)\s*·\s*(\d{1,2}):(\d{2})$/u.exec(node.label)).filter(match => match !== null);
      if (credits.length !== 1) return [];
      const [, artist, minutes, seconds] = credits[0]!;
      const duration = Number(minutes) * 60 + Number(seconds);
      if (Number(seconds) >= 60 || duration < clip.durationSeconds) return [];
      const instrumental = /\binstrumental\b|\bno vocals\b/iu.test(title.label);
      const cs2 = /\bcs\s*2\b|\bcounter[- ]strike\b|\bfragmovie\b/iu.test(title.label);
      const phonk = /\bphonk\b|\bkordhell\b|\bdvrst\b/iu.test(`${title.label} ${artist}`);
      const drift = /\bdrift\b/iu.test(title.label);
      if (!cs2 && !phonk && !drift && !instrumental) return [];
      const slowed = /\bslowed\b|\bslow\b|\bambient\b/iu.test(title.label);
      const score = (cs2 ? 10 : 0) + (phonk ? 8 : 0) + (drift ? 3 : 0) + (instrumental ? 10 : 0)
        + (/royalty[- ]free/iu.test(title.label) ? 3 : 0) + (pace === 'fast' && slowed ? -8 : 0);
      return [{ title, artist: artist!, duration, score }];
    })
    .sort((a, b) => b.score - a.score || a.title.y - b.title.y);
}

function adapterTrackTitle(label: string): string {
  return label.replace(/,\s*(?:royalty[- ]free)\s*$/iu, '').trim();
}

export function hasLocalTimelineTrack(xml: string, title: string, artist: string): boolean {
  const suffix = `, ${adapterTrackTitle(title)}, ${artist}`.toLowerCase();
  return parseXmlNodes(xml).filter(node => visibleControl(node)
    && (node.name.startsWith('project.timeline.audio.element.') || node.name.startsWith('audio-track-'))
    && node.label.toLowerCase().endsWith(suffix)).length === 1;
}

async function applyLocalCs2Audio(context: ScenarioContext, clip: ReelsAudioClip): Promise<AudioCuratorResult> {
  const { driver, signal } = context;
  const viewport = await driver.getWindowSize();
  const ensureInstagramForeground = async (msg: string) => {
    signal.throwIfAborted();
    if ((await activeAppInfo(driver)).bundleId === 'com.burbn.instagram') return;
    const dismissed = await dismissSystemAlertSafely(driver, { log: context.log }).catch(() => false);
    if (dismissed) await driver.pause(600);
    if ((await activeAppInfo(driver)).bundleId !== 'com.burbn.instagram') throw new Error(msg);
  };
  const read = async () => {
    await ensureInstagramForeground('Instagram left the foreground during audio selection.');
    return driver.getPageSource();
  };
  const wait = async (label: string, predicate: (xml: string) => boolean, timeout = 12_000) => {
    let xml = '';
    await driver.waitUntil(async () => { xml = await read(); return predicate(xml); },
      { timeout, interval: 600, timeoutMsg: label });
    return xml;
  };
  const controls = (xml: string) => parseXmlNodes(xml).filter(visibleControl);
  const has = (xml: string, name: string) => controls(xml).some(node => node.name === name);
  const tap = async (node: IndexedXmlNode) => {
    await ensureInstagramForeground('The audio control was no longer tappable in Instagram.');
    if (node.centerX < 0 || node.centerX >= viewport.width || node.centerY < 0 || node.centerY >= viewport.height) {
      throw new Error('The audio control was no longer tappable in Instagram.');
    }
    await tapPoint(driver, node.centerX, node.centerY);
  };
  const clickUnique = async (xml: string, name: string) => {
    const matches = controls(xml).filter(node => node.name === name && node.type === 'XCUIElementTypeButton');
    if (matches.length !== 1) throw new Error(`The audio control ${name} is missing or ambiguous.`);
    await tap(matches[0]!);
  };
  await clickUnique(await read(), 'add-audio-toolbar-button');
  await wait('Instagram did not open its music browser.', xml => has(xml, 'search-text-input'));
  const field = await driver.$('~search-text-input');
  await field.click();
  const queries = cs2AudioClipPace(clip) === 'fast'
    ? ['drift phonk instrumental', 'cs2 instrumental', 'phonk instrumental']
    : ['cinematic phonk instrumental', 'cs2 instrumental', 'phonk instrumental'];
  for (const query of queries) {
    signal.throwIfAborted();
    await field.clearValue().catch(() => {});
    await field.setValue(query);
    await driver.keys(['\n']);
    let selected: ReturnType<typeof rankLocalCs2AudioTracks>[number] | undefined;
    try {
      await wait('No verified CS2 music catalog result.', xml => {
        const fieldMatches = controls(xml).some(node => node.name === 'search-text-input' && node.value === query);
        selected = fieldMatches ? rankLocalCs2AudioTracks(xml, clip)[0] : undefined;
        return Boolean(selected);
      }, 8_000);
    } catch (error) {
      signal.throwIfAborted();
      if (!/No verified CS2 music catalog result/u.test(String(error))) throw error;
      continue;
    }
    if (!selected) continue;
    const track = selected;
    const expectedFooterTitle = adapterTrackTitle(track.title.label);
    await tap(track.title);
    let footerAction: IndexedXmlNode | undefined;
    await wait('The selected track footer did not expose a unique continue action.', xml => {
      const nodes = controls(xml);
      const title = nodes.filter(node => (node.type === 'XCUIElementTypeOther' || node.type === 'XCUIElementTypeStaticText')
        && (node.label === track.title.label || node.label === expectedFooterTitle)
        && node.y > viewport.height * 0.83);
      if (title.length !== 1) return false;
      const buttons = nodes.filter(node => node.type === 'XCUIElementTypeButton' && !node.name && !node.label
        && node.x > viewport.width * 0.72 && Math.abs(node.y - title[0]!.y) < 20).sort((a, b) => a.x - b.x);
      footerAction = buttons.length === 2 ? buttons[1] : undefined;
      return Boolean(footerAction);
    });
    await tap(footerAction!);
    const trimmer = await wait('Instagram did not open the selected audio trimmer.', xml => has(xml, 'audio-editor-done-button'));
    await clickUnique(trimmer, 'audio-editor-done-button');
    const editor = await wait('Instagram did not return to the Reel editor after confirming audio.', xml => has(xml, 'edit-clips-button'));
    await clickUnique(editor, 'edit-clips-button');
    const onTimeline = (xml: string) => has(xml, 'stacked-timeline-next-button') || has(xml, 'stacked-timeline-toolbar');
    let timeline = await wait('Instagram did not open the edit timeline.', xml => onTimeline(xml)
      || controls(xml).some(node => node.type === 'XCUIElementTypeButton' && node.label === 'Got it'));
    const tip = controls(timeline).filter(node => node.type === 'XCUIElementTypeButton' && node.label === 'Got it');
    if (!onTimeline(timeline) && tip.length === 1) {
      await tap(tip[0]!);
      timeline = await wait('Instagram did not reveal the edit timeline.', onTimeline);
    }
    if (!hasLocalTimelineTrack(timeline, track.title.label, track.artist)) throw new Error('The timeline did not confirm the exact selected audio track.');
    const back = controls(timeline).filter(node => node.type === 'XCUIElementTypeButton' && !node.name && !node.label
      && node.x < viewport.width * 0.15 && node.y < viewport.height * 0.12);
    if (back.length !== 1) throw new Error('The verified timeline back control is unavailable.');
    await tap(back[0]!);
    await wait('Instagram did not return to the Reel preview.', xml => has(xml, 'sundial-right-chevron-next-button'));
    const trackName = adapterTrackTitle(track.title.label);
    context.log('info', `[AudioCurator] Verified in the timeline: ${trackName} — ${track.artist}.`);
    return { applied: true, trackName, source: 'curated-search', details: `${trackName} — ${track.artist}` };
  }
  return { applied: false, source: 'skipped', details: 'No eligible CS2 track was found in the visible Instagram catalog.' };
}

/**
 * Checks if a track title matches CS2 gaming / phonk niche
 */
export function isCs2NicheAudio(title: string): boolean {
  if (!title) return false;
  return CS2_AUDIO_KEYWORDS_REGEX.test(title);
}

/**
 * Selects a random query from the curated CS2 queries
 */
export function pickRandomCs2SearchQuery(): string {
  const idx = Math.floor(Math.random() * CS2_NICHE_AUDIO_SEARCH_QUERIES.length);
  return CS2_NICHE_AUDIO_SEARCH_QUERIES[idx]!;
}

/**
 * Inspects recommended audio tracks from page XML to find a CS2 niche match
 */
export function findMatchingRecommendedTrackInXml(xml: string): string | null {
  if (!xml) return null;
  // Match accessibility labels or names of cells / buttons
  const matches = xml.matchAll(/label="([^"]+)"/gu);
  for (const m of matches) {
    const label = m[1] ?? '';
    if (label.length > 3 && isCs2NicheAudio(label)) {
      return label;
    }
  }
  return null;
}

/**
 * Main audio curation action in Instagram Reels editor
 */
export async function applyCuratedReelsAudio(context: ScenarioContext, clip?: ReelsAudioClip): Promise<AudioCuratorResult> {
  if (process.env.LOCAL_IPHONE_EDITION === '1' && clip) return applyLocalCs2Audio(context, clip);
  const { driver } = context;
  context.log('info', '[AudioCurator] 🎵 Подбор идеального звука для ниши CS2 в редакторе Reels...');

  const { width, height } = await driver.getWindowSize();

  // 1. Check if "Рекомендуемая аудиодорожка" (Recommended audio sheet) is already shown on screen
  try {
    const recommendedHeader = await firstDisplayedSelector(driver, [
      '-ios predicate string:(type == "XCUIElementTypeStaticText" OR type == "XCUIElementTypeOther") AND (label CONTAINS[c] "Рекомендуемая аудиодорожка" OR name CONTAINS[c] "Рекомендуемая аудиодорожка" OR label CONTAINS[c] "Recommended audio" OR name CONTAINS[c] "Recommended audio") AND visible == 1',
    ]);

    if (recommendedHeader) {
      context.log('info', '[AudioCurator] Обнаружена шторка рекомендуемых треков — анализирую рекомендации...');
      const xml = await driver.getPageSource().catch(() => '');
      const matchedTrack = findMatchingRecommendedTrackInXml(xml);

      if (matchedTrack) {
        context.log('info', `[AudioCurator] 🔥 Рекомендация совпала с CS2-нишей: "${matchedTrack}" -> Выбираем!`);
        const trackSelector = `-ios predicate string:(type == "XCUIElementTypeCell" OR type == "XCUIElementTypeButton") AND (label CONTAINS[c] "${matchedTrack.slice(0, 20)}" OR name CONTAINS[c] "${matchedTrack.slice(0, 20)}") AND visible == 1`;
        const el = await firstDisplayedSelector(driver, [trackSelector]);
        if (el) {
          await clickDisplayed(driver, el, 3_000);
          await new Promise(r => setTimeout(r, 1500));
          await saveVisualQaScreenshot(context, 'publish_audio_curator', 'recommended_matched');
          return {
            applied: true,
            trackName: matchedTrack,
            source: 'recommendation-match',
            details: `Applied recommended CS2 track "${matchedTrack}"`,
          };
        }
      }

      // Recommendations do not match CS2 -> dismiss recommendation sheet to perform targeted search
      context.log('info', '[AudioCurator] Рекомендованные треки не подходят под CS2 нишу. Пропускаем шторку для точечного поиска...');
      const skipBtn = await firstDisplayedSelector(driver, [
        '-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "Пропустить" OR label CONTAINS[c] "Пропустить" OR name CONTAINS[c] "Skip" OR label CONTAINS[c] "Skip") AND visible == 1',
      ]);
      if (skipBtn) {
        await clickDisplayed(driver, skipBtn, 2_000).catch(() => {});
      } else {
        await tapPoint(driver, Math.round(width * 0.86), Math.round(height * 0.96));
      }
      await new Promise(r => setTimeout(r, 1200));
    }
  } catch (err) {
    context.log('warn', `[AudioCurator] Recommended audio inspection notice: ${String(err)}`);
  }

  // 2. Open Audio tool from Reels editor toolbar
  context.log('info', '[AudioCurator] Открываем инструмент "Аудио" в редакторе Reels...');
  const audioToolSelector = await firstDisplayedSelector(driver, [
    '~add-audio-toolbar-button',
    '~audio-tool-button',
    '~music-tool-button',
    '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "add-audio-toolbar-button" OR name == "audio-tool-button" OR name == "music-tool-button" OR name == "Аудиодорожка" OR label == "Аудиодорожка" OR name == "Аудио" OR label == "Аудио" OR name == "Audio" OR label == "Audio" OR name == "Музыка" OR label == "Музыка") AND visible == 1',
  ]);

  if (audioToolSelector) {
    await clickDisplayed(driver, audioToolSelector, 4_000);
  } else {
    // Verified on-device coordinate: add-audio-toolbar-button is slot 3 in bottom editor toolbar (x=151, y=622 on 414x736)
    context.log('info', '[AudioCurator] Селектор аудио-кнопки не найден, выполняем тап по слоту аудио...');
    await tapPoint(driver, Math.round(width * 0.365), Math.round(height * 0.845));
  }
  await new Promise(r => setTimeout(r, 2000));

  // 3. Search for curated CS2 audio track
  const searchQuery = pickRandomCs2SearchQuery();
  context.log('info', `[AudioCurator] 🔍 Выполняем точечный поиск трека по нишевому запросу: "${searchQuery}"...`);

  const searchFieldSelector = await firstDisplayedSelector(driver, [
    '-ios predicate string:(type == "XCUIElementTypeSearchField" OR type == "XCUIElementTypeTextField") AND visible == 1',
    '~search-field',
    '~Поиск музыки',
    '~Search music',
  ]);

  if (searchFieldSelector) {
    const searchField = await driver.$(searchFieldSelector);
    await clickDisplayed(driver, searchFieldSelector, 3_000).catch(() => {});
    await new Promise(r => setTimeout(r, 600));

    // Clear and type the search term
    await searchField.setValue(searchQuery).catch(async () => {
      for (const ch of searchQuery) {
        await driver.keys([ch]);
        await new Promise(r => setTimeout(r, 60));
      }
    });

    // Tap Search on keyboard
    await driver.keys(['\n']).catch(() => {});
    await new Promise(r => setTimeout(r, 2500));

    // 4. Select top track from search results
    const trackCell = await firstDisplayedSelector(driver, [
      '-ios class chain:**/XCUIElementTypeTable/**/XCUIElementTypeCell[`visible == 1`][1]',
      '-ios class chain:**/XCUIElementTypeCollectionView/**/XCUIElementTypeCell[`visible == 1`][1]',
      '-ios predicate string:type == "XCUIElementTypeCell" AND visible == 1',
    ]);

    if (trackCell) {
      context.log('info', `[AudioCurator] 🎵 Выбираем трек из результатов поиска (${searchQuery}) -> ${trackCell}`);
      await clickDisplayed(driver, trackCell, 4_000);
      await new Promise(r => setTimeout(r, 1500));

      // 5. Confirm audio selection (tap "Готово" / "Done")
      const doneBtn = await firstDisplayedSelector(driver, [
        '~Done',
        '~Готово',
        '~done-button',
        '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Done" OR label == "Done" OR name == "Готово" OR label == "Готово") AND visible == 1',
      ]);
      if (doneBtn) {
        context.log('info', '[AudioCurator] Подтверждаем выбранный трек (Готово)...');
        await clickDisplayed(driver, doneBtn, 3_000);
      } else {
        // Top right Done coordinate fallback
        await tapPoint(driver, Math.round(width * 0.92), Math.round(height * 0.05));
      }
      await new Promise(r => setTimeout(r, 1800));

      await saveVisualQaScreenshot(context, 'publish_audio_curator', 'search_applied');
      return {
        applied: true,
        trackName: searchQuery,
        source: 'curated-search',
        details: `Successfully searched and applied CS2 track for query "${searchQuery}"`,
      };
    }
  }

  // If audio picker wasn't accessible or track couldn't be selected, continue without crashing
  context.log('warn', '[AudioCurator] ⚠️ Не удалось завершить выбор трека через поиск — сохраняем исходный звук ролика');
  return {
    applied: false,
    source: 'skipped',
    details: 'Audio search did not yield clickable track; preserved original audio',
  };
}
