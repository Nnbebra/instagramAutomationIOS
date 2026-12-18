import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  detectLocalVisionEndpoint,
  resetVisionEndpointCache,
  verifyWithDomHeuristics,
  verifyPublishActionWithVision,
  verifyOverlayBadgeWithLocalAi,
  type PublishStep,
} from './vision-publish-verifier.js';
import type { ScenarioContext } from './scenarios/context.js';

describe('vision-publish-verifier', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    resetVisionEndpointCache();
    delete process.env.LOCAL_AI_VISION_URL;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    resetVisionEndpointCache();
    vi.restoreAllMocks();
  });

  describe('detectLocalVisionEndpoint', () => {
    it('detects Ollama with vision model when running', async () => {
      globalThis.fetch = vi.fn(async (url: string | URL | Request) => {
        if (String(url).includes('11434')) {
          return new Response(
            JSON.stringify({
              models: [{ name: 'llava:latest', details: { families: ['clip'] } }],
            }),
            { status: 200 },
          );
        }
        throw new Error('Not reachable');
      }) as unknown as typeof fetch;

      const endpoint = await detectLocalVisionEndpoint();
      expect(endpoint).not.toBeNull();
      expect(endpoint?.type).toBe('ollama');
      expect(endpoint?.model).toBe('llava:latest');
    });

    it('returns null when no local AI server is active', async () => {
      globalThis.fetch = vi.fn(async () => {
        throw new Error('ECONNREFUSED');
      }) as unknown as typeof fetch;

      const endpoint = await detectLocalVisionEndpoint();
      expect(endpoint).toBeNull();
    });

    it('respects LOCAL_AI_VISION_URL environment variable', async () => {
      process.env.LOCAL_AI_VISION_URL = 'http://192.168.1.50:8000/v1/chat/completions';
      process.env.LOCAL_AI_VISION_MODEL = 'qwen2-vl-7b';

      const endpoint = await detectLocalVisionEndpoint();
      expect(endpoint).not.toBeNull();
      expect(endpoint?.url).toBe('http://192.168.1.50:8000/v1/chat/completions');
      expect(endpoint?.model).toBe('qwen2-vl-7b');
    });
  });

  describe('verifyWithDomHeuristics', () => {
    it('verifies gallery_opened when gallery cells are present', () => {
      const xml = '<XCUIElementTypeCell name="gallery-video-cell-1" label="0:25"/><XCUIElementTypeButton name="Далее"/>';
      const result = verifyWithDomHeuristics('gallery_opened', xml);
      expect(result.verified).toBe(true);
      expect(result.provider).toBe('heuristic-dom');
      expect(result.confidence).toBeGreaterThanOrEqual(90);
    });

    it('rejects gallery_opened when on springBoard or alert', () => {
      const xml = '<XCUIElementTypeApplication name="SpringBoard"/>';
      const result = verifyWithDomHeuristics('gallery_opened', xml);
      expect(result.verified).toBe(false);
    });

    it('verifies editor_opened when editing tools are exposed', () => {
      const xml = '<XCUIElementTypeButton name="sundial-right-chevron-далее-button"/><XCUIElementTypeButton name="text-entry-button"/>';
      const result = verifyWithDomHeuristics('editor_opened', xml);
      expect(result.verified).toBe(true);
      expect(result.confidence).toBeGreaterThanOrEqual(90);
    });

    it('verifies share_screen when caption input and share button are present', () => {
      const xml = '<XCUIElementTypeTextView name="caption-cell-text-view"/><XCUIElementTypeButton name="Поделиться"/>';
      const result = verifyWithDomHeuristics('share_screen', xml);
      expect(result.verified).toBe(true);
      expect(result.confidence).toBeGreaterThanOrEqual(95);
    });

    it('verifies profile_confirmed when profile tab is active', () => {
      const xml = '<XCUIElementTypeButton name="user-switch-title-button" label="softdreamer68"/><XCUIElementTypeButton name="profile-tab"/>';
      const result = verifyWithDomHeuristics('profile_confirmed', xml);
      expect(result.verified).toBe(true);
      expect(result.confidence).toBeGreaterThanOrEqual(90);
    });
  });

  describe('verifyPublishActionWithVision integration', () => {
    it('executes full verification pipeline seamlessly with fallback', async () => {
      const logs: Array<[string, string]> = [];
      const mockContext = {
        driver: {
          takeScreenshot: vi.fn(async () => 'fake-base64'),
          getPageSource: vi.fn(async () => '<XCUIElementTypeCell name="gallery-video-cell-1"/>'),
        },
        log: (level: string, msg: string) => logs.push([level, msg]),
      } as unknown as ScenarioContext;

      // Mock fetch failing so it hits heuristic-dom fallback
      globalThis.fetch = vi.fn(async () => {
        throw new Error('No local AI');
      }) as unknown as typeof fetch;

      const res = await verifyPublishActionWithVision(mockContext, 'gallery_opened');
      expect(res.verified).toBe(true);
      expect(res.provider).toBe('heuristic-dom');
      expect(logs.some(([_, msg]) => msg.includes('Подтверждено'))).toBe(true);
    });
  });

  describe('verifyOverlayBadgeWithLocalAi', () => {
    it('verifies outline badge using local vision neural network when running', async () => {
      globalThis.fetch = vi.fn(async (url: string | URL | Request) => {
        const u = String(url);
        if (u.includes('11434/api/tags')) {
          return new Response(
            JSON.stringify({ models: [{ name: 'llava:latest', details: { families: ['clip'] } }] }),
            { status: 200 },
          );
        }
        if (u.includes('11434/api/chat')) {
          return new Response(
            JSON.stringify({
              message: {
                content: JSON.stringify({
                  verified: true,
                  confidence: 96,
                  explanation: 'White rounded rectangle background badge with black text Brutal is clearly visible',
                }),
              },
            }),
            { status: 200 },
          );
        }
        throw new Error('Unexpected URL');
      }) as unknown as typeof fetch;

      const mockContext = {
        log: vi.fn(),
      } as unknown as ScenarioContext;

      const res = await verifyOverlayBadgeWithLocalAi(mockContext, 'mock-image-base64');
      expect(res.verified).toBe(true);
      expect(res.provider).toBe('local-vision');
      expect(res.confidence).toBe(96);
      expect(res.explanation).toContain('White rounded rectangle');
    });

    it('falls back to XML deterministic heuristic when local AI is offline', async () => {
      globalThis.fetch = vi.fn(async () => {
        throw new Error('Ollama offline');
      }) as unknown as typeof fetch;

      const mockContext = {
        log: vi.fn(),
      } as unknown as ScenarioContext;

      const xml = '<XCUIElementTypeButton name="Инвертированный контур, "/><XCUIElementTypeTextView value="Brutal"/>';
      const res = await verifyOverlayBadgeWithLocalAi(mockContext, null, xml);
      expect(res.verified).toBe(true);
      expect(res.provider).toBe('deterministic-xml-heuristic');
      expect(res.confidence).toBe(95);
    });

    it('returns verified=false when outline is default and not inverted', async () => {
      globalThis.fetch = vi.fn(async () => {
        throw new Error('Ollama offline');
      }) as unknown as typeof fetch;

      const mockContext = {
        log: vi.fn(),
      } as unknown as ScenarioContext;

      const xml = '<XCUIElementTypeButton name="Контур по умолчанию, "/><XCUIElementTypeTextView value="Brutal"/>';
      const res = await verifyOverlayBadgeWithLocalAi(mockContext, null, xml);
      expect(res.verified).toBe(false);
      expect(res.provider).toBe('deterministic-xml-heuristic');
    });
  });
});

