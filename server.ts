import express from 'express';
import { createServer as createViteServer } from 'vite';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  detectServerFfmpegCapabilities,
  generateAndVerifyRealExportFile,
} from './src/server/ffmpegExportVerifier';
import { isPipelineCancelledError } from './src/dsp/runtimeSafety';

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';
const FFMPEG_AVAILABLE = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;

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

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  const httpServer = http.createServer(app);

  // Isolated backend API router (decoupled from Vite frontend middleware)
  const apiRouter = express.Router();

  // Accept raw WAV binary up to 120MB for local FFmpeg transcoding to MP3 320kbps or FLAC 24-bit
  apiRouter.post(
    '/transcode',
    express.raw({ type: ['audio/wav', 'application/octet-stream'], limit: '120mb' }),
    async (req, res) => {
      const format = String(req.query.format || 'mp3').toLowerCase();
      const allowed = new Set(['mp3', 'flac']);
      if (!allowed.has(format)) {
        res.status(400).json({ error: 'Unsupported format. Use mp3 or flac.' });
        return;
      }

      if (!FFMPEG_AVAILABLE) {
        res.status(503).json({ error: 'FFmpeg PATH üzerinde bulunamadı; MP3/FLAC dönüşümü devre dışı.' });
        return;
      }

      const rawBuffer = req.body;
      if (!Buffer.isBuffer(rawBuffer) || rawBuffer.length < 44) {
        res.status(400).json({ error: 'Invalid WAV payload.' });
        return;
      }

      const id = crypto.randomBytes(8).toString('hex');
      const tmpDir = os.tmpdir();
      const inputPath = path.join(tmpDir, `quantune_in_${id}.wav`);
      const outputPath = path.join(tmpDir, `quantune_out_${id}.${format}`);

      try {
        await fs.promises.writeFile(inputPath, rawBuffer);

        const ffmpegArgs =
          format === 'mp3'
            ? ['-y', '-i', inputPath, '-codec:a', 'libmp3lame', '-b:a', '320k', '-ar', '48000', outputPath]
            : ['-y', '-i', inputPath, '-codec:a', 'flac', '-sample_fmt', 's32', '-ar', '48000', '-compression_level', '5', outputPath];

        await new Promise<void>((resolve, reject) => {
          const proc = spawn('ffmpeg', ffmpegArgs, { stdio: ['ignore', 'ignore', 'pipe'] });
          let stderr = '';
          proc.stderr.on('data', (chunk) => {
            stderr += chunk.toString();
          });
          proc.on('error', (err) => reject(err));
          proc.on('close', (code) => {
            if (code === 0) resolve();
            else reject(new Error(`FFmpeg exited with code ${code}: ${stderr.slice(-300)}`));
          });
        });

        const outBuf = await fs.promises.readFile(outputPath);
        res.setHeader('Content-Type', format === 'mp3' ? 'audio/mpeg' : 'audio/flac');
        res.setHeader('Content-Disposition', `attachment; filename="quantune_master.${format}"`);
        res.send(outBuf);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Transcode failed';
        res.status(500).json({ error: message });
      } finally {
        fs.promises.unlink(inputPath).catch(() => {});
        fs.promises.unlink(outputPath).catch(() => {});
      }
    }
  );

  // Write final 24-bit WAV to disk, fsync + close handle, re-read from disk, validate header & SHA-256
  apiRouter.post(
    '/export-verify-wav',
    express.raw({ type: ['audio/wav', 'application/octet-stream'], limit: '260mb' }),
    async (req, res) => {
      const rawBuffer = req.body;
      const runId = String(req.query.runId || crypto.randomBytes(6).toString('hex')).replace(/[^a-zA-Z0-9_-]/g, '');
      const expectedSampleRate = Number(req.query.sampleRate) || 48000;
      const expectedSha = String(req.header('x-expected-sha256') || '').toLowerCase();

      if (!Buffer.isBuffer(rawBuffer) || rawBuffer.length < 44) {
        res.status(400).json({ error: 'Geçersiz WAV verisi (< 44 bayt).' });
        return;
      }

      const outPath = path.join(os.tmpdir(), `quantune_verify_${runId}_${crypto.randomBytes(4).toString('hex')}.wav`);
      let fh: fs.promises.FileHandle | null = null;
      try {
        // Explicit open -> write -> fsync -> close before readback verification
        fh = await fs.promises.open(outPath, 'w');
        await fh.writeFile(rawBuffer);
        await fh.sync();
        await fh.close();
        fh = null;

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
        if (fh) await fh.close().catch(() => {});
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Disk WAV doğrulaması başarısız',
        });
      } finally {
        fs.promises.unlink(outPath).catch(() => {});
      }
    }
  );

  // Stage 5/6: Real WAV (24/16-bit), MP3 (320 kbps), and FLAC (24-bit) generation + disk re-open + independent QC
  apiRouter.post(
    '/export-transcode-verify',
    express.raw({ type: ['audio/wav', 'application/octet-stream'], limit: '220mb' }),
    async (req, res) => {
      const formatRaw = String(req.query.format || 'wav24').toLowerCase();
      const allowedFormats = new Set(['wav24', 'wav16', 'mp3', 'flac']);
      if (!allowedFormats.has(formatRaw)) {
        res.status(400).json({ error: 'Desteklenmeyen format. wav24, wav16, mp3 veya flac kullanın.' });
        return;
      }

      const srRaw = Number(req.query.sampleRate || 48000);
      if (srRaw !== 44100 && srRaw !== 48000) {
        res.status(400).json({ error: 'Desteklenmeyen örnekleme hızı. 44100 veya 48000 Hz kullanın.' });
        return;
      }

      const rawBuffer = req.body;
      if (!Buffer.isBuffer(rawBuffer) || rawBuffer.length < 44) {
        res.status(400).json({ error: 'Geçersiz WAV verisi (< 44 bayt).' });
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

      // Propagate client disconnect / cancellation directly into FFmpeg child process so temp files clean up immediately
      const abortCtrl = new AbortController();
      const onClose = () => {
        if (!res.writableEnded) {
          abortCtrl.abort();
        }
      };
      res.on('close', onClose);

      try {
        const result = await generateAndVerifyRealExportFile({
          inputWavBytes: rawBuffer,
          format: formatRaw as 'wav24' | 'wav16' | 'mp3' | 'flac',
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
        res.off('close', onClose);
      }
    }
  );

  apiRouter.get('/health', (_req, res) => {
    const caps = detectServerFfmpegCapabilities();
    res.json({
      ok: true,
      engine: 'quantune-dsp-local',
      ffmpeg: caps.ffmpegAvailable,
      ffprobe: caps.ffprobeAvailable,
      encoders: caps.encoders,
      platform: process.platform,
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
        port: PORT,
        allowedHosts: true,
        ws: wsOptions,
        hmr: hmrDisabled ? false : wsOptions,
        watch: hmrDisabled ? null : {},
      },
      appType: 'spa',
    });

    // Keep /api completely isolated from Vite SPA/asset middlewares
    app.use((req, res, next) => {
      if (req.path.startsWith('/api')) {
        next();
        return;
      }
      vite.middlewares(req, res, next);
    });
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api')) {
        next();
        return;
      }
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`QUANTUNE AI Audio Engineer server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
