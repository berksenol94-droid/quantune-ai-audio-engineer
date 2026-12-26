import express from 'express';
import { createServer as createViteServer } from 'vite';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

async function startServer() {
  const app = express();

  // Accept raw WAV binary up to 120MB for local FFmpeg transcoding to MP3 320kbps or FLAC 24-bit
  app.post(
    '/api/transcode',
    express.raw({ type: ['audio/wav', 'application/octet-stream'], limit: '120mb' }),
    async (req, res) => {
      const format = String(req.query.format || 'mp3').toLowerCase();
      const allowed = new Set(['mp3', 'flac']);
      if (!allowed.has(format)) {
        res.status(400).json({ error: 'Unsupported format. Use mp3 or flac.' });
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
  app.post(
    '/api/export-verify-wav',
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

        // Re-read closed file from disk and verify RIFF/WAVE header + SHA-256
        const readBack = await fs.promises.readFile(outPath);
        const riff = readBack.toString('ascii', 0, 4);
        const wave = readBack.toString('ascii', 8, 12);
        const channels = readBack.readUInt16LE(22);
        const sampleRate = readBack.readUInt32LE(24);
        const bitDepth = readBack.readUInt16LE(34);
        const dataSize = readBack.readUInt32LE(40);
        const diskReadbackSha256 = crypto.createHash('sha256').update(readBack).digest('hex');

        const headerValid =
          riff === 'RIFF' &&
          wave === 'WAVE' &&
          channels === 2 &&
          bitDepth === 24 &&
          sampleRate === expectedSampleRate &&
          44 + dataSize === readBack.length;

        const shaMatch = !expectedSha || diskReadbackSha256 === expectedSha;

        res.json({
          verified: headerValid && shaMatch,
          runId,
          diskReadbackSha256,
          byteLength: readBack.length,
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

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, engine: 'quantune-dsp-local', ffmpeg: true });
  });

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`QUANTUNE AI Audio Engineer server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
