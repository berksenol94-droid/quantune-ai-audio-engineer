import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { analyzeAudioBuffer } from './analysisEngine';
import {
  buildWindowsDesktopPackageZip,
  encodeWav24Bit,
  prepareFinalMasterBuffer,
  verifyWav24BitHeader,
} from './exportEngine';
import { buildMasteringDecisionPlan } from './decisionEngine';
import { computeAveragedSpectrum, dbToLinear, measureLufsAndLra, measureTruePeakDbtp } from './fft';
import { MASTERING_PROFILES, MASTERING_QUALITY_POLICY, runMasteringEngine } from './masteringEngine';
import { buildSharedProfilesSnapshot } from './masteringProfiles';
import { runMixingEngine } from './mixingEngine';
import { runModuleWithSelectiveRollback } from './moduleGuard';
import { runOneClickPipeline } from './orchestrator';
import { evaluateStageGate, runIndependentQualityAudit } from './qualityControlEngine';
import { compareWithReference } from './referenceEngine';
import { runRepairEngine } from './repairEngine';
import { synthesizeDemoTrack, synthesizeGenreReference, synthesizeGenreTestTrack } from './synthesizer';
import type { EngineSettings, GenreId, StereoBuffer } from './types';
import { runLiveVerificationSuite } from './verificationSuite';

function decodeWav24BitStereo(bytes: Uint8Array): StereoBuffer {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]), 'RIFF');
  const channels = view.getUint16(22, true);
  const sampleRate = view.getUint32(24, true);
  const bitsPerSample = view.getUint16(34, true);
  assert.equal(channels, 2);
  assert.equal(bitsPerSample, 24);
  const dataSize = view.getUint32(40, true);
  const numFrames = Math.floor(dataSize / (channels * 3));
  const left = new Float32Array(numFrames);
  const right = new Float32Array(numFrames);
  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    let sl = bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
    if (sl & 0x800000) sl |= ~0xffffff;
    left[i] = sl / 8388608;
    offset += 3;

    let sr = bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
    if (sr & 0x800000) sr |= ~0xffffff;
    right[i] = sr / 8388608;
    offset += 3;
  }
  return { left, right, sampleRate, duration: numFrames / sampleRate };
}

function makeSine(freqHz: number, amp: number, durationSec = 1.5, sr = 44100): StereoBuffer {
  const n = Math.round(sr * durationSec);
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = Math.sin((2 * Math.PI * freqHz * i) / sr) * amp;
    left[i] = v;
    right[i] = v;
  }
  return { left, right, sampleRate: sr, duration: durationSec };
}

test('FFT accurately resolves 1000 Hz sine wave peak', () => {
  const sine = makeSine(1000, 0.5, 1.0, 44100);
  const spec = computeAveragedSpectrum(sine.left, 4096, 8);
  let maxBin = 0;
  let maxVal = -1;
  for (let k = 1; k < spec.length; k++) {
    if (spec[k] > maxVal) {
      maxVal = spec[k];
      maxBin = k;
    }
  }
  const detectedHz = (maxBin * 44100) / 4096;
  assert.ok(Math.abs(detectedHz - 1000) < 15, `Expected ~1000 Hz, got ${detectedHz}`);
});

test('LUFS and True Peak scale accurately with signal gain', () => {
  const quiet = makeSine(1000, 0.25, 1.5, 44100);
  const loud = makeSine(1000, 0.5, 1.5, 44100);
  const lufsQuiet = measureLufsAndLra(quiet).integratedLufs;
  const lufsLoud = measureLufsAndLra(loud).integratedLufs;
  // Doubling amplitude should raise loudness by ~6.02 dB
  assert.ok(Math.abs((lufsLoud - lufsQuiet) - 6.02) < 0.35, `Expected +6 dB delta, got ${lufsLoud - lufsQuiet}`);

  const tp = measureTruePeakDbtp(loud);
  assert.ok(Math.abs(tp - -6.02) < 0.25, `Expected ~-6.02 dBTP, got ${tp}`);
});

test('Repair engine detects & reduces clipping and improves phase correlation', () => {
  const clipped = synthesizeDemoTrack('deep-house-clipped', 2.5, 44100);
  const beforeClip = analyzeAudioBuffer(clipped, { fastMode: true });
  assert.ok(beforeClip.clippedSamples > 50, 'Demo track should contain digital clipping');

  const repairClip = runRepairEngine(clipped, beforeClip);
  const afterClip = analyzeAudioBuffer(repairClip.buffer, { fastMode: true });
  assert.ok(afterClip.clippedSamples < beforeClip.clippedSamples, 'De-Clip should reduce clipping');

  const phaseTrack = synthesizeDemoTrack('arabic-deep-phase', 2.5, 44100);
  const beforePhase = analyzeAudioBuffer(phaseTrack, { fastMode: true });
  const repairPhase = runRepairEngine(phaseTrack, beforePhase);
  const afterPhase = analyzeAudioBuffer(repairPhase.buffer, { fastMode: true });
  assert.ok(afterPhase.phaseCorrelation > beforePhase.phaseCorrelation, 'Phase correction should increase correlation');
});

test('Mastering engine applies adaptive ~-14 LUFS targets and enforces <= -1.20 dBTP 4x True Peak ceiling', () => {
  const quiet = synthesizeDemoTrack('melodic-house-quiet', 2.5, 44100);
  const before = analyzeAudioBuffer(quiet, { fastMode: true });

  const organic = runMasteringEngine(quiet, before, {
    genreOverride: 'organic-house',
    preserveCharacterWeight: 0.65,
  });
  const melodic = runMasteringEngine(quiet, before, {
    genreOverride: 'melodic-house',
    preserveCharacterWeight: 0.65,
  });

  const organicPeak = measureTruePeakDbtp(organic.buffer);
  const melodicPeak = measureTruePeakDbtp(melodic.buffer);
  assert.ok(organicPeak <= -1.2, `Expected Organic True Peak <= -1.20 dBTP, got ${organicPeak}`);
  assert.ok(melodicPeak <= -1.2, `Expected Melodic True Peak <= -1.20 dBTP, got ${melodicPeak}`);
  assert.ok(
    melodic.profile.targetLufs >= -14.6 && melodic.profile.targetLufs <= -13.4,
    `Expected target near -14 LUFS, got ${melodic.profile.targetLufs}`
  );
});

test('Independent Quality Control Gate rejects anti-phase corruption and triggers rollback', () => {
  const clean = makeSine(220, 0.5, 1.0, 44100);
  const cleanAnalysis = analyzeAudioBuffer(clean, { fastMode: true });
  const corrupted: StereoBuffer = {
    left: new Float32Array(clean.left),
    right: clean.right.map((v) => -v),
    sampleRate: clean.sampleRate,
    duration: clean.duration,
  };
  const decision = evaluateStageGate('mixing', cleanAnalysis, corrupted, true);
  assert.equal(decision.accepted, false);
  assert.equal(decision.restoredMetric, 'Phase Correlation');
});

test('Selective per-module rollback reverts only the degrading module and keeps successful modules', () => {
  const clean = makeSine(220, 0.35, 1.0, 44100);
  const baseAnalysis = analyzeAudioBuffer(clean, { fastMode: true });
  const goodStep = runModuleWithSelectiveRollback(
    clean,
    baseAnalysis,
    {
      stage: 'mixing',
      moduleId: 'good-gain',
      moduleName: 'Clean Gain',
      strict: true,
    },
    (buf) => {
      const gain = Math.pow(10, 0.8 / 20);
      for (let i = 0; i < buf.left.length; i++) {
        buf.left[i] *= gain;
        buf.right[i] *= gain;
      }
    }
  );
  assert.equal(goodStep.accepted, true);
  assert.equal(goodStep.rolledBack, false);
  assert.equal(goodStep.rollbackEvent, null);

  const goodPeak = Math.abs(goodStep.buffer.left[100]);
  const badStep = runModuleWithSelectiveRollback(
    goodStep.buffer,
    goodStep.analysis,
    {
      stage: 'mixing',
      moduleId: 'bad-phase',
      moduleName: 'Faulty Polarity',
      strict: true,
    },
    (buf) => {
      for (let i = 0; i < buf.right.length; i++) {
        buf.right[i] = -buf.right[i];
      }
    }
  );
  assert.equal(badStep.accepted, false);
  assert.equal(badStep.rolledBack, true);
  assert.ok(badStep.rollbackEvent !== null, 'Faulty module must emit RollbackEvent');
  assert.equal(Math.abs(badStep.buffer.left[100]), goodPeak, 'Successful prior module output must remain intact');
});

test('Real on-disk 24-bit PCM WAV file (-14.1 LUFS / DR ~12) preserves loudness, DR, -1.2 dBTP ceiling, and leaves original untouched', async () => {
  // Calibrate a real 24-bit PCM WAV file on disk to ~ -14.1 LUFS with natural DR (~12)
  const raw = synthesizeDemoTrack('first-light-benchmark', 3.0, 44100);
  const rawLufs = measureLufsAndLra(raw).integratedLufs;
  const calGain = dbToLinear(-14.1 - rawLufs);
  for (let i = 0; i < raw.left.length; i++) {
    raw.left[i] *= calGain;
    raw.right[i] *= calGain;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quantune-pcm-'));
  const inputPath = path.join(tmpDir, 'source_24bit_pcm.wav');
  const outputPath = path.join(tmpDir, 'master_out_24bit_pcm.wav');

  try {
    const srcWav = encodeWav24Bit(raw, 44100);
    fs.writeFileSync(inputPath, srcWav);
    const beforeDiskHash = crypto.createHash('sha256').update(fs.readFileSync(inputPath)).digest('hex');

    // Decode from actual on-disk PCM WAV file
    const decodedSource = decodeWav24BitStereo(new Uint8Array(fs.readFileSync(inputPath)));

    const settings: EngineSettings = {
      chunkSizeFrames: 32768,
      fastPreScanMode: true,
      strictQcRollback: true,
      preserveCharacterWeight: 0.7,
      genreOverride: 'auto',
      referenceMatchEnabled: false,
      referenceStrengthPct: 55,
      loudnessMatchedAB: true,
      exportSampleRate: 48000,
      ramBudgetGb: 8,
    };

    const result = await runOneClickPipeline({
      fileName: 'source_24bit_pcm.wav',
      sourceFormat: 'wav',
      sourceBuffer: decodedSource,
      settings,
    });

    const { beforeAnalysis: b, afterAnalysis: a, qcReport } = result.session;
    // Write brand-new output file
    const outWav = encodeWav24Bit(result.processedBuffer, 48000);
    fs.writeFileSync(outputPath, outWav);

    // 1. Original file on disk must be 100% untouched
    const afterDiskHash = crypto.createHash('sha256').update(fs.readFileSync(inputPath)).digest('hex');
    assert.equal(afterDiskHash, beforeDiskHash, 'Original on-disk WAV must never be modified');
    assert.ok(fs.existsSync(outputPath) && fs.statSync(outputPath).size > 44);

    // 2. No unnecessary loudness inflation (stays near -14 LUFS, NOT -10.6 LUFS!)
    assert.ok(
      a.integratedLufs <= -13.0 && a.integratedLufs >= -15.5,
      `Expected loudness near -14 LUFS, got ${b.integratedLufs} -> ${a.integratedLufs} LUFS`
    );

    // 3. Dynamic Range preserved (no DR 12.3 -> DR 9.0 crush!)
    const drLoss = b.dynamicRangeDr - a.dynamicRangeDr;
    assert.ok(drLoss <= 1.5, `Dynamic Range compressed too much: DR ${b.dynamicRangeDr} -> ${a.dynamicRangeDr} (loss ${drLoss})`);

    // 4. 4x Oversampled True Peak <= -1.20 dBTP
    assert.ok(a.truePeakDbtp <= -1.2, `Expected 4x True Peak <= -1.20 dBTP, got ${a.truePeakDbtp}`);

    // 5. Phase, 250-500 Hz, vocal naturalness, post-export WAV consistency, full SHA-256 integrity, and all 11 mandatory QC checks pass
    assert.equal(qcReport.checks.length, 11);
    assert.equal(qcReport.failedChecks.length, 0);
    assert.equal(qcReport.approved, true, `QC failed: ${qcReport.summary}`);
    assert.equal(result.session.finalMeasurementsSource, 'exported-wav');
    assert.equal(result.session.postExportComparison?.withinTolerance, true);
    assert.ok(a.phaseCorrelation >= b.phaseCorrelation - 0.01);
    const lowMidRow = qcReport.bandDeltas.find((r) => r.rangeHz === '250–500 Hz');
    const presenceRow = qcReport.bandDeltas.find((r) => r.rangeHz === '6–12 kHz');
    assert.ok(lowMidRow && lowMidRow.normalizedDeltaDb >= -0.9);
    assert.ok(presenceRow && presenceRow.normalizedDeltaDb <= 0.7);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Failed mandatory QC check explicitly reports check name, measured value, acceptance threshold, and blocks approval', () => {
  const baseBuf = synthesizeDemoTrack('first-light-benchmark', 2.0, 44100);
  const before = analyzeAudioBuffer(baseBuf, { fastMode: true });
  // Simulate the exact FIRST LIGHT regression: LUFS -14.1 -> -10.6, DR 12.3 -> 9.0, True Peak -1.05 dBTP
  const mockBefore = { ...before, integratedLufs: -14.1, dynamicRangeDr: 12.3 };
  const mockAfter = {
    ...before,
    integratedLufs: -10.6,
    dynamicRangeDr: 9.0,
    truePeakDbtp: -1.05,
  };
  const qc = runIndependentQualityAudit(mockBefore, mockAfter, [], -14.0, baseBuf);
  assert.equal(qc.approved, false, 'QC must reject -10.6 LUFS / DR 9.0 / -1.05 dBTP regression');
  assert.equal(qc.overallStatus, 'DİKKAT GEREKTİRİR');
  assert.ok(qc.failedChecks.length >= 2, `Expected >= 2 failed checks, got ${qc.failedChecks.length}`);
  const failedIds = qc.failedChecks.map((f) => f.id);
  assert.ok(failedIds.includes('qc-loudness-peak'), 'Check #7 (Loudness & True Peak) must fail');
  assert.ok(failedIds.includes('qc-dynamics'), 'Check #8 (Dynamic Range) must fail');
  for (const fc of qc.failedChecks) {
    assert.ok(fc.threshold.length > 5, 'Every failed check must specify an acceptance threshold');
    assert.ok(fc.note.length > 10, 'Every failed check must explain why it failed');
  }
});

test('Reference Matching clamps EQ corrections to ±3.5 dB to preserve target identity', () => {
  const target = analyzeAudioBuffer(synthesizeDemoTrack('afro-house-harsh', 2.0, 44100), { fastMode: true });
  const ref = analyzeAudioBuffer(synthesizeGenreReference('deep-house', 2.0, 44100), { fastMode: true });
  const cmp = compareWithReference(target, ref, 'Deep House Ref', 80);
  for (const val of Object.values(cmp.clampedCorrectionsDb)) {
    assert.ok(Math.abs(val) <= 3.5, `Correction ${val} exceeded ±3.5 dB safety bound`);
  }
});

test('One-Click Orchestrator executes non-destructively and passes Independent QC', async () => {
  const source = synthesizeDemoTrack('deep-house-clipped', 3.0, 44100);
  const originalFirstSample = source.left[100];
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

  const result = await runOneClickPipeline({
    fileName: 'test_deep_house.wav',
    sourceFormat: 'wav',
    sourceBuffer: source,
    settings,
  });

  // Original source must never be mutated
  assert.equal(source.left[100], originalFirstSample);
  assert.equal(result.steps.length, 12);
  assert.equal(result.session.qcReport.approved, true);
  assert.equal(result.session.qcReport.checks.length, 11);
  assert.equal(result.session.sourceIntegrityVerified, true);
  assert.equal(result.session.finalMeasurementsSource, 'exported-wav');
  assert.equal(result.session.postExportComparison?.withinTolerance, true);
  assert.ok(result.session.afterAnalysis.truePeakDbtp <= -1.2);
  assert.ok(result.session.afterAnalysis.clippedSamples <= 2);
});

test('WAV 24-bit/48kHz encoder and Windows 11 Desktop ZIP archive produce valid headers', () => {
  const buf = makeSine(440, 0.4, 0.5, 44100);
  const wav = encodeWav24Bit(buf, 48000);
  const view = new DataView(wav.buffer);
  assert.equal(String.fromCharCode(wav[0], wav[1], wav[2], wav[3]), 'RIFF');
  assert.equal(view.getUint32(24, true), 48000);
  assert.equal(view.getUint16(34, true), 24);

  const zip = buildWindowsDesktopPackageZip();
  assert.equal(zip[0], 0x50); // 'P'
  assert.equal(zip[1], 0x4b); // 'K'
  const text = new TextDecoder().decode(zip);
  assert.ok(text.includes('quantune-desktop-win11/app/main.py'));
  assert.ok(text.includes('build_windows_exe.ps1'));
});

test('Live Verification Suite confirms all 11 DSP & Integrity modules as DOĞRULANDI', () => {
  const results = runLiveVerificationSuite();
  assert.equal(results.length, 11);
  for (const item of results) {
    assert.equal(item.status, 'DOĞRULANDI', `Verification failed for ${item.id}: ${item.measuredProof}`);
  }
});

test('12/12 pipeline completes on warm 250-500 Hz 24-bit PCM WAV, preserves body (>= -1.0 dB), writes to disk, closes, re-reads, and verifies SHA-256', async () => {
  // Build a multi-section warm 24-bit stereo WAV with strong 250-500 Hz chords + breakdown + drop
  // (exercises the exact FFT frame-mismatch & cumulative 250-500 Hz scoop edge cases)
  const sr = 44100;
  const dur = 5.0;
  const n = sr * dur;
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const isBreakdown = t >= 1.5 && t <= 3.2;
    const env = isBreakdown ? 0.55 : 0.9;
    const sub = Math.sin(2 * Math.PI * 55 * t) * 0.28 * env;
    const kick = Math.sin(2 * Math.PI * 95 * t) * Math.exp(-((t % 0.5) * 14)) * 0.35 * (isBreakdown ? 0.2 : 1.0);
    // Warm 320 Hz + 440 Hz musical pad body (250-500 Hz)
    const bodyL = (Math.sin(2 * Math.PI * 310 * t) * 0.22 + Math.sin(2 * Math.PI * 420 * t) * 0.16) * env;
    const bodyR = (Math.sin(2 * Math.PI * 310 * t + 0.18) * 0.22 + Math.sin(2 * Math.PI * 420 * t - 0.12) * 0.16) * env;
    const mid = Math.sin(2 * Math.PI * 980 * t) * 0.08 * env;
    const high = Math.sin(2 * Math.PI * 4200 * t) * 0.03 * env;
    left[i] = sub + kick + bodyL + mid + high;
    right[i] = sub + kick + bodyR + mid + high;
  }

  const rawBuf: StereoBuffer = { left, right, sampleRate: sr, duration: dur };
  const rawLufs = measureLufsAndLra(rawBuf).integratedLufs;
  const cal = dbToLinear(-14.1 - rawLufs);
  for (let i = 0; i < n; i++) {
    rawBuf.left[i] *= cal;
    rawBuf.right[i] *= cal;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quantune-12step-disk-'));
  const inputPath = path.join(tmpDir, 'warm_multisection_24bit.wav');
  const outputPath = path.join(tmpDir, 'warm_multisection_QUANTUNE_MASTER.wav');

  try {
    fs.writeFileSync(inputPath, encodeWav24Bit(rawBuf, sr));
    const inputShaBefore = crypto.createHash('sha256').update(fs.readFileSync(inputPath)).digest('hex');

    const decoded = decodeWav24BitStereo(new Uint8Array(fs.readFileSync(inputPath)));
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

    const result = await runOneClickPipeline({
      fileName: 'warm_multisection_24bit.wav',
      sourceFormat: 'wav',
      sourceBuffer: decoded,
      settings,
    });

    // All 12/12 steps must finish with 0 errors (100% progress) and share the same runId
    assert.equal(result.steps.length, 12);
    const errorSteps = result.steps.filter((s) => s.status === 'error');
    assert.equal(errorSteps.length, 0, `Unexpected error steps: ${JSON.stringify(errorSteps)}`);
    const completedSteps = result.steps.filter((s) => s.status === 'done' || s.status === 'rolled_back');
    assert.equal(completedSteps.length, 12, 'All 12 steps must reach 100% completion');
    for (const s of result.steps) {
      assert.equal(s.runId, result.runId, 'Every step must share the same runId');
    }

    // 250-500 Hz must be preserved (never -2.74 dB scoop!)
    const lowMidRow = result.session.qcReport.bandDeltas.find((b) => b.rangeHz === '250–500 Hz');
    assert.ok(
      lowMidRow && lowMidRow.normalizedDeltaDb >= -1.0,
      `250-500 Hz tonal loss exceeded limit: ${lowMidRow?.normalizedDeltaDb} dB`
    );
    assert.equal(result.session.qcReport.approved, true);
    assert.ok(result.finalWavBytes && result.finalWavBytes.length > 44);
    assert.ok(result.session.finalMasterVerification?.riffHeaderValid);

    // Explicitly write final WAV to disk, fsync, close handle, re-read, and verify SHA-256 + header
    const fh = await fs.promises.open(outputPath, 'w');
    await fh.writeFile(result.finalWavBytes);
    await fh.sync();
    await fh.close();

    const readBack = new Uint8Array(await fs.promises.readFile(outputPath));
    const header = verifyWav24BitHeader(readBack, 48000);
    assert.equal(header.valid, true, `Disk WAV header invalid: ${header.error}`);
    assert.equal(header.sampleRate, 48000);
    assert.equal(header.bitDepth, 24);
    assert.equal(header.channels, 2);

    const diskSha256 = crypto.createHash('sha256').update(readBack).digest('hex');
    assert.equal(
      diskSha256,
      result.session.finalMasterVerification?.wavSha256,
      'Disk readback SHA-256 must match Step 11 prepared WAV SHA-256 byte-for-byte'
    );

    const inputShaAfter = crypto.createHash('sha256').update(fs.readFileSync(inputPath)).digest('hex');
    assert.equal(inputShaAfter, inputShaBefore, 'Original source WAV on disk must remain 100% untouched');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Step 11 captures real error message, failing function name, and stack trace on invalid buffer and isolates distinct runIds', async () => {
  // 1. Direct Step 11 buffer preparation failure throws real error with stack trace
  const badBuffer: StereoBuffer = {
    left: new Float32Array(0),
    right: new Float32Array(0),
    sampleRate: 48000,
    duration: 0,
  };
  await assert.rejects(
    async () => prepareFinalMasterBuffer(badBuffer, 48000, 'run_err_test'),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.ok(err.message.includes('encodeWav24Bit'));
      assert.ok((err.stack ?? '').length > 20);
      return true;
    }
  );

  // 2. Two consecutive runs on different audio produce distinct runIds and isolated SHA-256 outputs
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
  const r1 = await runOneClickPipeline({
    fileName: 'track_a.wav',
    sourceFormat: 'wav',
    sourceBuffer: synthesizeDemoTrack('first-light-benchmark', 2.0, 44100),
    settings,
  });
  const r2 = await runOneClickPipeline({
    fileName: 'track_b.wav',
    sourceFormat: 'wav',
    sourceBuffer: synthesizeDemoTrack('melodic-house-quiet', 2.0, 44100),
    settings,
  });
  assert.notEqual(r1.runId, r2.runId);
  assert.notEqual(r1.session.sha256, r2.session.sha256);
  assert.notEqual(
    r1.session.finalMasterVerification?.wavSha256,
    r2.session.finalMasterVerification?.wavSha256
  );
});

test('Unified Mastering Engine Parity: all 6 profiles share -14.0 LUFS / -1.2 dBTP policy and match embedded Python desktop JSON', () => {
  const expectedGenres: GenreId[] = [
    'deep-house',
    'afro-house',
    'arabic-deep-house',
    'melodic-house',
    'organic-house',
    'unknown-hybrid',
  ];

  for (const g of expectedGenres) {
    const prof = MASTERING_PROFILES[g];
    assert.ok(prof, `Missing profile for ${g}`);
    assert.equal(prof.targetLufs, MASTERING_QUALITY_POLICY.nominalTargetLufs, `${g} targetLufs diverged`);
    assert.equal(prof.ceilingDbtp, MASTERING_QUALITY_POLICY.ceilingDbtp, `${g} ceilingDbtp diverged`);
  }

  // Verify embedded Python desktop ZIP embeds the exact shared mastering_profiles.json and drops legacy divergent LUFS targets
  const zipText = new TextDecoder().decode(buildWindowsDesktopPackageZip());
  assert.ok(
    zipText.includes('quantune-desktop-win11/app/engines/mastering_profiles.json'),
    'Desktop package must embed shared mastering_profiles.json'
  );
  const snapshotJson = JSON.stringify(buildSharedProfilesSnapshot(), null, 2);
  assert.ok(zipText.includes(snapshotJson), 'Embedded mastering_profiles.json must match TS single-source snapshot identically');
  assert.ok(!zipText.includes('-9.5'), 'Legacy divergent -9.5 LUFS target must be removed from Python engine');
  assert.ok(!zipText.includes('-9.2'), 'Legacy divergent -9.2 LUFS target must be removed from Python engine');
  assert.ok(!zipText.includes('-8.8'), 'Legacy divergent -8.8 LUFS target must be removed from Python engine');
  assert.ok(
    zipText.includes('hazır derlenmiş bir `.exe` ikili dosyası içermez'),
    'README must honestly state no prebuilt EXE is included'
  );
});

test('Multi-feature automatic genre detection accurately classifies all 5 house genres without genreHint', () => {
  const houseGenres: Exclude<GenreId, 'unknown-hybrid'>[] = [
    'deep-house',
    'afro-house',
    'arabic-deep-house',
    'melodic-house',
    'organic-house',
  ];

  for (const expected of houseGenres) {
    const buf = synthesizeGenreTestTrack(expected, { durationSec: 5.0, sampleRate: 44100 });
    const report = analyzeAudioBuffer(buf, { fastMode: false });
    assert.equal(
      report.genre,
      expected,
      `Expected ${expected}, got ${report.genre} (${report.genreConfidence}%). Evidence: ${report.genreEvidence}. Scores: ${JSON.stringify(report.genreScores)}`
    );
    assert.equal(report.genreScores.length, 5);
    assert.ok(report.genreConfidence >= 42 && report.genreConfidence <= 95, `Confidence out of grounded bounds: ${report.genreConfidence}`);
    assert.ok(report.genreEvidence.length > 15);
  }
});

test('Same-BPM (120 BPM) disambiguation separates Arabic Deep House, Afro House, and Deep House via non-BPM acoustic features', () => {
  const deep120 = analyzeAudioBuffer(
    synthesizeGenreTestTrack('deep-house', { bpmOverride: 120, durationSec: 5.0 }),
    { fastMode: false }
  );
  const afro120 = analyzeAudioBuffer(
    synthesizeGenreTestTrack('afro-house', { bpmOverride: 120, durationSec: 5.0 }),
    { fastMode: false }
  );
  const arabic120 = analyzeAudioBuffer(
    synthesizeGenreTestTrack('arabic-deep-house', { bpmOverride: 120, durationSec: 5.0 }),
    { fastMode: false }
  );

  assert.equal(
    deep120.genre,
    'deep-house',
    `Deep House @120 BPM misclassified as ${deep120.genre}: ${deep120.genreEvidence} | ${JSON.stringify(deep120.genreScores)}`
  );
  assert.equal(
    afro120.genre,
    'afro-house',
    `Afro House @120 BPM misclassified as ${afro120.genre}: ${afro120.genreEvidence} | ${JSON.stringify(afro120.genreScores)}`
  );
  assert.equal(
    arabic120.genre,
    'arabic-deep-house',
    `Arabic Deep House @120 BPM misclassified as ${arabic120.genre}: ${arabic120.genreEvidence} | ${JSON.stringify(arabic120.genreScores)}`
  );
  assert.ok(
    arabic120.genreFeatures.hijazModalIndex > deep120.genreFeatures.hijazModalIndex,
    `Arabic Hijaz index (${arabic120.genreFeatures.hijazModalIndex}) must exceed Deep House (${deep120.genreFeatures.hijazModalIndex})`
  );
  assert.ok(
    afro120.genreFeatures.percussionDensity > deep120.genreFeatures.percussionDensity,
    `Afro percussion density (${afro120.genreFeatures.percussionDensity}) must exceed Deep House (${deep120.genreFeatures.percussionDensity})`
  );
});

test('Insufficient or non-house evidence returns Unknown / Hybrid with honest low confidence', () => {
  const pureSine = analyzeAudioBuffer(makeSine(440, 0.35, 3.0, 44100), { fastMode: false });
  assert.equal(pureSine.genre, 'unknown-hybrid');
  assert.equal(pureSine.genreLabel, 'Unknown / Hybrid');
  assert.ok(pureSine.genreConfidence <= 35, `Expected low confidence on pure sine, got ${pureSine.genreConfidence}`);

  const slowAmbient = analyzeAudioBuffer(
    synthesizeGenreTestTrack('unknown-hybrid', { bpmOverride: 92, durationSec: 4.0 }),
    { fastMode: false }
  );
  assert.equal(slowAmbient.genre, 'unknown-hybrid');
  assert.equal(slowAmbient.genreLabel, 'Unknown / Hybrid');
  assert.ok(slowAmbient.genreConfidence <= 48, `Expected conservative confidence on non-house signal, got ${slowAmbient.genreConfidence}`);
});

test('Adaptive mastering enforces identical quality limits across all genres and keeps reference matching strictly opt-in', async () => {
  const genres: GenreId[] = [
    'deep-house',
    'afro-house',
    'arabic-deep-house',
    'melodic-house',
    'organic-house',
    'unknown-hybrid',
  ];

  const syntheticRef = synthesizeGenreReference('deep-house', 3.0, 44100);
  const baseSettings: EngineSettings = {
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

  for (const g of genres) {
    const src = synthesizeGenreTestTrack(g, { durationSec: 3.0, sampleRate: 44100 });
    const res = await runOneClickPipeline({
      fileName: `synthetic_${g}.wav`,
      sourceFormat: 'wav',
      sourceBuffer: src,
      settings: baseSettings,
      referenceAudio: { name: 'Synthetic Ref', buffer: syntheticRef },
    });

    // Reference matching MUST stay disabled when referenceMatchEnabled === false
    assert.equal(res.session.referenceComparison, null, `Reference matching must stay off unless enabled (${g})`);
    assert.equal(res.session.qcReport.approved, true, `QC failed for ${g}: ${res.session.qcReport.summary}`);
    assert.ok(
      res.session.afterAnalysis.truePeakDbtp <= MASTERING_QUALITY_POLICY.ceilingDbtp,
      `True Peak exceeded ceiling on ${g}: ${res.session.afterAnalysis.truePeakDbtp}`
    );
    const drLoss = res.session.beforeAnalysis.dynamicRangeDr - res.session.afterAnalysis.dynamicRangeDr;
    assert.ok(
      drLoss <= MASTERING_QUALITY_POLICY.maxDrLoss,
      `DR loss exceeded policy on ${g}: ${drLoss}`
    );
  }
});

test('Failed QC strictly blocks final WAV export in One-Click Orchestrator', async () => {
  // Construct an anti-phase signal and run with strictQcRollback=false so QC fails deterministically
  const base = makeSine(220, 0.35, 2.0, 44100);
  const antiPhase: StereoBuffer = {
    left: new Float32Array(base.left),
    right: base.right.map((v) => -v),
    sampleRate: base.sampleRate,
    duration: base.duration,
  };
  const settings: EngineSettings = {
    chunkSizeFrames: 32768,
    fastPreScanMode: true,
    strictQcRollback: false,
    preserveCharacterWeight: 0.65,
    genreOverride: 'auto',
    referenceMatchEnabled: false,
    referenceStrengthPct: 55,
    loudnessMatchedAB: true,
    exportSampleRate: 48000,
    ramBudgetGb: 8,
  };

  const result = await runOneClickPipeline({
    fileName: 'anti_phase_fail.wav',
    sourceFormat: 'wav',
    sourceBuffer: antiPhase,
    settings,
  });

  assert.equal(result.session.qcReport.approved, false, 'Anti-phase master must fail independent QC');
  assert.equal(result.finalWavBytes, null, 'Failed QC must strictly prevent finalWavBytes allocation');
  assert.equal(result.steps[10].status, 'error', 'Step 11 must report error / export blocked when QC fails');
});

test('Phase A — Professional Audio Intelligence measures subgenre, kick/bass clash, sibilance peak Hz, and 7 per-dimension confidences', () => {
  const harshAfro = synthesizeDemoTrack('afro-house-harsh', 3.0, 44100);
  const harshReport = analyzeAudioBuffer(harshAfro, { fastMode: false });
  assert.ok(harshReport.intelligence, 'Full analysis must populate intelligence report');
  assert.equal(harshReport.intelligence.dimensionConfidences.length, 7, 'Must report 7 per-dimension confidence scores');
  for (const dc of harshReport.intelligence.dimensionConfidences) {
    assert.ok(dc.confidencePct >= 0 && dc.confidencePct <= 100, `Confidence out of range for ${dc.dimension}`);
    assert.ok(['Yüksek', 'Orta', 'Düşük'].includes(dc.level));
  }
  assert.ok(harshReport.intelligence.subgenre.length > 0, 'Subgenre must be classified');
  assert.ok(
    harshReport.intelligence.sibilance.peakSibilanceHz >= 6200 &&
      harshReport.intelligence.sibilance.peakSibilanceHz <= 7400,
    `Expected peak sibilance near 6.8 kHz on afro-house-harsh, got ${harshReport.intelligence.sibilance.peakSibilanceHz} Hz`
  );
  assert.ok(Number.isFinite(harshReport.intelligence.kickBassClash.clashScore));
  assert.ok(Number.isFinite(harshReport.intelligence.subBassControl.subsonicRatioDb));

  // Pure sine wave must produce explicit uncertainty warnings
  const sineReport = analyzeAudioBuffer(makeSine(440, 0.35, 2.5, 44100), { fastMode: false });
  assert.ok(sineReport.intelligence, 'Pure sine analysis must populate intelligence report');
  assert.ok(
    sineReport.intelligence.uncertainDimensions.length >= 1,
    'Pure sine wave must flag at least one uncertain dimension instead of fabricating certainty'
  );
});

test('Phase B — Intelligent Mastering Decision Engine answers all 8 questions and generates distinct per-track plans', () => {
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

  const harshAfroReport = analyzeAudioBuffer(synthesizeDemoTrack('afro-house-harsh', 3.0, 44100), { fastMode: false });
  const cleanAfroReport = analyzeAudioBuffer(synthesizeGenreTestTrack('afro-house', { durationSec: 3.0 }), { fastMode: false });

  const planHarsh = buildMasteringDecisionPlan(harshAfroReport, settings);
  const planClean = buildMasteringDecisionPlan(cleanAfroReport, settings);

  assert.equal(planHarsh.questions.length, 8, 'Decision Plan must answer all 8 questions');
  assert.equal(planClean.questions.length, 8, 'Decision Plan must answer all 8 questions');
  assert.notEqual(
    planHarsh.fingerprint,
    planClean.fingerprint,
    'Two acoustically different tracks of the same genre must receive distinct plan fingerprints'
  );
  assert.equal(
    planHarsh.dspOverrides.deEsser.enabled,
    true,
    'Harsh sibilant Afro House track must enable adaptive De-Esser in Decision Plan'
  );
  assert.ok(
    planHarsh.dspOverrides.deEsser.maxCutDb > planClean.dspOverrides.deEsser.maxCutDb ||
      planHarsh.dspOverrides.stereoImaging.mode !== planClean.dspOverrides.stereoImaging.mode ||
      planHarsh.dspOverrides.tonalEq.presenceGainDb !== planClean.dspOverrides.tonalEq.presenceGainDb,
    'Two different tracks must receive genuinely tailored DSP overrides'
  );
});

test('Phase C — Level-Adaptive De-Esser, Gain-Compensated Saturation, and Mid/Side Tonal EQ work safely with 0 rollbacks on Savanna Pulse', async () => {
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

  // 1. Level-Adaptive De-Esser must activate & measurably tame 6-12 kHz on quiet (-19.8 LUFS) afro-house-harsh
  const harshBuf = synthesizeDemoTrack('afro-house-harsh', 3.0, 44100);
  const harshBefore = analyzeAudioBuffer(harshBuf, { fastMode: false });
  const harshPlan = buildMasteringDecisionPlan(harshBefore, settings);
  const repaired = runRepairEngine(harshBuf, harshBefore, undefined, true, harshPlan);
  const repairedAfter = analyzeAudioBuffer(repaired.buffer, { fastMode: false });
  const deEsserLog = repaired.modules.find((m) => m.id === 'de-esser');
  assert.ok(deEsserLog && deEsserLog.active === true, 'Level-adaptive De-Esser must activate on quiet sibilant track');
  assert.ok(
    repairedAfter.bands8.presence6k_12k < harshBefore.bands8.presence6k_12k - 0.15,
    `Expected De-Esser to measurably reduce 6-12 kHz presence (${harshBefore.bands8.presence6k_12k} -> ${repairedAfter.bands8.presence6k_12k} dB)`
  );

  // 2. Full 12-step pipeline on afro-house-harsh (Savanna Pulse) passes with Mid/Side Tonal EQ logged & 0 rollbacks
  const fullRes = await runOneClickPipeline({
    fileName: 'savanna_pulse_test.wav',
    sourceFormat: 'wav',
    sourceBuffer: harshBuf,
    settings,
  });
  assert.equal(fullRes.session.qcReport.approved, true, `Savanna Pulse QC failed: ${fullRes.session.qcReport.summary}`);
  assert.equal(
    fullRes.session.qcReport.rollbacks.length,
    0,
    `Expected 0 rollbacks on Savanna Pulse, got ${JSON.stringify(fullRes.session.qcReport.rollbacks)}`
  );
  const msMod = fullRes.session.masteringModules.find((m) => m.id === 'master-mid-side-eq');
  assert.ok(msMod, 'Mid/Side Tonal EQ module must be logged in masteringModules');
  assert.ok(
    fullRes.session.afterAnalysis.phaseCorrelation >= fullRes.session.beforeAnalysis.phaseCorrelation - 0.01,
    'Mid/Side Tonal EQ & Mastering chain must preserve or improve phase correlation'
  );

  // 3. Gain-compensated Analog Saturation (1 / drive) preserves small-signal unity (<= 0.25 dB LUFS drift)
  const quietTrack = synthesizeDemoTrack('melodic-house-quiet', 2.0, 44100);
  const quietBefore = analyzeAudioBuffer(quietTrack, { fastMode: true });
  const forcedSatPlan = buildMasteringDecisionPlan(quietBefore, settings);
  forcedSatPlan.dspOverrides.harmonicSaturation = { enabled: true, drive: 1.22, reason: 'Unity gain verification' };
  const mixSat = runMixingEngine(quietTrack, quietBefore, undefined, false, quietBefore, forcedSatPlan);
  const satMod = mixSat.modules.find((m) => m.id === 'analog-saturation');
  assert.ok(
    satMod && satMod.active === true && satMod.beforeMetrics && satMod.afterMetrics,
    'Analog saturation must be active with before/after metrics for unity-gain verification'
  );
  const satLufsDrift = Math.abs(satMod.afterMetrics.integratedLufs - satMod.beforeMetrics.integratedLufs);
  assert.ok(
    satLufsDrift <= 0.25,
    `Gain-compensated saturation must preserve small-signal unity (<= 0.25 dB), got drift ${satLufsDrift.toFixed(2)} dB`
  );
});

test('Phase D — Independent Post-Export WAV Comparison measures RMS and 8-band spectral deltas accurately', async () => {
  const source = synthesizeDemoTrack('first-light-benchmark', 3.0, 44100);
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

  const result = await runOneClickPipeline({
    fileName: 'phase_d_post_export.wav',
    sourceFormat: 'wav',
    sourceBuffer: source,
    settings,
  });

  const cmp = result.session.postExportComparison;
  assert.ok(cmp, 'Post-export comparison must exist');
  assert.equal(cmp.withinTolerance, true);
  assert.ok(typeof cmp.preExportRmsDb === 'number' && Number.isFinite(cmp.preExportRmsDb), 'preExportRmsDb must be finite');
  assert.ok(typeof cmp.exportedRmsDb === 'number' && Number.isFinite(cmp.exportedRmsDb), 'exportedRmsDb must be finite');
  assert.ok(
    typeof cmp.rmsDeltaDb === 'number' && Math.abs(cmp.rmsDeltaDb) <= 0.35,
    `Exported WAV RMS delta exceeded 0.35 dB: ${cmp.rmsDeltaDb}`
  );
  assert.ok(cmp.exportedBandDeltas && cmp.exportedBandDeltas.length === 8, 'Must include all 8 WAV band deltas');
  assert.ok(result.session.decisionPlan && result.session.decisionPlan.questions.length === 8);
});

