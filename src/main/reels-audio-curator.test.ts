import { describe, expect, it } from 'vitest';
import {
  isCs2NicheAudio,
  pickRandomCs2SearchQuery,
  findMatchingRecommendedTrackInXml,
  CS2_NICHE_AUDIO_SEARCH_QUERIES,
  cs2AudioClipPace,
  rankLocalCs2AudioTracks,
  hasLocalTimelineTrack,
} from './reels-audio-curator.js';

describe('reels-audio-curator', () => {
  it('identifies CS2 niche audio keywords correctly', () => {
    expect(isCs2NicheAudio('Brazilian Phonk - Montagem Rave')).toBe(true);
    expect(isCs2NicheAudio('Kordhell - Murder in My Mind')).toBe(true);
    expect(isCs2NicheAudio('DVRST - Close Eyes (Slowed + Reverb)')).toBe(true);
    expect(isCs2NicheAudio('CS2 Fragmovie Theme Bass')).toBe(true);
    expect(isCs2NicheAudio('Drift Phonk 2026')).toBe(true);
    expect(isCs2NicheAudio('Taylor Swift - Love Story')).toBe(false);
    expect(isCs2NicheAudio('Ольга Бузова - Мало половин')).toBe(false);
  });

  it('picks valid CS2 search query from curated list', () => {
    for (let i = 0; i < 20; i++) {
      const q = pickRandomCs2SearchQuery();
      expect(CS2_NICHE_AUDIO_SEARCH_QUERIES).toContain(q);
    }
  });

  it('detects CS2 niche audio in recommended track XML', () => {
    const xmlWithMatch = `
      <XCUIElementTypeCell label="Brazilian Phonk Vol. 1" name="track-1" />
      <XCUIElementTypeCell label="Pop Hit 2026" name="track-2" />
    `;
    expect(findMatchingRecommendedTrackInXml(xmlWithMatch)).toBe('Brazilian Phonk Vol. 1');

    const xmlWithoutMatch = `
      <XCUIElementTypeCell label="Romantic Acoustic" name="track-1" />
      <XCUIElementTypeCell label="Lofi Morning Chill" name="track-2" />
    `;
    expect(findMatchingRecommendedTrackInXml(xmlWithoutMatch)).toBeNull();
  });

  it('ranks actual music rows for a short clip and rejects misleading or unusable results', () => {
    const row = (title: string, credit: string, y: number) => `<XCUIElementTypeCell name="music-browser-audio-track--1" x="0" y="${y}" width="414" height="60">
      <XCUIElementTypeButton label="${title}" x="72" y="${y + 11}" width="280" height="17"/>
      <XCUIElementTypeOther label="${credit}" x="72" y="${y + 31}" width="280" height="17"/>
      <XCUIElementTypeButton label="Save" x="374" y="${y + 18}" width="24" height="24"/>
    </XCUIElementTypeCell>`;
    const xml = [
      row('DRIFT PHONK, Explicit', 'DXXD · 1:47', 100),
      row('Original audio', 'a listener · 3:00', 160),
      row('CS2 Instrumental Sting', 'Short Clip · 0:05', 220),
      row('Drift Phonk (Slowed)', 'Example · 2:00', 280),
      row('Psycho Drift (Instrumental), Royalty free', 'Adam Griffith · 2:33', 340),
    ].join('');
    expect(cs2AudioClipPace({ durationSeconds: 6 })).toBe('fast');
    expect(rankLocalCs2AudioTracks(xml, { durationSeconds: 6 }).map(item => item.title.label))
      .toEqual(['Psycho Drift (Instrumental), Royalty free', 'Drift Phonk (Slowed)']);
  });

  it('ranks iOS 15 StaticText credit rows from iPhone 7 Plus Instagram music search', () => {
    const row = (title: string, credit: string, y: number) => `<XCUIElementTypeCell name="music-browser-audio-track--1" x="0" y="${y}" width="414" height="60">
      <XCUIElementTypeButton label="${title}" x="72" y="${y + 11}" width="286" height="17"/>
      <XCUIElementTypeStaticText label="${credit}" x="72" y="${y + 32}" width="286" height="17"/>
      <XCUIElementTypeButton label="Save" x="374" y="${y + 18}" width="24" height="24"/>
    </XCUIElementTypeCell>`;
    const xml = [
      row('Jogadão', 'DJ Lseeis · 2:59', 442),
      row('Drift Skunk, Royalty free', 'Company Money · 3:05', 502),
      row('X-COOL! (Instrumental Slowed)', 'tienanh109, HDN, hailong140 · 2:14', 562),
      row('Original audio', 'bunjamotivation · 0:19', 622),
    ].join('');
    const ranked = rankLocalCs2AudioTracks(xml, { durationSeconds: 21 });
    expect(ranked.map(item => `${item.title.label} (${item.artist})`)).toEqual([
      'X-COOL! (Instrumental Slowed) (tienanh109, HDN, hailong140)',
      'Drift Skunk, Royalty free (Company Money)',
    ]);
  });

  it('requires the exact chosen title and artist on the applied timeline', () => {
    const xml = '<XCUIElementTypeScrollView name="project.timeline.audio.element.id" label="Edit audio track, Psycho Drift (Instrumental), Adam Griffith" x="146" y="689" width="268" height="45"/>';
    expect(hasLocalTimelineTrack(xml, 'Psycho Drift (Instrumental), Royalty free', 'Adam Griffith')).toBe(true);
    expect(hasLocalTimelineTrack(xml, 'Psycho Drift (Instrumental), Royalty free', 'Someone Else')).toBe(false);

    const ios15Xml = '<XCUIElementTypeScrollView name="audio-track-1193104275637277" label="Edit audio track, Psycho Drift (Instrumental), Adam Griffith" x="186" y="537" width="527" height="36"/>';
    expect(hasLocalTimelineTrack(ios15Xml, 'Psycho Drift (Instrumental), Royalty free', 'Adam Griffith')).toBe(true);
    expect(hasLocalTimelineTrack(ios15Xml, 'Psycho Drift (Instrumental), Royalty free', 'Someone Else')).toBe(false);
  });
});
