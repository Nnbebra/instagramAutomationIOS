import { saveVisualQaScreenshot } from '../visual-qa.js';
import type { ScenarioContext } from './context.js';
import { instagramSelectors } from './instagram-selectors.js';
import {
  dismissReelsOverlay,
  isReelsOverlayVisible,
  waitForReelsPlayer,
} from './reels-state-machine.js';
import { recordScenarioAction } from './context.js';

export type ReelsActionKind = 'like' | 'repost' | 'share-sheet' | 'unknown';

export function classifyReelsAction(selector: string): ReelsActionKind {
  if (selector.includes('like-button')) return 'like';
  if (selector.includes('repost-button')) return 'repost';
  if (selector.includes('send-button')) return 'share-sheet';
  return 'unknown';
}

export async function verifyReelsAction(
  context: ScenarioContext,
  selector: string,
  cycleId: string,
): Promise<void> {
  const kind = classifyReelsAction(selector);

  if (kind === 'like') {
    await waitForDisplayed(context, instagramSelectors.reels.likeActive);
    await saveVisualQaScreenshot(context, 'like_success', cycleId);
    await recordScenarioAction(context, 'LIKE', cycleId);
    context.log('info', 'Reels like action verified by accessibility state');
    return;
  }

  if (kind === 'repost') {
    await context.driver.waitUntil(
      async () => (
        await isDisplayed(context, instagramSelectors.reels.repostActive)
        || await isReelsOverlayVisible(context)
      ),
      {
        timeout: 5_000,
        interval: 250,
        timeoutMsg: 'Repost accessibility state did not change',
      },
    );
    await saveVisualQaScreenshot(context, 'repost_success', cycleId);
    await recordScenarioAction(context, 'REPOST', cycleId);
    await dismissReelsOverlay(context);
    context.log('info', 'Reels repost action verified and overlay cleared');
    return;
  }

  if (kind === 'share-sheet') {
    await context.driver.waitUntil(
      async () => isReelsOverlayVisible(context),
      {
        timeout: 5_000,
        interval: 250,
        timeoutMsg: 'Reels Share Sheet did not open',
      },
    );
    await dismissReelsOverlay(context);
    context.log('info', 'Reels Share Sheet open/close cycle verified');
    return;
  }

  await waitForReelsPlayer(context);
}

async function waitForDisplayed(
  context: ScenarioContext,
  selector: string,
): Promise<void> {
  await context.driver.waitUntil(
    async () => isDisplayed(context, selector),
    {
      timeout: 5_000,
      interval: 250,
      timeoutMsg: `Expected Reels state was not visible: ${selector}`,
    },
  );
}

async function isDisplayed(
  context: ScenarioContext,
  selector: string,
): Promise<boolean> {
  try {
    const element = await context.driver.$(selector);
    return (await element.isExisting()) && (await element.isDisplayed());
  } catch {
    return false;
  }
}
