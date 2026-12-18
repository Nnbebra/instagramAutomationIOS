import { describe, expect, it, vi } from 'vitest';
import { dismissSinglePublishDialog, verifyReelPublishedOnProfile, PublishVerificationError } from './publish-dialog-handler.js';
import type { ScenarioContext } from './context.js';

/**
 * Mock driver emulating the two field-failure screens captured in
 * test-results/live-run-2026-08-27 artifacts:
 * 1. "Продолжить редактирование черновика?" sheet
 * 2. "Информация о Reels" consent sheet with Поделиться/Отмена
 */
function createMockDriver(options: {
  dialogText?: string | null;
  visibleButtons?: string[];
  shareScreenVisible?: boolean;
  gridLabels?: string[];
}) {
  const tappedButtons: string[] = [];
  const tappedPoints: Array<{ x: number; y: number }> = [];

  const isDialogSelector = (selector: string): boolean =>
    Boolean(options.dialogText) && (
      selector.includes('черновик')
      || selector.includes('Информация о Reels')
      || selector.includes('Начать новое')
      || selector.includes('Сбросить')
      || selector.includes('Draft')
      || selector.includes('Discard')
      || selector.includes('оригинального аудио')
      || selector.includes('общедоступным')
    );

  const elementFor = (selector: string) => ({
    isDisplayed: async (): Promise<boolean> => {
      if (selector.includes('XCUIElementTypeAlert')) return false;
      if (isDialogSelector(selector)) return true;
      if (options.shareScreenVisible && selector.includes('share')) return true;
      return false;
    },
    isExisting: async (): Promise<boolean> => isDialogSelector(selector) || Boolean(options.shareScreenVisible && selector.includes('share')),
    getAttribute: async (attr: string): Promise<string> => {
      if (attr === 'label' || attr === 'name') return options.dialogText ?? '';
      return '';
    },
    click: async (): Promise<void> => {
      const match = /label == "([^"]+)"/u.exec(selector);
      if (match) tappedButtons.push(match[1]!);
    },
    getLocation: async () => ({ x: 100, y: 400 }),
    getSize: async () => ({ width: 200, height: 50 }),
    waitForDisplayed: async () => true,
    isEnabled: async () => true,
  });

  const driver: any = {
    tappedButtons,
    tappedPoints,
    $: vi.fn((selector: string) => Promise.resolve(elementFor(selector))),
    $$: vi.fn(async () => (options.gridLabels ?? []).map(label => ({
      getAttribute: vi.fn(async (attr: string) => (attr === 'label' ? label : '')),
    }))),
    // XML-sweep support (2026-09-08): grid verification now parses the page
    // source instead of per-cell getAttribute calls.
    getPageSource: vi.fn(async () => (options.gridLabels ?? [])
      .map(label => `<XCUIElementTypeCell name="${label}" label="${label}" visible="true" x="10" y="200" width="100" height="100"></XCUIElementTypeCell>`)
      .join('')),
    performActions: vi.fn(async (actions: any[]) => {
      const move = actions[0]?.actions?.find((a: any) => a.type === 'pointerMove');
      if (move) tappedPoints.push({ x: move.x, y: move.y });
    }),
    releaseActions: vi.fn(async () => {}),
    getWindowSize: vi.fn().mockResolvedValue({ width: 414, height: 736 }),
    getAlertText: vi.fn().mockResolvedValue(null),
    acceptAlert: vi.fn(async () => {}),
    dismissAlert: vi.fn(async () => {}),
    takeScreenshot: vi.fn().mockResolvedValue('base64'),
    saveScreenshot: vi.fn(async () => {}),
  };
  return driver;
}

function createContext(driver: any): { context: ScenarioContext; logs: string[] } {
  const logs: string[] = [];
  const context = {
    driver,
    config: { bundleId: 'com.burbn.instagram' },
    runId: 'test-run',
    screenshotsDirectory: '',
    signal: new AbortController().signal,
    random: () => 0.5,
    log: (level: string, message: string) => logs.push(`[${level}] ${message}`),
  } as unknown as ScenarioContext;
  return { context, logs };
}

describe('dismissSinglePublishDialog — field failure screens', () => {
  it('draft resume sheet: blocks publishing and preserves the draft without tapping either action', async () => {
    const driver = createMockDriver({
      dialogText: 'Продолжить редактирование черновика? Вы вышли, не сохранив последний черновик.',
      visibleButtons: ['Продолжить', 'Начать новое видео'],
    });
    const { context } = createContext(driver);

    await expect(dismissSinglePublishDialog(context)).rejects.toThrow(/draft was preserved/i);
    expect(driver.tappedButtons).toEqual([]);
    expect(driver.tappedPoints).toEqual([]);
  });

  it('reels info consent: primary button predicate excludes «Отмена»', async () => {
    const driver = createMockDriver({
      dialogText: 'Информация о Reels. Ваше видео Reels будет общедоступным.',
      visibleButtons: ['Поделиться', 'Отмена'],
    });
    const { context } = createContext(driver);

    const report = await dismissSinglePublishDialog(context);

    expect(report?.kind).toBe('reels-info-consent');
    const predicateCalls = driver.$.mock.calls.map((c: unknown[]) => c[0] as string);
    const buttonPredicate = predicateCalls.find((s: string) => s.includes('Поделиться'));
    expect(buttonPredicate).toBeTruthy();
    expect(buttonPredicate).toContain('NOT (name == "Отмена"');
  });

  it('consent coordinate fallback lands on the primary button row (85%), not the cancel row (92%)', async () => {
    const driver = createMockDriver({
      dialogText: 'Информация о Reels',
      visibleButtons: [], // no element buttons found -> coordinate fallback
    });
    const { context } = createContext(driver);

    await dismissSinglePublishDialog(context);

    expect(driver.tappedPoints.length).toBe(1);
    const { y } = driver.tappedPoints[0]!;
    // 736 * 0.85 = 625.6 -> the «Поделиться» row; NOT 736*0.94=691 («Отмена»).
    expect(y).toBe(Math.round(736 * 0.85));
  });

  it('returns null when no dialog is on screen', async () => {
    const driver = createMockDriver({ dialogText: null });
    const { context } = createContext(driver);
    const report = await dismissSinglePublishDialog(context);
    expect(report).toBeNull();
  });
});

describe('verifyReelPublishedOnProfile — ledger safety', () => {
  it('throws PublishVerificationError when the share screen is still visible', async () => {
    const driver = createMockDriver({ shareScreenVisible: true });
    const { context } = createContext(driver);

    await expect(
      verifyReelPublishedOnProfile(context, 'video-queue/IMG_2440.MOV'),
    ).rejects.toBeInstanceOf(PublishVerificationError);
  });

  it('does not confuse a matching filename string with proof of Reel content', async () => {
    const driver = createMockDriver({
      shareScreenVisible: false,
      gridLabels: ['IMG_2440', 'IMG_2439'],
    });
    const { context } = createContext(driver);

    await expect(
      verifyReelPublishedOnProfile(context, 'video-queue/IMG_2440.MOV'),
    ).rejects.toBeInstanceOf(PublishVerificationError);
  });

  it('does not treat a dismissed Share screen as proof when the grid scan is inconclusive', async () => {
    const driver = createMockDriver({
      shareScreenVisible: false,
      gridLabels: ['unrelated_cell'],
    });
    const { context } = createContext(driver);

    await expect(
      verifyReelPublishedOnProfile(context, 'video-queue/IMG_2440.MOV'),
    ).rejects.toBeInstanceOf(PublishVerificationError);
  });
});
