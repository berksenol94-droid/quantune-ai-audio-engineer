import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  detectServerFfmpegCapabilities,
  generateAndVerifyRealExportFile,
  terminateActiveFfmpegProcesses,
} from './src/server/ffmpegExportVerifier';
import { isPipelineCancelledError } from './src/dsp/runtimeSafety';

export interface QuantuneServerOptions {
  host?: string;
  port?: number;
  isProd?: boolean;
  distDir?: string;
  maxConcurrentFfmpegJobs?: number;
  maxServerRssMiB?: number;
  quiet?: boolean;
}

export interface QuantuneServerHandle {
  app: express.Express;
  httpServer: http.Server;
  host: string;
  port: number;
  url: string;
  close: () => Promise<void>;
}

function streamFileSha256(filePath: string): Promise<{ sha256: string; byteLength: number }> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    let byteLength = 0;
    const stream = fs.createReadStream(filePath, { highWaterMark: 1024 * 1024 });
    stream.on('data', (chunk: string | Buffer) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      byteLength += buf.length;
      hash.update(buf);
    });
    stream.on('error', reject);
    stream.on('end', () => resolve({ sha256: hash.digest('hex'), byteLength }));
  });
}

class PayloadTooLargeError extends Error {
  status = 413;
  type = 'entity.too.large';
  constructor(maxBytes: number) {
    super(
      `WAV yükü güvenli sunucu bellek sınırını (${Math.round(maxBytes / (1024 * 1024))} MB) aşıyor — sistem kararlılığı için işlem durduruldu.`
    );
  }
}

/**
 * Streams an incoming HTTP binary WAV body directly to a confined temp file on disk
 * with O(1) RAM footprint (~1 MB) instead of buffering 220–260 MB into Node.js heap.
 */
async function streamRequestBodyToTempFile(
  req: express.Request,
  destPath: string,
  maxBytes: number
): Promise<{ byteLength: number }> {
  const declaredLen = Number(req.header('content-length') || 0);
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    throw new PayloadTooLargeError(maxBytes);
  }

  let byteLength = 0;
  let abortedTooLarge = false;

  await new Promise<void>((resolve, reject) => {
    const ws = fs.createWriteStream(destPath, { highWaterMark: 512 * 1024 });
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      req.unpipe(ws);
      ws.destroy();
      reject(err);
    };

    req.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      byteLength += buf.length;
      if (byteLength > maxBytes) {
        abortedTooLarge = true;
        req.pause();
        fail(new PayloadTooLargeError(maxBytes));
      }
    });

    req.on('aborted', () => fail(new Error('İstemci yükleme bağlantısını kapattı.')));
    req.on('error', (err) => fail(err));
    ws.on('error', (err) => fail(err));
    ws.on('finish', () => {
      if (settled || abortedTooLarge) return;
      settled = true;
      resolve();
    });

    req.pipe(ws);
  });

  // Explicitly fsync flushed temp file before handing off to verification/FFmpeg
  const fh = await fs.promises.open(destPath, 'r+');
  try {
    await fh.sync();
  } finally {
    await fh.close();
  }

  return { byteLength };
}

export async function createQuantuneServer(
  options: QuantuneServerOptions = {}
): Promise<QuantuneServerHandle> {
  const requestedPort =
    typeof options.port === 'number' && Number.isFinite(options.port) && options.port >= 0
      ? options.port
      : Number(process.env.PORT) || 3000;
  const bindHost = options.host ?? '0.0.0.0';
  const isProd = options.isProd ?? process.env.NODE_ENV === 'production';
  const maxConcurrentFfmpegJobs = Math.max(
    1,
    options.maxConcurrentFfmpegJobs ?? (Number(process.env.QUANTUNE_MAX_FFMPEG_JOBS) || 2)
  );
  const maxServerRssMiB = Math.max(
    512,
    options.maxServerRssMiB ?? (Number(process.env.QUANTUNE_MAX_SERVER_RSS_MIB) || 1600)
  );
  const distDir = path.resolve(options.distDir ?? path.resolve(process.cwd(), 'dist'));

  let activeFfmpegJobs = 0;
  const activeAbortControllers = new Set<AbortController>();
  let viteServer: { close: () => Promise<void> } | null = null;

  function acquireFfmpegSlot(res: express.Response): boolean {
    const rssMiB = process.memoryUsage().rss / (1024 * 1024);
    if (rssMiB > maxServerRssMiB) {
      res.status(503).json({
        error: `Sunucu bellek kullanımı (${rssMiB.toFixed(0)} MiB) güvenlik sınırını (${maxServerRssMiB} MiB) aşıyor — sistem koruması nedeniyle FFmpeg işlemi reddedildi.`,
      });
      return false;
    }
    if (activeFfmpegJobs >= maxConcurrentFfmpegJobs) {
      res.status(429).json({
        error: `Eşzamanlı FFmpeg iş sınırı (${maxConcurrentFfmpegJobs}) dolu — 8 GB RAM kararlılığı için lütfen mevcut export işleminin bitmesini bekleyin.`,
      });
      return false;
    }
    activeFfmpegJobs++;
    return true;
  }

  function releaseFfmpegSlot(): void {
    activeFfmpegJobs = Math.max(0, activeFfmpegJobs - 1);
  }

  const app = express();
  app.set('trust proxy', 1);
  const httpServer = http.createServer(app);

  // Isolated backend API router (decoupled from Vite frontend middleware)
  const apiRouter = express.Router();

  // Hardened /transcode route: O(1) streaming disk upload + FFmpeg concurrency/memory limits + independent re-open QC
  apiRouter.post('/transcode', async (req, res) => {
    const format = String(req.query.format || 'mp3').toLowerCase();
    const allowed = new Set(['mp3', 'flac', 'wav24', 'wav16', 'aac']);
    if (!allowed.has(format)) {
      res.status(400).json({ error: 'Desteklenmeyen format. wav24, wav16, flac, mp3 veya aac kullanın.' });
      return;
    }

    const srRaw = Number(req.query.sampleRate || 48000);
    if (srRaw !== 44100 && srRaw !== 48000) {
      res.status(400).json({ error: 'Desteklenmeyen örnekleme hızı. 44100 veya 48000 Hz kullanın.' });
      return;
    }

    const caps = detectServerFfmpegCapabilities();
    if (!caps.ffmpegAvailable) {
      res.status(503).json({ error: 'FFmpeg kullanılamıyor; dönüştürme devre dışı.' });
      return;
    }

    if (!acquireFfmpegSlot(res)) return;

    const runId = `tr_${crypto.randomBytes(6).toString('hex')}`;
    const streamedInputPath = path.join(os.tmpdir(), `quantune_in_${runId}_${crypto.randomBytes(4).toString('hex')}.wav`);
    const abortCtrl = new AbortController();
    activeAbortControllers.add(abortCtrl);
    const onClose = () => {
      if (!res.writableEnded) abortCtrl.abort();
    };
    res.on('close', onClose);

    try {
      const { byteLength } = await streamRequestBodyToTempFile(req, streamedInputPath, 120 * 1024 * 1024);
      if (byteLength < 44) {
        res.status(400).json({ error: 'Geçersiz WAV verisi (< 44 bayt).' });
        return;
      }

      const result = await generateAndVerifyRealExportFile({
        inputWavPath: streamedInputPath,
        format: format as 'wav24' | 'wav16' | 'mp3' | 'flac' | 'aac',
        sampleRate: srRaw,
        runId,
        sourceFileName: 'quantune_master',
        signal: abortCtrl.signal,
      });

      if (abortCtrl.signal.aborted || res.writableEnded) return;

      if (!result.verification.qcApproved || !result.outputBytes) {
        res.status(422).json({
          error:
            result.verification.blockReason ||
            'Yeniden açılan dönüştürme dosyası bağımsız QC onayından geçemedi — indirme engellendi.',
          verification: result.verification,
        });
        return;
      }

      const encodedMeta = Buffer.from(JSON.stringify(result.verification), 'utf8').toString('base64');
      res.setHeader('Content-Type', result.verification.mimeType);
      res.setHeader('Content-Disposition', `attachment; filename="${result.verification.fileName}"`);
      res.setHeader('X-Quantune-Export-Verify', encodedMeta);
      res.setHeader('Access-Control-Expose-Headers', 'X-Quantune-Export-Verify');
      res.send(result.outputBytes);
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        if (!res.headersSent) res.status(413).json({ error: err.message });
        return;
      }
      if (isPipelineCancelledError(err) || abortCtrl.signal.aborted) {
        if (!res.headersSent) res.status(499).json({ error: 'Dönüştürme iptal edildi.' });
        return;
      }
      const message = err instanceof Error ? err.message : 'Transcode failed';
      if (!res.headersSent) res.status(500).json({ error: message });
    } finally {
      activeAbortControllers.delete(abortCtrl);
      res.off('close', onClose);
      releaseFfmpegSlot();
      await fs.promises.unlink(streamedInputPath).catch(() => {});
    }
  });

  // Stream final 24-bit WAV directly to disk (O(1) RAM), fsync + close handle, re-read header & streaming SHA-256
  apiRouter.post('/export-verify-wav', async (req, res) => {
    const runId = String(req.query.runId || crypto.randomBytes(6).toString('hex')).replace(/[^a-zA-Z0-9_-]/g, '');
    const expectedSampleRate = Number(req.query.sampleRate) || 48000;
    const expectedSha = String(req.header('x-expected-sha256') || '').toLowerCase();
    const outPath = path.join(os.tmpdir(), `quantune_verify_${runId}_${crypto.randomBytes(4).toString('hex')}.wav`);

    try {
      const { byteLength: uploadedBytes } = await streamRequestBodyToTempFile(
        req,
        outPath,
        260 * 1024 * 1024
      );
      if (uploadedBytes < 44) {
        res.status(400).json({ error: 'Geçersiz WAV verisi (< 44 bayt).' });
        return;
      }

      // Re-read closed file header (44 bytes) + streaming SHA-256 (O(1) RAM on large WAVs)
      const readFh = await fs.promises.open(outPath, 'r');
      const headerBuf = Buffer.alloc(44);
      try {
        await readFh.read(headerBuf, 0, 44, 0);
      } finally {
        await readFh.close();
      }
      const { sha256: diskReadbackSha256, byteLength } = await streamFileSha256(outPath);

      const riff = headerBuf.toString('ascii', 0, 4);
      const wave = headerBuf.toString('ascii', 8, 12);
      const channels = headerBuf.readUInt16LE(22);
      const sampleRate = headerBuf.readUInt32LE(24);
      const bitDepth = headerBuf.readUInt16LE(34);
      const dataSize = headerBuf.readUInt32LE(40);

      const headerValid =
        riff === 'RIFF' &&
        wave === 'WAVE' &&
        channels === 2 &&
        bitDepth === 24 &&
        sampleRate === expectedSampleRate &&
        44 + dataSize === byteLength;

      const shaMatch = !expectedSha || diskReadbackSha256 === expectedSha;

      res.json({
        verified: headerValid && shaMatch,
        runId,
        diskReadbackSha256,
        byteLength,
        sampleRate,
        bitDepth,
        channels,
        dataSize,
        headerValid,
        shaMatch,
      });
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        if (!res.headersSent) res.status(413).json({ error: err.message });
        return;
      }
      if (!res.headersSent) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Disk WAV doğrulaması başarısız',
        });
      }
    } finally {
      await fs.promises.unlink(outPath).catch(() => {});
    }
  });

  // Stage 5/6: Real WAV (24/16-bit TPDF), FLAC (24-bit), MP3 (320 kbps), and AAC/M4A (256 kbps) + O(1) streaming + disk re-open QC
  apiRouter.post('/export-transcode-verify', async (req, res) => {
    const formatRaw = String(req.query.format || 'wav24').toLowerCase();
    const allowedFormats = new Set(['wav24', 'wav16', 'mp3', 'flac', 'aac']);
    if (!allowedFormats.has(formatRaw)) {
      res.status(400).json({ error: 'Desteklenmeyen format. wav24, wav16, flac, mp3 veya aac kullanın.' });
      return;
    }

    const srRaw = Number(req.query.sampleRate || 48000);
    if (srRaw !== 44100 && srRaw !== 48000) {
      res.status(400).json({ error: 'Desteklenmeyen örnekleme hızı. 44100 veya 48000 Hz kullanın.' });
      return;
    }

    const runId = String(req.query.runId || crypto.randomBytes(6).toString('hex')).replace(/[^a-zA-Z0-9_-]/g, '');
    let sourceFileName = 'quantune_track';
    try {
      sourceFileName = decodeURIComponent(String(req.header('x-source-file-name') || 'quantune_track')).slice(0, 180);
    } catch {
      sourceFileName = 'quantune_track';
    }

    let preExportMetrics: Parameters<typeof generateAndVerifyRealExportFile>[0]['preExportMetrics'];
    const preExportHeader = req.header('x-pre-export-metrics');
    if (preExportHeader) {
      try {
        preExportMetrics = JSON.parse(decodeURIComponent(preExportHeader));
      } catch {
        res.status(400).json({ error: 'Geçersiz X-Pre-Export-Metrics başlığı.' });
        return;
      }
    }

    if (!acquireFfmpegSlot(res)) return;

    const streamedInputPath = path.join(os.tmpdir(), `quantune_in_${runId}_${crypto.randomBytes(4).toString('hex')}.wav`);
    // Propagate client disconnect / cancellation directly into FFmpeg child process so temp files clean up immediately
    const abortCtrl = new AbortController();
    activeAbortControllers.add(abortCtrl);
    const onClose = () => {
      if (!res.writableEnded) {
        abortCtrl.abort();
      }
    };
    res.on('close', onClose);

    try {
      const { byteLength } = await streamRequestBodyToTempFile(req, streamedInputPath, 220 * 1024 * 1024);
      if (byteLength < 44) {
        res.status(400).json({ error: 'Geçersiz WAV verisi (< 44 bayt).' });
        return;
      }

      const result = await generateAndVerifyRealExportFile({
        inputWavPath: streamedInputPath,
        format: formatRaw as 'wav24' | 'wav16' | 'mp3' | 'flac' | 'aac',
        sampleRate: srRaw,
        runId,
        sourceFileName,
        preExportMetrics,
        signal: abortCtrl.signal,
      });

      if (abortCtrl.signal.aborted || res.writableEnded) {
        return;
      }

      if (!result.verification.qcApproved || !result.outputBytes) {
        res.status(422).json({
          error:
            result.verification.blockReason ||
            'Yeniden açılan export dosyası bağımsız QC onayından geçemedi — dışa aktarım engellendi.',
          verification: result.verification,
        });
        return;
      }

      const encodedMeta = Buffer.from(JSON.stringify(result.verification), 'utf8').toString('base64');
      res.setHeader('Content-Type', result.verification.mimeType);
      res.setHeader('Content-Disposition', `attachment; filename="${result.verification.fileName}"`);
      res.setHeader('X-Quantune-Export-Verify', encodedMeta);
      res.setHeader('Access-Control-Expose-Headers', 'X-Quantune-Export-Verify');
      res.send(result.outputBytes);
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        if (!res.headersSent) res.status(413).json({ error: err.message });
        return;
      }
      if (isPipelineCancelledError(err) || abortCtrl.signal.aborted) {
        if (!res.headersSent) {
          res.status(499).json({ error: 'Dışa aktarım işlemi iptal edildi.' });
        }
        return;
      }
      if (!res.headersSent) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Doğrulamalı format dışa aktarımı başarısız.',
        });
      }
    } finally {
      activeAbortControllers.delete(abortCtrl);
      res.off('close', onClose);
      releaseFfmpegSlot();
      await fs.promises.unlink(streamedInputPath).catch(() => {});
    }
  });

  apiRouter.get('/health', (_req, res) => {
    const caps = detectServerFfmpegCapabilities();
    res.json({
      ok: true,
      engine: 'quantune-dsp-local',
      mode: isProd ? 'production' : 'development',
      ffmpeg: caps.ffmpegAvailable,
      ffprobe: caps.ffprobeAvailable,
      binarySource: caps.binarySource,
      encoders: caps.encoders,
      platform: process.platform,
      ffmpegConcurrency: {
        active: activeFfmpegJobs,
        max: maxConcurrentFfmpegJobs,
      },
      maxServerRssMiB,
    });
  });

  // Clean JSON error handling for oversized uploads (413) or malformed API payloads
  apiRouter.use(
    (err: { status?: number; type?: string; message?: string }, _req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (!err) {
        next();
        return;
      }
      if (err.type === 'entity.too.large' || err.status === 413) {
        res.status(413).json({
          error: 'WAV yükü güvenli sunucu bellek sınırını (220 MB) aşıyor — sistem kararlılığı için işlem durduruldu.',
        });
        return;
      }
      res.status(err.status || 500).json({
        error: err.message || 'Sunucu API hatası.',
      });
    }
  );

  app.use('/api', apiRouter);

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    const wsOptions = {
      server: httpServer,
      path: '/__vite_hmr',
      ...(process.env.VITE_HMR_HOST ? { host: process.env.VITE_HMR_HOST } : {}),
      ...(process.env.VITE_HMR_PROTOCOL ? { protocol: process.env.VITE_HMR_PROTOCOL } : {}),
      ...(process.env.VITE_HMR_CLIENT_PORT
        ? { clientPort: Number(process.env.VITE_HMR_CLIENT_PORT) }
        : {}),
    };

    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        port: requestedPort,
        allowedHosts: true,
        ws: wsOptions,
        hmr: hmrDisabled ? false : wsOptions,
        watch: hmrDisabled ? null : {},
      },
      appType: 'spa',
    });
    viteServer = vite;

    // Keep /api completely isolated from Vite SPA/asset middlewares
    app.use((req, res, next) => {
      if (req.path.startsWith('/api')) {
        next();
        return;
      }
      vite.middlewares(req, res, next);
    });
  } else {
    app.use(express.static(distDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api')) {
        next();
        return;
      }
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const boundPort = await new Promise<number>((resolve, reject) => {
    const onError = (err: Error) => {
      httpServer.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      httpServer.off('error', onError);
      const addr = httpServer.address();
      resolve(typeof addr === 'object' && addr ? addr.port : requestedPort);
    };
    httpServer.once('error', onError);
    httpServer.once('listening', onListening);
    httpServer.listen(requestedPort, bindHost);
  });

  const urlHost = bindHost === '0.0.0.0' ? '127.0.0.1' : bindHost;
  const url = `http://${urlHost}:${boundPort}`;

  if (!options.quiet) {
    console.log(`QUANTUNE AI Audio Engineer server running on http://${bindHost}:${boundPort}`);
  }

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;

    for (const ctrl of activeAbortControllers) {
      try {
        ctrl.abort();
      } catch {
        // ignore
      }
    }
    activeAbortControllers.clear();
    terminateActiveFfmpegProcesses();

    if (viteServer) {
      await viteServer.close().catch(() => {});
      viteServer = null;
    }

    await new Promise<void>((resolve) => {
      httpServer.close(() => resolve());
      httpServer.closeAllConnections?.();
    });
  };

  return {
    app,
    httpServer,
    host: bindHost,
    port: boundPort,
    url,
    close,
  };
}

function isDirectServerEntrypoint(): boolean {
  if (process.env.QUANTUNE_EMBEDDED_SERVER === '1') return false;
  const argvEntry = process.argv[1];
  if (!argvEntry) return false;
  try {
    if (typeof import.meta?.url !== 'string') return false;
    const entryResolved = fs.realpathSync(path.resolve(argvEntry));
    const currentResolved = fs.realpathSync(fileURLToPath(import.meta.url));
    return entryResolved === currentResolved;
  } catch {
    return false;
  }
}

if (isDirectServerEntrypoint()) {
  createQuantuneServer().catch((err) => {
    console.error('QUANTUNE server failed to start:', err);
    process.exit(1);
  });
}
