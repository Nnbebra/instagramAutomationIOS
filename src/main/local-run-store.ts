import { normalizeLocalDeviceKey, type LocalDeviceKey } from '../shared/local-iphone-profiles.js';
import type { RunConfig } from '../shared/types.js';
import { normalizeRunConfig } from './config.js';
import { resolveLocalDeviceConfig, type ResolvableLocalIphoneConfig } from './local-iphone-config.js';
import { RunStore } from './run-store.js';

type DeviceAccountSnapshot = NonNullable<RunConfig['localDeviceConfigs']>[LocalDeviceKey];

function snapshotDeviceFields(config: RunConfig): NonNullable<DeviceAccountSnapshot> {
  return {
    activeProfileId: config.activeProfileId,
    profileSelectors: [...config.profileSelectors],
    localMainProfileId: config.localMainProfileId ?? '',
    operationMode: config.operationMode,
    publishConfirmed: config.publishConfirmed,
    useExistingPhotoLibraryMedia: config.useExistingPhotoLibraryMedia,
  };
}

/** Keeps all persisted device settings tied to the active configured iPhone while preserving per-device profiles. */
export class LocalRunStore extends RunStore {
  constructor(directory: string, private readonly device: ResolvableLocalIphoneConfig) {
    super(directory);
  }

  override getSettings(): RunConfig {
    const saved = super.getSettings();
    const config = saved ?? normalizeRunConfig({
      activeProfileId: '', profileSelectors: [], ipadActiveProfileId: '', ipadProfileSelectors: [],
      useExistingPhotoLibraryMedia: false,
    });
    return this.bindDevice(config);
  }

  override async saveSettings(settings: RunConfig): Promise<void> {
    const previous = super.getSettings();
    const prevTarget = normalizeLocalDeviceKey(previous?.localDeviceTarget);
    const nextTarget = normalizeLocalDeviceKey(settings.localDeviceTarget ?? previous?.localDeviceTarget);

    const nextDeviceConfigs: NonNullable<RunConfig['localDeviceConfigs']> = {
      ...(previous?.localDeviceConfigs ?? {}),
      ...(settings.localDeviceConfigs ?? {}),
    };

    let merged = settings;
    if (previous && prevTarget !== nextTarget) {
      nextDeviceConfigs[prevTarget] = snapshotDeviceFields(previous);
      const restored = nextDeviceConfigs[nextTarget];
      merged = {
        ...settings,
        localDeviceTarget: nextTarget,
        activeProfileId: restored?.activeProfileId ?? '',
        profileSelectors: restored?.profileSelectors ?? [],
        localMainProfileId: restored?.localMainProfileId ?? '',
        operationMode: restored?.operationMode ?? settings.operationMode,
        iphoneOperationMode: restored?.operationMode ?? settings.iphoneOperationMode,
        publishConfirmed: restored?.publishConfirmed ?? false,
        iphonePublishConfirmed: restored?.publishConfirmed ?? false,
        useExistingPhotoLibraryMedia: restored?.useExistingPhotoLibraryMedia ?? false,
      };
    } else {
      merged = {
        ...settings,
        localDeviceTarget: nextTarget,
      };
    }

    nextDeviceConfigs[nextTarget] = snapshotDeviceFields(merged);
    await super.saveSettings(this.bindDevice({
      ...merged,
      localDeviceConfigs: nextDeviceConfigs,
    }));
  }

  bindDevice(config: RunConfig): RunConfig {
    const activeDevice = resolveLocalDeviceConfig(this.device, config.localDeviceTarget);
    return {
      ...config,
      deviceModel: 'iphone-7-plus', // Existing serialized key for the standalone iPhone pipeline.
      localDeviceTarget: activeDevice.deviceKey,
      autoSelectDevices: false,
      deviceUdid: activeDevice.udid,
      deviceIosVersion: activeDevice.iosVersion,
      iphoneWdaUrl: 'http://127.0.0.1:8100',
      mediaSeederBundleId: activeDevice.mediaSeederBundleId,
      profileVpnServers: {},
      vpnSwapProfileId: '',
      iphoneVpnSwapProfileId: '',
      ipadVpnSwapProfileId: '',
      enableAirplaneModeIpRotation: false,
      ipadProfileSelectors: [],
      ipadActiveProfileId: '',
      telegramBotToken: '',
      telegramAllowedChatId: '',
    };
  }
}
