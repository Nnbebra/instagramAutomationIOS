import { appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import type {
  GenericUiActionConfig,
  GenericUiActionResult,
  GenericUiDriverConfig,
} from '../shared/types.js';
import type { ScenarioContext } from './scenarios/context.js';

export interface GenericWdaExecutorOptions {
  driver: ScenarioContext['driver'];
  config: GenericUiDriverConfig;
  artifactsDirectory: string;
  onLog?(message: string): void;
  onVerified?(actionId: string, action: GenericUiActionConfig): Promise<void> | void;
}

export async function executeGenericUiSequence(
  options: GenericWdaExecutorOptions,
): Promise<GenericUiActionResult[]> {
  if (!options.config.enabled || options.config.fixtureMode !== true) {
    throw new Error('Generic WDA executor requires enabled fixtureMode');
  }
  await mkdir(options.artifactsDirectory, { recursive: true });
  const logPath = path.join(options.artifactsDirectory, 'generic-wda.log');
  const log = async (message: string): Promise<void> => {
    const line = `${new Date().toISOString()} ${message}`;
    await appendFile(logPath, `${line}\n`, 'utf8');
    options.onLog?.(message);
  };

  await log(`activateApp bundleId=${options.config.bundleId}`);
  await options.driver.executeScript('mobile: activateApp', [{ bundleId: options.config.bundleId }]);
  const results: GenericUiActionResult[] = [];

  for (const actionId of options.config.actionSequence) {
    const action = options.config.actions[actionId];
    if (!action) throw new Error(`Generic action is not defined: ${actionId}`);
    const result = await executeAction(options, actionId, action, log);
    results.push(result);
    await options.onVerified?.(actionId, action);
  }

  await log(`sequence passed actions=${results.length}`);
  return results;
}

async function executeAction(
  options: GenericWdaExecutorOptions,
  actionId: string,
  action: GenericUiActionConfig,
  log: (message: string) => Promise<void>,
): Promise<GenericUiActionResult> {
  const safeId = actionId.replace(/[^a-z0-9_-]+/giu, '_').toLocaleLowerCase();
  const beforeScreenshot = path.join(options.artifactsDirectory, `${safeId}_before.png`);
  const afterScreenshot = path.join(options.artifactsDirectory, `${safeId}_after.png`);
  const verificationSelector = action.verification.selector ?? action.selector;
  const beforeSource = await options.driver.getPageSource();
  const beforeValue = await readVerificationValue(options, verificationSelector, action);

  await log(`findElement action=${actionId} selector=${action.selector}`);
  const element = await options.driver.$(action.selector);
  await element.waitForDisplayed({ timeout: action.verification.timeoutMs });
  await options.driver.saveScreenshot(beforeScreenshot);

  if (action.command === 'click') {
    await log(`element.click action=${actionId}`);
    await element.click();
  } else if (action.command === 'input') {
    await log(`element.setValue action=${actionId} value=${JSON.stringify(action.inputValue ?? '')}`);
    try { await element.clearValue(); } catch { /* Optional for controls without clear support. */ }
    await element.setValue(action.inputValue ?? '');
  } else {
    const swipe = action.swipe!;
    const { width, height } = await options.driver.getWindowSize();
    const fromX = Math.round(width * swipe.startXRatio);
    const fromY = Math.round(height * swipe.startYRatio);
    const toX = Math.round(width * swipe.endXRatio);
    const toY = Math.round(height * swipe.endYRatio);
    await log(`performActions action=${actionId} from=${fromX},${fromY} to=${toX},${toY} durationMs=${swipe.durationMs}`);
    await options.driver.performActions([{
      type: 'pointer',
      id: `generic-${safeId}`,
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: fromX, y: fromY },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerMove', duration: swipe.durationMs, x: toX, y: toY },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await options.driver.releaseActions();
  }

  await options.driver.waitUntil(
    () => verify(options, verificationSelector, action, beforeValue, beforeSource),
    {
      timeout: action.verification.timeoutMs,
      interval: 250,
      timeoutMsg: `Verification failed for ${actionId}`,
    },
  );
  const afterValue = await readVerificationValue(options, verificationSelector, action);
  await options.driver.saveScreenshot(afterScreenshot);
  await log(`verified action=${actionId} mode=${action.verification.mode} before=${JSON.stringify(beforeValue)} after=${JSON.stringify(afterValue)}`);
  return {
    actionId,
    selector: action.selector,
    command: action.command,
    verified: true,
    beforeValue,
    afterValue,
    screenshots: [beforeScreenshot, afterScreenshot],
  };
}

async function verify(
  options: GenericWdaExecutorOptions,
  selector: string,
  action: GenericUiActionConfig,
  beforeValue: string | null,
  beforeSource: string,
): Promise<boolean> {
  const verification = action.verification;
  if (verification.mode === 'page-source-changed') {
    return (await options.driver.getPageSource()) !== beforeSource;
  }
  if (verification.mode === 'element-hidden') {
    try {
      const element = await options.driver.$(selector);
      return !(await element.isExisting()) || !(await element.isDisplayed());
    } catch {
      return true;
    }
  }
  const afterValue = await readVerificationValue(options, selector, action);
  return verification.mode === 'attribute-equals'
    ? afterValue === verification.expected
    : afterValue !== beforeValue;
}

async function readVerificationValue(
  options: GenericWdaExecutorOptions,
  selector: string,
  action: GenericUiActionConfig,
): Promise<string | null> {
  if (action.verification.mode === 'page-source-changed') return null;
  try {
    const element = await options.driver.$(selector);
    if (!(await element.isExisting())) return null;
    if (action.verification.attribute === 'visible') {
      return String(await element.isDisplayed());
    }
    return action.verification.attribute
      ? await element.getAttribute(action.verification.attribute)
      : String(await element.isDisplayed());
  } catch {
    return null;
  }
}
