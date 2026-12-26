import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runOneClickPipeline } from './orchestrator';
import type { EngineSettings, StereoBuffer } from './types';

/**
 * Separate Real Audio File Test Suite (`npm run test:real`).
 *
 * Strictly separated from synthetic tests:
 * - Reads real user-provided audio files from `QUANTUNE_REAL_AUDIO_FILES` (comma-separated paths)
 *   or from `./test-audio/` (.wav, .mp3, .flac).
 * - Never substitutes synthetic WAV files as real songs.
 * - If no real user audio files are present on disk, explicitly skips and reports that fact.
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

function decodePcm16Or24Wav(bytes: Uint8Array): StereoBuffer {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) !== 'RIFF') {
    throw new Error('Not a valid RIFF/WAV file');
  }
  const channels = view.getUint16(22, true);
  const sampleRate = view.getUint32(24, true);
  const bitsPerSample = view.getUint16(34, true);

  // Locate data chunk dynamically (supports WAV files with INFO/LIST metadata chunks)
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
    return decodePcm16Or24Wav(new Uint8Array(fs.readFileSync(filePath)));
  }
  // Decode MP3 / FLAC to temporary 24-bit WAV using local ffmpeg without touching the original
  const tmpWav = path.join(os.tmpdir(), `quantune_real_decode_${Date.now()}.wav`);
  try {
    execFileSync('ffmpeg', ['-y', '-i', filePath, '-ac', '2', '-c:a', 'pcm_s24le', tmpWav], {
      stdio: 'ignore',
    });
    return decodePcm16Or24Wav(new Uint8Array(fs.readFileSync(tmpWav)));
  } finally {
    if (fs.existsSync(tmpWav)) fs.unlinkSync(tmpWav);
  }
}

const realFiles = discoverRealAudioFiles();

test(
  'Real User Audio File Verification Suite (strictly separate from synthetic tests)',
  { skip: realFiles.length === 0 ? 'No real user audio files found in ./test-audio/ or QUANTUNE_REAL_AUDIO_FILES' : false },
  async () => {
    const settings: EngineSettings = {
      chunkSizeFrames: 32768,
      fastPreScanMode: true,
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
      const shaBefore = crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
      const sourceBuffer = decodeRealAudioFile(filePath);
      const ext = path.extname(filePath).replace('.', '').toLowerCase();

      const result = await runOneClickPipeline({
        fileName: path.basename(filePath),
        sourceFormat: ext,
        sourceBuffer,
        settings,
      });

      const shaAfter = crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
      assert.equal(shaAfter, shaBefore, `Original user file was mutated: ${filePath}`);
      assert.equal(result.session.referenceComparison, null, 'Reference matching must stay off unless user enables it');
      assert.ok(result.session.beforeAnalysis.genreScores.length === 5);

      if (result.session.qcReport.approved) {
        assert.ok(result.finalWavBytes && result.finalWavBytes.length > 44);
        assert.ok(result.session.afterAnalysis.truePeakDbtp <= -1.2);
      } else {
        assert.equal(result.finalWavBytes, null, 'Failed QC must strictly block export bytes');
      }
    }
  }
);
