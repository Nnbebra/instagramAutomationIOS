import { describe, expect, it } from 'vitest';
import { localReelInsightsBack } from './account-switcher.js';

describe('local Reel insights recovery', () => {
  const back = '<XCUIElementTypeButton name="BackButton" label="Back" enabled="true" visible="true" x="20" y="44" width="44" height="44"/>';
  const title = '<XCUIElementTypeStaticText name="Reel insights" label="Reel insights" visible="true"/>';
  it('only selects the unique Back button on the identified insights screen', () => {
    expect(localReelInsightsBack(`<root>${title}${back}</root>`)?.x).toBe(20);
    expect(localReelInsightsBack(`<root>${back}</root>`)).toBeNull();
    expect(localReelInsightsBack(`<root>${title}${back}${back}</root>`)).toBeNull();
    expect(localReelInsightsBack(`<root>${title}${back}<XCUIElementTypeAlert visible="true"/></root>`)).toBeNull();
  });
});
