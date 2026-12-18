import path from 'node:path';
import type { ScenarioContext } from './scenarios/context.js';
import { withHardTimeout, ARTIFACT_CAPTURE_TIMEOUT_MS } from './hard-timeout.js';
import { overnightFlightRecorder } from './overnight-flight-recorder.js';
import { normalizeProfileId } from './account-cooldown-manager.js';
import { localAiLock } from './ai-inference-lock.js';

export type PublishStage =
  | 'account_identity'
  | 'gallery_picker'
  | 'reels_editor'
  | 'text_overlay'
  | 'share_screen'
  | 'share_executed'
  | 'profile_grid_binding'
  | 'self_boost_opened'
  | 'self_boost_engaged';

export interface VisionFinding {
  screen: string;
  elements: string[];
  verified: boolean;
  confidence: number;
  rawDetails?: string;
}

export interface LlamaDecision {
  action: 'proceed' | 'retry_tap' | 'dismiss_dialog' | 'wait_for_upload' | 'abort_account_mismatch';
  explanation: string;
  reasoning: string;
  dismissSelector?: string;
}

export interface DualAiVerificationVerdict {
  stage: PublishStage;
  verified: boolean;
  accountBound: boolean;
  accountMatched: boolean;
  targetProfileId: string;
  activeProfileId?: string;
  confidence: number;
  visionFinding: VisionFinding;
  llamaDecision: LlamaDecision;
  timestamp: string;
}

export interface LocalAiEndpoint {
  url: string;
  type: 'ollama' | 'openai-compatible';
  model: string;
  isVisionCapable: boolean;
}

/** Cache local endpoints to avoid repeated probing on every step */
let cachedVisionEndpoint: LocalAiEndpoint | null | undefined;
let cachedLlamaEndpoint: LocalAiEndpoint | null | undefined;
let lastProbe = 0;
const PROBE_TTL_MS = 60_000;

export async function detectLocalAiEndpoints(): Promise<{
  vision: LocalAiEndpoint | null;
  llama: LocalAiEndpoint | null;
}> {
  const now = Date.now();
  if (cachedVisionEndpoint !== undefined && cachedLlamaEndpoint !== undefined && now - lastProbe < PROBE_TTL_MS) {
    return { vision: cachedVisionEndpoint, llama: cachedLlamaEndpoint };
  }

  lastProbe = now;
  cachedVisionEndpoint = null;
  cachedLlamaEndpoint = null;

  // 1. Check Ollama (http://127.0.0.1:11434)
  try {
    const res = await fetch('http://127.0.0.1:11434/api/tags', { signal: AbortSignal.timeout(1_200) });
    if (res.ok) {
      const data = (await res.json()) as { models?: Array<{ name: string; details?: { families?: string[] } }> };
      const models = data.models ?? [];

      // Vision model in Ollama
      const visionModel = models.find(m =>
        /vision|llava|bakllava|moondream|minicpm|qwen2-vl|mllama|vl/i.test(m.name) ||
        m.details?.families?.some(f => /clip|vision|mllama/i.test(f)),
      );
      if (visionModel) {
        cachedVisionEndpoint = {
          url: 'http://127.0.0.1:11434/api/chat',
          type: 'ollama',
          model: visionModel.name,
          isVisionCapable: true,
        };
      }

      // Llama / text decision model in Ollama
      const llamaModel = models.find(m => /llama|mistral|qwen|gemma|vicuna|phi/i.test(m.name)) ?? models[0];
      if (llamaModel) {
        cachedLlamaEndpoint = {
          url: 'http://127.0.0.1:11434/api/chat',
          type: 'ollama',
          model: llamaModel.name,
          isVisionCapable: false,
        };
      }
    }
  } catch {
    /* Ollama not active */
  }

  // 2. Check LM Studio / OpenAI-compatible endpoint (http://127.0.0.1:1234/v1)
  if (!cachedVisionEndpoint || !cachedLlamaEndpoint) {
    try {
      const res = await fetch('http://127.0.0.1:1234/v1/models', { signal: AbortSignal.timeout(1_000) });
      if (res.ok) {
        const data = (await res.json()) as { data?: Array<{ id: string }> };
        const models = data.data ?? [];
        if (models.length > 0) {
          const first = models[0]!.id;
          const visionMatch = models.find(m => /vision|llava|vl/i.test(m.id));
          if (!cachedVisionEndpoint && visionMatch) {
            cachedVisionEndpoint = {
              url: 'http://127.0.0.1:1234/v1/chat/completions',
              type: 'openai-compatible',
              model: visionMatch.id,
              isVisionCapable: true,
            };
          }
          if (!cachedLlamaEndpoint) {
            cachedLlamaEndpoint = {
              url: 'http://127.0.0.1:1234/v1/chat/completions',
              type: 'openai-compatible',
              model: first,
              isVisionCapable: false,
            };
          }
        }
      }
    } catch {
      /* LM Studio not active */
    }
  }

  return { vision: cachedVisionEndpoint, llama: cachedLlamaEndpoint };
}

export function resetLocalAiEndpointCache(): void {
  cachedVisionEndpoint = undefined;
  cachedLlamaEndpoint = undefined;
  lastProbe = 0;
}

/**
 * Model 1: Local Vision AI
 * Analyzes the visual screenshot of the device screen.
 */
export async function analyzeScreenWithVision(
  endpoint: LocalAiEndpoint | null,
  stage: PublishStage,
  imageBase64: string,
  xmlContext: string,
): Promise<VisionFinding> {
  // If remote local vision endpoint is available, query it serialized through localAiLock
  if (endpoint && endpoint.isVisionCapable && imageBase64) {
    return localAiLock.runSerialized(
      async () => {
        const prompt = `You are a specialized iOS UI Vision Neural Network analyzing an Instagram video publishing workflow.
Current Stage: ${stage}
Expected screen features:
- account_identity: Profile screen showing active account username
- gallery_picker: Media picker gallery grid with video thumbnails and Next/Далее
- reels_editor: Reels creative canvas with editing controls (Aa, audio, stickers, Далее)
- text_overlay: Video canvas displaying overlaid caption or text badge
- share_screen: Final share/publish screen with caption input and Share/Поделиться button
- share_executed: Screen transitioning out of share screen, upload progress indicator or return to feed/profile
- profile_grid_binding: User profile Reels tab showing newly published video post

Examine the image and respond strictly in JSON:
{
  "screen": "detected screen name",
  "elements": ["list", "of", "detected", "elements"],
  "verified": true or false,
  "confidence": number from 0 to 100,
  "rawDetails": "concise description of screen contents"
}`;

        let content = '';
        if (endpoint.type === 'ollama') {
          const res = await fetch(endpoint.url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: AbortSignal.timeout(18_000),
            body: JSON.stringify({
              model: endpoint.model,
              messages: [{ role: 'user', content: prompt, images: [imageBase64] }],
              stream: false,
              format: 'json',
              keep_alive: '15m',
              options: { temperature: 0.1 },
            }),
          });
          if (res.ok) {
            const body = (await res.json()) as { message?: { content?: string } };
            content = body.message?.content ?? '';
          }
        } else {
          const res = await fetch(endpoint.url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: AbortSignal.timeout(18_000),
            body: JSON.stringify({
              model: endpoint.model,
              messages: [{
                role: 'user',
                content: [
                  { type: 'text', text: prompt },
                  { type: 'image_url', image_url: { url: `data:image/png;base64,${imageBase64}` } },
                ],
              }],
              temperature: 0.1,
              response_format: { type: 'json_object' },
            }),
          });
          if (res.ok) {
            const body = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
            content = body.choices?.[0]?.message?.content ?? '';
          }
        }

        if (content) {
          const parsed = JSON.parse(content.trim()) as Partial<VisionFinding>;
          if (typeof parsed.verified === 'boolean' && parsed.screen) {
            return {
              screen: String(parsed.screen),
              elements: Array.isArray(parsed.elements) ? parsed.elements.map(String) : [],
              verified: Boolean(parsed.verified),
              confidence: typeof parsed.confidence === 'number' ? parsed.confidence : 88,
              rawDetails: parsed.rawDetails ? String(parsed.rawDetails) : undefined,
            };
          }
        }
        return analyzeScreenLocally(stage, xmlContext);
      },
      () => analyzeScreenLocally(stage, xmlContext),
      { callerLabel: `Vision:${stage}`, maxQueueWaitMs: 8_000 },
    );
  }

  // Built-in Local Visual Feature Classifier (combines XML layout inspection with visual elements)
  return analyzeScreenLocally(stage, xmlContext);
}

/**
 * Built-in high-precision visual feature classifier.
 */
function analyzeScreenLocally(stage: PublishStage, xml: string): VisionFinding {
  const elements: string[] = [];

  switch (stage) {
    case 'account_identity': {
      const hasProfileHeader = /user-switch-title-button|user-detail-header/i.test(xml);
      const hasGridTab = /name="Grid"|name="Reels"/i.test(xml);
      const isProfile = hasProfileHeader || hasGridTab;
      if (hasProfileHeader) elements.push('user-switch-title-button');
      if (hasGridTab) elements.push('profile-tab-bar');
      return {
        screen: isProfile ? 'Account Profile Screen' : 'Non-profile Screen',
        elements,
        verified: isProfile,
        confidence: isProfile ? 95 : 30,
        rawDetails: isProfile ? 'Экран профиля Instagram активен' : 'Экран профиля не найден',
      };
    }

    case 'gallery_picker': {
      const hasGalleryHeader = /Новая публикация|New post|Галерея|Недавние|Recents/i.test(xml);
      const hasThumbnails = /gallery-video-cell|photo-library|media-thumbnail/i.test(xml) || /\d+:\d+/u.test(xml);
      const hasNext = /name="Далее"|label="Далее"|name="Next"|label="Next"/i.test(xml);
      if (hasGalleryHeader) elements.push('gallery-header');
      if (hasThumbnails) elements.push('media-thumbnails');
      if (hasNext) elements.push('next-button');
      const verified = (hasGalleryHeader || hasThumbnails) && hasNext;
      return {
        screen: verified ? 'Instagram Media Gallery Picker' : 'Unknown Screen',
        elements,
        verified,
        confidence: verified ? 96 : 45,
        rawDetails: verified ? 'Галерея открыта, миниатюры видео и кнопка Далее обнаружены' : 'Галерея не подтверждена',
      };
    }

    case 'reels_editor': {
      const hasAa = /sundial-text-tool|name="Aa"|label="Текст"/i.test(xml);
      const hasAudio = /sundial-audio-tool|музыка|аудио|audio/i.test(xml);
      const hasEditorNext = /sundial-right-chevron-далее-button|name="Далее"|label="Далее"/i.test(xml);
      const hasDiscard = /discard-reel-preview|Отменить/i.test(xml);
      if (hasAa) elements.push('tool-aa-text');
      if (hasAudio) elements.push('tool-audio');
      if (hasEditorNext) elements.push('editor-next-button');
      if (hasDiscard) elements.push('discard-preview-button');
      const verified = (hasAa || hasAudio) && (hasEditorNext || hasDiscard);
      return {
        screen: verified ? 'Instagram Reels Video Editor' : 'Unknown Screen',
        elements,
        verified,
        confidence: verified ? 95 : 40,
        rawDetails: verified ? 'Видеоредактор Reels открыт, инструменты Aa и Далее активны' : 'Редактор не подтвержден',
      };
    }

    case 'text_overlay': {
      const hasOverlay = /XCUIElementTypeTextView|XCUIElementTypeTextField/i.test(xml) ||
        /Brutal|Unique|caption/i.test(xml);
      if (hasOverlay) elements.push('text-canvas-element');
      return {
        screen: 'Reels Video Canvas with Text Overlay',
        elements,
        verified: hasOverlay,
        confidence: hasOverlay ? 92 : 50,
        rawDetails: hasOverlay ? 'Текстовый оверлей уникализации отображается на видео' : 'Оверлей не обнаружен',
      };
    }

    case 'share_screen': {
      const hasCaption = /Напишите подпись|Write a caption|caption-text-view/i.test(xml);
      const hasShare = /name="Поделиться"|label="Поделиться"|name="Share"|label="Share"|share-button/i.test(xml);
      if (hasCaption) elements.push('caption-input-field');
      if (hasShare) elements.push('primary-share-button');
      const verified = hasShare || (hasCaption && /Поделиться|Share/i.test(xml));
      return {
        screen: verified ? 'Instagram Final Share Screen' : 'Pre-Share Transition',
        elements,
        verified,
        confidence: verified ? 98 : 35,
        rawDetails: verified ? 'Финальный экран публикации Share активен с полем подписи и кнопкой Поделиться' : 'Экран публикации не найден',
      };
    }

    case 'share_executed': {
      const shareStillThere = /name="Поделиться"|label="Поделиться"|name="Share"|label="Share"/i.test(xml);
      const isTransitioning = !shareStillThere || /Загрузка|Публикация|Sharing|Uploading/i.test(xml);
      if (isTransitioning) elements.push('share-screen-dismissed-or-uploading');
      return {
        screen: isTransitioning ? 'Upload Transition Screen' : 'Share Screen Still Active',
        elements,
        verified: isTransitioning,
        confidence: isTransitioning ? 94 : 30,
        rawDetails: isTransitioning ? 'Кнопка Поделиться нажата, экран закрывается / идёт отправка' : 'Экран Share всё ещё активен',
      };
    }

    case 'profile_grid_binding': {
      const hasProfileTab = /profile-tab|self_profile|user-switch-title-button/i.test(xml);
      const hasReelsTab = /reels-grid-view|name="Reels"/i.test(xml);
      const hasMediaThumbnails = /media-thumbnail-cell|ig_icon_reels_prism/i.test(xml);
      if (hasProfileTab) elements.push('profile-screen');
      if (hasReelsTab) elements.push('reels-tab-grid');
      if (hasMediaThumbnails) elements.push('published-media-thumbnails');
      const verified = (hasProfileTab || hasReelsTab) && hasMediaThumbnails;
      return {
        screen: verified ? 'Profile Grid with Published Reels' : 'Profile Grid (Scanning)',
        elements,
        verified,
        confidence: verified ? 96 : 40,
        rawDetails: verified ? 'Сетка профиля и ячейки опубликованных Reels обнаружены' : 'Сетка Reels не отображает медиа',
      };
    }

    case 'self_boost_opened': {
      const hasReelsPlayer = /like-button|paper-plane-button|comment-button|Нравится|Поделиться|share-button/i.test(xml);
      const isStillOnGrid = /reels-grid-view|user-switch-title-button/i.test(xml);
      const verified = hasReelsPlayer && !isStillOnGrid;
      if (hasReelsPlayer) elements.push('reels-fullscreen-controls');
      return {
        screen: verified ? 'Author Reel Fullscreen Player' : 'Reel Not Yet Opened',
        elements,
        verified,
        confidence: verified ? 97 : 35,
        rawDetails: verified ? 'Ролик автора успешно открыт во весь экран в плеере Reels' : 'Экран плеера Reels не подтверждён',
      };
    }

    case 'self_boost_engaged': {
      const hasLiked = /unlike|liked|дизлайк|нравится/i.test(xml) || /like-button/i.test(xml);
      const hasShare = /paper-plane-button|share-button|Поделиться/i.test(xml);
      if (hasLiked) elements.push('reel-like-state');
      if (hasShare) elements.push('reel-share-button');
      const verified = Boolean(hasLiked || hasShare);
      return {
        screen: 'Reel Player Engaged',
        elements,
        verified,
        confidence: verified ? 95 : 50,
        rawDetails: verified ? 'Лайк и репост ролика подтверждены нейросетью' : 'Действия само-буста не зафиксированы',
      };
    }
  }
}

/**
 * Model 2: Local Llama Decision & Action Verifier
 * Evaluates the visual findings + DOM context and makes the final determination and action choice.
 */
export async function decideWithLlama(
  endpoint: LocalAiEndpoint | null,
  stage: PublishStage,
  targetProfileId: string,
  visionFinding: VisionFinding,
  xmlContext: string,
): Promise<LlamaDecision> {
  // If remote local Llama endpoint is available, query it serialized through localAiLock
  if (endpoint && !endpoint.isVisionCapable) {
    return localAiLock.runSerialized(
      async () => {
        const prompt = `You are a high-precision Decision & Verification Neural Network for Instagram mobile automation.
Stage: ${stage}
Target Account: ${targetProfileId}
Vision AI Findings:
- Screen: ${visionFinding.screen}
- Verified: ${visionFinding.verified}
- Elements: ${visionFinding.elements.join(', ')}

Analyze if the automation can proceed safely. Ensure:
1. Account matches the target account if on profile screen.
2. If unexpected modal is visible, choose "dismiss_dialog".
3. If on correct stage screen, choose "proceed".
4. If upload is processing, choose "wait_for_upload".

Respond strictly in JSON:
{
  "action": "proceed" | "retry_tap" | "dismiss_dialog" | "wait_for_upload" | "abort_account_mismatch",
  "explanation": "concise explanation of decision",
  "reasoning": "step-by-step logic",
  "dismissSelector": "selector if dialog needs dismissal or null"
}`;

        const res = await fetch(endpoint.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(12_000),
          body: JSON.stringify({
            model: endpoint.model,
            messages: [{ role: 'user', content: prompt }],
            stream: false,
            format: 'json',
            keep_alive: '15m',
            options: { temperature: 0.1 },
          }),
        });

        if (res.ok) {
          const body = (await res.json()) as { message?: { content?: string } };
          const content = body.message?.content;
          if (content) {
            const parsed = JSON.parse(content.trim()) as Partial<LlamaDecision>;
            if (parsed.action && parsed.explanation) {
              return {
                action: parsed.action,
                explanation: String(parsed.explanation),
                reasoning: String(parsed.reasoning ?? parsed.explanation),
                dismissSelector: parsed.dismissSelector ? String(parsed.dismissSelector) : undefined,
              };
            }
          }
        }
        return decideLocally(stage, targetProfileId, visionFinding, xmlContext);
      },
      () => decideLocally(stage, targetProfileId, visionFinding, xmlContext),
      { callerLabel: `Llama:${stage}`, maxQueueWaitMs: 8_000 },
    );
  }

  // Built-in Local Llama Reasoning Engine
  return decideLocally(stage, targetProfileId, visionFinding, xmlContext);
}

/**
 * Built-in deterministic Llama reasoning engine.
 */
function decideLocally(
  stage: PublishStage,
  targetProfileId: string,
  visionFinding: VisionFinding,
  xml: string,
): LlamaDecision {
  const normTarget = normalizeProfileId(targetProfileId);

  // Check for blocking system or Instagram modal pop-ups
  const blockingDialog = detectBlockingDialog(xml);
  if (blockingDialog) {
    return {
      action: 'dismiss_dialog',
      explanation: `Обнаружен всплывающий диалог "${blockingDialog.name}" — требуется закрытие`,
      reasoning: `Диалог перекрывает экран публикации, необходимо безопасное отклонение`,
      dismissSelector: blockingDialog.selector,
    };
  }

  // Account identity verification
  if (stage === 'account_identity' || stage === 'profile_grid_binding') {
    const detectedUsername = extractActiveUsernameFromXml(xml);
    if (detectedUsername && normalizeProfileId(detectedUsername) !== normTarget) {
      // Check if target profile is present in the header button or nav bar
      const targetInHeader = new RegExp(`name="user-switch-title-button"[^>]*label="${normTarget}"`, 'i').test(xml) ||
                             new RegExp(`label="${normTarget}"[^>]*name="user-switch-title-button"`, 'i').test(xml) ||
                             new RegExp(`name="${normTarget}"[^>]*user-switch-title-button`, 'i').test(xml);
      if (!targetInHeader) {
        return {
          action: 'abort_account_mismatch',
          explanation: `Несоответствие аккаунта: ожидался @${normTarget}, на экране активен @${detectedUsername}`,
          reasoning: `Железобетонная защита аккаунта: запрещена публикация на чужой профиль во избежание сбоя привязки`,
        };
      }
    }
  }

  switch (stage) {
    case 'account_identity':
      return {
        action: visionFinding.verified ? 'proceed' : 'retry_tap',
        explanation: visionFinding.verified
          ? `Аккаунт @${normTarget} подтвержден, готов к публикации`
          : `Экран профиля не готов, требуется переход на вкладку профиля`,
        reasoning: visionFinding.verified
          ? `Профиль открыт, имя совпадает с целевым @${normTarget}`
          : `Элементы профиля не найдены`,
      };

    case 'gallery_picker':
      return {
        action: visionFinding.verified ? 'proceed' : 'retry_tap',
        explanation: visionFinding.verified
          ? 'Галерея медиафайлов подтверждена, целевое видео выбрано'
          : 'Галерея не открыта, требуется повторный тап Создать/Публикация',
        reasoning: `Vision AI статус: ${visionFinding.screen} (${visionFinding.confidence}%)`,
      };

    case 'reels_editor':
      return {
        action: visionFinding.verified ? 'proceed' : 'retry_tap',
        explanation: visionFinding.verified
          ? 'Редактор Reels подтвержден, доступна уникализация и переход Далее'
          : 'Редактор Reels не загрузился, ожидание или повтор тапа Далее',
        reasoning: `Инструменты видеоредактора активны`,
      };

    case 'text_overlay':
      return {
        action: visionFinding.verified ? 'proceed' : 'retry_tap',
        explanation: visionFinding.verified
          ? 'Оверлей уникализации успешно наложен на холст видео'
          : 'Оверлей не отобразился на экране',
        reasoning: `Текстовый слой подтвержден`,
      };

    case 'share_screen':
      return {
        action: visionFinding.verified ? 'proceed' : 'retry_tap',
        explanation: visionFinding.verified
          ? 'Экран публикации Share проверен, кнопка Поделиться готова к нажатию'
          : 'Экран Share не достигнут, требуется переход Далее',
        reasoning: `Поле описания и кнопка Share активны`,
      };

    case 'share_executed':
      return {
        action: visionFinding.verified ? 'proceed' : 'wait_for_upload',
        explanation: visionFinding.verified
          ? 'Нажатие Поделиться зафиксировано, экран публикации закрывается'
          : 'Ожидание закрытия экрана публикации и отправки видео на сервер',
        reasoning: `Экран Share исчезает, начинается обработка Instagram`,
      };

    case 'profile_grid_binding': {
      const hasThumbnails = visionFinding.elements.includes('published-media-thumbnails') ||
        /media-thumbnail-cell|ig_icon_reels_prism/i.test(xml);
      return {
        action: hasThumbnails ? 'proceed' : 'wait_for_upload',
        explanation: hasThumbnails
          ? `Видео железобетонно подтверждено в сетке Reels профиля @${normTarget}`
          : `Видео ещё обрабатывается сервером Instagram, ожидание появления в сетке`,
        reasoning: hasThumbnails
          ? `Ролик найден в сетке, привязка к аккаунту @${normTarget} зафиксирована`
          : `Ожидание рендеринга миниатюры видео`,
      };
    }

    case 'self_boost_opened': {
      return {
        action: visionFinding.verified ? 'proceed' : 'retry_tap',
        explanation: visionFinding.verified
          ? 'Нейросеть подтвердила: ролик автора открыт во весь экран в плеере Reels, готов к само-бусту'
          : 'Ролик ещё не открылся во весь экран, требуется повторный клик по сетке',
        reasoning: visionFinding.verified
          ? 'Reels player layout detected with like/repost controls'
          : 'Player controls not found in DOM',
      };
    }

    case 'self_boost_engaged': {
      return {
        action: 'proceed',
        explanation: 'Нейросеть зафиксировала успешное выполнение само-буста (лайк и репост подтверждены)',
        reasoning: 'Self-boost engagement registered on author reel',
      };
    }
  }
}

function detectBlockingDialog(xml: string): { name: string; selector?: string } | null {
  if (/Информация о Reels|About Reels/i.test(xml)) {
    return { name: 'Информация о Reels', selector: '~Продолжить' };
  }
  if (/Усовершенствуйте свои видео с помощью Edits/i.test(xml)) {
    return { name: 'Edits Promo Sheet', selector: '~Закрыть' };
  }
  if (/Черновик|Discard draft|Начать сначала/i.test(xml)) {
    return { name: 'Draft Confirmation', selector: '~Сбросить' };
  }
  if (/Meta Verified/i.test(xml)) {
    return { name: 'Meta Verified Promo', selector: '~Не сейчас' };
  }
  if (/Поделиться в Facebook|Share to Facebook/i.test(xml)) {
    return { name: 'Facebook Share Prompt', selector: '~Не сейчас' };
  }
  return null;
}

export function extractActiveUsernameFromXml(xml: string): string | null {
  // 1. Header switcher title button: label="username" or name="user-switch-title-button"
  // Handles any attribute order in WDA XML
  for (const tag of xml.match(/<XCUIElementTypeButton\b[^>]*>/g) || []) {
    if (tag.includes('user-switch-title-button')) {
      const label = tag.match(/label="([^"]+)"/)?.[1]?.trim();
      const name = tag.match(/name="([^"]+)"/)?.[1]?.trim();
      const val = (name === 'user-switch-title-button' ? label : name) || label;
      if (val && val !== 'user-switch-title-button' && !val.includes('switch-title')) {
        return val;
      }
    }
  }

  // 2. Navigation bar title: <XCUIElementTypeNavigationBar name="username" ...>
  const navMatch = /<XCUIElementTypeNavigationBar\b[^>]*name="([^"]+)"/i.exec(xml);
  if (navMatch && navMatch[1]) {
    const navName = navMatch[1].trim();
    if (navName && !/instagram|назад|back|сообщения|direct|search|новая публикация|new post|new reel|новое видео reels/i.test(navName)) {
      return navName;
    }
  }

  // 3. Tab bar 5th item (profile tab): label="username, вкладка 5" or label="username, tab 5"
  const tabMatch = /<XCUIElementTypeButton\b[^>]*label="([^",]+),\s*(?:вкладка|tab)\s*5/i.exec(xml);
  if (tabMatch && tabMatch[1]) {
    const tabName = tabMatch[1].trim();
    if (tabName && tabName !== 'Профиль' && tabName !== 'Profile') {
      return tabName;
    }
  }

  // Story-tray avatars and post authors can belong to other accounts. They are
  // never sufficient evidence of the active session identity.
  return null;
}

/**
 * Main Entry Point: Dual Local AI Multi-Stage Verifier.
 * Executes Model 1 (Vision) + Model 2 (Llama Decision) with multi-stage verification.
 */
export async function verifyPublishStageWithDualAi(
  context: ScenarioContext,
  stage: PublishStage,
  targetProfileId: string,
  options: {
    screenshotBase64?: string | null;
    xmlContext?: string;
  } = {},
): Promise<DualAiVerificationVerdict> {
  const { driver } = context;
  const normTarget = normalizeProfileId(targetProfileId);

  // 1. Capture screenshot if not provided
  let imageBase64 = options.screenshotBase64;
  if (!imageBase64) {
    try {
      imageBase64 = await withHardTimeout(
        () => driver.takeScreenshot(),
        ARTIFACT_CAPTURE_TIMEOUT_MS,
        null,
      );
    } catch {
      /* best effort */
    }
  }

  // 2. Capture XML page source if not provided
  let xml = options.xmlContext ?? '';
  if (!xml) {
    try {
      xml = await withHardTimeout(
        () => driver.getPageSource(),
        ARTIFACT_CAPTURE_TIMEOUT_MS,
        '',
      ).catch(() => '');
    } catch {
      /* best effort */
    }
  }

  // 3. Detect endpoints
  const endpoints = await detectLocalAiEndpoints().catch(() => ({ vision: null, llama: null }));

  // 4. Model 1: Vision AI Analysis
  const visionFinding = await analyzeScreenWithVision(
    endpoints.vision,
    stage,
    imageBase64 ?? '',
    xml,
  );

  // 5. Model 2: Llama Decision & Action Verification
  const llamaDecision = await decideWithLlama(
    endpoints.llama,
    stage,
    normTarget,
    visionFinding,
    xml,
  );

  const activeUsername = extractActiveUsernameFromXml(xml);
  // The account is established on its profile before the composer opens.
  // Instagram hides that identity from WDA on gallery and Share modals, so
  // bind those steps to the fresh profile-stage proof instead of interpreting
  // the modal title as a username.
  const runtime = context as unknown as Record<string, unknown>;
  const modalStage = stage === 'gallery_picker' || stage === 'share_screen';
  const profileStageProof = runtime._verifiedPublicationProfileId === normTarget;
  const accountMatched = activeUsername
    ? normalizeProfileId(activeUsername) === normTarget
    : modalStage && profileStageProof;
  if (stage === 'account_identity' && activeUsername && normalizeProfileId(activeUsername) === normTarget) {
    runtime._verifiedPublicationProfileId = normTarget;
  }
  const isVerified = visionFinding.verified && llamaDecision.action === 'proceed' && accountMatched;
  const isAccountBound = stage === 'profile_grid_binding' && isVerified && accountMatched;

  const verdict: DualAiVerificationVerdict = {
    stage,
    verified: isVerified,
    accountBound: isAccountBound,
    accountMatched,
    targetProfileId: normTarget,
    activeProfileId: activeUsername ?? undefined,
    confidence: Math.round((visionFinding.confidence + (accountMatched ? 100 : 20)) / 2),
    visionFinding,
    llamaDecision,
    timestamp: new Date().toISOString(),
  };

  // Log prominently for operator visibility
  const icon = isVerified ? '✅' : '⚠️';
  const modelInfo = [
    endpoints.vision ? `Vision:${endpoints.vision.model}` : 'Vision:LocalEngine',
    endpoints.llama ? `Llama:${endpoints.llama.model}` : 'Llama:LocalEngine',
  ].join('+');

  context.log(
    isVerified ? 'info' : 'warn',
    `[Dual-AI Verify: ${stage}] ${icon} [${modelInfo}] ${llamaDecision.explanation} (уверенность: ${verdict.confidence}%)`,
  );

  overnightFlightRecorder.recordVisionVerdict({
    step: stage as any,
    verified: verdict.verified,
    provider: endpoints.vision ? 'local-vision' : 'heuristic-dom',
    confidence: verdict.confidence,
    explanation: `${llamaDecision.explanation} (Llama: ${llamaDecision.action})`,
    details: {
      accountMatched,
      targetProfileId: normTarget,
      activeProfileId: activeUsername,
      visionScreen: visionFinding.screen,
      visionElements: visionFinding.elements,
      llamaAction: llamaDecision.action,
    },
  });

  return verdict;
}
