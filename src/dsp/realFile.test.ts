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
 * Separate 7-Category Real Music Acceptance Test Suite (`npm run test:real`).
 *
 * Strictly separated from synthetic DSP tests:
 * - Discovers real user-provided audio files from `./test-audio/<category>/` (.wav, .mp3, .flac)
 *   for all 7 required categories:
 *     1. afro-house       (Afro House)
 *     2. arabic-deep-house (Arabic Deep House)
 *     3. deep-house       (Deep House)
 *     4. organic-house    (Organic House)
 *     5. melodic-house    (Melodic House)
 *     6. vocal            (Vocal-Heavy)
 *     7. instrumental     (Instrumental)
 *   plus root `./test-audio/` and `QUANTUNE_REAL_AUDIO_FILES` (comma-separated paths)
 *   as an uncategorized real-music test.
 * - NEVER substitutes synthetic WAV files as real music.
 * - Honestly marks any category without real user audio files as `SKIPPED`.
 * - For every real audio file present, verifies all 8 acceptance stages:
 *   1. Genre + subgenre + grounded confidence detection (no genre hint)
 *   2. Professional Audio Intelligence (BPM, key, kick/bass clash, sub-bass, sibilance, stereo, DR, 7-dimension confidences)
 *   3. Acoustic issue detection
 *   4. 8-question Intelligent Mastering Decision Plan + per-track fingerprint
 *   5. Adaptive DSP execution (reference matching strictly off by default)
 *   6. Before/After comparison (including RMS & 8-band spectral deltas)
 *   7. Disk 24-bit WAV export -> fsync -> close -> reopen & re-decode -> exact match with on-screen `session.afterAnalysis`
 *   8. Independent QC + original file full SHA-256 bit-for-bit unchanged before/after (and export blocked if QC fails)
 */

const AUDIO_EXTENSIONS = new Set(['.wav', '.mp3', '.flac']);

interface RealMusicCategory {
  id: string;
  label: string;
}

const REAL_MUSIC_CATEGORIES: RealMusicCategory[] = [
  { id: 'afro-house', label: 'Afro House' },
  { id: 'arabic-deep-house', label: 'Arabic Deep House' },
  { id: 'deep-house', label: 'Deep House' },
  { id: 'organic-house', label: 'Organic House' },
  { id: 'melodic-house', label: 'Melodic House' },
  { id: 'vocal', label: 'Vocal-Heavy' },
  { id: 'instrumental', label: 'Instrumental' },
];

function listAudioFilesInDir(dir: string): string[] {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return [];
  const files: string[] = [];
  for (const entry of fs.readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (fs.statSync(full).isFile() && AUDIO_EXTENSIONS.has(path.extname(entry).toLowerCase())) {
      files.push(full);
    }
  }
  return files.sort();
}

function discoverCategoryFiles(categoryId: string): string[] {
  const dir = path.resolve(process.cwd(), 'test-audio', categoryId);
  return listAudioFilesInDir(dir);
}

function discoverUncategorizedRealAudioFiles(): string[] {
  const fromEnv = (process.env.QUANTUNE_REAL_AUDIO_FILES || '')
    .split(',')
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && fs.existsSync(p));
  const rootTestDir = path.resolve(process.cwd(), 'test-audio');
  const fromTestAudioRoot = listAudioFilesInDir(rootTestDir);
  const fromWorkspaceRoot = listAudioFilesInDir(process.cwd()).filter((fullPath) =>
    path.basename(fullPath).toUpperCase().startsWith('FIRST_LIGHT_QUANTUNE_')
  );
  return Array.from(new Set([...fromEnv, ...fromTestAudioRoot, ...fromWorkspaceRoot]));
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
  const tmpWav = path.join(os.tmpdir(), `quantune_real_decode_${Date.now()}_${Math.random().toString(16).slice(2)}.wav`);
  try {
    execFileSync('ffmpeg', ['-y', '-i', filePath, '-ac', '2', '-c:a', 'pcm_s24le', tmpWav], {
      stdio: 'ignore',
    });
    return decodeWavBytes(new Uint8Array(fs.readFileSync(tmpWav))).buffer;
  } finally {
    if (fs.existsSync(tmpWav)) fs.unlinkSync(tmpWav);
  }
}

async function verifyRealMusicFileEndToEnd(filePath: string): Promise<void> {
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

  // Pre-hash original file on disk & decode PCM
  const fileShaBefore = streamFileSha256Sync(filePath);
  const sourceBuffer = decodeRealAudioFile(filePath);
  const pcmShaBefore = await computeBufferSha256(sourceBuffer);
  const ext = path.extname(filePath).replace('.', '').toLowerCase();

  // Execute complete 12-step pipeline (no genre hint, reference matching off)
  const result = await runOneClickPipeline({
    fileName: path.basename(filePath),
    sourceFormat: ext,
    sourceBuffer,
    expectedSourceSha256: pcmShaBefore,
    sourceFileSha256: fileShaBefore,
    settings,
  });

  const before = result.session.beforeAnalysis;
  const after = result.session.afterAnalysis;

  // 1. Genre + subgenre + grounded confidence
  assert.equal(before.genreScores.length, 5, 'Must evaluate all 5 house genre profiles');
  assert.ok(before.genreConfidence >= 0 && before.genreConfidence <= 100, 'Genre confidence must be bounded [0..100]');
  assert.ok(before.intelligence && before.intelligence.subgenre.length > 0, 'Subgenre must be classified');

  // 2. Professional Audio Intelligence (BPM, key, kick/bass, sub-bass, sibilance, stereo, DR, 7-dimension confidence)
  assert.ok(before.bpm >= 70 && before.bpm <= 180, `BPM out of range: ${before.bpm}`);
  assert.ok(before.musicalKey.length > 0, 'Musical key/tonality must be analyzed');
  assert.ok(Number.isFinite(before.stereoWidth), 'Stereo width must be measured');
  assert.ok(Number.isFinite(before.phaseCorrelation), 'Phase correlation must be measured');
  assert.ok(Number.isFinite(before.dynamicRangeDr), 'Dynamic range DR must be measured');
  assert.ok(Number.isFinite(before.rmsDb), 'RMS level must be measured');
  assert.equal(
    before.intelligence.dimensionConfidences.length,
    7,
    'Audio Intelligence must report 7 per-dimension confidence scores'
  );
  assert.ok(Number.isFinite(before.intelligence.kickBassClash.clashScore), 'Kick/Bass clash score must be finite');
  assert.ok(Number.isFinite(before.intelligence.subBassControl.subsonicRatioDb), 'Sub-bass ratio must be finite');
  assert.ok(Number.isFinite(before.intelligence.sibilance.sibilanceIndexDb), 'Sibilance index must be finite');

  // 3. Issue detection
  assert.ok(Array.isArray(before.issues), 'Issue list must be produced');

  // 4. Intelligent Mastering Decision Plan (8 questions + fingerprint)
  assert.ok(result.session.decisionPlan, 'Intelligent Mastering Decision Plan must be generated');
  assert.equal(result.session.decisionPlan.questions.length, 8, 'Decision Plan must answer all 8 engineering questions');
  assert.ok(result.session.decisionPlan.fingerprint.length > 8, 'Per-track fingerprint must be generated');
  assert.ok(result.session.masteringProfile.id.length > 0, 'Mastering profile must be selected');

  // 5. Adaptive DSP execution (reference matching strictly off by default)
  assert.equal(result.session.referenceComparison, null, 'Reference matching must remain off by default');
  assert.ok(result.session.masteringModules.length > 0, 'Mastering chain must be recorded');

  // 6. Before/After comparison (including RMS & 8-band spectral deltas)
  assert.equal(result.session.qcReport.bandDeltas.length, 8, 'Before/After 8-band deltas must be measured');
  assert.ok(Number.isFinite(after.rmsDb), 'After RMS must be measured');

  // 7. Disk 24-bit WAV export -> fsync -> close -> reopen -> re-decode -> exact match with on-screen metrics
  if (result.session.qcReport.approved) {
    assert.ok(result.finalWavBytes && result.finalWavBytes.length > 44, 'Approved QC must provide 24-bit WAV bytes');
    assert.equal(result.session.finalMeasurementsSource, 'exported-wav');
    assert.equal(result.session.postExportComparison?.withinTolerance, true);
    assert.equal(result.session.finalMasterVerification?.postExportAnalysisVerified, true);
    assert.equal(result.session.postExportComparison?.exportedBandDeltas?.length, 8);

    const outTmpPath = path.join(os.tmpdir(), `quantune_real_out_${Date.now()}_${Math.random().toString(16).slice(2)}.wav`);
    try {
      const fh = await fs.promises.open(outTmpPath, 'w');
      await fh.writeFile(result.finalWavBytes);
      await fh.sync();
      await fh.close();

      const readBackBytes = new Uint8Array(await fs.promises.readFile(outTmpPath));
      const headerCheck = verifyWav24BitHeader(readBackBytes, settings.exportSampleRate);
      assert.equal(headerCheck.valid, true, `Exported WAV header invalid: ${headerCheck.error}`);

      const { buffer: reopenedBuffer, header: reopenedHeader } = decodeWavBytes(readBackBytes);
      assert.equal(reopenedHeader.sampleFormat, 'PCM_INT_24');
      assert.equal(reopenedHeader.sampleRate, settings.exportSampleRate);

      const reopenedAnalysis = analyzeAudioBuffer(reopenedBuffer, { fastMode: false });
      assert.equal(after.integratedLufs, reopenedAnalysis.integratedLufs, 'On-screen LUFS must match disk WAV');
      assert.equal(after.truePeakDbtp, reopenedAnalysis.truePeakDbtp, 'On-screen 4x True Peak must match disk WAV');
      assert.equal(after.rmsDb, reopenedAnalysis.rmsDb, 'On-screen RMS must match disk WAV');
      assert.equal(after.clippedSamples, reopenedAnalysis.clippedSamples, 'On-screen clipping must match disk WAV');
      assert.equal(after.dynamicRangeDr, reopenedAnalysis.dynamicRangeDr, 'On-screen DR must match disk WAV');
      assert.equal(after.phaseCorrelation, reopenedAnalysis.phaseCorrelation, 'On-screen phase must match disk WAV');
      assert.equal(after.stereoWidth, reopenedAnalysis.stereoWidth, 'On-screen stereo width must match disk WAV');
      assert.ok(reopenedAnalysis.truePeakDbtp <= -1.2, `Re-opened WAV True Peak exceeded -1.2 dBTP: ${reopenedAnalysis.truePeakDbtp}`);
      assert.ok(reopenedAnalysis.clippedSamples <= 2, `Re-opened WAV clipped samples exceeded limit: ${reopenedAnalysis.clippedSamples}`);
      assert.ok(reopenedAnalysis.phaseCorrelation >= 0.45, `Re-opened WAV phase degraded: ${reopenedAnalysis.phaseCorrelation}`);
    } finally {
      if (fs.existsSync(outTmpPath)) fs.unlinkSync(outTmpPath);
    }
  } else {
    assert.equal(result.finalWavBytes, null, 'Failed QC must strictly block WAV export bytes');
  }

  // 8. Independent QC + original file full SHA-256 unchanged bit-for-bit before/after
  assert.ok(result.session.sourceIntegrityVerified, 'Source buffer SHA-256 integrity must hold');
  const fileShaAfter = streamFileSha256Sync(filePath);
  assert.equal(fileShaAfter, fileShaBefore, `Original user file was mutated: ${filePath}`);
  const pcmShaAfter = await computeBufferSha256(sourceBuffer);
  assert.equal(pcmShaAfter, pcmShaBefore, 'Original PCM buffer was mutated');
}

// Register one explicit acceptance test for each of the 7 real-music categories
for (const category of REAL_MUSIC_CATEGORIES) {
  const categoryFiles = discoverCategoryFiles(category.id);
  test(
    `Real Music Acceptance [${category.label}] — 8-Stage Real Audio Verification`,
    {
      skip:
        categoryFiles.length === 0
          ? `SKIPPED: Gerçek müzik dosyası yok (./test-audio/${category.id}/ klasörüne .wav/.mp3/.flac yerleştirin)`
          : false,
    },
    async () => {
      for (const filePath of categoryFiles) {
        await verifyRealMusicFileEndToEnd(filePath);
      }
    }
  );
}

// Also support uncategorized real audio files placed in ./test-audio/ or QUANTUNE_REAL_AUDIO_FILES
const uncategorizedFiles = discoverUncategorizedRealAudioFiles();
test(
  'Real Music Acceptance [Uncategorized / Env Files] — 8-Stage Real Audio Verification',
  {
    skip:
      uncategorizedFiles.length === 0
        ? 'SKIPPED: ./test-audio/ kök dizininde veya QUANTUNE_REAL_AUDIO_FILES ortam değişkeninde gerçek müzik dosyası yok.'
        : false,
  },
  async () => {
    for (const filePath of uncategorizedFiles) {
      await verifyRealMusicFileEndToEnd(filePath);
    }
  }
);
