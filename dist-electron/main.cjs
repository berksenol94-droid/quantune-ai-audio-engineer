"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// electron/main.ts
var import_electron = require("electron");
var import_node_fs2 = __toESM(require("node:fs"), 1);
var import_node_os2 = __toESM(require("node:os"), 1);
var import_node_path2 = __toESM(require("node:path"), 1);

// electron/desktopRuntime.ts
var import_node_fs = __toESM(require("node:fs"), 1);
var import_node_os = __toESM(require("node:os"), 1);
var import_node_path = __toESM(require("node:path"), 1);
var LOW_RAM_THRESHOLD_BYTES = 10 * 1024 * 1024 * 1024;
var QUANTUNE_TEMP_FILE_PREFIXES = [
  "quantune_in_",
  "quantune_out_",
  "quantune_reopen_",
  "quantune_verify_"
];
function isAllowedLoopbackUrl(rawUrl, expectedOrigin) {
  try {
    const parsed = new URL(rawUrl);
    const expected = new URL(expectedOrigin);
    if (parsed.protocol !== "http:") return false;
    if (expected.protocol !== "http:") return false;
    if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") return false;
    return parsed.origin === expected.origin;
  } catch {
    return false;
  }
}
function resolveBundledFfmpegPaths(options) {
  const platform = options.platform ?? process.platform;
  const exists = options.existsSync ?? import_node_fs.default.existsSync;
  const ext = platform === "win32" ? ".exe" : "";
  const candidateDirs = options.isPackaged ? [import_node_path.default.join(options.resourcesPath, "bin")] : [
    import_node_path.default.join(options.appRoot, "electron", "resources", "bin"),
    import_node_path.default.join(options.resourcesPath, "bin")
  ];
  for (const dir of candidateDirs) {
    const ffmpegCandidate = import_node_path.default.join(dir, `ffmpeg${ext}`);
    const ffprobeCandidate = import_node_path.default.join(dir, `ffprobe${ext}`);
    const hasFfmpeg = exists(ffmpegCandidate);
    const hasFfprobe = exists(ffprobeCandidate);
    if (hasFfmpeg || hasFfprobe) {
      return {
        ffmpegPath: hasFfmpeg ? ffmpegCandidate : null,
        ffprobePath: hasFfprobe ? ffprobeCandidate : null,
        binDir: dir
      };
    }
  }
  return {
    ffmpegPath: null,
    ffprobePath: null,
    binDir: null
  };
}
function buildDesktopServerEnv(options) {
  const existing = options.existingEnv ?? {};
  const isLowRam = options.totalMemoryBytes <= LOW_RAM_THRESHOLD_BYTES;
  const lowRamProfile = isLowRam ? "8gb" : "standard";
  const defaultMaxJobs = isLowRam ? 1 : 2;
  const defaultMaxRss = isLowRam ? 1200 : 1600;
  const rendererMaxOldSpaceMb = isLowRam ? 1536 : 3072;
  const parsedJobs = Number(existing.QUANTUNE_MAX_FFMPEG_JOBS);
  const maxConcurrentFfmpegJobs = Number.isFinite(parsedJobs) && parsedJobs >= 1 ? Math.floor(parsedJobs) : defaultMaxJobs;
  const parsedRss = Number(existing.QUANTUNE_MAX_SERVER_RSS_MIB);
  const maxServerRssMiB = Number.isFinite(parsedRss) && parsedRss >= 512 ? Math.floor(parsedRss) : defaultMaxRss;
  const env = {
    NODE_ENV: "production",
    QUANTUNE_EMBEDDED_SERVER: "1",
    QUANTUNE_LOW_RAM_PROFILE: lowRamProfile,
    QUANTUNE_MAX_FFMPEG_JOBS: String(maxConcurrentFfmpegJobs),
    QUANTUNE_MAX_SERVER_RSS_MIB: String(maxServerRssMiB)
  };
  if (options.projectsDir) {
    env.QUANTUNE_PROJECTS_DIR = options.projectsDir;
  }
  if (!existing.QUANTUNE_FFMPEG_PATH && options.bundledFfmpeg?.ffmpegPath) {
    env.QUANTUNE_FFMPEG_PATH = options.bundledFfmpeg.ffmpegPath;
  }
  if (!existing.QUANTUNE_FFPROBE_PATH && options.bundledFfmpeg?.ffprobePath) {
    env.QUANTUNE_FFPROBE_PATH = options.bundledFfmpeg.ffprobePath;
  }
  return {
    env,
    lowRamProfile,
    maxConcurrentFfmpegJobs,
    maxServerRssMiB,
    rendererMaxOldSpaceMb
  };
}
function shouldEnableSafeGraphics(argv, env = process.env) {
  if (env.QUANTUNE_SAFE_GRAPHICS === "1" || env.QUANTUNE_SAFE_GRAPHICS === "true") {
    return true;
  }
  return argv.some((arg) => arg === "--safe-graphics" || arg === "--disable-gpu");
}
function resolveProjectsDirectory(options) {
  const existing = options?.existingEnv ?? process.env;
  const override = existing.QUANTUNE_PROJECTS_DIR?.trim();
  if (override && !override.includes("\0")) {
    return import_node_path.default.resolve(override);
  }
  const home = options?.homeDir ?? import_node_os.default.homedir();
  return import_node_path.default.join(home, "QuantuneProjects");
}
async function cleanupStaleQuantuneTempFiles(tmpDir = import_node_os.default.tmpdir(), maxAgeMs = 0) {
  let removed = 0;
  let failed = 0;
  const now = Date.now();
  let entries;
  try {
    entries = await import_node_fs.default.promises.readdir(tmpDir, { withFileTypes: true });
  } catch {
    return { removed: 0, failed: 0 };
  }
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const matchesPrefix = QUANTUNE_TEMP_FILE_PREFIXES.some((prefix) => entry.name.startsWith(prefix));
    if (!matchesPrefix) continue;
    const fullPath = import_node_path.default.join(tmpDir, entry.name);
    try {
      if (maxAgeMs > 0) {
        const stat = await import_node_fs.default.promises.stat(fullPath);
        if (now - stat.mtimeMs < maxAgeMs) continue;
      }
      await import_node_fs.default.promises.unlink(fullPath);
      removed++;
    } catch {
      failed++;
    }
  }
  return { removed, failed };
}
var PROJECT_FILE_SUFFIX = ".quantune.json";
var MAX_DESKTOP_PROJECT_BYTES = 2 * 1024 * 1024;
function resolveConfinedProjectFilePath(projectsDir2, rawFileName) {
  const baseName = import_node_path.default.basename(rawFileName.trim());
  if (!baseName || baseName !== rawFileName.trim() || baseName.includes("..") || baseName.includes("\0") || !baseName.toLowerCase().endsWith(PROJECT_FILE_SUFFIX)) {
    throw new Error("Ge\xE7ersiz proje dosya ad\u0131 (.quantune.json uzant\u0131l\u0131 basit dosya ad\u0131 gerekli).");
  }
  const resolvedRoot = import_node_path.default.resolve(projectsDir2);
  const resolvedTarget = import_node_path.default.resolve(resolvedRoot, baseName);
  if (!resolvedTarget.startsWith(resolvedRoot + import_node_path.default.sep)) {
    throw new Error("Proje dosyas\u0131 hedef dizin d\u0131\u015F\u0131na \xE7\u0131kamaz.");
  }
  return resolvedTarget;
}
async function saveProjectJsonToDir(projectsDir2, fileName, jsonContent) {
  const bytes = Buffer.from(jsonContent, "utf8");
  if (bytes.length === 0 || bytes.length > MAX_DESKTOP_PROJECT_BYTES) {
    throw new Error("Proje dosyas\u0131 boyutu ge\xE7ersiz (1 B \u2013 2 MB aral\u0131\u011F\u0131nda olmal\u0131).");
  }
  await import_node_fs.default.promises.mkdir(projectsDir2, { recursive: true });
  const targetPath = resolveConfinedProjectFilePath(projectsDir2, fileName);
  const fh = await import_node_fs.default.promises.open(targetPath, "w");
  try {
    await fh.writeFile(bytes);
    await fh.sync();
  } finally {
    await fh.close();
  }
  return {
    fileName: import_node_path.default.basename(targetPath),
    fullPath: targetPath,
    byteLength: bytes.length
  };
}
async function listProjectFilesInDir(projectsDir2) {
  let entries;
  try {
    entries = await import_node_fs.default.promises.readdir(projectsDir2, { withFileTypes: true });
  } catch {
    return [];
  }
  const results = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith(PROJECT_FILE_SUFFIX)) continue;
    try {
      const fullPath = resolveConfinedProjectFilePath(projectsDir2, entry.name);
      const stat = await import_node_fs.default.promises.stat(fullPath);
      if (stat.size <= MAX_DESKTOP_PROJECT_BYTES) {
        results.push({
          fileName: entry.name,
          sizeBytes: stat.size,
          modifiedAt: stat.mtime.toISOString()
        });
      }
    } catch {
    }
  }
  return results.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt)).slice(0, 100);
}
async function loadProjectJsonFromDir(projectsDir2, fileName) {
  const targetPath = resolveConfinedProjectFilePath(projectsDir2, fileName);
  const stat = await import_node_fs.default.promises.stat(targetPath);
  if (stat.size > MAX_DESKTOP_PROJECT_BYTES) {
    throw new Error("Proje dosyas\u0131 g\xFCvenlik boyut s\u0131n\u0131r\u0131n\u0131 (2 MB) a\u015F\u0131yor.");
  }
  const jsonContent = await import_node_fs.default.promises.readFile(targetPath, "utf8");
  return { fileName: import_node_path.default.basename(targetPath), jsonContent };
}

// electron/main.ts
var safeGraphicsEnabled = shouldEnableSafeGraphics(process.argv, process.env);
if (safeGraphicsEnabled) {
  import_electron.app.disableHardwareAcceleration();
}
var totalMemoryBytes = import_node_os2.default.totalmem();
var projectsDir = resolveProjectsDirectory();
var appRoot = import_electron.app.isPackaged ? import_electron.app.getAppPath() : import_node_path2.default.resolve(__dirname, "..");
var bundledFfmpeg = resolveBundledFfmpegPaths({
  isPackaged: import_electron.app.isPackaged,
  resourcesPath: process.resourcesPath,
  appRoot
});
var serverEnvConfig = buildDesktopServerEnv({
  totalMemoryBytes,
  existingEnv: process.env,
  bundledFfmpeg,
  projectsDir
});
import_electron.app.commandLine.appendSwitch(
  "js-flags",
  `--max-old-space-size=${serverEnvConfig.rendererMaxOldSpaceMb}`
);
var gotSingleInstanceLock = import_electron.app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  import_electron.app.quit();
}
var mainWindow = null;
var serverHandle = null;
var isShuttingDown = false;
var gpuCrashCount = 0;
function loadCreateQuantuneServer() {
  for (const [key, value] of Object.entries(serverEnvConfig.env)) {
    if (!process.env[key]) {
      process.env[key] = value;
    }
  }
  process.env.QUANTUNE_EMBEDDED_SERVER = "1";
  process.env.NODE_ENV = "production";
  const bundledServerPath = import_node_path2.default.resolve(appRoot, "dist-server", "server.cjs");
  if (!import_node_fs2.default.existsSync(bundledServerPath)) {
    throw new Error(
      `G\xF6m\xFCl\xFC sunucu paketi bulunamad\u0131: ${bundledServerPath}. \xD6nce "npm run electron:build" \xE7al\u0131\u015Ft\u0131r\u0131n.`
    );
  }
  const mod = require(bundledServerPath);
  if (typeof mod.createQuantuneServer !== "function") {
    throw new Error("dist-server/server.cjs ge\xE7erli createQuantuneServer fonksiyonunu d\u0131\u015Fa aktarm\u0131yor.");
  }
  return mod.createQuantuneServer;
}
function resolveDistDirectory() {
  const distDir = import_node_path2.default.resolve(appRoot, "dist");
  const indexPath = import_node_path2.default.join(distDir, "index.html");
  if (!import_node_fs2.default.existsSync(indexPath)) {
    throw new Error(
      `Web Studio \xFCretim derlemesi bulunamad\u0131: ${indexPath}. \xD6nce "npm run build" \xE7al\u0131\u015Ft\u0131r\u0131n.`
    );
  }
  return distDir;
}
async function ensureProjectsDirectory() {
  await import_node_fs2.default.promises.mkdir(projectsDir, { recursive: true }).catch(() => {
  });
}
async function shutdownCleanly() {
  if (isShuttingDown) return;
  isShuttingDown = true;
  if (serverHandle) {
    const handle = serverHandle;
    serverHandle = null;
    await handle.close().catch(() => {
    });
  }
  await cleanupStaleQuantuneTempFiles(import_node_os2.default.tmpdir(), 0).catch(() => {
  });
}
function registerIpcHandlers() {
  import_electron.ipcMain.handle("quantune:get-runtime-info", () => ({
    appVersion: import_electron.app.getVersion(),
    electronVersion: process.versions.electron,
    nodeVersion: process.versions.node,
    platform: process.platform,
    arch: process.arch,
    lowRamProfile: serverEnvConfig.lowRamProfile,
    safeGraphics: safeGraphicsEnabled,
    serverUrl: serverHandle?.url ?? "",
    projectsDir,
    bundledFfmpeg: Boolean(bundledFfmpeg.ffmpegPath && bundledFfmpeg.ffprobePath)
  }));
  import_electron.ipcMain.handle("quantune:open-projects-folder", async () => {
    try {
      await ensureProjectsDirectory();
      const errMsg = await import_electron.shell.openPath(projectsDir);
      if (errMsg) {
        return { ok: false, path: projectsDir, error: errMsg };
      }
      return { ok: true, path: projectsDir };
    } catch (err) {
      return {
        ok: false,
        path: projectsDir,
        error: err instanceof Error ? err.message : "Proje klas\xF6r\xFC a\xE7\u0131lamad\u0131."
      };
    }
  });
  import_electron.ipcMain.handle(
    "quantune:save-project-file",
    async (_event, payload) => {
      try {
        await ensureProjectsDirectory();
        const saved = await saveProjectJsonToDir(projectsDir, payload.fileName, payload.jsonContent);
        return { ok: true, ...saved };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : "Proje dosyas\u0131 kaydedilemedi."
        };
      }
    }
  );
  import_electron.ipcMain.handle("quantune:list-project-files", async () => {
    try {
      await ensureProjectsDirectory();
      const files = await listProjectFilesInDir(projectsDir);
      return { ok: true, projectsDir, files };
    } catch (err) {
      return {
        ok: false,
        projectsDir,
        files: [],
        error: err instanceof Error ? err.message : "Proje listesi okunamad\u0131."
      };
    }
  });
  import_electron.ipcMain.handle("quantune:load-project-file", async (_event, fileName) => {
    try {
      const loaded = await loadProjectJsonFromDir(projectsDir, fileName);
      return { ok: true, ...loaded };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Proje dosyas\u0131 y\xFCklenemedi."
      };
    }
  });
}
async function createMainWindow(serverUrl) {
  const preloadPath = import_node_path2.default.resolve(__dirname, "preload.cjs");
  const win = new import_electron.BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1120,
    minHeight: 720,
    title: "QUANTUNE AI Audio Engineer \u2014 Professional Edition",
    backgroundColor: "#0B0D11",
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      backgroundThrottling: false
    }
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event, targetUrl) => {
    if (!isAllowedLoopbackUrl(targetUrl, serverUrl)) {
      event.preventDefault();
    }
  });
  win.webContents.session.on("will-download", (_event, item) => {
    const defaultPath = import_node_path2.default.join(projectsDir, item.getFilename());
    item.setSaveDialogOptions({
      title: "QUANTUNE \xC7\u0131kt\u0131s\u0131n\u0131 Kaydet",
      defaultPath
    });
  });
  win.once("ready-to-show", () => {
    win.show();
  });
  win.on("closed", () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });
  await win.loadURL(serverUrl);
  return win;
}
if (gotSingleInstanceLock) {
  import_electron.app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
  import_electron.app.on("child-process-gone", (_event, details) => {
    if (details.type === "GPU" && details.reason !== "clean-exit") {
      gpuCrashCount++;
      console.warn(`QUANTUNE GPU process exited unexpectedly (${details.reason}), count=${gpuCrashCount}`);
      if (gpuCrashCount >= 2 && !safeGraphicsEnabled) {
        import_electron.dialog.showErrorBox(
          "QUANTUNE Grafik Kurtarma",
          'Grafik s\xFCr\xFCc\xFCs\xFC beklenmedik \u015Fekilde sonland\u0131. Uygulamay\u0131 "--safe-graphics" parametresi ile yeniden ba\u015Flatarak yaz\u0131l\u0131m grafik modunu etkinle\u015Ftirebilirsiniz.'
        );
      }
    }
  });
  import_electron.app.on("before-quit", (event) => {
    if (!isShuttingDown && serverHandle) {
      event.preventDefault();
      shutdownCleanly().finally(() => {
        import_electron.app.exit(0);
      });
    }
  });
  import_electron.app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      import_electron.app.quit();
    }
  });
  import_electron.app.whenReady().then(async () => {
    try {
      import_electron.Menu.setApplicationMenu(null);
      await ensureProjectsDirectory();
      await cleanupStaleQuantuneTempFiles(import_node_os2.default.tmpdir(), 60 * 60 * 1e3).catch(() => {
      });
      const distDir = resolveDistDirectory();
      const createQuantuneServer = loadCreateQuantuneServer();
      serverHandle = await createQuantuneServer({
        host: "127.0.0.1",
        port: 0,
        isProd: true,
        distDir,
        maxConcurrentFfmpegJobs: serverEnvConfig.maxConcurrentFfmpegJobs,
        maxServerRssMiB: serverEnvConfig.maxServerRssMiB,
        quiet: true
      });
      registerIpcHandlers();
      mainWindow = await createMainWindow(serverHandle.url);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error("QUANTUNE Desktop startup error:", message);
      import_electron.dialog.showErrorBox("QUANTUNE Ba\u015Flatma Hatas\u0131", message);
      await shutdownCleanly();
      import_electron.app.exit(1);
    }
  });
}
