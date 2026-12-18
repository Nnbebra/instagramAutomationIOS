import type { KeywordInspectionResult } from '../content-keyword-filter.js';
import { ContentKeywordFilter } from '../content-keyword-filter.js';
import { delay, throwIfAborted, type ScenarioContext } from './context.js';
import { withUiWatchdog } from '../ui-watchdog.js';

export interface ReelInspectionOptions {
  /** Time for the video and its accessibility labels to mount. */
  mountDelayMs?: number;
  /** Extra polls for late-rendering captions when first read looks non-target. */
  captionRetries?: number;
  retryDelayMs?: number;
  /** Pre-fetched page source XML from previous swipe/action to skip initial RPC. */
  initialSource?: string;
}

export interface ReelInspection {
  source: string;
  inspection: KeywordInspectionResult;
  filter: ContentKeywordFilter;
}

/**
 * Reads the current reel's accessibility tree and classifies it against the
 * keyword filter.
 *
 * Speed profile (verified on device): the FIRST page-source read after a
 * swipe already contains the new reel's caption in the vast majority of
 * cases. We accept initialSource if already fetched by the transition swipe,
 * and only re-poll if no visible texts have mounted yet.
 */
export async function inspectCurrentReel(
  context: ScenarioContext,
  filter: ContentKeywordFilter,
  options: ReelInspectionOptions = {},
): Promise<ReelInspection> {
  const {
    mountDelayMs = 250,
    captionRetries = 2,
    retryDelayMs = 350,
    initialSource,
  } = options;

  throwIfAborted(context.signal);
  if (!initialSource) {
    await delay(mountDelayMs, context.signal);
  }

  let source = (initialSource && initialSource.length > 50)
    ? initialSource
    : await withUiWatchdog(context, 'reel inspection source', async () =>
        context.driver.getPageSource().catch(() => ''));
  let inspection = filter.inspectPageSource(source);

  // Re-poll only if tier is non-target AND no visible texts have mounted yet (empty tree)
  if (inspection.tier === 'non-target' && (!inspection.visibleTexts || inspection.visibleTexts.length === 0)) {
    for (let retry = 0; retry < captionRetries; retry += 1) {
      await delay(retryDelayMs, context.signal);
      const retrySource = await withUiWatchdog(context, `reel inspection retry ${retry + 1}`, async () =>
        context.driver.getPageSource().catch(() => ''));
      if (!retrySource) continue;
      const retryInspection = filter.inspectPageSource(retrySource);
      if (retryInspection.tier !== 'non-target' || (retryInspection.visibleTexts && retryInspection.visibleTexts.length > 0)) {
        inspection = retryInspection;
        source = retrySource;
        break;
      }
    }
  }

  return { source, inspection, filter };
}
