import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createQuantuneServer } from '../server';
import {
  detectServerFfmpegCapabilities,
  resetFfmpegCapabilitiesCache,
  resolveFfmpegBinaryPaths,
} from '../src/server/ffmpegExportVerifier';
import { encodeWav24Bit } from '../src/dsp/exportEngine';
import {
  buildDesktopServerEnv,
  cleanupStaleQuantuneTempFiles,
  isAllowedLoopbackUrl,
  resolveBundledFfmpegPaths,
  resolveProjectsDirectory,
  shouldEnableSafeGraphics,
} from './desktopRuntime';

test('Electron 1: isAllowedLoopbackUrl strictly confines navigation to embedded 127.0.0.1 origin', () => {
  const origin = 'http://127.0.0.1:49210';
  assert.equal(isAllowedLoopbackUrl('http://127.0.0.1:49210/', origin), true);
  assert.equal(isAllowedLoopbackUrl('http://127.0.0.1:49210/api/health', origin), true);
  assert.equal(isAllowedLoopbackUrl('http://127.0.0.1:3000/', origin), false);
  assert.equal(isAllowedLoopbackUrl('https://127.0.0.1:49210/', origin), false);
  assert.equal(isAllowedLoopbackUrl('https://example.com/', origin), false);
  assert.equal(isAllowedLoopbackUrl('file:///C:/Windows/win.ini', origin), false);
  assert.equal(isAllowedLoopbackUrl('javascript:alert(1)', origin), false);
  assert.equal(isAllowedLoopbackUrl('not-a-url', origin), false);
});

test('Electron 2: buildDesktopServerEnv enforces 8 GB RAM hardware guard and honors explicit overrides', () => {
  const eightGb = 8 * 1024 * 1024 * 1024;
  const lowRamCfg = buildDesktopServerEnv({
    totalMemoryBytes: eightGb,
    existingEnv: {},
    bundledFfmpeg: {
      ffmpegPath: 'C:\\Program Files\\Quantune\\resources\\bin\\ffmpeg.exe',
      ffprobePath: 'C:\\Program Files\\Quantune\\resources\\bin\\ffprobe.exe',
      binDir: 'C:\\Program Files\\Quantune\\resources\\bin',
    },
    projectsDir: 'C:\\Users\\Audio\\QuantuneProjects',
  });

  assert.equal(lowRamCfg.lowRamProfile, '8gb');
  assert.equal(lowRamCfg.maxConcurrentFfmpegJobs, 1);
  assert.equal(lowRamCfg.maxServerRssMiB, 1200);
  assert.equal(lowRamCfg.rendererMaxOldSpaceMb, 1536);
  assert.equal(lowRamCfg.env.QUANTUNE_EMBEDDED_SERVER, '1');
  assert.equal(lowRamCfg.env.QUANTUNE_MAX_FFMPEG_JOBS, '1');
  assert.equal(lowRamCfg.env.QUANTUNE_MAX_SERVER_RSS_MIB, '1200');
  assert.equal(lowRamCfg.env.QUANTUNE_FFMPEG_PATH, 'C:\\Program Files\\Quantune\\resources\\bin\\ffmpeg.exe');
  assert.equal(lowRamCfg.env.QUANTUNE_PROJECTS_DIR, 'C:\\Users\\Audio\\QuantuneProjects');

  const sixteenGb = 16 * 1024 * 1024 * 1024;
  const stdCfg = buildDesktopServerEnv({
    totalMemoryBytes: sixteenGb,
    existingEnv: { QUANTUNE_MAX_FFMPEG_JOBS: '3', QUANTUNE_MAX_SERVER_RSS_MIB: '2048' },
  });
  assert.equal(stdCfg.lowRamProfile, 'standard');
  assert.equal(stdCfg.maxConcurrentFfmpegJobs, 3);
  assert.equal(stdCfg.maxServerRssMiB, 2048);
  assert.equal(stdCfg.rendererMaxOldSpaceMb, 3072);
});

test('Electron 3: resolveBundledFfmpegPaths finds packaged Windows binaries and falls back cleanly when absent', () => {
  const winPackaged = resolveBundledFfmpegPaths({
    isPackaged: true,
    resourcesPath: '/opt/quantune/resources',
    appRoot: '/opt/quantune/app.asar',
    platform: 'win32',
    existsSync: (p) => p.endsWith('ffmpeg.exe') || p.endsWith('ffprobe.exe'),
  });
  assert.equal(winPackaged.ffmpegPath, path.join('/opt/quantune/resources', 'bin', 'ffmpeg.exe'));
  assert.equal(winPackaged.ffprobePath, path.join('/opt/quantune/resources', 'bin', 'ffprobe.exe'));

  const noneFound = resolveBundledFfmpegPaths({
    isPackaged: false,
    resourcesPath: '/nonexistent/resources',
    appRoot: '/nonexistent/app',
    platform: 'win32',
    existsSync: () => false,
  });
  assert.equal(noneFound.ffmpegPath, null);
  assert.equal(noneFound.ffprobePath, null);
  assert.equal(noneFound.binDir, null);
});

test('Electron 4: shouldEnableSafeGraphics and resolveProjectsDirectory handle RTX 3050 fallback and user data preservation', () => {
  assert.equal(shouldEnableSafeGraphics(['electron', 'main.cjs'], {}), false);
  assert.equal(shouldEnableSafeGraphics(['electron', 'main.cjs', '--safe-graphics'], {}), true);
  assert.equal(shouldEnableSafeGraphics(['electron', 'main.cjs', '--disable-gpu'], {}), true);
  assert.equal(shouldEnableSafeGraphics(['electron'], { QUANTUNE_SAFE_GRAPHICS: '1' }), true);

  const defaultProjects = resolveProjectsDirectory({ homeDir: '/home/engineer', existingEnv: {} });
  assert.equal(defaultProjects, path.join('/home/engineer', 'QuantuneProjects'));

  const customProjects = resolveProjectsDirectory({
    homeDir: '/home/engineer',
    existingEnv: { QUANTUNE_PROJECTS_DIR: '/mnt/audio/my-projects' },
  });
  assert.equal(customProjects, path.resolve('/mnt/audio/my-projects'));
});

test('Electron 5: cleanupStaleQuantuneTempFiles removes only quantune_* files and protects unrelated temp files', async () => {
  const scratchDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'quantune_cleanup_test_'));
  try {
    const q1 = path.join(scratchDir, 'quantune_in_test_1.wav');
    const q2 = path.join(scratchDir, 'quantune_verify_test_2.wav');
    const unrelated = path.join(scratchDir, 'other_user_document.wav');
    await fs.promises.writeFile(q1, Buffer.from('a'));
    await fs.promises.writeFile(q2, Buffer.from('b'));
    await fs.promises.writeFile(unrelated, Buffer.from('keep'));

    const res = await cleanupStaleQuantuneTempFiles(scratchDir, 0);
    assert.equal(res.removed, 2);
    assert.equal(res.failed, 0);
    assert.equal(fs.existsSync(q1), false);
    assert.equal(fs.existsSync(q2), false);
    assert.equal(fs.existsSync(unrelated), true);
  } finally {
    await fs.promises.rm(scratchDir, { recursive: true, force: true });
  }
});

test('Adapter 6: resolveFfmpegBinaryPaths and detectServerFfmpegCapabilities support env overrides and fallback', () => {
  resetFfmpegCapabilitiesCache();
  const def = resolveFfmpegBinaryPaths({});
  assert.equal(def.ffmpegPath, 'ffmpeg');
  assert.equal(def.ffprobePath, 'ffprobe');
  assert.equal(def.source, 'path');

  const envResolved = resolveFfmpegBinaryPaths({
    QUANTUNE_FFMPEG_PATH: '  /custom/bin/ffmpeg  ',
    QUANTUNE_FFPROBE_PATH: '/custom/bin/ffprobe',
  });
  assert.equal(envResolved.ffmpegPath, '/custom/bin/ffmpeg');
  assert.equal(envResolved.ffprobePath, '/custom/bin/ffprobe');
  assert.equal(envResolved.source, 'env');

  // Null-byte injection is rejected cleanly
  const badResolved = resolveFfmpegBinaryPaths({
    QUANTUNE_FFMPEG_PATH: '/bad/path\0injected',
  });
  assert.equal(badResolved.ffmpegPath, 'ffmpeg');
  assert.equal(badResolved.source, 'path');

  // Missing custom binary returns unavailable without throwing
  const missingCaps = detectServerFfmpegCapabilities({
    QUANTUNE_FFMPEG_PATH: '/nonexistent/quantune/ffmpeg_missing_bin',
    QUANTUNE_FFPROBE_PATH: '/nonexistent/quantune/ffprobe_missing_bin',
  });
  assert.equal(missingCaps.ffmpegAvailable, false);
  assert.equal(missingCaps.ffprobeAvailable, false);
  assert.equal(missingCaps.binarySource, 'env');
  resetFfmpegCapabilitiesCache();
});

test('Adapter 7: createQuantuneServer boots in production loopback mode on ephemeral port, serves Web Studio + /api/health + /api/export-verify-wav, and closes cleanly', async () => {
  const scratchDist = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'quantune_dist_test_'));
  await fs.promises.writeFile(
    path.join(scratchDist, 'index.html'),
    '<!doctype html><html><head><title>QUANTUNE AI Audio Engineer</title></head><body><div id="root"></div></body></html>',
    'utf8'
  );

  const handle = await createQuantuneServer({
    host: '127.0.0.1',
    port: 0,
    isProd: true,
    distDir: scratchDist,
    maxConcurrentFfmpegJobs: 1,
    maxServerRssMiB: 1200,
    quiet: true,
  });

  try {
    assert.equal(handle.host, '127.0.0.1');
    assert.ok(handle.port > 0, 'Expected OS-assigned ephemeral port > 0');
    assert.equal(handle.url, `http://127.0.0.1:${handle.port}`);

    // 1. Static SPA root
    const htmlRes = await fetch(`${handle.url}/`);
    assert.equal(htmlRes.status, 200);
    const htmlText = await htmlRes.text();
    assert.ok(htmlText.includes('QUANTUNE AI Audio Engineer'));

    // 2. Health endpoint with 8 GB profile settings
    const healthRes = await fetch(`${handle.url}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as {
      ok: boolean;
      mode: string;
      ffmpegConcurrency: { active: number; max: number };
      maxServerRssMiB: number;
      binarySource: string;
    };
    assert.equal(health.ok, true);
    assert.equal(health.mode, 'production');
    assert.equal(health.ffmpegConcurrency.max, 1);
    assert.equal(health.maxServerRssMiB, 1200);
    assert.ok(health.binarySource === 'path' || health.binarySource === 'env');

    // 3. Real 24-bit WAV disk write/fsync/readback SHA-256 verification route
    const sr = 48000;
    const frames = 4800; // 0.1s stereo sine
    const left = new Float32Array(frames);
    const right = new Float32Array(frames);
    for (let i = 0; i < frames; i++) {
      const s = 0.25 * Math.sin((2 * Math.PI * 440 * i) / sr);
      left[i] = s;
      right[i] = s;
    }
    const wavBytes = encodeWav24Bit({
      left,
      right,
      sampleRate: sr,
      duration: frames / sr,
    });
    const expectedSha = crypto.createHash('sha256').update(wavBytes).digest('hex');

    const verifyRes = await fetch(`${handle.url}/api/export-verify-wav?runId=elec_smoke&sampleRate=48000`, {
      method: 'POST',
      headers: {
        'Content-Type': 'audio/wav',
        'X-Expected-Sha256': expectedSha,
      },
      body: Buffer.from(wavBytes),
    });
    assert.equal(verifyRes.status, 200);
    const verifyJson = (await verifyRes.json()) as {
      verified: boolean;
      headerValid: boolean;
      shaMatch: boolean;
      diskReadbackSha256: string;
    };
    assert.equal(verifyJson.verified, true);
    assert.equal(verifyJson.headerValid, true);
    assert.equal(verifyJson.shaMatch, true);
    assert.equal(verifyJson.diskReadbackSha256, expectedSha);
  } finally {
    await handle.close();
    await fs.promises.rm(scratchDist, { recursive: true, force: true });
  }
});

test('Bundle 8: Compiled dist-server/server.cjs (when built) loads cleanly in embedded CJS mode without Vite', async (t) => {
  const bundlePath = path.resolve(process.cwd(), 'dist-server', 'server.cjs');
  const distIndex = path.resolve(process.cwd(), 'dist', 'index.html');
  if (!fs.existsSync(bundlePath) || !fs.existsSync(distIndex)) {
    t.skip('Run "npm run electron:build" first to generate dist-server/server.cjs and dist/index.html');
    return;
  }

  const prevEmbedded = process.env.QUANTUNE_EMBEDDED_SERVER;
  process.env.QUANTUNE_EMBEDDED_SERVER = '1';
  try {
    const req = createRequire(import.meta.url);
    const mod = req(bundlePath) as { createQuantuneServer: typeof createQuantuneServer };
    assert.equal(typeof mod.createQuantuneServer, 'function');

    const handle = await mod.createQuantuneServer({
      host: '127.0.0.1',
      port: 0,
      isProd: true,
      distDir: path.resolve(process.cwd(), 'dist'),
      maxConcurrentFfmpegJobs: 1,
      maxServerRssMiB: 1200,
      quiet: true,
    });
    try {
      const [rootRes, healthRes] = await Promise.all([
        fetch(`${handle.url}/`),
        fetch(`${handle.url}/api/health`),
      ]);
      assert.equal(rootRes.status, 200);
      assert.equal(healthRes.status, 200);
      const html = await rootRes.text();
      assert.ok(html.includes('QUANTUNE AI Audio Engineer'));
      const health = (await healthRes.json()) as { ok: boolean; mode: string };
      assert.equal(health.ok, true);
      assert.equal(health.mode, 'production');
    } finally {
      await handle.close();
    }
  } finally {
    if (prevEmbedded === undefined) delete process.env.QUANTUNE_EMBEDDED_SERVER;
    else process.env.QUANTUNE_EMBEDDED_SERVER = prevEmbedded;
  }
});
