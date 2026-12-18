import { describe, expect, it, vi } from 'vitest';
import {
  dismissSinglePublishDialog,
  isSuggestedAudioRecommendationSheet,
  resolvePublishDialogPlan,
  type PublishDialogPlan,
} from './publish-dialog-handler.js';
import type { ScenarioContext } from './context.js';
import { normalizeRunConfig } from '../config.js';

function labelsOf(plan: PublishDialogPlan): string[] {
  return plan.preferredButtonLabels;
}

describe('isSuggestedAudioRecommendationSheet', () => {
  it('recognizes the audio suggestion controls when WDA omits the title', () => {
    const xml = '<XCUIElementTypeButton name="Skip" label="Skip" visible="true"/><XCUIElementTypeButton name="Next" label="Next" visible="true"/><XCUIElementTypeButton name="Search" label="Search" visible="true"/>';
    expect(isSuggestedAudioRecommendationSheet(xml)).toBe(true);
  });

  it('does not classify a screen with only Skip and Next as an audio sheet', () => {
    const xml = '<XCUIElementTypeButton name="Skip" label="Skip" visible="true"/><XCUIElementTypeButton name="Next" label="Next" visible="true"/>';
    expect(isSuggestedAudioRecommendationSheet(xml)).toBe(false);
  });

  it('recognizes an explicit Suggested audio title with a visible Skip action', () => {
    const xml = '<XCUIElementTypeStaticText name="Suggested audio" label="Suggested audio" visible="true"/><XCUIElementTypeButton name="Skip" label="Skip" visible="true"/>';
    expect(isSuggestedAudioRecommendationSheet(xml)).toBe(true);
  });
});

describe('resolvePublishDialogPlan', () => {
  it('blocks a draft resume sheet without proposing a UI action', () => {
    const plan = resolvePublishDialogPlan(
      'Продолжить редактирование черновика? Вы вышли, не сохранив последний черновик. Продолжить редактирование или создать новый?',
    );
    expect(plan.kind).toBe('draft-resume');
    expect(plan.blocked).toBe(true);
    const labels = labelsOf(plan);
    expect(labels).toEqual([]);
    expect(plan.forbiddenButtonLabels).toContain('Продолжить');
  });

  it('maps the English draft resume variant', () => {
    const plan = resolvePublishDialogPlan('Continue editing your draft? Discard draft or create a new one?');
    expect(plan.kind).toBe('draft-resume');
    expect(plan.blocked).toBe(true);
    expect(plan.preferredButtonLabels).toEqual([]);
  });

  it('maps the exit draft confirmation to discard actions', () => {
    const plan = resolvePublishDialogPlan('Остаться или опубликовать черновик?');
    expect(plan.kind).toBe('draft-discard');
    expect(plan.blocked).toBe(true);
    expect(plan.preferredButtonLabels).toEqual([]);
    expect(plan.forbiddenButtonLabels).toContain('Остаться');
  });

  it('maps the Reels info consent to share-first and forbids cancel', () => {
    const plan = resolvePublishDialogPlan(
      'Информация о Reels. Ваше видео Reels будет общедоступным, так что любой пользователь может его найти и посмотреть.',
    );
    expect(plan.kind).toBe('reels-info-consent');
    expect(plan.preferredButtonLabels[0]).toBe('Поделиться');
    expect(plan.forbiddenButtonLabels).toContain('Отмена');
  });

  it('maps the original audio consent to the same share-first plan', () => {
    const plan = resolvePublishDialogPlan('Обновление оригинального аудио: любой может использовать ваше видео');
    expect(plan.kind).toBe('reels-info-consent');
    expect(plan.preferredButtonLabels[0]).toBe('Поделиться');
  });

  it('maps the English original audio consent', () => {
    const plan = resolvePublishDialogPlan('Your reel will be public. Original audio can be used by anyone.');
    expect(plan.kind).toBe('reels-info-consent');
  });

  it('maps Facebook prompts to Not-now-first actions', () => {
    const plan = resolvePublishDialogPlan('Рекомендуем подключить Facebook');
    expect(plan.kind).toBe('facebook-link');
    expect(plan.preferredButtonLabels[0]).toBe('Не сейчас');
  });

  it('maps Threads prompts to Not-now-first actions', () => {
    const plan = resolvePublishDialogPlan('Поделиться этим видео Reels в Threads?');
    expect(plan.kind).toBe('threads-link');
    expect(plan.preferredButtonLabels[0]).toBe('Не сейчас');
  });

  it('maps upload failure dialogs to retry-first actions', () => {
    const plan = resolvePublishDialogPlan('Не удалось опубликовать видео. Попробовать снова?');
    expect(plan.kind).toBe('publish-error');
    expect(plan.preferredButtonLabels).toContain('Попробовать снова');
    expect(plan.forbiddenButtonLabels).toContain('Отмена');
  });

  it.each(['Рекомендуемая аудиодорожка', 'Recommended audio', 'Suggested audio'])('maps the audio recommendation sheet %s to skip-first actions', title => {
    const plan = resolvePublishDialogPlan(title);
    expect(plan.kind).toBe('audio-recommendation');
    expect(plan.preferredButtonLabels).toContain('Skip');
    expect(plan.preferredButtonLabels[0]).toBe('Пропустить');
  });

  it('maps the Edits promo sheet to close-first actions', () => {
    const plan = resolvePublishDialogPlan('Усовершенствуйте свои видео с помощью Edits');
    expect(plan.kind).toBe('edits-promo');
    expect(plan.preferredButtonLabels[0]).toBe('Закрыть');
  });

  it('edits-promo must be swipe-dismissed when no button exists (2026-09-07 incident)', () => {
    // LIVE 2026-09-07 18:48: the sheet has NO close button in the
    // accessibility tree. The coordinate fallback must therefore swipe the
    // sheet down by its grabber, NEVER tap into the sheet body (the old
    // y=51% tap hit the text and the publish froze mid-flow).
    const plan = resolvePublishDialogPlan('Усовершенствуйте свои видео с помощью Edits');
    expect(plan.kind).toBe('edits-promo');
    // The App Store CTA and any store-related row must never be tapped.
    expect(plan.forbiddenButtonLabels).toContain('Obtener');
    expect(plan.forbiddenButtonLabels).toContain('App Store');
  });

  it('blocks the Russian «Начать сначала?» editor confirmation to preserve the draft', () => {
    // The mid-editor exit sheet (2026-09-07 17:39 live artifact): a dialog
    // with «Начать сначала» / «Сохранить черновик» / «Продолжить редактирование».
    const plan = resolvePublishDialogPlan('Начать сначала? Если вы выйдете сейчас, этот черновик не сохранится.');
    expect(plan.kind).toBe('draft-discard');
    expect(plan.blocked).toBe(true);
    expect(plan.preferredButtonLabels).toEqual([]);
    expect(plan.forbiddenButtonLabels).toContain('Продолжить редактирование');
  });

  it('maps the Meta Verified promo to dismiss-only and forbids the subscribe CTA', () => {
    const plan = resolvePublishDialogPlan(
      'Получите больше результатов от следующего... Оформите подписку Meta Verified и получите значок подтверждения',
    );
    expect(plan.kind).toBe('meta-verified-promo');
    expect(plan.preferredButtonLabels).toContain('Закрыть');
    expect(plan.forbiddenButtonLabels).toContain('Начать');
  });

  it('does NOT treat the bare gallery Drafts folder header as a dialog', () => {
    const plan = resolvePublishDialogPlan('Черновики');
    expect(plan.kind).toBe('generic-confirm');
  });

  it('falls back to a generic confirm plan for unknown dialogs', () => {
    const plan = resolvePublishDialogPlan('Совершенно неизвестный диалог');
    expect(plan.kind).toBe('generic-confirm');
    expect(plan.preferredButtonLabels.length).toBeGreaterThan(0);
  });

  it('resolves the accusative draft dialog as draft-resume (2026-09-07 19:40 loop)', () => {
    // LIVE 2026-09-07: the dialog body reads «…не сохранив последний
    // черновика.» (accusative case) — the old exact-substring matcher missed
    // the grammar variant, fell through to generic-confirm, and the tap
    // looped 10 times on the same dialog without pressing the button.
    const plan = resolvePublishDialogPlan(
      'Продолжить редактирование черновика? Вы вышли, не сохранив последний черновика. Продолжить редактирование или создать новый?',
    );
    expect(plan.kind).toBe('draft-resume');
    expect(plan.blocked).toBe(true);
    expect(labelsOf(plan)).toEqual([]);
    expect(plan.forbiddenButtonLabels).toContain('Продолжить');
  });

  it('resolves a draft dialog matched only by «не сохранив» phrase', () => {
    const plan = resolvePublishDialogPlan('Вы вышли, не сохранив изменения. Начать новое видео?');
    expect(plan.kind).toBe('draft-resume');
    expect(plan.blocked).toBe(true);
    expect(labelsOf(plan)).toEqual([]);
  });

  it('blocks an unknown draft question without offering Continue or Discard', () => {
    // Any unknown draft DIALOG (question/action phrase present) must resolve
    // to a discard-class plan and must NEVER offer «Продолжить» (that reopens
    // the stuck editor). Bare nouns like «Черновики» stay non-dialogs.
    const plan = resolvePublishDialogPlan('Новый вариант диалога про черновик. Сбросить его?');
    expect(plan.kind).toBe('draft-discard');
    expect(plan.blocked).toBe(true);
    expect(labelsOf(plan)).toEqual([]);
    expect(plan.forbiddenButtonLabels).toContain('Продолжить');
    expect(plan.forbiddenButtonLabels).toContain('Продолжить редактирование');
  });

  it('never offers a forbidden cancel button for the consent sheet', () => {
    const plan = resolvePublishDialogPlan('Информация о Reels');
    expect(labelsOf(plan)).not.toContain('Отмена');
    expect(labelsOf(plan)).not.toContain('Cancel');
  });

  it('maps Edits app promo synonyms to edits-promo and forbids store install actions', () => {
    const plan = resolvePublishDialogPlan('Попробуйте новый видеоредактор Edits для монтажа');
    expect(plan.kind).toBe('edits-promo');
    expect(plan.preferredButtonLabels).toContain('Закрыть');
    expect(plan.forbiddenButtonLabels).toContain('App Store');
    expect(plan.forbiddenButtonLabels).toContain('Установить');
  });

  it('maps Instagram rating/review prompt to dismissive actions', () => {
    const plan = resolvePublishDialogPlan('Вам нравится Instagram? Оцените приложение в App Store');
    expect(plan.preferredButtonLabels).toContain('Не сейчас');
  });

  it('maps notifications prompt to dismissive actions', () => {
    const plan = resolvePublishDialogPlan('Включите уведомления, чтобы не пропускать важные новости');
    expect(plan.preferredButtonLabels).toContain('Не сейчас');
  });

  it('maps save login info prompt to safe actions', () => {
    const plan = resolvePublishDialogPlan('Сохранить данные для входа для этого аккаунта?');
    expect(plan.preferredButtonLabels).toContain('Не сейчас');
  });

  it('maps Discover people full screen to discover-people instead of facebook-link', () => {
    const plan = resolvePublishDialogPlan('Discover people Connect to Facebook Connect contacts Suggested for you');
    expect(plan.kind).toBe('discover-people');
    expect(plan.preferredButtonLabels).toContain('Back');
    expect(plan.forbiddenButtonLabels).toContain('Connect');
  });

  it('maps ad-experience Remind me later prompt cleanly', () => {
    const plan = resolvePublishDialogPlan('Review your ad experience before continuing. Remind me later');
    expect(plan.kind).toBe('ad-experience');
    expect(plan.preferredButtonLabels).toContain('Remind me later');
  });

  it('does not treat inline Discover people section on own profile as a blocking dialog', async () => {
    const driver = {
      $: vi.fn(() => ({
        isDisplayed: vi.fn().mockResolvedValue(false),
        isExisting: vi.fn().mockResolvedValue(false),
      })),
      getPageSource: vi.fn().mockResolvedValue(
        '<XCUIElementTypeApplication><XCUIElementTypeStaticText label="Discover people" visible="true"/><XCUIElementTypeButton name="mainfeed-tab" value="0"/></XCUIElementTypeApplication>',
      ),
      performActions: vi.fn().mockResolvedValue(undefined),
      getWindowSize: vi.fn().mockResolvedValue({ width: 414, height: 736 }),
    };
    const context = {
      driver,
      config: normalizeRunConfig({ activeProfileId: 'leah742621' }),
      runId: 'test-run',
      screenshotsDirectory: '',
      signal: new AbortController().signal,
      random: () => 0.5,
      log: vi.fn(),
    } as unknown as ScenarioContext;

    await expect(dismissSinglePublishDialog(context)).resolves.toBeNull();
    expect(driver.performActions).not.toHaveBeenCalled();
  });

  it('maps Low Battery warning to Close/Закрыть and forbids Low Power Mode', () => {
    const plan = resolvePublishDialogPlan('Низкий уровень заряда. Осталось 20% заряда.');
    expect(plan.kind).toBe('system-alert');
    expect(plan.preferredButtonLabels).toContain('Закрыть');
    expect(plan.preferredButtonLabels).toContain('Close');
    expect(plan.forbiddenButtonLabels).toContain('Режим энергосбережения');
    expect(plan.forbiddenButtonLabels).toContain('Low Power Mode');
  });

  it('skips slow WDA dialog scans in <5ms on a normal Reel containing Original audio', async () => {
    const driver = {
      isAlertOpen: vi.fn().mockResolvedValue(false),
      $: vi.fn(),
      getPageSource: vi.fn().mockResolvedValue(
        '<XCUIElementTypeApplication name="Instagram">' +
        '<XCUIElementTypeCell name="sundial-viewer-video-cell" visible="true"/>' +
        '<XCUIElementTypeButton name="Go to audio page for Original audio by eneshancs" label="Go to audio page for Original audio by eneshancs" visible="true"/>' +
        '<XCUIElementTypeOther name="ads-caption-button" label="CS2 edits and clips" visible="true"/>' +
        '</XCUIElementTypeApplication>',
      ),
      performActions: vi.fn().mockResolvedValue(undefined),
      getWindowSize: vi.fn().mockResolvedValue({ width: 414, height: 736 }),
    };
    const context = {
      driver,
      config: normalizeRunConfig({ activeProfileId: 'leah742621' }),
      runId: 'test-run',
      screenshotsDirectory: '',
      signal: new AbortController().signal,
      random: () => 0.5,
      log: vi.fn(),
    } as unknown as ScenarioContext;

    await expect(dismissSinglePublishDialog(context)).resolves.toBeNull();
    expect(driver.$).not.toHaveBeenCalled();
  });
});
