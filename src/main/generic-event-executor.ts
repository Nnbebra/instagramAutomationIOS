import { appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import type {
  GenericEventActionConfig,
  GenericEventActionResult,
  GenericEventExecutorConfig,
} from '../shared/types.js';
import type { ScenarioContext } from './scenarios/context.js';

export interface ActionExecutorOptions {
  driver: ScenarioContext['driver'];
  config: GenericEventExecutorConfig;
  artifactsDirectory: string;
  onLog?(message: string): void;
  onExecutionSuccess?(hookId: string, result: GenericEventActionResult): Promise<void> | void;
}

export class ActionExecutor {
  constructor(private readonly options: ActionExecutorOptions) {}

  async runWarmup(): Promise<GenericEventActionResult[]> {
    if (!this.options.config.enabled) throw new Error('Generic event executor is disabled');
    await mkdir(this.options.artifactsDirectory, { recursive: true });
    await this.log(`activateApp targetPackageId=${this.options.config.targetPackageId}`);
    await this.options.driver.executeScript('mobile: activateApp', [{
      bundleId: this.options.config.targetPackageId,
    }]);

    const results: GenericEventActionResult[] = [];
    for (let cycle = 1; cycle <= this.options.config.warmup.cycles; cycle += 1) {
      await this.log(`warmup cycle=${cycle}/${this.options.config.warmup.cycles}`);
      for (const hookId of this.options.config.warmup.hooks) {
        const hook = this.options.config.hooks[hookId];
        if (!hook) throw new Error(`Generic hook is not defined: ${hookId}`);
        const result = await this.executeHook(hookId, hook, cycle);
        results.push(result);
        await this.options.onExecutionSuccess?.(hookId, result);
      }
    }
    await this.log(`warmup passed successCount=${results.length}`);
    return results;
  }

  private async executeHook(
    hookId: string,
    hook: GenericEventActionConfig,
    cycle: number,
  ): Promise<GenericEventActionResult> {
    const selector = this.resolveSelector(hook.selectorId);
    const verificationSelector = this.resolveSelector(hook.verification.selectorId ?? hook.selectorId);
    const safeId = `${String(cycle).padStart(2, '0')}_${hookId}_${hook.id}`.replace(/[^a-z0-9_-]+/giu, '_').toLocaleLowerCase();
    const beforeScreenshot = path.join(this.options.artifactsDirectory, `${safeId}_before.png`);
    const afterScreenshot = path.join(this.options.artifactsDirectory, `${safeId}_after.png`);
    const beforeSource = await this.options.driver.getPageSource();
    const beforeValue = await this.readVerificationValue(verificationSelector, hook);

    await this.log(`findElement hook=${hookId} action=${hook.action} selectorId=${hook.selectorId} selector=${selector}`);
    const element = await this.options.driver.$(selector);
    await element.waitForDisplayed({ timeout: hook.verification.timeoutMs });
    await this.options.driver.saveScreenshot(beforeScreenshot);
    await this.pause(hook.pauseBeforeMs ?? 0);

    if (hook.action === 'touch-event') {
      await this.log(`element.click hook=${hookId}`);
      await element.click();
    } else if (hook.action === 'input-event') {
      await this.log(`element.setValue hook=${hookId} value=${JSON.stringify(hook.inputValue ?? '')}`);
      try { await element.clearValue(); } catch { /* Optional for controls without clear support. */ }
      await element.setValue(hook.inputValue ?? '');
    } else if (hook.action === 'confirm-chain') {
      await this.log(`confirm-chain firstTap hook=${hookId}`);
      await element.click();
      await this.pause(hook.pauseAfterMs ?? 500);
      await this.log(`confirm-chain secondTap hook=${hookId}`);
      await element.click();
    } else {
      await this.performSwipe(hookId, hook);
    }
    if (hook.action !== 'confirm-chain') {
      await this.pause(hook.pauseAfterMs ?? 0);
    }

    await this.options.driver.waitUntil(
      () => this.verify(verificationSelector, hook, beforeValue, beforeSource),
      {
        timeout: hook.verification.timeoutMs,
        interval: 250,
        timeoutMsg: `Verification failed for ${hookId}`,
      },
    );
    const afterValue = await this.readVerificationValue(verificationSelector, hook);
    await this.options.driver.saveScreenshot(afterScreenshot);
    await this.log(`verified hook=${hookId} protocol=${hook.verification.protocol} before=${JSON.stringify(beforeValue)} after=${JSON.stringify(afterValue)}`);

    return {
      hookId,
      actionId: hook.id,
      selectorId: hook.selectorId,
      selector,
      protocol: hook.action,
      verified: true,
      beforeValue,
      afterValue,
      screenshots: [beforeScreenshot, afterScreenshot],
    };
  }

  private async performSwipe(hookId: string, hook: GenericEventActionConfig): Promise<void> {
    const swipe = hook.swipe!;
    const { width, height } = await this.options.driver.getWindowSize();
    const fromX = Math.round(width * swipe.startXRatio);
    const fromY = Math.round(height * swipe.startYRatio);
    const toX = Math.round(width * swipe.endXRatio);
    const toY = Math.round(height * swipe.endYRatio);
    await this.log(`performActions hook=${hookId} from=${fromX},${fromY} to=${toX},${toY} durationMs=${swipe.durationMs}`);
    await this.options.driver.performActions([{
      type: 'pointer',
      id: `generic-event-${hookId}`,
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: fromX, y: fromY },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 80 },
        { type: 'pointerMove', duration: swipe.durationMs, x: toX, y: toY },
        { type: 'pointerUp', button: 0 },
      ],
    }]);
    await this.options.driver.releaseActions();
  }

  private async verify(
    selector: string,
    hook: GenericEventActionConfig,
    beforeValue: string | null,
    beforeSource: string,
  ): Promise<boolean> {
    const verification = hook.verification;
    if (verification.protocol === 'tree-changed') {
      return (await this.options.driver.getPageSource()) !== beforeSource;
    }
    if (verification.protocol === 'visibility-hidden') {
      try {
        const element = await this.options.driver.$(selector);
        return !(await element.isExisting()) || !(await element.isDisplayed());
      } catch {
        return true;
      }
    }
    const afterValue = await this.readVerificationValue(selector, hook);
    return verification.protocol === 'attribute-check'
      ? afterValue === verification.expected
      : afterValue !== beforeValue;
  }

  private async readVerificationValue(selector: string, hook: GenericEventActionConfig): Promise<string | null> {
    if (hook.verification.protocol === 'tree-changed') return null;
    try {
      const element = await this.options.driver.$(selector);
      if (!(await element.isExisting())) return null;
      if (hook.verification.attribute === 'visible') return String(await element.isDisplayed());
      if (hook.verification.attribute === 'selected') return await element.getAttribute('selected');
      return hook.verification.attribute
        ? await element.getAttribute(hook.verification.attribute)
        : String(await element.isDisplayed());
    } catch {
      return null;
    }
  }

  private resolveSelector(selectorId: string): string {
    const selector = this.options.config.selectors[selectorId]?.selector;
    if (!selector) throw new Error(`Generic selector is not defined: ${selectorId}`);
    return selector;
  }

  private async log(message: string): Promise<void> {
    const line = `${new Date().toISOString()} ${message}`;
    await appendFile(path.join(this.options.artifactsDirectory, 'generic-event-executor.log'), `${line}\n`, 'utf8');
    this.options.onLog?.(message);
  }

  private async pause(ms: number): Promise<void> {
    if (ms > 0) await new Promise(resolve => setTimeout(resolve, ms));
  }
}
