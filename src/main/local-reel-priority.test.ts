import { describe, expect, it } from 'vitest';
import { inspectLocalReelPriority } from './local-reel-priority.js';

function reel(caption: string, extra = '') {
  return `<XCUIElementTypeWindow y="0" height="896">
    <XCUIElementTypeCell name="sundial-viewer-video-cell" y="0" height="813" visible="true">
      <XCUIElementTypeStaticText name="caption" label="${caption}" y="760" height="23" />
      ${extra}
    </XCUIElementTypeCell>
  </XCUIElementTypeWindow>`;
}

describe('local Reel priority', () => {
  it('requires both CS2 evidence and English caption text', () => {
    expect(inspectLocalReelPriority(reel('Watch this clean retake after the flash #counterstrike2')).tier).toBe('english-cs2');
    expect(inspectLocalReelPriority(reel('#cs2 #faceit #dust2')).reason).toBe('insufficient-text');
    expect(inspectLocalReelPriority(reel('Este es un video para los que juegan CS2')).reason).toBe('other-language');
    expect(inspectLocalReelPriority(reel('Как сыграть этот раунд в CS2 #clutch')).language).toBe('ru');
  });

  it('does not promote duplicate generic words, hidden captions or account names', () => {
    const extra = '<XCUIElementTypeStaticText visible="false" label="Watch this CS2 clutch" />'
      + '<XCUIElementTypeStaticText label="Check this CS2 play" y="886" height="22" />'
      + '<XCUIElementTypeButton name="faceitcs2" label="faceitcs2" />';
    expect(inspectLocalReelPriority(reel('How the steam valve works on this valve', extra)).tier).toBe('english-general');
  });

  it('recognizes independent map and gameplay evidence in natural English captions', () => {
    expect(inspectLocalReelPriority(reel('How the inferno lineup helped me clutch the retake')).tier).toBe('english-cs2');
    expect(inspectLocalReelPriority(reel('Insane AWP 1v4 clutch on Mirage!')).tier).toBe('english-cs2');
    expect(inspectLocalReelPriority(reel('Watch this insane deagle clip from donk')).tier).toBe('english-cs2');
    expect(inspectLocalReelPriority(reel('Watch this funny deagle clip from today')).tier).toBe('english-general');
    expect(inspectLocalReelPriority(reel('Watch this funny trick with the family')).tier).toBe('english-general');
  });
});
