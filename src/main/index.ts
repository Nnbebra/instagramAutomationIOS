import { app, BrowserWindow, shell, powerSaveBlocker } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AutomationEngine } from './automation-engine.js';
import { AppiumService } from './appium-service.js';
import { registerIpc } from './ipc.js';
import { ensureMediaQueue, resolveMediaQueueDirectory } from './media-queue.js';
import { MediaHistory } from './media-history.js';
import { SessionStateStore } from './session-state.js';
import { loadEnduranceRuntimeConfig } from './endurance-config.js';
import { loadGenericUiDriverConfig } from './generic-ui-config.js';
import { loadGenericEventExecutorConfig } from './generic-event-config.js';
import { ScreenStreamService } from './screen-stream-service.js';
import { windowsKeepAwake } from './windows-keep-awake.js';
import { overnightFlightRecorder } from './overnight-flight-recorder.js';
import { LocalAppiumService } from './local-appium-service.js';
import { LocalIphoneWda } from './local-iphone-wda.js';
import { loadLocalIphoneConfig, resolveLocalDeviceConfig } from './local-iphone-config.js';
import { normalizeRunConfig } from './config.js';
import { LocalRunStore } from './local-run-store.js';

// Keep the local iPhone edition separate from existing Instagram Flow data.
app.setName('Instagram Flow iPhone 11');
app.setPath('userData', path.join(process.env.LOCALAPPDATA || app.getPath('appData'), 'Instagram Flow iPhone 11'));
process.env.LOCAL_IPHONE_EDITION = '1';

// Top-level crash guards to prevent silent process termination
process.on('uncaughtException', (error) => {
  console.error('[CRASH GUARD] Uncaught Exception:', error);
  try {
    const crashLogPath = path.join(app.getPath('userData'), 'crash.log');
    fs.appendFileSync(
      crashLogPath,
      `[${new Date().toISOString()}] Uncaught Exception: ${error instanceof Error ? (error.stack || error.message) : String(error)}\n`,
    );
  } catch {}
});

process.on('unhandledRejection', (reason) => {
  console.error('[CRASH GUARD] Unhandled Rejection:', reason);
  try {
    const crashLogPath = path.join(app.getPath('userData'), 'crash.log');
    fs.appendFileSync(
      crashLogPath,
      `[${new Date().toISOString()}] Unhandled Rejection: ${reason instanceof Error ? (reason.stack || reason.message) : String(reason)}\n`,
    );
  } catch {}
});

app.on('child-process-gone', (_event, details) => {
  console.error(`[CRASH GUARD] Child process gone (type: ${details.type}, reason: ${details.reason}, exitCode: ${details.exitCode})`);
  try {
    const crashLogPath = path.join(app.getPath('userData'), 'crash.log');
    fs.appendFileSync(
      crashLogPath,
      `[${new Date().toISOString()}] child-process-gone: ${JSON.stringify(details)}\n`,
    );
  } catch {}
});

const currentDirectory = path.dirname(fileURLToPath(import.meta.url));
let mainWindow: BrowserWindow | null = null;
let appiumService: AppiumService | null = null;
let localWda: LocalIphoneWda | null = null;
let screenStreamService: ScreenStreamService | null = null;

// Prevent Chromium disk cache permission errors and file locking on Windows
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
app.commandLine.appendSwitch('disable-http-cache');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-dev-shm-usage');
app.commandLine.appendSwitch('no-sandbox');

if (!app.isPackaged || process.env.UI_E2E_REMOTE_DEBUGGING === '1') {
  app.commandLine.appendSwitch('remote-debugging-port', process.env.UI_E2E_REMOTE_DEBUGGING_PORT ?? '9223');
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

async function createWindow(): Promise<void> {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 1080,
    minHeight: 720,
    backgroundColor: '#08111f',
    show: true,
    title: 'Instagram Flow iPhone 11',
    webPreferences: {
      preload: path.join(currentDirectory, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    console.error(`[CRASH GUARD] Render process gone (reason: ${details.reason}, exitCode: ${details.exitCode})`);
    try {
      const crashLogPath = path.join(app.getPath('userData'), 'crash.log');
      fs.appendFileSync(
        crashLogPath,
        `[${new Date().toISOString()}] render-process-gone: ${JSON.stringify(details)}\n`,
      );
    } catch {}
    if (details.reason !== 'clean-exit' && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.reload();
    }
  });

  mainWindow.webContents.on('did-finish-load', async () => {
    const bridgeReady = await mainWindow?.webContents.executeJavaScript(
      "typeof window.testStand === 'object'",
      true,
    );
    console.info(`[desktop] preload IPC bridge: ${bridgeReady ? 'ready' : 'missing'}`);
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
    mainWindow?.focus();
  });

  const dataDirectory = path.join(app.getPath('userData'), 'data');
  const localDevice = await loadLocalIphoneConfig(app.getPath('userData'));
  process.env.PYTHON_PATH = localDevice.pythonPath;
  process.env.FFMPEG_PATH = app.isPackaged
    ? path.join(process.resourcesPath, 'bin', 'ffmpeg.exe')
    : path.join(app.getAppPath(), 'node_modules', 'ffmpeg-static', 'ffmpeg.exe');
  process.env.TRAFFIC_AUTOMATION_DATA_DIRECTORY = dataDirectory;
  const artifactsDirectory = path.join(app.getPath('userData'), 'artifacts');
  const mediaQueueDirectory = resolveMediaQueueDirectory(app.isPackaged
    ? path.join(app.getPath('videos'), 'Instagram Flow iPhone 11', 'video-queue')
    : undefined);
  process.env.TRAFFIC_AUTOMATION_MEDIA_QUEUE_DIRECTORY = mediaQueueDirectory;
  const mediaHistoryPath = app.isPackaged
    ? path.join(app.getPath('userData'), 'test-results', 'media-history.json')
    : path.resolve(process.cwd(), 'test-results', 'media-history.json');
  const screenshotsDirectory = app.isPackaged
    ? path.join(app.getPath('userData'), 'test-results', 'screenshots')
    : path.resolve(process.cwd(), 'test-results', 'screenshots');
  const sessionStatePath = path.join(dataDirectory, 'session-state.json');
  const enduranceConfigPath = app.isPackaged
    ? path.join(app.getAppPath(), 'runtime-config.json')
    : path.resolve(process.cwd(), 'runtime-config.json');
  const mediaHistory = new MediaHistory(mediaHistoryPath);
  const sessionStateStore = new SessionStateStore(sessionStatePath);
  await ensureMediaQueue(mediaQueueDirectory);
  await mediaHistory.initialize();
  await sessionStateStore.initialize();
  const enduranceConfig = await loadEnduranceRuntimeConfig(enduranceConfigPath);
  const genericUiConfig = await loadGenericUiDriverConfig(enduranceConfigPath);
  const genericEventConfig = await loadGenericEventExecutorConfig(enduranceConfigPath);
  const store = new LocalRunStore(dataDirectory, localDevice);
  await store.initialize();
  const initialSettings = normalizeRunConfig(store.getSettings());
  const activeDevice = resolveLocalDeviceConfig(localDevice, initialSettings.localDeviceTarget);
  process.env.LOCAL_IPHONE_DEVICE_KEY = activeDevice.deviceKey;
  process.env.WDA_BUNDLE_ID = activeDevice.runnerBundleId;
  overnightFlightRecorder.setLogsDirectory(path.join(app.getPath('userData'), 'logs'));
  await overnightFlightRecorder.initialize();

  const runtimeRoot = app.isPackaged ? path.join(process.resourcesPath, 'app.asar.unpacked') : app.getAppPath();
  process.env.LOCAL_IPHONE_RESOURCES_ROOT = runtimeRoot;
  appiumService = new LocalAppiumService(
    runtimeRoot,
    path.join(app.getPath('userData'), 'runtime', 'node.exe'),
    path.join(app.getPath('userData'), 'appium'),
  );
  localWda = new LocalIphoneWda({
    pythonPath: activeDevice.pythonPath,
    udid: activeDevice.udid,
    runnerBundleId: activeDevice.runnerBundleId,
    productType: activeDevice.productType,
    deviceLabel: activeDevice.label,
    iosVersion: activeDevice.iosVersion,
  });
  const engine = new AutomationEngine(
    store,
    appiumService,
    artifactsDirectory,
    screenshotsDirectory,
    mediaHistory,
    sessionStateStore,
    enduranceConfig,
    genericUiConfig,
    genericEventConfig,
    localWda,
    dataDirectory,
  );
  await engine.recoverPendingPublicationProjections();
  // Sync historical published video counts from SQLite into AccountMemory and run background compaction
  void engine.recapDb.getPublishedVideoCountsByProfile()
    .then(counts => sessionStateStore.syncPublishedCounts(counts))
    .catch(() => {});
  void engine.recapDb.compactTransientTables(14).catch(() => {});

  screenStreamService = new ScreenStreamService({
    projectRoot: runtimeRoot,
    port: 8199,
    udid: activeDevice.udid,
  });

  const applyLocalDeviceTarget = (targetKey?: string | null): boolean => {
    const resolved = resolveLocalDeviceConfig(localDevice, targetKey);
    process.env.LOCAL_IPHONE_DEVICE_KEY = resolved.deviceKey;
    process.env.WDA_BUNDLE_ID = resolved.runnerBundleId;
    screenStreamService?.setUdid(resolved.udid);
    return localWda?.setTarget({
      udid: resolved.udid,
      runnerBundleId: resolved.runnerBundleId,
      productType: resolved.productType,
      deviceLabel: resolved.label,
      iosVersion: resolved.iosVersion,
    }) ?? false;
  };

  registerIpc(mainWindow, engine, store, mediaQueueDirectory, mediaHistory, screenStreamService, applyLocalDeviceTarget);
  void engine.healthCheck();

  if (process.env.ELECTRON_RENDERER_URL) {
    await mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    await mainWindow.loadFile(path.join(currentDirectory, '../renderer/index.html'));
  }
  mainWindow.show();
  mainWindow.focus();
}

app.whenReady().then(async () => {
  // Activate continuous keep-awake and Away Mode protection for unthrottled lid-closed operation
  windowsKeepAwake.startKeepAwake(powerSaveBlocker);

  try {
    await createWindow();
  } catch (error) {
    console.error('[desktop] Failed to create window:', error);
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) void createWindow();
  });
});

app.on('window-all-closed', () => {
  windowsKeepAwake.stopKeepAwake(powerSaveBlocker);
  screenStreamService?.stop();
  appiumService?.stop();
  localWda?.stop();
  if (process.platform !== 'darwin') app.quit();
});
