import { describe, expect, it } from 'vitest';
import { DEFAULT_ETALON_CRITERIA, evaluateEtalonCompliance, scoreEtalonCompliance } from './stage3-etalon-verifier.js';

describe('stage3-etalon-verifier', () => {
  it('does not require or score an audio track', () => {
    expect(DEFAULT_ETALON_CRITERIA.requireAudioTrack).toBe(false);
    const xml = `
      <XCUIElementTypeStaticText label="7.2x profit in 6s" />
      <XCUIElementTypeStaticText label="Brutal." />
      <XCUIElementTypeButton label="Classic" />
      <XCUIElementTypeButton label="Инвертированный контур" />
    `;
    const result = evaluateEtalonCompliance(xml);
    expect(result.audioVerified).toBe(false);
    expect(result.discrepancies).not.toContain('Аудиодорожка не зафиксирована в состоянии экрана');
  });
  it('passes only when every required visual criterion is present and separated', () => {
    const all = { topTextFound: true, bottomTextFound: true, classicFontVerified: true,
      outlineBadgeVerified: true, verticalSeparationVerified: true };
    expect(scoreEtalonCompliance(all)).toEqual({ score: 100, passed: true });
    expect(scoreEtalonCompliance({ ...all, classicFontVerified: false })).toEqual({ score: 75, passed: false });
    expect(scoreEtalonCompliance({ ...all, outlineBadgeVerified: false })).toEqual({ score: 75, passed: false });
    expect(scoreEtalonCompliance({ ...all, verticalSeparationVerified: false })).toEqual({ score: 100, passed: false });
  });
  it('passes full etalon compliance when all criteria are met', () => {
    const xml = `
      <XCUIElementTypeStaticText label="7.2x profit in 6s" name="top-text" />
      <XCUIElementTypeStaticText label="Brutal." name="bottom-text" />
      <XCUIElementTypeButton label="Classic" name="font-selector" />
      <XCUIElementTypeButton label="Инвертированный контур" name="badge-button" />
      <XCUIElementTypeButton label="Brazilian Phonk (audio)" name="audio-info" />
    `;
    const res = evaluateEtalonCompliance(xml);
    expect(res.topTextFound).toBe(true);
    expect(res.topTextDetected).toBe('7.2x profit in 6s');
    expect(res.bottomTextFound).toBe(true);
    expect(res.bottomTextDetected).toBe('Brutal.');
    expect(res.classicFontVerified).toBe(true);
    expect(res.outlineBadgeVerified).toBe(true);
    expect(res.audioVerified).toBe(true);
    expect(res.discrepancies.length).toBe(0);
  });

  it('records discrepancies when texts or styles are missing', () => {
    const xml = `
      <XCUIElementTypeStaticText label="Just another video" />
    `;
    const res = evaluateEtalonCompliance(xml);
    expect(res.topTextFound).toBe(false);
    expect(res.bottomTextFound).toBe(false);
    expect(res.discrepancies.length).toBeGreaterThan(0);
  });

  it('handles variations like x6.2 profit in 7s and Brutal without dot', () => {
    const xml = `
      <XCUIElementTypeStaticText label="x6.2 profit in 7s" />
      <XCUIElementTypeStaticText label="Brutal" />
    `;
    const res = evaluateEtalonCompliance(xml);
    expect(res.topTextFound).toBe(true);
    expect(res.bottomTextFound).toBe(true);
  });

  it('extracts TextView bounding boxes and verifies vertical separation on the Reels preview canvas', () => {
    const xml = `
      <XCUIElementTypeButton name="add-audio-toolbar-button" label="Аудиодорожка" x="129" y="596" width="44" height="52"/>
      <XCUIElementTypeTextView value="3.6x profit in 9s" x="45" y="89" width="324" height="59"/>
      <XCUIElementTypeTextView value="Brutal." x="132" y="473" width="149" height="60"/>
    `;
    const res = evaluateEtalonCompliance(xml);
    expect(res.topTextFound).toBe(true);
    expect(res.bottomTextFound).toBe(true);
    expect(res.topBox).toEqual({ x: 45, y: 89, width: 324, height: 59 });
    expect(res.bottomBox).toEqual({ x: 132, y: 473, width: 149, height: 60 });
    expect(res.verticalSeparationVerified).toBe(true);
    expect(res.audioVerified).toBe(true);
  });

  it('flags vertical separation violation when top and bottom stickers overlap', () => {
    const xml = `
      <XCUIElementTypeTextView value="3.6x profit in 9s" x="45" y="200" width="324" height="59"/>
      <XCUIElementTypeTextView value="Brutal." x="132" y="210" width="149" height="60"/>
    `;
    const res = evaluateEtalonCompliance(xml);
    expect(res.verticalSeparationVerified).toBe(false);
    expect(res.discrepancies.some((d) => d.includes('Вертикальное разделение'))).toBe(true);
  });
});

