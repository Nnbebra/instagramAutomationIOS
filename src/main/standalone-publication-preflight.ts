import type { ScenarioContext } from './scenarios/context.js';
import { assertAddressedPhotosInventory, assertPublishableInventory, requirePhotoLibraryScope } from './device-media-inventory.js';
import { requireStartupVideoPickerInventory } from './instagram-picker-inventory.js';
import { runPhotosInventoryPreflight, runPickerInventoryPreflight } from './daily-qa-runner.js';
import { prepareDirectInstagramHistory } from './direct-instagram-preflight.js';
import { resolvePreflightDeviceId } from './preflight-device-id.js';
import { detectActiveInstagramProfile, ensureActiveProfile } from './scenarios/account-switcher.js';
import { getLocalAccountPolicy } from '../shared/local-iphone-profiles.js';
import { isLocalIphoneAccountAllowed } from './local-iphone-account-scope.js';
import { ensureTargetApp } from './target-app-activator.js';
import { isLocalPublicationFixture } from './local-publication-test.js';

/** Run the same device and account checks before the standalone publish path. */
export async function prepareStandalonePublication(context: ScenarioContext): Promise<void> {
  const profile = (context.targetProfileId ?? context.profileId ?? context.config.activeProfileId).replace(/^@+/u, '').trim().toLowerCase();
  const localEdition = process.env.LOCAL_IPHONE_EDITION === '1';
  if (!profile || profile !== context.config.activeProfileId.replace(/^@+/u, '').trim().toLowerCase()) {
    throw new Error('Standalone publication requires one explicitly configured target profile.');
  }
  const accountPolicy = getLocalAccountPolicy(context.config.localDeviceTarget);
  if (localEdition && !isLocalIphoneAccountAllowed(profile, accountPolicy)) {
    throw new Error(`Standalone publication is not allowed for @${profile} in the local iPhone edition.`);
  }
  const deviceId = resolvePreflightDeviceId(context);
  if (!deviceId || !context.videoVault) throw new Error('Standalone publication requires an identified device and VideoVault.');
  await runPhotosInventoryPreflight(context, deviceId, context.config.deviceModel ?? 'iphone-7-plus');
  if (context.config.useExistingPhotoLibraryMedia) assertPublishableInventory(context.photosInventory, context.photosInventoryError);
  else assertAddressedPhotosInventory(context.photosInventory);
  requirePhotoLibraryScope(context.photosInventory, context.config.photosInventoryScope);
  const detectProfile = async () => (await detectActiveInstagramProfile(context, profile))?.replace(/^@+/u, '').trim().toLowerCase();
  let visibleProfile = await detectProfile();
  if (localEdition && visibleProfile && visibleProfile !== profile && isLocalIphoneAccountAllowed(visibleProfile, accountPolicy)) {
    await ensureActiveProfile(context, profile, { skipSafeLanding: true });
    visibleProfile = await detectProfile();
  }
  if (visibleProfile !== profile) throw new Error(`Instagram preflight expected @${profile}, observed @${visibleProfile || 'unknown'}.`);
  if (localEdition) {
    // Photos recovery may temporarily foreground MediaSeeder. Reconfirm the
    // target app before the picker, which independently checks the account.
    await ensureTargetApp(context.driver, 'com.burbn.instagram');
  }
  await runPickerInventoryPreflight(context, deviceId);
  requireStartupVideoPickerInventory(context.pickerInventory, context.photosInventory?.expectedCount ?? -1,
    context.config.photosInventoryScope, context.photosInventory?.sourceTotalCount);
  if (!context.pickerInventoryEvidence) throw new Error('Instagram picker inventory evidence was not persisted.');
  if (!isLocalPublicationFixture(profile, context.config.mediaPath)) await prepareDirectInstagramHistory(context, profile);
}
