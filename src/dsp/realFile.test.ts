import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { analyzeAudioBuffer } from './analysisEngine';
import { verifyWav24BitHeader } from './exportEngine';
import { computeBufferSha256, runOneClickPipeline } from './orchestrator';
import type { EngineSettings, StereoBuffer } from './types';

/**
 * Separate Real Audio File End-to-End Test Suite (`npm run test:real`).
 *
 * Strictly separated from synthetic DSP tests:
 * - Reads real user-provided audio files from `QUANTUNE_REAL_AUDIO_FILES` (comma-separated paths)
 *   or from `./test-audio/` (.wav, .mp3, .flac).
 * - Never substitutes synthetic WAV files as real songs.
 * - Executes the full 10-step real-music workflow:
 *   1. Load real WAV/MP3/FLAC
 *   2. Automatic genre detection (no genre hint)
 *   3. BPM, kick/bass, groove, tonality, vocal & stereo analysis
 *   4. Genre-based mastering profile selection
 *   5. Issue detection
 *   6. Adaptive need-only corrections
 *   7. Mastering & independent QC
 *   8. Write 24-bit WAV output to temp disk path
 *   9. Re-open & re-decode exported WAV from disk and re-measure technical metrics
 *  10. Verify original file full SHA-256 is 100% unchanged before and after
 * - If no real user audio files exist on disk, explicitly reports SKIPPED.
 */

const AUDIO_EXTENSIONS = new Set(['.wav', '.mp3', '.flac']);

function discoverRealAudioFiles(): string[] {
  const fromEnv = (process.env.QUANTUNE_REAL_AUDIO_FILES || '')
    .split(',')
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && fs.existsSync(p));

  const dir = path.resolve(process.cwd(), 'test-audio');
  const fromDir: string[] = [];
  if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
    for (const entry of fs.readdirSync(dir)) {
      const full = path.join(dir, entry);
      if (fs.statSync(full).isFile() && AUDIO_EXTENSIONS.has(path.extname(entry).toLowerCase())) {
        fromDir.push(full);
      }
    }
  }

  return Array.from(new Set([...fromEnv, ...fromDir]));
}

function streamFileSha256Sync(filePath: string): string {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.alloc(1024 * 1024);
  try {
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function decodePcmWav(bytes: Uint8Array): StereoBuffer {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) !== 'RIFF') {
    throw new Error('Not a valid RIFF/WAV file');
  }
  const channels = view.getUint16(22, true);
  const sampleRate = view.getUint32(24, true);
  const bitsPerSample = view.getUint16(34, true);

  let offset = 12;
  let dataOffset = -1;
  let dataSize = 0;
  while (offset + 8 <= bytes.length) {
    const id = String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
    const size = view.getUint32(offset + 4, true);
    if (id === 'data') {
      dataOffset = offset + 8;
      dataSize = Math.min(size, bytes.length - dataOffset);
      break;
    }
    offset += 8 + size + (size % 2);
  }
  if (dataOffset < 0) {
    throw new Error('WAV data chunk not found');
  }

  const bytesPerSample = bitsPerSample / 8;
  const numFrames = Math.floor(dataSize / (channels * bytesPerSample));
  const left = new Float32Array(numFrames);
  const right = new Float32Array(numFrames);

  let p = dataOffset;
  for (let i = 0; i < numFrames; i++) {
    const readSample = () => {
      if (bitsPerSample === 16) {
        const v = view.getInt16(p, true) / 32768;
        p += 2;
        return v;
      }
      if (bitsPerSample === 24) {
        let s = bytes[p] | (bytes[p + 1] << 8) | (bytes[p + 2] << 16);
        if (s & 0x800000) s |= ~0xffffff;
        p += 3;
        return s / 8388608;
      }
      if (bitsPerSample === 32) {
        const v = view.getFloat32(p, true);
        p += 4;
        return v;
      }
      throw new Error(`Unsupported WAV bit depth: ${bitsPerSample}`);
    };
    const l = readSample();
    const r = channels >= 2 ? readSample() : l;
    for (let ch = 2; ch < channels; ch++) readSample();
    left[i] = l;
    right[i] = r;
  }

  return { left, right, sampleRate, duration: numFrames / sampleRate };
}

function decodeRealAudioFile(filePath: string): StereoBuffer {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.wav') {
    return decodePcmWav(new Uint8Array(fs.readFileSync(filePath)));
  }
  const tmpWav = path.join(os.tmpdir(), `quantune_real_decode_${Date.now()}.wav`);
  try {
    execFileSync('ffmpeg', ['-y', '-i', filePath, '-ac', '2', '-c:a', 'pcm_s24le', tmpWav], {
      stdio: 'ignore',
    });
    return decodePcmWav(new Uint8Array(fs.readFileSync(tmpWav)));
  } finally {
    if (fs.existsSync(tmpWav)) fs.unlinkSync(tmpWav);
  }
}

const realFiles = discoverRealAudioFiles();

test(
  'Real User Audio File 10-Step End-to-End Verification (strictly separate from synthetic tests)',
  {
    skip:
      realFiles.length === 0
        ? 'SKIPPED: Gerçek müzik dosyası bulunamadı. Test için ./test-audio/ klasörüne gerçek bir .wav/.mp3/.flac dosyası koyun veya QUANTUNE_REAL_AUDIO_FILES env değişkenini ayarlayın.'
        : false,
  },
  async () => {
    const settings: EngineSettings = {
      chunkSizeFrames: 32768,
      fastPreScanMode: false,
      strictQcRollback: true,
      preserveCharacterWeight: 0.65,
      genreOverride: 'auto',
      referenceMatchEnabled: false,
      referenceStrengthPct: 55,
      loudnessMatchedAB: true,
      exportSampleRate: 48000,
      ramBudgetGb: 8,
    };

    for (const filePath of realFiles) {
      // 1. Hash full original file on disk before anything runs & decode audio
      const fileShaBefore = streamFileSha256Sync(filePath);
      const sourceBuffer = decodeRealAudioFile(filePath);
      const pcmShaBefore = await computeBufferSha256(sourceBuffer);
      const ext = path.extname(filePath).replace('.', '').toLowerCase();

      // 2-7. Auto genre, full feature analysis, profile, adaptive fixes, mastering & independent QC
      const result = await runOneClickPipeline({
        fileName: path.basename(filePath),
        sourceFormat: ext,
        sourceBuffer,
        expectedSourceSha256: pcmShaBefore,
        sourceFileSha256: fileShaBefore,
        settings,
      });

      const before = result.session.beforeAnalysis;
      assert.equal(result.session.referenceComparison, null, 'Reference matching must stay off by default');
      assert.equal(before.genreScores.length, 5, 'Must score all 5 house profiles');
      assert.ok(before.bpm >= 70 && before.bpm <= 180, `BPM out of range: ${before.bpm}`);
      assert.ok(before.musicalKey.length > 0, 'Musical key/tonality must be analyzed');
      assert.ok(Number.isFinite(before.stereoWidth), 'Stereo width must be measured');
      assert.ok(Number.isFinite(before.phaseCorrelation), 'Phase correlation must be measured');
      assert.ok(result.session.masteringProfile.id.length > 0, 'Mastering profile must be selected');
      assert.ok(result.session.sourceIntegrityVerified, 'Source buffer SHA-256 integrity must hold');

      // 8-9. Write 24-bit WAV output to temp path, reopen from disk, re-decode & re-verify technical measurements
      if (result.session.qcReport.approved) {
        assert.ok(result.finalWavBytes && result.finalWavBytes.length > 44);
        const outTmpPath = path.join(os.tmpdir(), `quantune_real_out_${Date.now()}.wav`);
        try {
          fs.writeFileSync(outTmpPath, result.finalWavBytes);
          const readBackBytes = new Uint8Array(fs.readFileSync(outTmpPath));
          const headerCheck = verifyWav24BitHeader(readBackBytes, settings.exportSampleRate);
          assert.equal(headerCheck.valid, true, `Exported WAV header invalid: ${headerCheck.error}`);

          const reopenedBuffer = decodePcmWav(readBackBytes);
          const reopenedAnalysis = analyzeAudioBuffer(reopenedBuffer, { fastMode: false });
          assert.ok(
            reopenedAnalysis.truePeakDbtp <= -1.2,
            `Re-opened WAV 4x True Peak exceeded ceiling: ${reopenedAnalysis.truePeakDbtp} dBTP`
          );
          assert.ok(
            reopenedAnalysis.clippedSamples <= 10,
            `Re-opened WAV clipped samples exceeded threshold: ${reopenedAnalysis.clippedSamples}`
          );
          assert.ok(
            reopenedAnalysis.phaseCorrelation >= 0.45,
            `Re-opened WAV phase correlation degraded: ${reopenedAnalysis.phaseCorrelation}`
          );
        } finally {
          if (fs.existsSync(outTmpPath)) fs.unlinkSync(outTmpPath);
        }
      } else {
        assert.equal(result.finalWavBytes, null, 'Failed QC must strictly block WAV export bytes');
      }

      // 10. Verify original file full SHA-256 on disk is 100% unchanged after complete workflow
      const fileShaAfter = streamFileSha256Sync(filePath);
      assert.equal(fileShaAfter, fileShaBefore, `Original user file was mutated: ${filePath}`);
      const pcmShaAfter = await computeBufferSha256(sourceBuffer);
      assert.equal(pcmShaAfter, pcmShaBefore, 'Original PCM buffer was mutated');
    }
  }
);
