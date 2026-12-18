import { dialog, ipcMain, shell, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import type { RunConfig } from '../shared/types.js';
import type { DuplicateGateAuditSummary } from '../shared/types.js';
import { AutomationEngine } from './automation-engine.js';
import { normalizeRunConfig, runConfigSchema } from './config.js';
import { displayLocalIphoneSettings, scopeLocalIphoneAccounts, scopeLocalIphoneRun } from './local-iphone-account-scope.js';
import { listMediaQueue } from './media-queue.js';
import { RunStore } from './run-store.js';
import { MediaHistory } from './media-history.js';
import type { ScreenStreamService } from './screen-stream-service.js';

export function registerIpc(
  window: BrowserWindow,
  engine: AutomationEngine,
  store: RunStore,
  mediaQueueDirectory: string,
  mediaHistory: MediaHistory,
  screenStreamService: ScreenStreamService,
  onLocalDeviceTargetChange?: (deviceKey?: string | null) => boolean,
): void {
  const trusted = (event: IpcMainInvokeEvent): void => {
    if (event.sender.id !== window.webContents.id) {
      throw new Error('Rejected IPC from an untrusted renderer');
    }
  };

  ipcMain.handle('stand:snapshot', async event => {
    trusted(event);
    return engine.snapshot();
  });

  ipcMain.handle('stand:refresh', async event => {
    trusted(event);
    return engine.snapshot();
  });

  ipcMain.handle('stand:check-device', async (event, _targetDevice?: 'iphone' | 'ipad') => {
    trusted(event);
    return engine.checkDeviceStatusAndSnapshot('iphone');
  });

  ipcMain.handle('stand:health', async event => {
    trusted(event);
    return engine.healthCheck();
  });

  ipcMain.handle('stand:discover-accounts', async event => {
    trusted(event);
    return engine.discoverAccountsOnDevice();
  });

  ipcMain.handle('stand:analyze-reach', async event => {
    trusted(event);
    return engine.analyzeAccountsReach();
  });

  ipcMain.handle('stand:new-qa-run', async event => {
    trusted(event);
    return engine.beginNewQaRun();
  });

  ipcMain.handle('stand:set-profile-vpn-server', async (event, profileId: string, server: string) => {
    trusted(event);
    return engine.setProfileVpnServer(profileId, server);
  });

  ipcMain.handle('stand:recap', async event => {
    trusted(event);
    return engine.getRecap();
  });

  ipcMain.handle('media:duplicate-gate-audits', async (event, limit?: number): Promise<DuplicateGateAuditSummary[]> => {
    trusted(event);
    return engine.videoVault.listRecentInstagramDuplicateGateAudits({ limit });
  });

  ipcMain.handle('settings:get', async event => {
    trusted(event);
    return displayLocalIphoneSettings(normalizeRunConfig(store.getSettings()));
  });

  ipcMain.handle('settings:save', async (event, raw: unknown) => {
    trusted(event);
    const parsed = runConfigSchema.parse(raw) as RunConfig;
    const previousTarget = normalizeRunConfig(store.getSettings()).localDeviceTarget;
    const targetSwitched = Boolean(parsed.localDeviceTarget && parsed.localDeviceTarget !== previousTarget);
    if (targetSwitched) {
      await store.saveSettings(parsed);
      const switched = displayLocalIphoneSettings(normalizeRunConfig(store.getSettings()));
      await store.saveSettings(switched);
      const saved = displayLocalIphoneSettings(normalizeRunConfig(store.getSettings()));
      if (saved.deviceUdid) {
        screenStreamService.setUdid(saved.deviceUdid);
      }
      if (onLocalDeviceTargetChange?.(saved.localDeviceTarget)) {
        void engine.checkDeviceStatusAndSnapshot('iphone').catch(() => {});
      }
      return saved;
    }
    const config = scopeLocalIphoneAccounts(parsed);
    await store.saveSettings(config);
    const saved = displayLocalIphoneSettings(normalizeRunConfig(store.getSettings()));
    if (saved.deviceUdid) {
      screenStreamService.setUdid(saved.deviceUdid);
    }
    onLocalDeviceTargetChange?.(saved.localDeviceTarget);
    return saved;
  });

  ipcMain.handle('run:start', async (event, raw: unknown) => {
    trusted(event);
    const requested = runConfigSchema.parse(raw) as RunConfig;
    const parsed = scopeLocalIphoneRun(requested);
    const publishedPaths = new Set(
      mediaHistory.publishedPaths(parsed.activeProfileId).map(filePath => filePath.toLocaleLowerCase()),
    );
    const queue = await listMediaQueue(mediaQueueDirectory, publishedPaths);
    const allQueuePaths = queue.map(item => item.path);
    
    let nextMedia = parsed.mediaPath;
    const selectedIsAvailable = queue.some(item =>
      item.status === 'queued' && item.path.toLocaleLowerCase() === parsed.mediaPath.toLocaleLowerCase(),
    );

    if (process.env.LOCAL_IPHONE_EDITION === '1' && parsed.scenario === 'master-pipeline' && !(parsed.validationSessionSeconds > 0)) {
      // Preserve an operator selection. Automatic selection waits for the account-specific audit.
      nextMedia = selectedIsAvailable ? nextMedia : '';
    } else if (
      !selectedIsAvailable
      || (parsed.operationMode === 'warmup-publish' && nextMedia && mediaHistory.isLastPublished(parsed.activeProfileId, nextMedia))
    ) {
      const eligible = mediaHistory.pickNextEligibleVideo(parsed.activeProfileId, allQueuePaths);
      if (eligible) {
        nextMedia = eligible;
      } else {
        nextMedia = queue.find(item => item.status === 'queued')?.path ?? parsed.mediaPath;
      }
    }

    const config: RunConfig = {
      ...parsed,
      profileSelectors: scopeLocalIphoneAccounts({ ...requested, activeProfileId: parsed.activeProfileId }).profileSelectors,
      mediaPath: nextMedia,
    };
    await store.saveSettings(config);
    const saved = normalizeRunConfig(store.getSettings());
    if (saved.deviceUdid) {
      screenStreamService.setUdid(saved.deviceUdid);
    }
    return engine.start(saved);
  });

  ipcMain.handle('run:stop', async event => {
    trusted(event);
    await engine.stop();
  });

  ipcMain.handle('debug:isolated-dispatch', async event => {
    trusted(event);
    return engine.runIsolatedEventDispatchDebug();
  });

  ipcMain.handle('debug:generic-wda', async event => {
    trusted(event);
    return engine.runGenericWdaFixtureTest();
  });

  ipcMain.handle('debug:generic-event', async event => {
    trusted(event);
    return engine.runGenericEventExecutorTest();
  });

  ipcMain.handle('media:choose', async event => {
    trusted(event);
    const result = await dialog.showOpenDialog(window, {
      title: 'Choose a test video',
      properties: ['openFile'],
      filters: [{ name: 'Video', extensions: ['mp4', 'mov', 'm4v'] }],
    });
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });

  ipcMain.handle('media:queue:list', async event => {
    trusted(event);
    const profileId = normalizeRunConfig(store.getSettings()).activeProfileId;
    const publishedPaths = new Set(
      mediaHistory.publishedPaths(profileId).map(filePath => filePath.toLocaleLowerCase()),
    );
    return listMediaQueue(mediaQueueDirectory, publishedPaths);
  });

  ipcMain.handle('media:queue:directory', event => {
    trusted(event);
    return mediaQueueDirectory;
  });

  ipcMain.handle('media:queue:open', async event => {
    trusted(event);
    const error = await shell.openPath(mediaQueueDirectory);
    if (error) throw new Error(error);
  });

  ipcMain.handle('screen:status', async event => {
    trusted(event);
    return screenStreamService.getStatus();
  });

  ipcMain.handle('screen:get-frame', async event => {
    trusted(event);
    return screenStreamService.getLatestFrameBase64();
  });

  ipcMain.handle('screen:toggle', async (event, enabled: boolean) => {
    trusted(event);
    if (enabled) {
      return screenStreamService.start();
    } else {
      screenStreamService.stop();
      return screenStreamService.getStatus();
    }
  });

  ipcMain.handle('screen:tap', async (event, x: number, y: number) => {
    trusted(event);
    return screenStreamService.tap(x, y);
  });

  ipcMain.handle('screen:swipe', async (event, fromX: number, fromY: number, toX: number, toY: number, durationMs?: number) => {
    trusted(event);
    return screenStreamService.swipe(fromX, fromY, toX, toY, durationMs);
  });

  ipcMain.handle('screen:home', async event => {
    trusted(event);
    return screenStreamService.pressHome();
  });

  engine.on('snapshot', snapshot => send(window, 'engine:event', { type: 'snapshot', snapshot }));
  engine.on('log', entry => send(window, 'engine:event', { type: 'log', entry }));
  engine.on('run-finished', run => send(window, 'engine:event', { type: 'run-finished', run }));
}

function send(window: BrowserWindow, channel: string, payload: unknown): void {
  try {
    if (!window.isDestroyed() && window.webContents && !window.webContents.isDestroyed()) {
      window.webContents.send(channel, payload);
    }
  } catch {
    // Window or webContents was destroyed or navigated during event dispatch
  }
}
