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
import { decodeWavBytes } from './wavCodec';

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

function decodeRealAudioFile(filePath: string): StereoBuffer {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.wav') {
    return decodeWavBytes(new Uint8Array(fs.readFileSync(filePath))).buffer;
  }
  const tmpWav = path.join(os.tmpdir(), `quantune_real_decode_${Date.now()}.wav`);
  try {
    execFileSync('ffmpeg', ['-y', '-i', filePath, '-ac', '2', '-c:a', 'pcm_s24le', tmpWav], {
      stdio: 'ignore',
    });
    return decodeWavBytes(new Uint8Array(fs.readFileSync(tmpWav))).buffer;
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

      // 8-9. Write 24-bit WAV output to temp path, reopen from disk, re-decode & verify file metrics == on-screen session.afterAnalysis
      if (result.session.qcReport.approved) {
        assert.ok(result.finalWavBytes && result.finalWavBytes.length > 44);
        assert.equal(result.session.finalMeasurementsSource, 'exported-wav');
        assert.equal(result.session.postExportComparison?.withinTolerance, true);
        assert.equal(result.session.finalMasterVerification?.postExportAnalysisVerified, true);

        const outTmpPath = path.join(os.tmpdir(), `quantune_real_out_${Date.now()}.wav`);
        try {
          fs.writeFileSync(outTmpPath, result.finalWavBytes);
          const readBackBytes = new Uint8Array(fs.readFileSync(outTmpPath));
          const headerCheck = verifyWav24BitHeader(readBackBytes, settings.exportSampleRate);
          assert.equal(headerCheck.valid, true, `Exported WAV header invalid: ${headerCheck.error}`);

          const { buffer: reopenedBuffer, header: reopenedHeader } = decodeWavBytes(readBackBytes);
          assert.equal(reopenedHeader.sampleFormat, 'PCM_INT_24');
          assert.equal(reopenedHeader.sampleRate, settings.exportSampleRate);

          const reopenedAnalysis = analyzeAudioBuffer(reopenedBuffer, { fastMode: false });
          // Displayed on-screen final metrics MUST match the re-opened disk WAV measurements identically
          assert.equal(
            result.session.afterAnalysis.integratedLufs,
            reopenedAnalysis.integratedLufs,
            `On-screen LUFS (${result.session.afterAnalysis.integratedLufs}) != re-opened disk WAV LUFS (${reopenedAnalysis.integratedLufs})`
          );
          assert.equal(
            result.session.afterAnalysis.truePeakDbtp,
            reopenedAnalysis.truePeakDbtp,
            `On-screen True Peak (${result.session.afterAnalysis.truePeakDbtp}) != re-opened disk WAV True Peak (${reopenedAnalysis.truePeakDbtp})`
          );
          assert.equal(
            result.session.afterAnalysis.clippedSamples,
            reopenedAnalysis.clippedSamples,
            'On-screen clipping count must match re-opened disk WAV'
          );
          assert.equal(
            result.session.afterAnalysis.dynamicRangeDr,
            reopenedAnalysis.dynamicRangeDr,
            'On-screen DR must match re-opened disk WAV'
          );
          assert.equal(
            result.session.afterAnalysis.phaseCorrelation,
            reopenedAnalysis.phaseCorrelation,
            'On-screen phase correlation must match re-opened disk WAV'
          );
          assert.equal(
            result.session.afterAnalysis.stereoWidth,
            reopenedAnalysis.stereoWidth,
            'On-screen stereo width must match re-opened disk WAV'
          );
          assert.ok(
            reopenedAnalysis.truePeakDbtp <= -1.2,
            `Re-opened WAV 4x True Peak exceeded ceiling: ${reopenedAnalysis.truePeakDbtp} dBTP`
          );
          assert.ok(
            reopenedAnalysis.clippedSamples <= 2,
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
