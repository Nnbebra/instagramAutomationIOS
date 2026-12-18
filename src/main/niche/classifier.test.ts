import { describe, expect, it } from 'vitest';
import { NicheClassifierV2 } from './classifier.js';

describe('NicheClassifierV2', () => {
  const classifier = new NicheClassifierV2();

  it('classifies English CS2 video with s1mple and dust2 as english-cs2 (P1)', () => {
    const xml = `
      <XCUIElementTypeCell name="sundial-viewer-video-cell">
        <XCUIElementTypeStaticText name="author" label="s1mple_fanclub" />
        <XCUIElementTypeStaticText name="caption" label="Incredible clutch on dust2 by the goat! #cs2 #counterstrike" />
      </XCUIElementTypeCell>
    `;
    const verdict = classifier.classify(xml);
    expect(verdict.tier).toBe('english-cs2');
    expect(verdict.confidence).toBeGreaterThan(0.75);
    expect(verdict.coreMatches).toContain('cs2');
    expect(verdict.language.lang).toBe('en');
  });

  it('classifies Russian CS2 video as non-target with subType ru-cs2', () => {
    const xml = `
      <XCUIElementTypeCell name="sundial-viewer-video-cell">
        <XCUIElementTypeStaticText name="author" label="cs_russian" />
        <XCUIElementTypeStaticText name="caption" label="Невероятный клатч 1в5 на мираже в кс2! Ставь лайк если тоже играешь" />
      </XCUIElementTypeCell>
    `;
    const verdict = classifier.classify(xml);
    expect(verdict.tier).toBe('non-target');
    expect(verdict.subType).toBe('ru-cs2');
    expect(verdict.language.lang).toBe('ru');
  });

  it('flags unverified language when only compact handle matches without sentence', () => {
    const xml = `
      <XCUIElementTypeCell name="sundial-viewer-video-cell">
        <XCUIElementTypeStaticText name="author" label="cs2clipsdaily" />
      </XCUIElementTypeCell>
    `;
    const verdict = classifier.classify(xml);
    expect(verdict.tier).toBe('english-cs2');
    expect(verdict.languageUnverified).toBe(true);
  });

  it('classifies non-CS2 English video as english-general (P2)', () => {
    const xml = `
      <XCUIElementTypeCell name="sundial-viewer-video-cell">
        <XCUIElementTypeStaticText name="caption" label="Check out this funny cute golden retriever puppy playing in the rain!" />
      </XCUIElementTypeCell>
    `;
    const verdict = classifier.classify(xml);
    expect(verdict.tier).toBe('english-general');
  });
});
