import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const LOW_RAM_THRESHOLD_BYTES = 10 * 1024 * 1024 * 1024; // <= 10 GiB covers 8 GB laptops safely

export const QUANTUNE_TEMP_FILE_PREFIXES = [
  'quantune_in_',
  'quantune_out_',
  'quantune_reopen_',
  'quantune_verify_',
] as const;

export interface BundledFfmpegResolution {
  ffmpegPath: string | null;
  ffprobePath: string | null;
  binDir: string | null;
}

export interface DesktopServerEnvResult {
  env: Record<string, string>;
  lowRamProfile: '8gb' | 'standard';
  maxConcurrentFfmpegJobs: number;
  maxServerRssMiB: number;
  rendererMaxOldSpaceMb: number;
}

/**
 * Strictly validates that a navigation target stays within the local loopback origin
 * served by the embedded QUANTUNE Express backend.
 */
export function isAllowedLoopbackUrl(rawUrl: string, expectedOrigin: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const expected = new URL(expectedOrigin);
    if (parsed.protocol !== 'http:') return false;
    if (expected.protocol !== 'http:') return false;
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') return false;
    return parsed.origin === expected.origin;
  } catch {
    return false;
  }
}

/**
 * Resolves bundled portable ffmpeg/ffprobe executables if present in packaged
 * resources (`resources/bin/`) or local dev staging (`electron/resources/bin/`).
 * Returns null paths when not bundled so the server transparently falls back to PATH.
 */
export function resolveBundledFfmpegPaths(options: {
  isPackaged: boolean;
  resourcesPath: string;
  appRoot: string;
  platform?: NodeJS.Platform;
  existsSync?: (targetPath: string) => boolean;
}): BundledFfmpegResolution {
  const platform = options.platform ?? process.platform;
  const exists = options.existsSync ?? fs.existsSync;
  const ext = platform === 'win32' ? '.exe' : '';

  const candidateDirs = options.isPackaged
    ? [path.join(options.resourcesPath, 'bin')]
    : [
        path.join(options.appRoot, 'electron', 'resources', 'bin'),
        path.join(options.resourcesPath, 'bin'),
      ];

  for (const dir of candidateDirs) {
    const ffmpegCandidate = path.join(dir, `ffmpeg${ext}`);
    const ffprobeCandidate = path.join(dir, `ffprobe${ext}`);
    const hasFfmpeg = exists(ffmpegCandidate);
    const hasFfprobe = exists(ffprobeCandidate);
    if (hasFfmpeg || hasFfprobe) {
      return {
        ffmpegPath: hasFfmpeg ? ffmpegCandidate : null,
        ffprobePath: hasFfprobe ? ffprobeCandidate : null,
        binDir: dir,
      };
    }
  }

  return {
    ffmpegPath: null,
    ffprobePath: null,
    binDir: null,
  };
}

/**
 * Computes hardware-safe Express/FFmpeg/V8 limits tailored for 8 GB RAM laptops
 * (Windows 11 + RTX 3050 hybrid GPU) while honoring explicit user env overrides.
 */
export function buildDesktopServerEnv(options: {
  totalMemoryBytes: number;
  existingEnv?: NodeJS.ProcessEnv;
  bundledFfmpeg?: BundledFfmpegResolution;
  projectsDir?: string;
}): DesktopServerEnvResult {
  const existing = options.existingEnv ?? {};
  const isLowRam = options.totalMemoryBytes <= LOW_RAM_THRESHOLD_BYTES;
  const lowRamProfile: '8gb' | 'standard' = isLowRam ? '8gb' : 'standard';

  const defaultMaxJobs = isLowRam ? 1 : 2;
  const defaultMaxRss = isLowRam ? 1200 : 1600;
  const rendererMaxOldSpaceMb = isLowRam ? 1536 : 3072;

  const parsedJobs = Number(existing.QUANTUNE_MAX_FFMPEG_JOBS);
  const maxConcurrentFfmpegJobs =
    Number.isFinite(parsedJobs) && parsedJobs >= 1 ? Math.floor(parsedJobs) : defaultMaxJobs;

  const parsedRss = Number(existing.QUANTUNE_MAX_SERVER_RSS_MIB);
  const maxServerRssMiB =
    Number.isFinite(parsedRss) && parsedRss >= 512 ? Math.floor(parsedRss) : defaultMaxRss;

  const env: Record<string, string> = {
    NODE_ENV: 'production',
    QUANTUNE_EMBEDDED_SERVER: '1',
    QUANTUNE_LOW_RAM_PROFILE: lowRamProfile,
    QUANTUNE_MAX_FFMPEG_JOBS: String(maxConcurrentFfmpegJobs),
    QUANTUNE_MAX_SERVER_RSS_MIB: String(maxServerRssMiB),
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
    rendererMaxOldSpaceMb,
  };
}

/**
 * Checks whether software rendering fallback was requested (helpful on dual-GPU
 * Intel + NVIDIA RTX 3050 Optimus laptops if ANGLE/D3D11 glitches occur).
 */
export function shouldEnableSafeGraphics(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (env.QUANTUNE_SAFE_GRAPHICS === '1' || env.QUANTUNE_SAFE_GRAPHICS === 'true') {
    return true;
  }
  return argv.some((arg) => arg === '--safe-graphics' || arg === '--disable-gpu');
}

/**
 * Resolves the user-owned projects directory outside the application install folder
 * so Windows uninstall/upgrade operations preserve user files safely.
 */
export function resolveProjectsDirectory(options?: {
  homeDir?: string;
  existingEnv?: NodeJS.ProcessEnv;
}): string {
  const existing = options?.existingEnv ?? process.env;
  const override = existing.QUANTUNE_PROJECTS_DIR?.trim();
  if (override && !override.includes('\0')) {
    return path.resolve(override);
  }
  const home = options?.homeDir ?? os.homedir();
  return path.join(home, 'QuantuneProjects');
}

/**
 * Cleans up leftover temporary export/verification files created strictly by QUANTUNE.
 * Never touches unrelated files or subdirectories inside the OS temp directory.
 */
export async function cleanupStaleQuantuneTempFiles(
  tmpDir: string = os.tmpdir(),
  maxAgeMs = 0
): Promise<{ removed: number; failed: number }> {
  let removed = 0;
  let failed = 0;
  const now = Date.now();

  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(tmpDir, { withFileTypes: true });
  } catch {
    return { removed: 0, failed: 0 };
  }

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const matchesPrefix = QUANTUNE_TEMP_FILE_PREFIXES.some((prefix) => entry.name.startsWith(prefix));
    if (!matchesPrefix) continue;

    const fullPath = path.join(tmpDir, entry.name);
    try {
      if (maxAgeMs > 0) {
        const stat = await fs.promises.stat(fullPath);
        if (now - stat.mtimeMs < maxAgeMs) continue;
      }
      await fs.promises.unlink(fullPath);
      removed++;
    } catch {
      failed++;
    }
  }

  return { removed, failed };
}

export const PROJECT_FILE_SUFFIX = '.quantune.json';
export const MAX_DESKTOP_PROJECT_BYTES = 2 * 1024 * 1024;

export interface DesktopProjectFileMeta {
  fileName: string;
  sizeBytes: number;
  modifiedAt: string;
}

/**
 * Confines a project filename strictly inside projectsDir with a `.quantune.json` suffix,
 * preventing any path traversal (`../`, drive letters, or subdirectories).
 */
export function resolveConfinedProjectFilePath(projectsDir: string, rawFileName: string): string {
  const baseName = path.basename(rawFileName.trim());
  if (
    !baseName ||
    baseName !== rawFileName.trim() ||
    baseName.includes('..') ||
    baseName.includes('\0') ||
    !baseName.toLowerCase().endsWith(PROJECT_FILE_SUFFIX)
  ) {
    throw new Error('Geçersiz proje dosya adı (.quantune.json uzantılı basit dosya adı gerekli).');
  }
  const resolvedRoot = path.resolve(projectsDir);
  const resolvedTarget = path.resolve(resolvedRoot, baseName);
  if (!resolvedTarget.startsWith(resolvedRoot + path.sep)) {
    throw new Error('Proje dosyası hedef dizin dışına çıkamaz.');
  }
  return resolvedTarget;
}

export async function saveProjectJsonToDir(
  projectsDir: string,
  fileName: string,
  jsonContent: string
): Promise<{ fileName: string; fullPath: string; byteLength: number }> {
  const bytes = Buffer.from(jsonContent, 'utf8');
  if (bytes.length === 0 || bytes.length > MAX_DESKTOP_PROJECT_BYTES) {
    throw new Error('Proje dosyası boyutu geçersiz (1 B – 2 MB aralığında olmalı).');
  }
  await fs.promises.mkdir(projectsDir, { recursive: true });
  const targetPath = resolveConfinedProjectFilePath(projectsDir, fileName);
  const fh = await fs.promises.open(targetPath, 'w');
  try {
    await fh.writeFile(bytes);
    await fh.sync();
  } finally {
    await fh.close();
  }
  return {
    fileName: path.basename(targetPath),
    fullPath: targetPath,
    byteLength: bytes.length,
  };
}

export async function listProjectFilesInDir(projectsDir: string): Promise<DesktopProjectFileMeta[]> {
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(projectsDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const results: DesktopProjectFileMeta[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith(PROJECT_FILE_SUFFIX)) continue;
    try {
      const fullPath = resolveConfinedProjectFilePath(projectsDir, entry.name);
      const stat = await fs.promises.stat(fullPath);
      if (stat.size <= MAX_DESKTOP_PROJECT_BYTES) {
        results.push({
          fileName: entry.name,
          sizeBytes: stat.size,
          modifiedAt: stat.mtime.toISOString(),
        });
      }
    } catch {
      // skip invalid entries
    }
  }
  return results.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt)).slice(0, 100);
}

export async function loadProjectJsonFromDir(
  projectsDir: string,
  fileName: string
): Promise<{ fileName: string; jsonContent: string }> {
  const targetPath = resolveConfinedProjectFilePath(projectsDir, fileName);
  const stat = await fs.promises.stat(targetPath);
  if (stat.size > MAX_DESKTOP_PROJECT_BYTES) {
    throw new Error('Proje dosyası güvenlik boyut sınırını (2 MB) aşıyor.');
  }
  const jsonContent = await fs.promises.readFile(targetPath, 'utf8');
  return { fileName: path.basename(targetPath), jsonContent };
}

