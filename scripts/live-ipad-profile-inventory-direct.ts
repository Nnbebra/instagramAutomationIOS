import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { collectInstagramProfileInventory } from '../src/main/instagram-profile-inventory.js';
import { createInstagramWdaInventoryAdapter } from '../src/main/instagram-wda-inventory.js';

type WdaResponse = { value?: any; sessionId?: string; status?: number };

export class DirectWdaDriver {
  readonly sessionId: string;
  readonly capabilities: Record<string, unknown>;
  private readonly baseUrl: string;

  private constructor(baseUrl: string, sessionId: string, udid: string) {
    this.baseUrl = baseUrl.replace(/\/$/u, '');
    this.sessionId = sessionId;
    this.capabilities = {
      'appium:udid': udid,
      udid,
      realDevice: true,
      platformName: 'iOS',
    };
  }

  static async create(baseUrl: string, udid: string): Promise<DirectWdaDriver> {
    const cleanBaseUrl = baseUrl.replace(/\/$/u, '');
    const statusRes = await fetch(`${cleanBaseUrl}/status`);
    const statusBody = (await statusRes.json().catch(() => ({}))) as WdaResponse;
    const existingSession = statusBody.sessionId;
    if (existingSession) {
      await fetch(`${cleanBaseUrl}/session/${existingSession}`, { method: 'DELETE' }).catch(() => {});
    }
    const response = await fetch(`${cleanBaseUrl}/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        capabilities: {
          alwaysMatch: { platformName: 'iOS' },
          firstMatch: [],
        },
      }),
    });
    const body = (await response.json()) as WdaResponse;
    const sessionId = body.sessionId ?? body.value?.sessionId;
    if (!response.ok || typeof sessionId !== 'string') {
      throw new Error(
        `WDA session creation failed (${response.status}): ${String(body.value?.message ?? '').slice(0, 300)}`,
      );
    }
    return new DirectWdaDriver(cleanBaseUrl, sessionId, udid);
  }

  private async request(route: string, method = 'GET', payload?: unknown): Promise<any> {
    const response = await fetch(`${this.baseUrl}${route}`, {
      method,
      headers: payload === undefined ? undefined : { 'content-type': 'application/json' },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
    const body = (await response.json().catch(() => ({}))) as WdaResponse;
    if (!response.ok) {
      throw new Error(
        `WDA ${method} ${route} failed (${response.status}): ${String(body.value?.message ?? '').slice(0, 300)}`,
      );
    }
    return body.value;
  }

  async getPageSource(): Promise<string> {
    return String((await this.request(`/session/${this.sessionId}/source`)) ?? '');
  }

  async takeScreenshot(): Promise<string> {
    return String((await this.request(`/session/${this.sessionId}/screenshot`)) ?? '');
  }

  async saveScreenshot(filePath: string): Promise<void> {
    const encoded = await this.takeScreenshot();
    await writeFile(filePath, Buffer.from(encoded, 'base64'));
  }

  async activateApp(bundleId: string): Promise<void> {
    await this.request(`/session/${this.sessionId}/wda/apps/launch`, 'POST', { bundleId });
  }

  async getOrientation(): Promise<string> {
    try {
      return String((await this.request(`/session/${this.sessionId}/orientation`)) ?? 'PORTRAIT');
    } catch {
      return 'PORTRAIT';
    }
  }

  async setOrientation(_value: string): Promise<void> {
    // iPad is oriented in landscape/portrait; no forced rotation needed
  }

  async getAlertText(): Promise<string> {
    return String((await this.request(`/session/${this.sessionId}/alert/text`)) ?? '');
  }

  async performActions(actions: unknown[]): Promise<void> {
    await this.request(`/session/${this.sessionId}/actions`, 'POST', { actions });
  }

  async releaseActions(): Promise<void> {}

  async pause(milliseconds: number): Promise<void> {
    await new Promise(resolve => setTimeout(resolve, milliseconds));
  }

  async deleteSession(): Promise<void> {
    await fetch(`${this.baseUrl}/session/${this.sessionId}`, { method: 'DELETE' }).catch(() => {});
  }

  async waitUntil(
    condition: () => Promise<boolean> | boolean,
    { timeout = 10_000, timeoutMsg, interval = 500 }: { timeout?: number; timeoutMsg?: string; interval?: number } = {},
  ): Promise<boolean> {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      try {
        if (await condition()) return true;
      } catch {}
      await this.pause(interval);
    }
    throw new Error(timeoutMsg ?? `waitUntil timed out after ${timeout}ms`);
  }

  async execute(command: string, args: any): Promise<unknown> {
    if (command === 'mobile: tap') {
      const x = Math.round(Number(args.x ?? 0));
      const y = Math.round(Number(args.y ?? 0));
      const duration = Math.max(50, Math.round(Number(args.duration ?? 0.15) * 1000));
      await this.performActions([
        {
          type: 'pointer',
          id: 'finger1',
          parameters: { pointerType: 'touch' },
          actions: [
            { type: 'pointerMove', duration: 0, x, y },
            { type: 'pointerDown', button: 0 },
            { type: 'pause', duration },
            { type: 'pointerUp', button: 0 },
          ],
        },
      ]);
      return null;
    }
    return this.executeScript(command, [args]);
  }

  async executeScript(command: string, args: unknown[]): Promise<unknown> {
    if (command === 'mobile: activeAppInfo') {
      return await this.request('/wda/activeAppInfo');
    }
    if (command === 'mobile: activateApp') {
      const { bundleId } = (args[0] as any) ?? {};
      return await this.request(`/session/${this.sessionId}/wda/apps/launch`, 'POST', { bundleId });
    }
    if (command === 'mobile: terminateApp') {
      const { bundleId } = (args[0] as any) ?? {};
      return await this.request(`/session/${this.sessionId}/wda/apps/terminate`, 'POST', { bundleId });
    }
    if (command === 'mobile: launchApp') {
      const { bundleId, arguments: appArgs, environment } = (args[0] as any) ?? {};
      return await this.request(`/session/${this.sessionId}/wda/apps/launch`, 'POST', {
        bundleId,
        arguments: appArgs,
        environment,
      });
    }
    if (command === 'mobile: getClipboard') {
      const raw = await this.request('/wda/getPasteboard', 'POST', {
        contentType: 'plaintext',
      });
      return typeof raw === 'string' ? raw : '';
    }
    if (command === 'mobile: setClipboard') {
      const { content } = (args[0] as any) ?? {};
      return await this.request('/wda/setPasteboard', 'POST', {
        content: String(content ?? ''),
        contentType: 'plaintext',
      });
    }
    if (command === 'mobile: tap') {
      const arg = (args[0] as any) ?? {};
      return await this.execute('mobile: tap', arg);
    }
    if (command === 'mobile: alert') {
      const { action, buttonLabel } = (args[0] as any) ?? {};
      if (action === 'accept') {
        return await this.request(`/session/${this.sessionId}/alert/accept`, 'POST', { buttonLabel });
      }
      if (action === 'getButtons') {
        const text = await this.getAlertText();
        return [text];
      }
    }
    throw new Error(`Unsupported direct WDA script: ${command}`);
  }

  async $(selector: string): Promise<any> {
    return this.findElement(selector, false);
  }

  async $$(selector: string): Promise<any[]> {
    return (await this.findElement(selector, true)) as any[];
  }

  private async findElement(selector: string, multiple: boolean): Promise<any> {
    let using = 'accessibility id';
    let value = selector;

    if (selector.startsWith('~')) {
      using = 'accessibility id';
      value = selector.slice(1);
    } else if (selector.startsWith('-ios predicate string:')) {
      using = 'predicate string';
      value = selector.slice('-ios predicate string:'.length).trim();
    } else if (selector.startsWith('//') || selector.startsWith('(')) {
      using = 'xpath';
      value = selector;
    }

    const route = `/session/${this.sessionId}/${multiple ? 'elements' : 'element'}`;
    let ids: string[] = [];
    try {
      const found = await this.request(route, 'POST', { using, value });
      const raw = Array.isArray(found) ? found : found ? [found] : [];
      ids = raw.map((item: any) => item.ELEMENT ?? item['element-6066-11e4-a52e-4f735466cecf']).filter(Boolean);
    } catch (error) {
      if (!multiple && !String(error).includes('(404)')) throw error;
    }

    const wrap = (id?: string) => ({
      async isDisplayed(): Promise<boolean> {
        if (!id) return false;
        try {
          return Boolean(
            await (thisDriver as DirectWdaDriver).request(
              `/session/${thisDriver.sessionId}/element/${id}/displayed`,
            ),
          );
        } catch {
          return false;
        }
      },
      async isExisting(): Promise<boolean> {
        return Boolean(id);
      },
      async click(): Promise<void> {
        if (!id) throw new Error(`Element ${selector} was not found.`);
        await thisDriver.request(`/session/${thisDriver.sessionId}/element/${id}/click`, 'POST', {});
      },
      async getText(): Promise<string> {
        if (!id) return '';
        try {
          return String((await thisDriver.request(`/session/${thisDriver.sessionId}/element/${id}/text`)) ?? '');
        } catch {
          return '';
        }
      },
      async getAttribute(name: string): Promise<string> {
        if (!id) return '';
        try {
          return String(
            (await thisDriver.request(
              `/session/${thisDriver.sessionId}/element/${id}/attribute/${encodeURIComponent(name)}`,
            )) ?? '',
          );
        } catch {
          return '';
        }
      },
      async getLocation(): Promise<{ x: number; y: number }> {
        if (!id) return { x: 0, y: 0 };
        const rect = await thisDriver.request(`/session/${thisDriver.sessionId}/element/${id}/rect`);
        return { x: rect?.x ?? 0, y: rect?.y ?? 0 };
      },
      async getSize(): Promise<{ width: number; height: number }> {
        if (!id) return { width: 0, height: 0 };
        const rect = await thisDriver.request(`/session/${thisDriver.sessionId}/element/${id}/rect`);
        return { width: rect?.width ?? 0, height: rect?.height ?? 0 };
      },
      async waitForDisplayed({ timeout = 10_000 } = {}): Promise<boolean> {
        const deadline = Date.now() + timeout;
        while (Date.now() < deadline) {
          if (await this.isDisplayed()) return true;
          await thisDriver.pause(250);
        }
        throw new Error(`Element ${selector} was not displayed within ${timeout}ms`);
      },
    });

    const thisDriver = this;
    if (multiple) return ids.map(id => wrap(id));
    return wrap(ids[0]);
  }
}

async function main() {
  const udid = process.env.IPAD_UDID?.trim() || 'f4c8e7b9bf415c1347bdfe7c2a8cecd89acda53a';
  const targetProfile = (process.env.IPAD_INSTAGRAM_PROFILE?.trim() || 'gloomycod13166')
    .replace(/^@+/u, '')
    .toLowerCase();
  const baseUrl = process.env.IPAD_WDA_URL?.trim() || 'http://192.168.1.39:8100';

  console.log(`Starting live Instagram profile inventory for @${targetProfile} on iPad (${udid})...`);
  const outputDirectory = path.resolve(
    process.env.IPAD_PROFILE_AUDIT_DIR ?? `test-results/profile-inventory-live-${Date.now()}`,
  );
  await mkdir(outputDirectory, { recursive: true });

  const driver = await DirectWdaDriver.create(baseUrl, udid);
  const abort = new AbortController();
  const timeout = setTimeout(
    () => abort.abort(new Error('Instagram profile inventory exceeded 20 minutes.')),
    20 * 60_000,
  );

  let observedForegroundBundleId: string | null = null;
  try {
    await driver.activateApp('com.burbn.instagram');
    await driver.pause(1_500);

    const foreground = (await driver.executeScript('mobile: activeAppInfo', [])) as { bundleId?: string };
    observedForegroundBundleId = foreground?.bundleId ?? null;
    if (observedForegroundBundleId !== 'com.burbn.instagram') {
      throw new Error(`Instagram is not foreground (${observedForegroundBundleId ?? 'unknown'}).`);
    }

    const frameProvider = {
      nextFrame: async () => Buffer.from(await driver.takeScreenshot(), 'base64'),
    };
    const adapter = createInstagramWdaInventoryAdapter(driver as any, undefined, frameProvider);
    const result = await collectInstagramProfileInventory(adapter, targetProfile, abort.signal);

    const xml = await driver.getPageSource().catch(() => '');
    const artifactPath = path.join(outputDirectory, `instagram-profile-${targetProfile}-inventory.json`);
    const runId = `run-live-${Date.now()}:${targetProfile}`;

    const summary = {
      inventoryRunId: runId,
      device: udid,
      profileId: result.profileId,
      coverage: result.coverage,
      reason: result.reason,
      expectedVideoCount: result.expectedVideoCount,
      observedGridCount: result.observedGridCount,
      draftEntryVisible: result.draftEntryVisible,
      draftContentInspected: result.draftContentInspected ?? false,
      observationCount: result.observations.length,
      observations: result.observations.map(item => ({
        platformPostId: item.platformPostId,
        surface: item.surface,
        fingerprintStatus: item.fingerprintStatus,
        frameCount: item.frameFingerprints?.length ?? 0,
        informativeFrameCount: item.frameFingerprints?.filter(frame => frame.informative).length ?? 0,
        fingerprints:
          item.frameFingerprints?.map(frame => ({
            atSeconds: frame.atSeconds,
            hash: frame.hash,
            pHash: frame.pHash ?? null,
            squarePHash: frame.squarePHash ?? null,
            informative: frame.informative,
          })) ?? [],
        evidence: item.evidence,
      })),
      capturedAt: new Date().toISOString(),
    };

    await writeFile(artifactPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
    await writeFile(path.join(outputDirectory, `instagram-profile-${targetProfile}-inventory.xml`), xml, 'utf8');
    await driver
      .saveScreenshot(path.join(outputDirectory, `instagram-profile-${targetProfile}-inventory.png`))
      .catch(() => {});

    console.log(JSON.stringify({ ...summary, artifactPath }, null, 2));
  } catch (error) {
    const xml = await driver.getPageSource().catch(() => '');
    const message = error instanceof Error ? error.message : String(error);
    await writeFile(
      path.join(outputDirectory, `instagram-profile-${targetProfile}-inventory-failure.json`),
      `${JSON.stringify(
        {
          device: udid,
          requestedProfile: targetProfile,
          observedForegroundBundleId,
          error: message,
          capturedAt: new Date().toISOString(),
        },
        null,
        2,
      )}\n`,
      'utf8',
    ).catch(() => {});
    await writeFile(
      path.join(outputDirectory, `instagram-profile-${targetProfile}-inventory-failure.xml`),
      xml,
      'utf8',
    ).catch(() => {});
    await driver
      .saveScreenshot(path.join(outputDirectory, `instagram-profile-${targetProfile}-inventory-failure.png`))
      .catch(() => {});
    throw error;
  } finally {
    clearTimeout(timeout);
    await driver.deleteSession().catch(() => {});
  }
}

if (process.argv[1]?.includes('live-ipad-profile-inventory-direct')) {
  main().catch(err => {
    console.error('Fatal error in profile inventory direct:', err);
    process.exit(1);
  });
}
