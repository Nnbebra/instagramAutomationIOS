import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { remote } from 'webdriverio';
import { collectInstagramProfileInventory } from '../src/main/instagram-profile-inventory.js';
import { createInstagramWdaInventoryAdapter, tapInstagramOwnProfileTab } from '../src/main/instagram-wda-inventory.js';
import { createTrustedIpadFrameProvider } from '../src/main/ipad-fast-frame-provider.js';

const udid = process.env.IPAD_UDID?.trim();
const targetProfile = process.env.IPAD_INSTAGRAM_PROFILE?.trim().replace(/^@+/u, '').toLowerCase();
if (!udid || !targetProfile) throw new Error('Set IPAD_UDID and IPAD_INSTAGRAM_PROFILE to bind this live history audit to the intended iPad and account.');
if (!/^[a-z0-9_.]{1,30}$/u.test(targetProfile)) throw new Error('Invalid Instagram profile handle.');

const outputDirectory = path.resolve(process.env.IPAD_PROFILE_AUDIT_DIR ?? 'test-results/codex-ipad-live-current');
await mkdir(outputDirectory, { recursive: true });
const driver = await remote({
  hostname: process.env.APPIUM_HOST?.trim() || '127.0.0.1',
  port: Number(process.env.APPIUM_PORT ?? 4723),
  path: process.env.APPIUM_PATH ?? '/',
  logLevel: 'error',
  connectionRetryTimeout: 120_000,
  capabilities: {
    platformName: 'iOS',
    'appium:automationName': 'XCUITest',
    'appium:deviceName': 'iPad',
    'appium:udid': udid,
    'appium:webDriverAgentUrl': process.env.IPAD_WDA_URL ?? 'http://127.0.0.1:8101',
    'appium:useNewWDA': false,
    'appium:noReset': true,
    'appium:autoLaunch': false,
    'appium:newCommandTimeout': 900,
  },
});

const abort = new AbortController();
const timeout = setTimeout(() => abort.abort(new Error('Instagram profile inventory exceeded 20 minutes.')), 20 * 60_000);
let observedForegroundBundleId: string | null = null;
try {
  await driver.activateApp('com.burbn.instagram');
  await driver.pause(1_500);
  if (process.env.IPAD_FAST_FRAME_URL && await driver.getOrientation() !== 'LANDSCAPE') {
    await driver.setOrientation('LANDSCAPE');
    await driver.pause(1_500);
  }
  if (process.env.IPAD_FAST_FRAME_URL) {
    const capabilityUdid = String((driver.capabilities as Record<string, unknown>)['appium:udid']
      ?? (driver.capabilities as Record<string, unknown>).udid ?? '').trim();
    if (capabilityUdid !== udid || process.env.IPAD_FAST_FRAME_UDID !== udid) {
      throw new Error('Fast-frame provider and Appium are not bound to the same exact iPad UDID.');
    }
    await createTrustedIpadFrameProvider({
      baseUrl: process.env.IPAD_FAST_FRAME_URL,
      udid,
      expectedWidth: Number(process.env.IPAD_FAST_FRAME_WIDTH ?? 2048),
      expectedHeight: Number(process.env.IPAD_FAST_FRAME_HEIGHT ?? 1536),
      framePath: process.env.IPAD_FAST_FRAME_PATH === '/frame-small.png' ? '/frame-small.png' : '/frame.png',
    }).nextFrame(abort.signal);
    console.log(JSON.stringify({ action: 'verified-fast-frame-provider', device: udid }));
  }
  const foreground = await driver.executeScript('mobile: activeAppInfo', []) as { bundleId?: string };
  observedForegroundBundleId = foreground?.bundleId ?? null;
  if (foreground?.bundleId !== 'com.burbn.instagram') {
    throw new Error(`Instagram profile inventory requires Instagram foreground (${foreground?.bundleId ?? 'unknown'}); no profile tap or picker action was sent.`);
  }
  const profileTab = await driver.$('~profile-tab');
  const switchTitle = await driver.$('~user-switch-title-button');
  const initialXml = await driver.getPageSource();
  // A diagnostic run may leave the account drawer open. In that case the
  // profile title exists in the accessibility tree but is hidden behind the
  // modal; the account rows themselves are the authoritative visible target.
  const drawerWasOpen = initialXml.includes(`Профиль (INSTAGRAM), ${targetProfile}`);
  if (!drawerWasOpen && !(await switchTitle.isDisplayed().catch(() => false))) {
    const closeButton = await driver.$('-ios predicate string:type == "XCUIElementTypeButton" AND label == "Закрыть"');
    if (await closeButton.isExisting().catch(() => false)) {
      const loc = await closeButton.getLocation().catch(() => null);
      const size = await closeButton.getSize().catch(() => null);
      if (loc && size) {
        await driver.execute('mobile: tap', { x: loc.x + Math.floor(size.width / 2), y: loc.y + Math.floor(size.height / 2), duration: 0.15 });
      } else {
        await closeButton.click().catch(() => {});
      }
    }
    await tapInstagramOwnProfileTab(driver as never, await driver.getPageSource().catch(() => initialXml)).catch(() => {});
  }
  if (!drawerWasOpen) await switchTitle.waitForDisplayed({ timeout: 15_000 });
  let activeHandle = String(await switchTitle.getAttribute('label').catch(() => '')).trim().replace(/^@+/u, '').toLowerCase();

  if (activeHandle !== targetProfile) {
    if (!drawerWasOpen) await switchTitle.click();
    const escaped = JSON.stringify(targetProfile);
    const rows = await driver.$$(`-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeCell") AND label CONTAINS[c] ${escaped}`);
    const matches: string[] = [];
    for (const row of rows) {
      const label = String(await row.getAttribute('label').catch(() => '')).trim();
      if (label.toLowerCase().startsWith(`профиль (instagram), ${targetProfile}`)) matches.push(label);
    }
    if (matches.length !== 1) throw new Error(`Instagram account switcher exposes ${matches.length} exact rows for @${targetProfile}; no profile scan was started.`);
    const targetLabel = matches[0]!;
    const targetRow = await driver.$(`-ios predicate string:(type == "XCUIElementTypeButton" OR type == "XCUIElementTypeCell") AND label == ${JSON.stringify(targetLabel)} AND visible == 1`);
    await targetRow.waitForDisplayed({ timeout: 5_000 });
    await targetRow.click();
    await driver.waitUntil(async () => {
      const title = await driver.$('~user-switch-title-button');
      if (!(await title.isDisplayed().catch(() => false))) return false;
      activeHandle = String(await title.getAttribute('label').catch(() => '')).trim().replace(/^@+/u, '').toLowerCase();
      return activeHandle === targetProfile;
    }, { timeout: 20_000, timeoutMsg: `Instagram did not switch to @${targetProfile}.` });
    console.log(JSON.stringify({ action: 'selected-existing-session', requestedProfile: targetProfile, observedSwitcherLabel: targetLabel }));
  }

  let captureNumber = 0;
  let sourceNumber = 0;
  const auditDriver = process.env.IPAD_PROFILE_CAPTURE_FRAMES === '1' ? new Proxy(driver, {
    get(target, property, receiver) {
      if (property === 'getPageSource') return async () => {
        const source = await target.getPageSource();
        const sequence = sourceNumber++;
        const slot = sequence % 96;
        await writeFile(path.join(outputDirectory, `source-${slot}.xml`), source);
        await writeFile(path.join(outputDirectory, 'source-order.json'), JSON.stringify({ latest: sequence, slot }) + '\n');
        return source;
      };
      if (property !== 'takeScreenshot') return Reflect.get(target, property, receiver);
      return async () => {
        const screenshot = await target.takeScreenshot();
        const sequence = captureNumber++;
        const slot = sequence % 16;
        await writeFile(path.join(outputDirectory, `capture-${slot}.png`), Buffer.from(screenshot, 'base64'));
        await writeFile(path.join(outputDirectory, 'capture-order.json'), JSON.stringify({ latest: sequence, slot }) + '\n');
        return screenshot;
      };
    },
  }) : driver;
  const result = await collectInstagramProfileInventory(
    createInstagramWdaInventoryAdapter(auditDriver as never), targetProfile, abort.signal,
  );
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
      fingerprints: item.frameFingerprints?.map(frame => ({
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
  await driver.saveScreenshot(path.join(outputDirectory, `instagram-profile-${targetProfile}-inventory.png`)).catch(() => {});
  console.log(JSON.stringify({ ...summary, artifactPath }));
} catch (error) {
  const xml = await driver.getPageSource().catch(() => '');
  const message = error instanceof Error ? error.message : String(error);
  await writeFile(path.join(outputDirectory, `instagram-profile-${targetProfile}-inventory-failure.json`), `${JSON.stringify({
    device: udid,
    requestedProfile: targetProfile,
    observedForegroundBundleId,
    error: message,
    capturedAt: new Date().toISOString(),
  }, null, 2)}\n`, 'utf8').catch(() => {});
  await writeFile(path.join(outputDirectory, `instagram-profile-${targetProfile}-inventory-failure.xml`), xml, 'utf8').catch(() => {});
  await driver.saveScreenshot(path.join(outputDirectory, `instagram-profile-${targetProfile}-inventory-failure.png`)).catch(() => {});
  throw error;
} finally {
  clearTimeout(timeout);
  await driver.deleteSession().catch(() => {});
}
