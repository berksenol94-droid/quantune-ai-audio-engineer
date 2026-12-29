import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { analyzeAudioBuffer } from '../dsp/analysisEngine';
import {
  buildVerifiedExportFileName,
  evaluateReopenedExportQc,
  EXPORT_FORMAT_SPECS,
  type ExportFormatId,
  type ReopenedExportQcInput,
  type VerifiedFormatExportResult,
} from '../dsp/exportVerification';
import { computeEightBandDeltas } from '../dsp/qualityControlEngine';
import { PipelineCancelledError, throwIfAborted } from '../dsp/runtimeSafety';
import { decodeWavBytes } from '../dsp/wavCodec';

export interface ResolvedFfmpegBinaryPaths {
  ffmpegPath: string;
  ffprobePath: string;
  source: 'env' | 'path';
}

export interface ServerFfmpegCapabilities {
  ffmpegAvailable: boolean;
  ffprobeAvailable: boolean;
  binarySource: 'env' | 'path';
  ffmpegPath: string;
  ffprobePath: string;
  encoders: {
    pcm24: boolean;
    pcm16: boolean;
    mp3: boolean;
    flac: boolean;
    aac: boolean;
  };
}

function sanitizeBinaryOverride(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('\0')) return null;
  return trimmed;
}

export function resolveFfmpegBinaryPaths(
  env: NodeJS.ProcessEnv = process.env
): ResolvedFfmpegBinaryPaths {
  const envFfmpeg = sanitizeBinaryOverride(env.QUANTUNE_FFMPEG_PATH);
  const envFfprobe = sanitizeBinaryOverride(env.QUANTUNE_FFPROBE_PATH);
  return {
    ffmpegPath: envFfmpeg ?? 'ffmpeg',
    ffprobePath: envFfprobe ?? 'ffprobe',
    source: envFfmpeg || envFfprobe ? 'env' : 'path',
  };
}

let cachedCaps: ServerFfmpegCapabilities | null = null;
let cachedCapsKey = '';
const activeChildProcesses = new Set<ChildProcess>();

export function resetFfmpegCapabilitiesCache(): void {
  cachedCaps = null;
  cachedCapsKey = '';
}

export function terminateActiveFfmpegProcesses(): number {
  let terminated = 0;
  for (const proc of activeChildProcesses) {
    try {
      if (!proc.killed) {
        proc.kill('SIGTERM');
        terminated++;
      }
    } catch {
      // ignore already exited child process
    }
  }
  return terminated;
}

export function detectServerFfmpegCapabilities(
  env: NodeJS.ProcessEnv = process.env
): ServerFfmpegCapabilities {
  const resolved = resolveFfmpegBinaryPaths(env);
  const cacheKey = `${resolved.ffmpegPath}\0${resolved.ffprobePath}`;
  if (cachedCaps && cachedCapsKey === cacheKey) return cachedCaps;

  const ffmpegAvailable =
    spawnSync(resolved.ffmpegPath, ['-version'], { stdio: 'ignore', shell: false }).status === 0;
  const ffprobeAvailable =
    spawnSync(resolved.ffprobePath, ['-version'], { stdio: 'ignore', shell: false }).status === 0;

  let encOut = '';
  if (ffmpegAvailable) {
    const res = spawnSync(resolved.ffmpegPath, ['-hide_banner', '-encoders'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      shell: false,
    });
    encOut = res.stdout || '';
  }

  cachedCaps = {
    ffmpegAvailable,
    ffprobeAvailable,
    binarySource: resolved.source,
    ffmpegPath: resolved.ffmpegPath,
    ffprobePath: resolved.ffprobePath,
    encoders: {
      pcm24: encOut.includes('pcm_s24le'),
      pcm16: encOut.includes('pcm_s16le'),
      mp3: encOut.includes('libmp3lame'),
      flac: /\bflac\b/.test(encOut),
      aac: /\baac\b/.test(encOut),
    },
  };
  cachedCapsKey = cacheKey;
  return cachedCaps;
}

function runBinary(
  bin: string,
  args: string[],
  signal?: AbortSignal
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new PipelineCancelledError(`${bin} dışa aktarım işlemi`));
      return;
    }

    const proc = spawn(bin, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
    });
    activeChildProcesses.add(proc);
    let stdout = '';
    let stderr = '';
    let settled = false;
    let killTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanupListeners = () => {
      activeChildProcesses.delete(proc);
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = null;
      }
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      try {
        proc.kill('SIGTERM');
      } catch {
        // ignore
      }
      killTimer = setTimeout(() => {
        try {
          proc.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, 450);
      cleanupListeners();
      reject(new PipelineCancelledError('FFmpeg dışa aktarım işlemi'));
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    proc.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    proc.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      reject(err);
    });
    proc.on('close', (code) => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`${bin} exited with code ${code}: ${stderr.slice(-400)}`));
    });
  });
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

interface FfprobeSummary {
  codecName: string;
  containerFormat: string;
  sampleRate: number;
  channels: number;
  bitRateKbps: number | null;
  bitDepth: number | null;
}

async function probeExportedFile(filePath: string, signal?: AbortSignal): Promise<FfprobeSummary> {
  const { ffprobePath } = resolveFfmpegBinaryPaths();
  const { stdout } = await runBinary(
    ffprobePath,
    [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      filePath,
    ],
    signal
  );

  const parsed = JSON.parse(stdout) as {
    format?: { format_name?: string; bit_rate?: string };
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      sample_rate?: string;
      channels?: number;
      bit_rate?: string;
      bits_per_raw_sample?: string;
      bits_per_sample?: number;
    }>;
  };
  const audioStream = (parsed.streams ?? []).find((s) => s.codec_type === 'audio');
  if (!audioStream) {
    throw new Error('ffprobe: dışa aktarılan dosyada geçerli ses akışı bulunamadı.');
  }

  const rawBitRate = Number(audioStream.bit_rate || parsed.format?.bit_rate || 0);
  const rawBitDepth = Number(audioStream.bits_per_raw_sample || audioStream.bits_per_sample || 0);

  return {
    codecName: audioStream.codec_name || 'unknown',
    containerFormat: parsed.format?.format_name || 'unknown',
    sampleRate: Number(audioStream.sample_rate) || 0,
    channels: Number(audioStream.channels) || 0,
    bitRateKbps: rawBitRate > 0 ? Math.round(rawBitRate / 1000) : null,
    bitDepth: rawBitDepth > 0 ? rawBitDepth : null,
  };
}

function buildConfinedTempPath(baseDir: string, fileName: string): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, fileName);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error('Geçersiz geçici dosya yolu reddedildi.');
  }
  return resolvedTarget;
}

export interface RealFormatExportAndVerifyParams {
  inputWavBytes?: Buffer | Uint8Array;
  /** Optional pre-streamed temp WAV file path on disk (avoids double RAM buffering on 8 GB systems). */
  inputWavPath?: string;
  format: ExportFormatId;
  sampleRate: 44100 | 48000;
  runId: string;
  sourceFileName: string;
  preExportMetrics?: ReopenedExportQcInput['preExport'];
  signal?: AbortSignal;
}

export interface RealFormatExportAndVerifyOutput {
  outputBytes: Buffer | null;
  verification: VerifiedFormatExportResult;
}

/**
 * Generates a real WAV (24-bit / 16-bit TPDF), MP3 (320 kbps CBR), FLAC (24-bit), or AAC/M4A (256 kbps)
 * file on disk via local FFmpeg, fsyncs & closes it, re-opens the actual output file, probes metadata via
 * ffprobe, decodes the exported file back to PCM, runs independent acoustic measurement via
 * `analyzeAudioBuffer`, and enforces the hard QC gate before releasing any bytes.
 */
export async function generateAndVerifyRealExportFile(
  params: RealFormatExportAndVerifyParams
): Promise<RealFormatExportAndVerifyOutput> {
  const caps = detectServerFfmpegCapabilities();
  if (!caps.ffmpegAvailable || !caps.ffprobeAvailable) {
    throw new Error('Yerel FFmpeg veya FFprobe PATH üzerinde bulunamadı; doğrulamalı format export devre dışı.');
  }

  const spec = EXPORT_FORMAT_SPECS[params.format];
  if (!spec) {
    throw new Error(`Desteklenmeyen export formatı: ${String(params.format)}`);
  }
  if (params.format === 'mp3' && !caps.encoders.mp3) {
    throw new Error('FFmpeg libmp3lame kodlayıcısı bulunamadı.');
  }
  if (params.format === 'flac' && !caps.encoders.flac) {
    throw new Error('FFmpeg flac kodlayıcısı bulunamadı.');
  }
  if (params.format === 'aac' && !caps.encoders.aac) {
    throw new Error('FFmpeg aac kodlayıcısı bulunamadı.');
  }

  const usesExternalInputPath = Boolean(params.inputWavPath);
  const inputBuf =
    !usesExternalInputPath && params.inputWavBytes
      ? Buffer.isBuffer(params.inputWavBytes)
        ? params.inputWavBytes
        : Buffer.from(
            params.inputWavBytes.buffer,
            params.inputWavBytes.byteOffset,
            params.inputWavBytes.byteLength
          )
      : null;

  if (!usesExternalInputPath && (!inputBuf || inputBuf.length < 44)) {
    throw new Error('Geçersiz kaynak WAV verisi (< 44 bayt).');
  }

  const safeRunId = params.runId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) || 'run';
  const token = crypto.randomBytes(8).toString('hex');
  const tmpDir = os.tmpdir();
  const inputPath = usesExternalInputPath
    ? params.inputWavPath!
    : buildConfinedTempPath(tmpDir, `quantune_in_${safeRunId}_${token}.wav`);
  const outputPath = buildConfinedTempPath(tmpDir, `quantune_out_${safeRunId}_${token}.${spec.extension}`);
  const reopenedWavPath = buildConfinedTempPath(tmpDir, `quantune_reopen_${safeRunId}_${token}.wav`);

  try {
    throwIfAborted(params.signal, 'Dışa aktarım');
    if (!usesExternalInputPath && inputBuf) {
      // 1. Write master WAV input cleanly to temp workspace
      const inFh = await fs.promises.open(inputPath, 'w');
      try {
        await inFh.writeFile(inputBuf);
        await inFh.sync();
      } finally {
        await inFh.close();
      }
    }

    // Determine baseline pre-export measurements (use provided or measure input directly)
    let baselinePreExport = params.preExportMetrics;
    if (!baselinePreExport) {
      const sourceBytes = inputBuf ?? (await fs.promises.readFile(inputPath));
      const decodedIn = decodeWavBytes(
        new Uint8Array(sourceBytes.buffer, sourceBytes.byteOffset, sourceBytes.byteLength)
      );
      const inAnalysis = analyzeAudioBuffer(decodedIn.buffer, { fastMode: false });
      baselinePreExport = {
        integratedLufs: inAnalysis.integratedLufs,
        truePeakDbtp: inAnalysis.truePeakDbtp,
        rmsDb: inAnalysis.rmsDb,
        dynamicRangeDr: inAnalysis.dynamicRangeDr,
        phaseCorrelation: inAnalysis.phaseCorrelation,
        stereoWidth: inAnalysis.stereoWidth,
        bands8: inAnalysis.bands8,
      };
    }

    // 2. Encode the actual target file format on disk using fixed FFmpeg arg arrays (no shell)
    const srStr = String(params.sampleRate);
    let encodeArgs: string[];
    if (params.format === 'wav24') {
      encodeArgs = ['-y', '-i', inputPath, '-ac', '2', '-ar', srStr, '-codec:a', 'pcm_s24le', outputPath];
    } else if (params.format === 'wav16') {
      // Studio-grade 24->16-bit conversion with Triangular PDF (TPDF) dithering to prevent quantization distortion
      encodeArgs = [
        '-y',
        '-i',
        inputPath,
        '-ac',
        '2',
        '-af',
        `aresample=${srStr}:dither_method=triangular`,
        '-ar',
        srStr,
        '-codec:a',
        'pcm_s16le',
        outputPath,
      ];
    } else if (params.format === 'flac') {
      encodeArgs = [
        '-y',
        '-i',
        inputPath,
        '-ac',
        '2',
        '-ar',
        srStr,
        '-codec:a',
        'flac',
        '-sample_fmt',
        's32',
        '-bits_per_raw_sample',
        '24',
        '-compression_level',
        '5',
        outputPath,
      ];
    } else if (params.format === 'aac') {
      // AAC-LC 256 kbps in M4A container with faststart moov atom
      encodeArgs = [
        '-y',
        '-i',
        inputPath,
        '-ac',
        '2',
        '-ar',
        srStr,
        '-codec:a',
        'aac',
        '-b:a',
        '256k',
        '-movflags',
        '+faststart',
        outputPath,
      ];
    } else {
      // MP3 320 kbps CBR
      encodeArgs = [
        '-y',
        '-i',
        inputPath,
        '-ac',
        '2',
        '-ar',
        srStr,
        '-codec:a',
        'libmp3lame',
        '-b:a',
        '320k',
        '-write_xing',
        '1',
        outputPath,
      ];
    }

    throwIfAborted(params.signal, 'FFmpeg kodlama');
    const { ffmpegPath } = resolveFfmpegBinaryPaths();
    await runBinary(ffmpegPath, encodeArgs, params.signal);

    // Explicitly fsync the written output file before re-opening
    const outSyncFh = await fs.promises.open(outputPath, 'r+');
    try {
      await outSyncFh.sync();
    } finally {
      await outSyncFh.close();
    }

    throwIfAborted(params.signal, 'Export yeniden okuma');

    // 3. Re-open actual output file: stream SHA-256 + ffprobe container metadata
    const [{ sha256, byteLength }, probe] = await Promise.all([
      streamFileSha256(outputPath),
      probeExportedFile(outputPath, params.signal),
    ]);

    if (byteLength < 44 || probe.channels !== 2 || probe.sampleRate !== params.sampleRate) {
      throw new Error(
        `Yeniden açılan ${spec.shortLabel} dosya parametre uyuşmazlığı: ${probe.sampleRate} Hz / ${probe.channels} ch / ${byteLength} B`
      );
    }

    // 4. Re-open & decode the actual exported file back into Float32 StereoBuffer for independent acoustic measurement
    // Scope raw WAV bytes and decoded PCM buffer tightly so they release immediately once measured.
    let reopenedMeasurements: VerifiedFormatExportResult['reopened'];
    {
      let reopenedBufBytes: Uint8Array | null;
      if (params.format === 'wav24' || params.format === 'wav16') {
        const rawOut = await fs.promises.readFile(outputPath);
        reopenedBufBytes = new Uint8Array(rawOut.buffer, rawOut.byteOffset, rawOut.byteLength);
      } else {
        // Decode actual MP3 or FLAC file from disk back to 24-bit PCM WAV so inter-sample peaks & lossy artifacts are truly measured
        await runBinary(
          ffmpegPath,
          [
            '-y',
            '-i',
            outputPath,
            '-ac',
            '2',
            '-ar',
            srStr,
            '-codec:a',
            'pcm_s24le',
            reopenedWavPath,
          ],
          params.signal
        );
        const decodedRaw = await fs.promises.readFile(reopenedWavPath);
        reopenedBufBytes = new Uint8Array(decodedRaw.buffer, decodedRaw.byteOffset, decodedRaw.byteLength);
      }

      throwIfAborted(params.signal, 'Yeniden açılan dosya QC');

      const { buffer: reopenedStereo } = decodeWavBytes(reopenedBufBytes);
      // Release raw WAV container bytes (up to ~165 MiB for 10 min 48kHz 24-bit) before running acoustic analysis
      reopenedBufBytes = null;
      const reopenedAnalysis = analyzeAudioBuffer(reopenedStereo, { fastMode: false });

      const preForBands = {
        integratedLufs: baselinePreExport.integratedLufs,
        bands8: baselinePreExport.bands8,
      } as Parameters<typeof computeEightBandDeltas>[0];
      const bandDeltas = computeEightBandDeltas(preForBands, reopenedAnalysis);

      reopenedMeasurements = {
        integratedLufs: reopenedAnalysis.integratedLufs,
        truePeakDbtp: reopenedAnalysis.truePeakDbtp,
        rmsDb: reopenedAnalysis.rmsDb,
        dynamicRangeDr: reopenedAnalysis.dynamicRangeDr,
        phaseCorrelation: reopenedAnalysis.phaseCorrelation,
        stereoWidth: reopenedAnalysis.stereoWidth,
        clippedSamples: reopenedAnalysis.clippedSamples,
        sampleRate: reopenedStereo.sampleRate,
        durationSec: Number(reopenedStereo.duration.toFixed(3)),
        bandDeltas,
      };
    }

    const qcEval = evaluateReopenedExportQc({
      format: params.format,
      preExport: baselinePreExport,
      reopened: reopenedMeasurements,
    });

    const fileName = buildVerifiedExportFileName({
      sourceFileName: params.sourceFileName,
      format: params.format,
      sampleRate: params.sampleRate,
      runId: safeRunId,
      sha256,
    });

    const verification: VerifiedFormatExportResult = {
      format: params.format,
      fileName,
      mimeType: spec.mimeType,
      byteLength,
      sha256,
      codecName: probe.codecName,
      containerFormat: probe.containerFormat,
      sampleRate: probe.sampleRate,
      channels: probe.channels,
      bitRateKbps: probe.bitRateKbps,
      bitDepth: probe.bitDepth,
      verifiedFromDisk: true,
      reopened: reopenedMeasurements,
      lufsDeltaLu: qcEval.lufsDeltaLu,
      truePeakDeltaDb: qcEval.truePeakDeltaDb,
      phaseDelta: qcEval.phaseDelta,
      qcApproved: qcEval.qcApproved,
      qcVerdict: qcEval.qcVerdict,
      qcChecks: qcEval.checks,
      blockReason: qcEval.blockReason,
      exportedAt: new Date().toISOString(),
    };

    if (!qcEval.qcApproved) {
      return { outputBytes: null, verification };
    }

    const outputBytes = await fs.promises.readFile(outputPath);
    return { outputBytes, verification };
  } finally {
    if (!usesExternalInputPath) {
      await fs.promises.unlink(inputPath).catch(() => {});
    }
    await fs.promises.unlink(outputPath).catch(() => {});
    await fs.promises.unlink(reopenedWavPath).catch(() => {});
  }
}
