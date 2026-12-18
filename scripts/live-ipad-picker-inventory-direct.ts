import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  collectInstagramPickerInventory,
  hasUnresolvedInstagramDraftPrompt,
  requireCompleteVideoPicker,
  readInstagramPickerViewport,
  selectInstagramVideoPicker,
} from '../src/main/instagram-picker-inventory.js';
import type { Driver } from '../src/main/scenarios/context.js';
import type { PhotoLibraryInventoryScope } from '../src/main/device-media-inventory.js';

type WdaResponse = { value?: any; sessionId?: string; status?: number };

class DirectWdaDriver {
  readonly sessionId: string;
  readonly capabilities = { udid: process.env.IPAD_UDID ?? 'unknown', realDevice: true };
  private readonly baseUrl: string;

  private constructor(baseUrl: string, sessionId: string) {
    this.baseUrl = baseUrl.replace(/\/$/u, '');
    this.sessionId = sessionId;
  }

  static async create(baseUrl: string): Promise<DirectWdaDriver> {
    const response = await fetch(`${baseUrl.replace(/\/$/u, '')}/session`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ capabilities: { alwaysMatch: { platformName: 'iOS' }, firstMatch: [] } }),
    });
    const body = await response.json() as WdaResponse;
    const sessionId = body.sessionId ?? body.value?.sessionId;
    if (!response.ok || typeof sessionId !== 'string') {
      throw new Error(`WDA session creation failed (${response.status}): ${String(body.value?.message ?? '').slice(0, 300)}`);
    }
    return new DirectWdaDriver(baseUrl, sessionId);
  }

  private async request(route: string, method = 'GET', payload?: unknown): Promise<any> {
    const response = await fetch(`${this.baseUrl}${route}`, {
      method,
      headers: payload === undefined ? undefined : { 'content-type': 'application/json' },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
    const body = await response.json().catch(() => ({})) as WdaResponse;
    if (!response.ok) throw new Error(`WDA ${method} ${route} failed (${response.status}): ${String(body.value?.message ?? '').slice(0, 300)}`);
    return body.value;
  }

  async getPageSource(): Promise<string> { return String(await this.request(`/session/${this.sessionId}/source`) ?? ''); }
  async activateApp(bundleId: string): Promise<void> {
    await this.request(`/session/${this.sessionId}/wda/apps/launch`, 'POST', { bundleId });
  }
  async executeScript(command: string, _args: unknown[]): Promise<unknown> {
    if (command !== 'mobile: activeAppInfo') throw new Error(`Unsupported direct WDA script: ${command}`);
    return await this.request('/wda/activeAppInfo');
  }
  async performActions(actions: unknown[]): Promise<void> { await this.request(`/session/${this.sessionId}/actions`, 'POST', { actions }); }
  // WDA accepts pointerUp in the action sequence but does not implement the
  // optional WebDriver DELETE /actions endpoint.
  async releaseActions(): Promise<void> {}
  async pause(milliseconds: number): Promise<void> { await new Promise(resolve => setTimeout(resolve, milliseconds)); }
  async saveScreenshot(filePath: string): Promise<void> {
    const encoded = await this.request(`/session/${this.sessionId}/screenshot`);
    await writeFile(filePath, Buffer.from(String(encoded), 'base64'));
  }
  async deleteSession(): Promise<void> {
    const response = await fetch(`${this.baseUrl}/session/${this.sessionId}`, { method: 'DELETE' });
    if (!response.ok) throw new Error(`WDA session cleanup failed (${response.status}).`);
  }
  async $(selector: string): Promise<any> { return this.findElement(selector, false); }
  async $$(selector: string): Promise<any[]> { return this.findElement(selector, true) as Promise<any[]>; }

  private async findElement(selector: string, multiple: boolean): Promise<any> {
    if (!selector.startsWith('~')) throw new Error(`Direct WDA only accepts accessibility-id locators, got ${selector}`);
    const route = `/session/${this.sessionId}/${multiple ? 'elements' : 'element'}`;
    let ids: string[] = [];
    try {
      const found = await this.request(route, 'POST', { using: 'accessibility id', value: selector.slice(1) });
      const raw = Array.isArray(found) ? found : found ? [found] : [];
      ids = raw.map(value => value.ELEMENT ?? value['element-6066-11e4-a52e-4f735466cecf']).filter(Boolean);
    } catch (error) {
      if (!multiple && !String(error).includes('(404)')) throw error;
    }
    const wrap = (id?: string) => ({
      async isDisplayed(): Promise<boolean> {
        if (!id) return false;
        try { return Boolean(await (thisDriver as DirectWdaDriver).request(`/session/${thisDriver.sessionId}/element/${id}/displayed`)); }
        catch { return false; }
      },
      async click(): Promise<void> {
        if (!id) throw new Error(`Element ${selector} was not found.`);
        await thisDriver.request(`/session/${thisDriver.sessionId}/element/${id}/click`, 'POST', {});
      },
      async getText(): Promise<string> {
        if (!id) return '';
        try { return String(await thisDriver.request(`/session/${thisDriver.sessionId}/element/${id}/text`) ?? ''); }
        catch { return ''; }
      },
    });
    const thisDriver = this;
    if (multiple) return ids.map(id => wrap(id));
    return wrap(ids[0]);
  }
}

const baseUrl = process.env.IPAD_WDA_URL?.trim() || 'http://192.168.1.39:8100';
const expectedProfile = process.env.IPAD_INSTAGRAM_PROFILE?.trim();
const recentCount = Number(process.env.IPAD_PHOTOS_RECENT_COUNT ?? 20);
const sourceTotalCount = Number(process.env.IPAD_PHOTOS_SOURCE_TOTAL_COUNT ?? 112);
const maxPages = Number(process.env.IPAD_PICKER_MAX_PAGES ?? 150);
if (!expectedProfile) throw new Error('Set IPAD_INSTAGRAM_PROFILE to the account explicitly visible on the iPad.');
if (!Number.isSafeInteger(recentCount) || recentCount < 15 || recentCount > 20) throw new Error('Recent scope must be 15–20 videos.');
const scope: PhotoLibraryInventoryScope = { kind: 'recent-videos', count: recentCount };
const driver = await DirectWdaDriver.create(baseUrl);
const evidenceDir = path.resolve('test-results', 'codex-ipad-live-current');
await mkdir(evidenceDir, { recursive: true });
const assertNoDraftPrompt = async (): Promise<void> => {
  if (!hasUnresolvedInstagramDraftPrompt(await driver.getPageSource())) return;
  // WDA may briefly return a stale accessibility snapshot during picker launch.
  // Confirm the blocking modal persists before failing closed.
  await driver.pause(750);
  if (hasUnresolvedInstagramDraftPrompt(await driver.getPageSource())) {
    throw new Error('Instagram draft prompt is unresolved; no picker gesture was sent.');
  }
};

try {
  await driver.activateApp('com.burbn.instagram');
  await driver.pause(1_000);
  const active = await driver.executeScript('mobile: activeAppInfo', []) as { bundleId?: string };
  if (active?.bundleId !== 'com.burbn.instagram') throw new Error(`Instagram is not foreground (${active?.bundleId ?? 'unknown'}).`);
  await assertNoDraftPrompt();

  const profileTitle = await driver.$('~user-switch-title-button');
  let profile = String(await profileTitle.getText()).trim();
  const pickerOpen = await (await driver.$('~Видео')).isDisplayed().catch(() => false)
    || await (await driver.$('~Недавние')).isDisplayed().catch(() => false);
  if (!pickerOpen && !profile) {
    const profileTab = await driver.$('~profile-tab');
    if (!await profileTab.isDisplayed()) throw new Error('Instagram profile tab is unavailable; no gesture was sent.');
    await assertNoDraftPrompt();
    await profileTab.click();
    await driver.pause(700);
    profile = String(await (await driver.$('~user-switch-title-button')).getText()).trim();
  }
  if (profile && profile !== expectedProfile) throw new Error(`Instagram profile ${profile} differs from expected ${expectedProfile}; no publish flow started.`);
  if (pickerOpen) {
    const currentSource = await driver.getPageSource();
    if (!currentSource.includes(expectedProfile)) {
      const contextPath = path.join(evidenceDir, 'new-reel-picker-entry-20261109.json');
      const contextFile = await stat(contextPath).catch(() => null);
      const ageMs = contextFile ? Date.now() - contextFile.mtimeMs : Number.POSITIVE_INFINITY;
      const context = contextFile ? JSON.parse(await readFile(contextPath, 'utf8')) as Record<string, unknown> : {};
      if (ageMs > 60 * 60_000 || context.profile !== expectedProfile || context.wdaUrl !== baseUrl || context.startAtTop !== true
        || context.pickerTitleVisible !== true || context.recentAlbumVisible !== true
        || context.promptRemaining !== false || context.shareTapped !== false) {
        throw new Error('Open picker is not bound to the expected account by a fresh, verified entry record.');
      }
      profile = expectedProfile;
    }
  } else {
    const add = await driver.$('~profile-add-button');
    if (!await add.isDisplayed()) throw new Error('Profile create control is unavailable.');
    await assertNoDraftPrompt();
    await add.click();
    await driver.pause(500);
    const reels = await driver.$('~creation-reel');
    if (!await reels.isDisplayed()) throw new Error('Reels creation control is unavailable.');
    await assertNoDraftPrompt();
    await reels.click();
    await driver.pause(1_000);
  }

  await assertNoDraftPrompt();
  await selectInstagramVideoPicker(driver as unknown as Driver, scope);
  let initialXml = await driver.getPageSource();
  let initialViewport = readInstagramPickerViewport(initialXml);
  let unchangedAtTop = 0;
  for (let attempt = 0; initialViewport?.scrollbar?.percent !== 0 && attempt < 40; attempt += 1) {
    await assertNoDraftPrompt();
    const { bounds } = initialViewport!;
    const x = bounds.x + Math.floor(bounds.width / 2);
    const y = bounds.y + Math.floor(bounds.height * 0.1);
    const appBeforeReset = await driver.executeScript('mobile: activeAppInfo', []) as { bundleId?: string };
    if (appBeforeReset?.bundleId !== 'com.burbn.instagram') throw new Error('Instagram lost foreground before returning the picker to the top.');
    await driver.performActions([{ type: 'pointer', id: 'picker-return-to-top', parameters: { pointerType: 'touch' }, actions: [
      { type: 'pointerMove', duration: 0, x, y },
      { type: 'pointerDown', button: 0 },
      { type: 'pointerMove', duration: 400, x, y: bounds.y + Math.floor(bounds.height * 0.9) },
      { type: 'pointerUp', button: 0 },
    ] }]);
    await driver.releaseActions();
    await driver.pause(500);
    initialXml = await driver.getPageSource();
    if (hasUnresolvedInstagramDraftPrompt(initialXml)) throw new Error('Instagram draft prompt appeared while returning to the top; inventory stopped.');
    const nextViewport = readInstagramPickerViewport(initialXml);
    if (!nextViewport) throw new Error('Instagram picker disappeared while returning to the top.');
    if (nextViewport.scrollbar?.percent === initialViewport.scrollbar?.percent) unchangedAtTop += 1;
    else unchangedAtTop = 0;
    if (unchangedAtTop >= 2) throw new Error('Picker did not move toward the top; inventory stopped without selecting media.');
    initialViewport = nextViewport;
  }
  if (initialViewport?.scrollbar?.percent !== 0) throw new Error('Picker start is not confirmed at 0%; inventory gestures were not started.');
  await writeFile(path.join(evidenceDir, 'new-reel-picker-entry-20261109.json'), `${JSON.stringify({
    profile, wdaUrl: baseUrl, generatedAt: new Date().toISOString(), startAtTop: true,
    pickerTitleVisible: initialXml.includes('Новое видео Reels') || initialXml.includes('New Reel video'),
    recentAlbumVisible: initialXml.includes('Недавние') || initialXml.includes('Recents'),
    promptRemaining: false, shareTapped: false,
    pickerScrollbar: initialViewport.scrollbar,
  }, null, 2)}\n`, 'utf8');
  const inventory = await collectInstagramPickerInventory(driver as unknown as Driver, new AbortController().signal, maxPages,
    progress => console.log(JSON.stringify(progress)), scope);
  if (inventory.coverage === 'complete') requireCompleteVideoPicker(inventory,
    Math.min(recentCount, sourceTotalCount), scope, sourceTotalCount);
  const scopedVideos = inventory.tiles.filter(tile => tile.kind === 'video').slice(0, recentCount + 1);
  const summary = { profile, coverage: inventory.coverage, reason: inventory.reason,
    tiles: inventory.tiles.length, videos: inventory.tiles.filter(tile => tile.kind === 'video').length,
    photos: inventory.tiles.filter(tile => tile.kind === 'photo').length,
    recentScopeVideoSafety: scopedVideos.map(tile => ({ ordinal: tile.ordinal, selectable: tile.selectable === true,
      fullyVisible: tile.fullyVisible, durationSeconds: tile.durationSeconds, creationDay: tile.creationDay })),
    boundaryVerified: inventory.boundaryVerified === true, boundaryVideoOrdinal: inventory.boundaryVideoOrdinal ?? null,
    selectedTile: false, shareTapped: false };
  await mkdir(evidenceDir, { recursive: true });
  await writeFile(path.join(evidenceDir, 'instagram-picker-direct-summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  console.log(JSON.stringify(summary));
} catch (error) {
  await mkdir(evidenceDir, { recursive: true });
  await writeFile(path.join(evidenceDir, 'instagram-picker-direct-failure.xml'), await driver.getPageSource().catch(() => ''), 'utf8').catch(() => {});
  await driver.saveScreenshot(path.join(evidenceDir, 'instagram-picker-direct-failure.png')).catch(() => {});
  throw error;
} finally {
  await driver.deleteSession().catch(() => {});
}
