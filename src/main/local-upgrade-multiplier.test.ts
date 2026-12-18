import { describe, expect, it } from 'vitest';
import { localUpgradeOverlays, readConfirmedLocalUpgrade } from './local-upgrade-multiplier.js';

const frame = (time: number, labels: string[], angle = 0) => ({
  name: `${time}-${angle}.jpg`,
  width: 1080,
  height: 1920,
  lines: labels.map(text => ({ text, words: [{ text, x: 420, y: 920, w: 200, h: 46 }] })),
});

describe('local CS2 upgrade OCR', () => {
  it('uses the repeated gauge before the win and the corroborating stake and prize', () => {
    const result = readConfirmedLocalUpgrade([
      frame(4, ['$19.89', '$480.00', '13.78%', '5x']),
      frame(18, ['24.360%', '10x']), frame(20, ['24.360%', '$16.28']),
      frame(22, ['24.360%']), frame(23, ['UPGRADED']), frame(24, ['$73.48']),
    ]);
    expect(result).toMatchObject({ stake: 19.89, prize: 73.48, chance: 24.36, resultAt: 23 });
    expect(localUpgradeOverlays(result!)).toEqual({ topText: '3.7x Upgrade', bottomText: 'Brutal' });
  });

  it('rejects screen presets, a single timestamp seen from multiple angles and unconfirmed prices', () => {
    const single = [frame(21, ['$73.48', '20.590%', '5x', '$321.20']), frame(21, ['20.590%'], 22), frame(23, ['UPGRADED'])];
    expect(readConfirmedLocalUpgrade(single)).toBeNull();
    expect(readConfirmedLocalUpgrade([...single, frame(22, ['19.590%'])])).toBeNull();
    expect(readConfirmedLocalUpgrade([frame(20, ['$73.48', '20.590%']), frame(22, ['20.590%', '$480.00']), frame(23, ['UPGRADED'])])).toBeNull();
    expect(readConfirmedLocalUpgrade([...single, frame(22, ['20.590%'])])).toMatchObject({ stake: 73.48, prize: 321.20 });
  });
});
