import type { ScenarioContext } from './scenarios/context.js';
import { withHardTimeout, ARTIFACT_CAPTURE_TIMEOUT_MS } from './hard-timeout.js';

export interface DeepSeekActionRecommendation {
  action: 'click' | 'dismiss' | 'skip' | 'none';
  label?: string;
  xPercent?: number;
  yPercent?: number;
  explanation: string;
}

const DEEPSEEK_API_KEY = process.env.DEEPSEEK_API_KEY ?? '';
const DEEPSEEK_API_URL = 'https://api.deepseek.com/v1/chat/completions';

let callCountToday = 0;
const MAX_DAILY_DEEPSEEK_CALLS = 15; // Low-budget safeguard

/**
 * Fallback UI analyzer powered by DeepSeek API.
 * Budget Policy: Low budget safeguard - called strictly as emergency fallback when WDA selectors fail.
 */
export async function analyzeStuckScreenWithDeepSeek(
  context: ScenarioContext,
  screenDescription: string,
): Promise<DeepSeekActionRecommendation | null> {
  if (callCountToday >= MAX_DAILY_DEEPSEEK_CALLS) {
    context.log('warn', `DeepSeek API budget cap reached (${callCountToday}/${MAX_DAILY_DEEPSEEK_CALLS} calls today). Skipping AI fallback.`);
    return null;
  }

  try {
    context.log('info', `DeepSeek AI Vision Fallback triggered for stuck screen analysis: "${screenDescription}"`);
    callCountToday += 1;

    // Capture screenshot as base64 or construct element label summary.
    // HARD-TIMEOUT WRAP (2026-09-07 audit): this runs in the ERROR path of
    // the warmup loop — a dead WDA relay here previously froze the whole
    // account phase forever, OUTSIDE any publish/watchdog cap.
    let imageBase64: string | null = null;
    try {
      imageBase64 = await withHardTimeout(
        () => context.driver.takeScreenshot(),
        ARTIFACT_CAPTURE_TIMEOUT_MS,
        null,
        () => context.log('warn', 'DeepSeek fallback: скриншот не получен (транспорт не отвечает)'),
      );
    } catch { /* best effort screenshot */ }

    const pageSourceSnippet = await withHardTimeout(
      () => context.driver.getPageSource().then(s => s.slice(0, 2000)),
      ARTIFACT_CAPTURE_TIMEOUT_MS,
      '',
    ).catch(() => '');

    const prompt = `You are an expert iOS automation assistant for Instagram.
The automation script is currently stuck on an unexpected screen/modal popup.
Screen context: ${screenDescription}
Page source elements snippet: ${pageSourceSnippet}

Analyze the UI state and provide the best action to unblock the app (e.g. click "Начать сначала", "Продолжить редактирование", "Закрыть", "Не сейчас", "OK", or "Отмена").
Respond strictly with a valid JSON object matching this schema:
{
  "action": "click" | "dismiss" | "skip",
  "label": "exact button label text",
  "xPercent": optional number (1-100),
  "yPercent": optional number (1-100),
  "explanation": "brief reason"
}`;

    const response = await fetch(DEEPSEEK_API_URL, {
      method: 'POST',
      // AbortSignal: the AI call must never hang the run when the API is
      // unreachable (previously no timeout at all).
      signal: AbortSignal.timeout(30_000),
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${DEEPSEEK_API_KEY}`,
      },
      body: JSON.stringify({
        model: 'deepseek-chat',
        messages: [
          { role: 'system', content: 'You are a precise iOS mobile automation UI analyzer. Return JSON only.' },
          { role: 'user', content: prompt },
        ],
        response_format: { type: 'json_object' },
        temperature: 0.1,
        max_tokens: 300,
      }),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      context.log('warn', `DeepSeek API error HTTP ${response.status}: ${errText.slice(0, 150)}`);
      return null;
    }

    const data = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
    const content = data.choices?.[0]?.message?.content;
    if (!content) return null;

    const parsed = JSON.parse(content) as DeepSeekActionRecommendation;
    context.log('info', `DeepSeek AI Recommendation: action=${parsed.action}, label="${parsed.label ?? ''}", explanation="${parsed.explanation}"`);
    return parsed;
  } catch (error) {
    context.log('warn', `DeepSeek AI Fallback notice: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

/**
 * Execute DeepSeek recommendation on device if applicable
 */
export async function applyDeepSeekRecommendation(
  context: ScenarioContext,
  recommendation: DeepSeekActionRecommendation,
): Promise<boolean> {
  const { driver } = context;
  try {
    // HARD-TIMEOUT WRAP (2026-09-07 audit): the whole recommendation
    // execution is best-effort; a dead transport must never freeze the
    // error path of the warmup loop.
    return await withHardTimeout(async () => {
      if (recommendation.label) {
        const btn = await driver.$(`-ios predicate string:type == "XCUIElementTypeButton" AND (name == "${recommendation.label}" OR label == "${recommendation.label}" OR name CONTAINS[c] "${recommendation.label}" OR label CONTAINS[c] "${recommendation.label}") AND visible == 1`);
        if (await btn.isExisting()) {
          context.log('info', `DeepSeek Fallback executing click on AI-recommended button "${recommendation.label}"`);
          await btn.click();
          await new Promise(r => setTimeout(r, 2000));
          return true;
        }
      }

      if (recommendation.xPercent && recommendation.yPercent) {
        const { width, height } = await driver.getWindowSize();
        const x = Math.round(width * (recommendation.xPercent / 100));
        const y = Math.round(height * (recommendation.yPercent / 100));
        context.log('info', `DeepSeek Fallback tapping AI-recommended coordinates (${x}, ${y}) [${recommendation.xPercent}%, ${recommendation.yPercent}%]`);
        await driver.performActions([{
          type: 'pointer',
          id: 'deepseek-ai-tap',
          parameters: { pointerType: 'touch' },
          actions: [
            { type: 'pointerMove', duration: 0, x, y },
            { type: 'pointerDown', button: 0 },
            { type: 'pause', duration: 120 },
            { type: 'pointerUp', button: 0 },
          ],
        }]);
        await driver.releaseActions();
        await new Promise(r => setTimeout(r, 2000));
        return true;
      }
      return false;
    }, 45_000, false, () => context.log('warn', 'DeepSeek fallback execution timed out (транспорт не отвечает)'));
  } catch (err) {
    context.log('warn', `DeepSeek execution failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  return false;
}
