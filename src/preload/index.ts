import { contextBridge, ipcRenderer } from 'electron';
import type {
  AppSnapshot,
  EngineEvent,
  GenericEventRunReport,
  GenericUiRunReport,
  IsolatedDispatchReport,
  MediaQueueItem,
  RunConfig,
  ScreenInteractionResult,
  ScreenStreamStatus,
  SystemRecapData,
  AccountsReachAnalysisResult,
  DuplicateGateAuditSummary,
} from '../shared/types.js';

const api = {
  snapshot: (): Promise<AppSnapshot> => ipcRenderer.invoke('stand:snapshot'),
  refresh: (): Promise<AppSnapshot> => ipcRenderer.invoke('stand:refresh'),
  checkDevice: (targetDevice?: 'iphone' | 'ipad'): Promise<AppSnapshot> =>
    ipcRenderer.invoke('stand:check-device', targetDevice),
  healthCheck: (): Promise<AppSnapshot> => ipcRenderer.invoke('stand:health'),
  getRecap: (): Promise<SystemRecapData> => ipcRenderer.invoke('stand:recap'),
  getRecentDuplicateGateAudits: (limit = 20): Promise<DuplicateGateAuditSummary[]> =>
    ipcRenderer.invoke('media:duplicate-gate-audits', limit),
  discoverAccounts: (): Promise<string[]> => ipcRenderer.invoke('stand:discover-accounts'),
  analyzeAccountsReach: (): Promise<AccountsReachAnalysisResult> => ipcRenderer.invoke('stand:analyze-reach'),
  beginNewQaRun: (): Promise<AppSnapshot> => ipcRenderer.invoke('stand:new-qa-run'),
  setProfileVpnServer: (profileId: string, server: string): Promise<AppSnapshot> =>
    ipcRenderer.invoke('stand:set-profile-vpn-server', profileId, server),
  getSettings: (): Promise<RunConfig> => ipcRenderer.invoke('settings:get'),
  saveSettings: (config: RunConfig): Promise<RunConfig> =>
    ipcRenderer.invoke('settings:save', config),
  startRun: (config: RunConfig): Promise<{ runId: string }> =>
    ipcRenderer.invoke('run:start', config),
  stopRun: (): Promise<void> => ipcRenderer.invoke('run:stop'),
  runIsolatedDispatchTest: (): Promise<IsolatedDispatchReport> =>
    ipcRenderer.invoke('debug:isolated-dispatch'),
  runGenericWdaTest: (): Promise<GenericUiRunReport> => ipcRenderer.invoke('debug:generic-wda'),
  runGenericEventTest: (): Promise<GenericEventRunReport> => ipcRenderer.invoke('debug:generic-event'),
  chooseVideo: (): Promise<string | null> => ipcRenderer.invoke('media:choose'),
  getMediaQueue: (): Promise<MediaQueueItem[]> => ipcRenderer.invoke('media:queue:list'),
  getMediaQueueDirectory: (): Promise<string> => ipcRenderer.invoke('media:queue:directory'),
  openMediaQueueDirectory: (): Promise<void> => ipcRenderer.invoke('media:queue:open'),
  getScreenStreamStatus: (): Promise<ScreenStreamStatus> => ipcRenderer.invoke('screen:status'),
  getScreenFrame: (): Promise<string | null> => ipcRenderer.invoke('screen:get-frame'),
  toggleScreenStream: (enabled: boolean): Promise<ScreenStreamStatus> => ipcRenderer.invoke('screen:toggle', enabled),
  tapScreen: (x: number, y: number): Promise<ScreenInteractionResult> => ipcRenderer.invoke('screen:tap', x, y),
  swipeScreen: (fromX: number, fromY: number, toX: number, toY: number, durationMs?: number): Promise<ScreenInteractionResult> =>
    ipcRenderer.invoke('screen:swipe', fromX, fromY, toX, toY, durationMs),
  pressHomeScreen: (): Promise<ScreenInteractionResult> => ipcRenderer.invoke('screen:home'),
  onEvent: (callback: (event: EngineEvent) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: EngineEvent): void => callback(payload);
    ipcRenderer.on('engine:event', listener);
    return () => ipcRenderer.removeListener('engine:event', listener);
  },
};

contextBridge.exposeInMainWorld('testStand', api);

export type TestStandApi = typeof api;
