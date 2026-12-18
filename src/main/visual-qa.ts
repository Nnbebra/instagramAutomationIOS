import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ScenarioContext } from './scenarios/context.js';
import { withHardTimeout, ARTIFACT_CAPTURE_TIMEOUT_MS } from './hard-timeout.js';

export type VisualQaStep =
  | 'before_swipe'
  | 'after_swipe'
  | 'action_interaction'
  | 'ad_skipped'
  | 'like_success'
  | 'repost_success'
  | 'account_switched'
  | 'like_selector_verified'
  | 'repost_selector_verified'
  | 'like_before'
  | 'repost_before'
  | 'publish_before'
  | 'publish_preflight'
  | 'publish_ready'
  | 'publish_dialog'
  | 'publish_verified'
  | 'publish_failed'
  | 'publish_uniquified_overlay'
  | 'caption_entered'
  | 'publish_after'
  | 'publish_audio_curator'
  | 'publish_stage3_etalon'
  | 'airplane_mode_on'
  | 'airplane_mode_off';

export async function saveVisualQaScreenshot(
  context: ScenarioContext,
  step: VisualQaStep,
  id: string,
): Promise<string> {
  if (!context.screenshotsDirectory) return '';
  await mkdir(context.screenshotsDirectory, { recursive: true });
  const safeId = `${context.runId}_${id}`.replace(/[^a-zA-Z0-9_-]/gu, '_');
  const filePath = path.join(context.screenshotsDirectory, `${step}_${safeId}.png`);
  // HARD-TIMEOUT (2026-09-07 audit): this runs on EVERY warmup cycle; a dead
  // relay must not block the feed loop for minutes per screenshot.
  try {
    await withHardTimeout(
      () => context.driver.saveScreenshot(filePath),
      ARTIFACT_CAPTURE_TIMEOUT_MS,
      undefined,
    );
    context.log('info', `Visual QA screenshot: ${filePath}`);
  } catch (error) {
    context.log('warn', `Visual QA screenshot skipped: ${error instanceof Error ? error.message : String(error)}`);
  }
  return filePath;
}

export async function saveLiveActionScreenshot(
  context: ScenarioContext,
  fileName: string,
): Promise<string> {
  if (!context.screenshotsDirectory) return '';
  await mkdir(context.screenshotsDirectory, { recursive: true });
  const safeName = fileName.replace(/[^a-zA-Z0-9_.-]/gu, '_');
  const filePath = path.join(context.screenshotsDirectory, safeName.endsWith('.png') ? safeName : `${safeName}.png`);
  // HARD-TIMEOUT: hot path (every swipe/publish step).
  const base64 = await withHardTimeout(
    () => context.driver.takeScreenshot(),
    ARTIFACT_CAPTURE_TIMEOUT_MS,
    '',
  );
  if (!base64) {
    context.log('warn', `Live action screenshot skipped (transport unresponsive): ${filePath}`);
    return '';
  }
  await writeFile(filePath, Buffer.from(base64, 'base64'));
  await traceLiveAction(context, `SCREENSHOT ${filePath}`);
  return filePath;
}

export async function traceLiveAction(
  context: ScenarioContext,
  command: string,
): Promise<void> {
  if (!context.screenshotsDirectory) {
    context.log('info', `WDA ${command}`);
    return;
  }
  await mkdir(context.screenshotsDirectory, { recursive: true });
  const line = `${new Date().toISOString()} ${command}`;
  await appendFile(path.join(context.screenshotsDirectory, 'wda-actions.log'), `${line}\n`, 'utf8');
  context.log('info', `WDA ${command}`);
}
