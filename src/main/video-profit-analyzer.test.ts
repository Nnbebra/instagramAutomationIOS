import { describe, expect, it } from 'vitest';
import {
  parseMultiplierFromText,
  generateFallbackMultiplier,
  generateRandomSeconds,
  formatMultiplierString,
} from './video-profit-analyzer.js';

describe('video-profit-analyzer', () => {
  it('parses explicit profit phrases correctly', () => {
    const text1 = 'Congratulations! x7.2 profit achieved on this upgrade roll!';
    const res1 = parseMultiplierFromText(text1);
    expect(res1).not.toBeNull();
    expect(res1?.multiplier).toBe(7.2);
    expect(res1?.confidence).toBeGreaterThanOrEqual(90);

    const text2 = 'Top text says 4.2x profit in 6s';
    const res2 = parseMultiplierFromText(text2);
    expect(res2?.multiplier).toBe(4.2);

    const text3 = 'Huge win: 26x profit!';
    const res3 = parseMultiplierFromText(text3);
    expect(res3?.multiplier).toBe(26);

    const text4 = 'Incredible 57x profit in 7s';
    const res4 = parseMultiplierFromText(text4);
    expect(res4?.multiplier).toBe(57);
  });

  it('parses standalone multiplier and Russian Cyrillic х', () => {
    const text = 'WexBlood Upgrade: х6.2 Probability: 12.25%';
    const res = parseMultiplierFromText(text);
    expect(res).not.toBeNull();
    expect(res?.multiplier).toBe(6.2);

    const text2 = 'WexBlood: 25.24% x3.6 Analyzing probability..';
    const res2 = parseMultiplierFromText(text2);
    expect(res2?.multiplier).toBe(3.6);
  });

  it('calculates multiplier from initial and won item prices', () => {
    const text = 'Your Item: M4A1-S ($128.34) -> Won Item: Driver Gloves ($672.81)';
    const res = parseMultiplierFromText(text);
    expect(res).not.toBeNull();
    // 672.81 / 128.34 = 5.242 -> 5.2
    expect(res?.multiplier).toBe(5.2);

    // Ursus knife -> Bayonet from IMG_2672.MOV
    const text2 = 'Item Price: $72.05 ... Target Price: $256.99';
    const res2 = parseMultiplierFromText(text2);
    expect(res2).not.toBeNull();
    expect(res2?.multiplier).toBe(3.6);
  });

  it('prioritizes real multiplier over static UI buttons 2x/5x/10x', () => {
    const textWithStaticButtons = 'Choose multiplier: 1.5X 2X 5X 10X ... Upgrade Item: 3.6x Price: $256.99 Balance: $72.05';
    const res = parseMultiplierFromText(textWithStaticButtons);
    expect(res).not.toBeNull();
    expect(res?.multiplier).toBe(3.6);
  });

  it('detects 50x profit on large upgrade', () => {
    const text = 'Balance: $10.00 ... Target Won: $500.00 x50';
    const res = parseMultiplierFromText(text);
    expect(res).not.toBeNull();
    expect(res?.multiplier).toBe(50);
  });

  it('generates random seconds between 4 and 15 inclusive', () => {
    for (let i = 0; i < 50; i++) {
      const s = generateRandomSeconds(4, 15);
      expect(s).toBeGreaterThanOrEqual(4);
      expect(s).toBeLessThanOrEqual(15);
      expect(Number.isInteger(s)).toBe(true);
    }
  });

  it('formats multiplier correctly', () => {
    expect(formatMultiplierString(7)).toBe('7x');
    expect(formatMultiplierString(7.0)).toBe('7x');
    expect(formatMultiplierString(4.2)).toBe('4.2x');
    expect(formatMultiplierString(3.6)).toBe('3.6x');
    expect(formatMultiplierString(6.24)).toBe('6.2x');
    expect(formatMultiplierString(50)).toBe('50x');
    expect(formatMultiplierString(57)).toBe('57x');
    expect(formatMultiplierString(50.3)).toBe('50x');
  });

  it('generates realistic fallback multiplier within bounds', () => {
    for (let i = 0; i < 20; i++) {
      const m = generateFallbackMultiplier(3.2, 8.5);
      expect(m).toBeGreaterThanOrEqual(3.2);
      expect(m).toBeLessThanOrEqual(8.5);
    }
  });
});
