import { describe, it, expect } from 'vitest';
import {
  parseXmlNodes,
  findFirstVisibleNode,
  hasAnyVisibleText,
  isReelLikedInXml,
} from './fast-xml-index.js';

describe('FastXmlIndex', () => {
  const sampleXml = `
    <XCUIElementTypeApplication type="XCUIElementTypeApplication" name="Instagram" label="Instagram" visible="true" enabled="true" x="0" y="0" width="414" height="736">
      <XCUIElementTypeWindow type="XCUIElementTypeWindow" visible="true" enabled="true" x="0" y="0" width="414" height="736">
        <XCUIElementTypeButton type="XCUIElementTypeButton" name="like-button" label="Like" value="0" visible="true" enabled="true" x="350" y="400" width="44" height="44" />
        <XCUIElementTypeButton type="XCUIElementTypeButton" name="comment-button" label="Комментарии" visible="true" enabled="true" x="350" y="460" width="44" height="44" />
        <XCUIElementTypeStaticText type="XCUIElementTypeStaticText" name="author" label="valve_cs2 &amp; pro" visible="true" enabled="true" x="20" y="600" width="200" height="20" />
        <XCUIElementTypeAlert type="XCUIElementTypeAlert" name="Action Blocked" label="Действие заблокировано" visible="false" enabled="true" x="50" y="200" width="314" height="150" />
      </XCUIElementTypeWindow>
    </XCUIElementTypeApplication>
  `;

  it('parses nodes rapidly and calculates center coordinates', () => {
    const t0 = performance.now();
    const nodes = parseXmlNodes(sampleXml);
    const duration = performance.now() - t0;

    expect(duration).toBeLessThan(10);
    expect(nodes.length).toBe(6);

    const likeBtn = nodes.find((n) => n.name === 'like-button');
    expect(likeBtn).toBeDefined();
    expect(likeBtn?.centerX).toBe(372); // 350 + 22
    expect(likeBtn?.centerY).toBe(422); // 400 + 22
    expect(likeBtn?.visible).toBe(true);

    const authorText = nodes.find((n) => n.name === 'author');
    expect(authorText?.label).toBe('valve_cs2 & pro');
  });

  it('preserves WDA traits used to prove an explicitly selected picker tile', () => {
    const [selected] = parseXmlNodes('<XCUIElementTypeCell name="gallery-video-cell-0" traits="Button, Selected" visible="true" x="104" y="514" width="102" height="103"/>');
    expect(selected?.traits).toBe('Button, Selected');
  });

  it('filters visible nodes with findFirstVisibleNode', () => {
    const nodes = parseXmlNodes(sampleXml);
    const alert = findFirstVisibleNode(nodes, (n) => n.type === 'XCUIElementTypeAlert');
    expect(alert).toBeNull(); // Alert has visible="false"

    const commentBtn = findFirstVisibleNode(nodes, (n) => n.name === 'comment-button');
    expect(commentBtn).not.toBeNull();
    expect(commentBtn?.label).toBe('Комментарии');
  });

  it('detects text with hasAnyVisibleText', () => {
    const nodes = parseXmlNodes(sampleXml);
    const match = hasAnyVisibleText(nodes, ['valve_cs2', 'nonexistent']);
    expect(match).not.toBeNull();
    expect(match?.name).toBe('author');

    const noMatch = hasAnyVisibleText(nodes, ['Действие заблокировано']);
    // Alert is invisible, so it should not match visible text
    expect(noMatch).toBeNull();
  });

  it('detects liked state accurately in isReelLikedInXml', () => {
    const unlikedNodes = parseXmlNodes(sampleXml);
    expect(isReelLikedInXml(unlikedNodes, sampleXml)).toBe(false);

    const likedXml = sampleXml.replace('name="like-button" label="Like" value="0"', 'name="unlike-button" label="Unlike" value="1"');
    const likedNodes = parseXmlNodes(likedXml);
    expect(isReelLikedInXml(likedNodes, likedXml)).toBe(true);

    const likedRuXml = sampleXml.replace('label="Like"', 'label="Не нравится"');
    const likedRuNodes = parseXmlNodes(likedRuXml);
    expect(isReelLikedInXml(likedRuNodes, likedRuXml)).toBe(true);
  });
});
