import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { QuantuneServerHandle, QuantuneServerOptions } from '../server';
import {
  buildDesktopServerEnv,
  cleanupStaleQuantuneTempFiles,
  isAllowedLoopbackUrl,
  listProjectFilesInDir,
  loadProjectJsonFromDir,
  resolveBundledFfmpegPaths,
  resolveProjectsDirectory,
  saveProjectJsonToDir,
  shouldEnableSafeGraphics,
} from './desktopRuntime';

type CreateQuantuneServerFn = (options?: QuantuneServerOptions) => Promise<QuantuneServerHandle>;

const safeGraphicsEnabled = shouldEnableSafeGraphics(process.argv, process.env);
if (safeGraphicsEnabled) {
  app.disableHardwareAcceleration();
}

const totalMemoryBytes = os.totalmem();
const projectsDir = resolveProjectsDirectory();
const appRoot = app.isPackaged ? app.getAppPath() : path.resolve(__dirname, '..');
const bundledFfmpeg = resolveBundledFfmpegPaths({
  isPackaged: app.isPackaged,
  resourcesPath: process.resourcesPath,
  appRoot,
});
const serverEnvConfig = buildDesktopServerEnv({
  totalMemoryBytes,
  existingEnv: process.env,
  bundledFfmpeg,
  projectsDir,
});

// Constrain V8 heap inside Chromium Renderer on 8 GB laptops so OS + DSP + FFmpeg stay responsive
app.commandLine.appendSwitch(
  'js-flags',
  `--max-old-space-size=${serverEnvConfig.rendererMaxOldSpaceMb}`
);

// Prevent duplicate desktop instances competing for RAM/FFmpeg on 8 GB machines
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

let mainWindow: BrowserWindow | null = null;
let serverHandle: QuantuneServerHandle | null = null;
let isShuttingDown = false;
let gpuCrashCount = 0;

function loadCreateQuantuneServer(): CreateQuantuneServerFn {
  // Always mark embedded mode BEFORE loading server module so it never auto-binds port 3000
  for (const [key, value] of Object.entries(serverEnvConfig.env)) {
    if (!process.env[key]) {
      process.env[key] = value;
    }
  }
  process.env.QUANTUNE_EMBEDDED_SERVER = '1';
  process.env.NODE_ENV = 'production';

  const bundledServerPath = path.resolve(appRoot, 'dist-server', 'server.cjs');
  if (!fs.existsSync(bundledServerPath)) {
    throw new Error(
      `Gömülü sunucu paketi bulunamadı: ${bundledServerPath}. Önce "npm run electron:build" çalıştırın.`
    );
  }

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = require(bundledServerPath) as { createQuantuneServer?: CreateQuantuneServerFn };
  if (typeof mod.createQuantuneServer !== 'function') {
    throw new Error('dist-server/server.cjs geçerli createQuantuneServer fonksiyonunu dışa aktarmıyor.');
  }
  return mod.createQuantuneServer;
}

function resolveDistDirectory(): string {
  const distDir = path.resolve(appRoot, 'dist');
  const indexPath = path.join(distDir, 'index.html');
  if (!fs.existsSync(indexPath)) {
    throw new Error(
      `Web Studio üretim derlemesi bulunamadı: ${indexPath}. Önce "npm run build" çalıştırın.`
    );
  }
  return distDir;
}

async function ensureProjectsDirectory(): Promise<void> {
  await fs.promises.mkdir(projectsDir, { recursive: true }).catch(() => {});
}

async function shutdownCleanly(): Promise<void> {
  if (isShuttingDown) return;
  isShuttingDown = true;

  if (serverHandle) {
    const handle = serverHandle;
    serverHandle = null;
    await handle.close().catch(() => {});
  }

  await cleanupStaleQuantuneTempFiles(os.tmpdir(), 0).catch(() => {});
}

function registerIpcHandlers(): void {
  ipcMain.handle('quantune:get-runtime-info', () => ({
    appVersion: app.getVersion(),
    electronVersion: process.versions.electron,
    nodeVersion: process.versions.node,
    platform: process.platform,
    arch: process.arch,
    lowRamProfile: serverEnvConfig.lowRamProfile,
    safeGraphics: safeGraphicsEnabled,
    serverUrl: serverHandle?.url ?? '',
    projectsDir,
    bundledFfmpeg: Boolean(bundledFfmpeg.ffmpegPath && bundledFfmpeg.ffprobePath),
  }));

  ipcMain.handle('quantune:open-projects-folder', async () => {
    try {
      await ensureProjectsDirectory();
      const errMsg = await shell.openPath(projectsDir);
      if (errMsg) {
        return { ok: false, path: projectsDir, error: errMsg };
      }
      return { ok: true, path: projectsDir };
    } catch (err) {
      return {
        ok: false,
        path: projectsDir,
        error: err instanceof Error ? err.message : 'Proje klasörü açılamadı.',
      };
    }
  });

  ipcMain.handle(
    'quantune:save-project-file',
    async (_event, payload: { fileName: string; jsonContent: string }) => {
      try {
        await ensureProjectsDirectory();
        const saved = await saveProjectJsonToDir(projectsDir, payload.fileName, payload.jsonContent);
        return { ok: true, ...saved };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Proje dosyası kaydedilemedi.',
        };
      }
    }
  );

  ipcMain.handle('quantune:list-project-files', async () => {
    try {
      await ensureProjectsDirectory();
      const files = await listProjectFilesInDir(projectsDir);
      return { ok: true, projectsDir, files };
    } catch (err) {
      return {
        ok: false,
        projectsDir,
        files: [],
        error: err instanceof Error ? err.message : 'Proje listesi okunamadı.',
      };
    }
  });

  ipcMain.handle('quantune:load-project-file', async (_event, fileName: string) => {
    try {
      const loaded = await loadProjectJsonFromDir(projectsDir, fileName);
      return { ok: true, ...loaded };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Proje dosyası yüklenemedi.',
      };
    }
  });
}

async function createMainWindow(serverUrl: string): Promise<BrowserWindow> {
  const preloadPath = path.resolve(__dirname, 'preload.cjs');
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1120,
    minHeight: 720,
    title: 'QUANTUNE AI Audio Engineer — Professional Edition',
    backgroundColor: '#0B0D11',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });

  // Strict origin confinement: keep renderer locked to the embedded 127.0.0.1 backend
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, targetUrl) => {
    if (!isAllowedLoopbackUrl(targetUrl, serverUrl)) {
      event.preventDefault();
    }
  });

  // Native file save/download handling without leaving Electron window
  win.webContents.session.on('will-download', (_event, item) => {
    const defaultPath = path.join(projectsDir, item.getFilename());
    item.setSaveDialogOptions({
      title: 'QUANTUNE Çıktısını Kaydet',
      defaultPath,
    });
  });

  win.once('ready-to-show', () => {
    win.show();
  });

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  await win.loadURL(serverUrl);
  return win;
}

if (gotSingleInstanceLock) {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  // Monitor Chromium GPU process crashes on hybrid Intel + RTX 3050 Optimus laptops
  app.on('child-process-gone', (_event, details) => {
    if (details.type === 'GPU' && details.reason !== 'clean-exit') {
      gpuCrashCount++;
      console.warn(`QUANTUNE GPU process exited unexpectedly (${details.reason}), count=${gpuCrashCount}`);
      if (gpuCrashCount >= 2 && !safeGraphicsEnabled) {
        dialog.showErrorBox(
          'QUANTUNE Grafik Kurtarma',
          'Grafik sürücüsü beklenmedik şekilde sonlandı. Uygulamayı "--safe-graphics" parametresi ile yeniden başlatarak yazılım grafik modunu etkinleştirebilirsiniz.'
        );
      }
    }
  });

  app.on('before-quit', (event) => {
    if (!isShuttingDown && serverHandle) {
      event.preventDefault();
      shutdownCleanly().finally(() => {
        app.exit(0);
      });
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.whenReady().then(async () => {
    try {
      Menu.setApplicationMenu(null);
      await ensureProjectsDirectory();
      // Remove stale temp leftovers from any prior abrupt power loss (>1 hour old)
      await cleanupStaleQuantuneTempFiles(os.tmpdir(), 60 * 60 * 1000).catch(() => {});

      const distDir = resolveDistDirectory();
      const createQuantuneServer = loadCreateQuantuneServer();

      serverHandle = await createQuantuneServer({
        host: '127.0.0.1',
        port: 0,
        isProd: true,
        distDir,
        maxConcurrentFfmpegJobs: serverEnvConfig.maxConcurrentFfmpegJobs,
        maxServerRssMiB: serverEnvConfig.maxServerRssMiB,
        quiet: true,
      });

      registerIpcHandlers();
      mainWindow = await createMainWindow(serverHandle.url);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error('QUANTUNE Desktop startup error:', message);
      dialog.showErrorBox('QUANTUNE Başlatma Hatası', message);
      await shutdownCleanly();
      app.exit(1);
    }
  });
}
