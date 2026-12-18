import type { ScenarioContext } from './scenarios/context.js';
import { clickDisplayed } from './scenarios/context.js';
import { instagramSelectors } from './scenarios/instagram-selectors.js';
import type { MediaSeederImportRequest } from './mediaseeder-inventory-upload.js';
import { acceptMediaSeederPhotosPermission, validateMediaSeederImportResult } from './device-media-inventory.js';
import { cleanupMediaSeederImport, mediaSeederRead, stageMediaSeederImport } from './local-mediaseeder-usb.js';

/** Transfers and verifies an exact video through this iPhone's private app Documents. */
export async function importMediaSeederVideoOverUsb(context: ScenarioContext, sourcePath: string, request: MediaSeederImportRequest) {
  const { driver, config, signal } = context;
  if (signal.aborted) throw new Error('Run stopped by user');
  const bundleId = config.mediaSeederBundleId;
  const udid = config.deviceUdid;
  if (!udid) throw new Error('Для импорта MediaSeeder не задан UDID iPhone');
  await stageMediaSeederImport(bundleId, sourcePath, request, udid);
  if (signal.aborted) throw new Error('Run stopped by user');
  await driver.executeScript('mobile: terminateApp', [{ bundleId }]).catch(() => {});
  const scope = config.photosInventoryScope;
  await driver.executeScript('mobile: launchApp', [{ bundleId, arguments: [
    ...(scope?.kind === 'recent-videos' ? [`--inventory-recent-count=${scope.count}`] : []),
    ...(scope?.kind === 'album' ? [`--inventory-album-id=${scope.localIdentifier}`, `--inventory-album-title=${scope.title}`] : []),
  ] }]);
  await clickDisplayed(driver, instagramSelectors.publish.mediaSeederImport, 10_000);
  const status = await driver.$(instagramSelectors.publish.mediaSeederSuccess);
  await status.waitForDisplayed({ timeout: 10_000 });
  await driver.waitUntil(async () => {
    if (signal.aborted) throw new Error('Run stopped by user');
    await acceptMediaSeederPhotosPermission(driver).catch(() => false);
    const current = String(await status.getText().catch(() => ''));
    return current.startsWith(`success:${request.requestId}`) || current.startsWith(`failed:${request.requestId}:`) || current.startsWith('failed:unknown:');
  }, { timeout: 180_000, interval: 500, timeoutMsg: 'MediaSeeder USB import did not finish' });
  const current = String(await status.getText().catch(() => ''));
  if (!current.startsWith(`success:${request.requestId}`)) throw new Error(`[MediaSeeder] USB import failed: ${current}`);
  const encoded = await mediaSeederRead(driver, bundleId, `@${bundleId}:documents/import-result-${request.requestId}.json`, udid);
  const result = validateMediaSeederImportResult(JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')), request);
  await cleanupMediaSeederImport(bundleId, request, udid);
  return result;
}
