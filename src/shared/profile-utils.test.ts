import { describe, expect, it } from 'vitest';
import {
  extractProfileFromSelector,
  normalizeProfileIdFromLabel,
  profilesToSelectors,
  selectorsToProfiles,
  validProfiles,
} from './profile-utils.js';

describe('profile-utils', () => {
  describe('extractProfileFromSelector', () => {
    it('extracts from Russian localized label', () => {
      expect(extractProfileFromSelector('Профиль (INSTAGRAM), wexblood67')).toBe('wexblood67');
      expect(extractProfileFromSelector('Профиль (INSTAGRAM), celestelle40, 12 публикаций')).toBe('celestelle40');
      expect(extractProfileFromSelector('Профиль, softdreamer68')).toBe('softdreamer68');
    });

    it('extracts from English localized label', () => {
      expect(extractProfileFromSelector('Profile (INSTAGRAM), wexblood67')).toBe('wexblood67');
      expect(extractProfileFromSelector('Profile (INSTAGRAM), celestelle40, 12 posts')).toBe('celestelle40');
      expect(extractProfileFromSelector('Profile, softdreamer68')).toBe('softdreamer68');
    });

    it('extracts from Meta Accounts Center drawer format with notifications or likes count', () => {
      expect(extractProfileFromSelector('INSTAGRAM profile, wexblood227')).toBe('wexblood227');
      expect(extractProfileFromSelector('INSTAGRAM profile, wexblood2242, 2 notifications')).toBe('wexblood2242');
      expect(extractProfileFromSelector('INSTAGRAM profile, celestelle40, 1 like and 3 more')).toBe('celestelle40');
      expect(extractProfileFromSelector('INSTAGRAM profile, dollface6381, 1 notification')).toBe('dollface6381');
    });

    it('extracts from iOS predicate strings with Russian or English names', () => {
      const predRu = '-ios predicate string:type == "XCUIElementTypeButton" AND name BEGINSWITH "Профиль (INSTAGRAM), wexblood67"';
      expect(extractProfileFromSelector(predRu)).toBe('wexblood67');

      const predEn = '-ios predicate string:type == "XCUIElementTypeButton" AND name BEGINSWITH "Profile (INSTAGRAM), wexblood007"';
      expect(extractProfileFromSelector(predEn)).toBe('wexblood007');

      const predMeta = '-ios predicate string:type == "XCUIElementTypeButton" AND name BEGINSWITH "INSTAGRAM profile, wexblood2242"';
      expect(extractProfileFromSelector(predMeta)).toBe('wexblood2242');

      const predContains = '-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "wexblood6767" OR label CONTAINS[c] "wexblood6767")';
      expect(extractProfileFromSelector(predContains)).toBe('wexblood6767');
    });

    it('extracts from profile photo tray labels', () => {
      expect(extractProfileFromSelector('wexblood67. Фото профиля')).toBe('wexblood67');
      expect(extractProfileFromSelector('celestelle40. Profile photo')).toBe('celestelle40');
      expect(extractProfileFromSelector('celestelle40. Profile picture')).toBe('celestelle40');
    });

    it('extracts from raw handles with or without @', () => {
      expect(extractProfileFromSelector('@wexbloodsoftware1')).toBe('wexbloodsoftware1');
      expect(extractProfileFromSelector('wexbloodsoftware1')).toBe('wexbloodsoftware1');
    });

    it('never returns raw predicate string or system keywords', () => {
      expect(extractProfileFromSelector('-ios predicate string:type == "XCUIElementTypeButton"')).toBeNull();
      expect(extractProfileFromSelector('instagram')).toBeNull();
      expect(extractProfileFromSelector('button')).toBeNull();
      expect(extractProfileFromSelector('Add Instagram Account')).toBeNull();
      expect(extractProfileFromSelector('Go to Meta Account settings')).toBeNull();
      expect(extractProfileFromSelector('Photo by wexblood227')).toBeNull();
      expect(extractProfileFromSelector('media-thumbnail-cell')).toBeNull();
      expect(extractProfileFromSelector('')).toBeNull();
      expect(extractProfileFromSelector(undefined)).toBeNull();
    });
  });

  describe('selectorsToProfiles', () => {
    it('converts mixed selector array to clean unique handles', () => {
      const selectors = [
        'Профиль (INSTAGRAM), wexblood67',
        'Profile (INSTAGRAM), wexblood007',
        '-ios predicate string:type == "XCUIElementTypeButton" AND name BEGINSWITH "Профиль (INSTAGRAM), wexblood67"',
        '@wexbloodsoftware1',
        '-ios predicate string:type == "XCUIElementTypeButton"', // invalid
      ];
      expect(selectorsToProfiles(selectors)).toEqual([
        'wexblood67',
        'wexblood007',
        'wexbloodsoftware1',
      ]);
    });
  });

  describe('normalizeProfileIdFromLabel', () => {
    it('normalizes Russian and English labels cleanly', () => {
      expect(normalizeProfileIdFromLabel('Профиль (INSTAGRAM), wexblood67')).toBe('wexblood67');
      expect(normalizeProfileIdFromLabel('Profile (INSTAGRAM), wexblood007, 5 posts')).toBe('wexblood007');
      expect(normalizeProfileIdFromLabel('celestelle40, 12 публикаций')).toBe('celestelle40');
    });
  });

  describe('validProfiles and profilesToSelectors', () => {
    it('extracts valid handles from multiline text and creates safe selectors', () => {
      const text = `
        @wexblood67
        wexblood007
        @wexblood67
        invalid profile with spaces!
        celestelle40
      `;
      const handles = validProfiles(text);
      expect(handles).toEqual(['wexblood67', 'wexblood007', 'celestelle40']);

      const selectors = profilesToSelectors(handles);
      expect(selectors.length).toBe(3);
      expect(selectors[0]).toContain('wexblood67');
      expect(selectors[0]).toContain('Profile (INSTAGRAM)');
      expect(selectors[0]).toContain('Профиль (INSTAGRAM)');
    });
  });
});
