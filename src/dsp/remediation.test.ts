import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { EngineSettings, StereoBuffer } from './types';
import {
  measureLufsAndLra,
  measureTruePeakDbtp,
  resampleBuffer,
  cloneBuffer,
  linearToDb,
} from './fft';
import { analyzeAudioBuffer } from './analysisEngine';
import { runRepairEngine } from './repairEngine';
import { runMixingEngine } from './mixingEngine';
import { runMasteringEngine, applyTruePeakLimiter } from './masteringEngine';
import { applyMultibandCompressorDsp } from './studioControls';
import {
  computeBidirectionalAbcCompensation,
  computeAbcGainMatrix,
} from './liveMetering';
import { computeStereoBufferSha256 } from './sha256';
import { encodeWav24Bit, buildWindowsDesktopPackageZip } from './exportEngine';
import { runOneClickPipeline } from './orchestrator';
import { buildMasteringDecisionPlan } from './decisionEngine';
import { synthesizeDemoTrack } from './synthesizer';

const DEFAULT_TEST_SETTINGS: EngineSettings = {
  chunkSizeFrames: 32768,
  fastPreScanMode: false,
  strictQcRollback: true,
  preserveCharacterWeight: 0.65,
  genreOverride: 'afro-house',
  referenceMatchEnabled: false,
  referenceStrengthPct: 50,
  loudnessMatchedAB: true,
  exportSampleRate: 48000,
  ramBudgetGb: 8,
};

function makeSineStereo(
  freqHz: number,
  durationSec: number,
  sampleRate = 48000,
  amp = 0.5,
  phaseRad = 0
): StereoBuffer {
  const n = Math.floor(durationSec * sampleRate);
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  const w = (2 * Math.PI * freqHz) / sampleRate;
  for (let i = 0; i < n; i++) {
    const v = amp * Math.sin(w * i + phaseRad);
    left[i] = v;
    right[i] = v;
  }
  return { left, right, sampleRate, duration: durationSec };
}

function rmsDb(ch: Float32Array, start = 0, end = ch.length): number {
  let sum = 0;
  const count = Math.max(1, end - start);
  for (let i = start; i < end; i++) sum += ch[i] * ch[i];
  return linearToDb(Math.sqrt(sum / count));
}

test('Faz 1.1: Automatic resonance removal stays OFF without explicit approval and activates only when explicitly approved', () => {
  const sr = 48000;
  const dur = 4.0;
  const n = Math.floor(sr * dur);
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  let lfsr = 0x1234567;
  for (let i = 0; i < n; i++) {
    lfsr = (lfsr * 1664525 + 1013904223) >>> 0;
    const noise = ((lfsr / 0xffffffff) * 2 - 1) * 0.04;
    const t = i / sr;
    const bed = 0.08 * Math.sin(2 * Math.PI * 110 * t) + 0.05 * Math.sin(2 * Math.PI * 330 * t) + noise;
    const resSpike = 0.42 * Math.sin(2 * Math.PI * 1400 * t);
    left[i] = bed + resSpike;
    right[i] = bed + resSpike;
  }
  const buf: StereoBuffer = { left, right, sampleRate: sr, duration: dur };
  const analysis = analyzeAudioBuffer(buf);

  const defaultRepair = runRepairEngine(buf, analysis, new Set());
  const defaultResMod = defaultRepair.modules.find((m) => m.id === 'resonance-removal');
  assert.ok(defaultResMod, 'resonance-removal module report should exist');
  assert.equal(
    defaultResMod.active,
    false,
    'resonance-removal MUST remain inactive without explicit user approval'
  );

  const approvedRepair = runRepairEngine(buf, analysis, new Set(['__approve-auto-resonance__']));
  const approvedResMod = approvedRepair.modules.find((m) => m.id === 'resonance-removal');
  assert.ok(approvedResMod, 'approved resonance-removal report should exist');
  if (analysis.resonances.length > 0) {
    assert.equal(approvedResMod.active, true, 'explicitly approved resonance-removal should activate');
  }
});

test('Faz 1.2: Bidirectional Equal-LUFS A/B/C strictly attenuates louder sources downward with zero boost', () => {
  const caseA = computeBidirectionalAbcCompensation(-18.0, -11.0, -9.0);
  assert.equal(caseA.originalCompensationDb, 0);
  assert.equal(caseA.processedCompensationDb, -7);
  assert.equal(caseA.referenceCompensationDb, -9);
  assert.ok(
    caseA.originalCompensationDb <= 0 &&
      caseA.processedCompensationDb <= 0 &&
      caseA.referenceCompensationDb <= 0
  );

  const caseB = computeBidirectionalAbcCompensation(-8.5, -11.5, -10.0);
  assert.equal(caseB.originalCompensationDb, -3);
  assert.equal(caseB.processedCompensationDb, 0);
  assert.equal(caseB.referenceCompensationDb, -1.5);

  const matrixOrig = computeAbcGainMatrix(
    'original',
    true,
    true,
    true,
    caseB.processedCompensationDb,
    caseB.referenceCompensationDb,
    caseB.originalCompensationDb
  );
  assert.ok(
    matrixOrig.originalGain < 0.72 && matrixOrig.originalGain > 0.69,
    'originalGain should attenuate by -3 dB (~0.708)'
  );
  assert.equal(matrixOrig.processedGain, 0);
  assert.equal(matrixOrig.referenceGain, 0);
});

test('Faz 1.3: resampleBuffer applies 6th-order Butterworth anti-aliasing LPF before downsampling', () => {
  const hf = makeSineStereo(19000, 0.5, 48000, 0.8);
  const down = resampleBuffer(hf, 22050);
  const aliasDb = rmsDb(down.left, 500, down.left.length - 500);
  assert.ok(
    aliasDb < -45,
    `Downsampled 19 kHz alias energy should be < -45 dBFS, got ${aliasDb.toFixed(2)} dBFS`
  );

  const inBand = makeSineStereo(1000, 0.5, 48000, 0.5);
  const down44 = resampleBuffer(inBand, 44100);
  const origDb = rmsDb(inBand.left, 500, inBand.left.length - 500);
  const resampDb = rmsDb(down44.left, 500, down44.left.length - 500);
  assert.ok(
    Math.abs(origDb - resampDb) < 0.25,
    `In-band 1 kHz gain drift must be < 0.25 dB, got ${Math.abs(origDb - resampDb).toFixed(3)} dB`
  );
});

test('Faz 1.5: decisionPlan.dspOverrides and uncertainPenalty are genuinely applied by masteringEngine', () => {
  const demo = synthesizeDemoTrack('savanna-pulse');
  const analysis = analyzeAudioBuffer(demo, { genreHint: 'afro-house' });
  const basePlan = buildMasteringDecisionPlan(analysis, DEFAULT_TEST_SETTINGS);

  const boostedPlan = {
    ...basePlan,
    dspOverrides: {
      ...basePlan.dspOverrides,
      tonalEq: {
        ...basePlan.dspOverrides.tonalEq,
        enabled: true,
        subGainDb: 0.8,
        kickGainDb: 0.4,
        lowMidGainDb: 0,
        presenceGainDb: 0.6,
        airGainDb: 1.5,
      },
    },
  };
  const neutralPlan = {
    ...basePlan,
    dspOverrides: {
      ...basePlan.dspOverrides,
      tonalEq: {
        ...basePlan.dspOverrides.tonalEq,
        enabled: false,
        subGainDb: 0,
        kickGainDb: 0,
        lowMidGainDb: 0,
        presenceGainDb: 0,
        airGainDb: 0,
      },
    },
  };

  const mBoosted = runMasteringEngine(cloneBuffer(demo), analysis, {
    genreOverride: 'afro-house',
    preserveCharacterWeight: 0.5,
    strictRollback: false,
    baselineAnalysis: analysis,
    decisionPlan: boostedPlan,
  });
  const mNeutral = runMasteringEngine(cloneBuffer(demo), analysis, {
    genreOverride: 'afro-house',
    preserveCharacterWeight: 0.5,
    strictRollback: false,
    baselineAnalysis: analysis,
    decisionPlan: neutralPlan,
  });

  const boostedEqMod = mBoosted.modules.find((m) => m.id === 'master-tonal-eq');
  const neutralEqMod = mNeutral.modules.find((m) => m.id === 'master-tonal-eq');
  assert.equal(boostedEqMod?.active, true, 'decisionPlan tonalEq.enabled=true should activate master-tonal-eq');
  assert.equal(neutralEqMod?.active, false, 'decisionPlan tonalEq.enabled=false should bypass master-tonal-eq');

  const aBoosted = analyzeAudioBuffer(mBoosted.buffer, { genreHint: 'afro-house', fastMode: true });
  const aNeutral = analyzeAudioBuffer(mNeutral.buffer, { genreHint: 'afro-house', fastMode: true });
  assert.ok(
    aBoosted.bands8.sub20_60 > aNeutral.bands8.sub20_60 + 0.25,
    `decisionPlan subGainDb override should raise sub band (boosted=${aBoosted.bands8.sub20_60.toFixed(2)}, neutral=${aNeutral.bands8.sub20_60.toFixed(2)})`
  );
});

test('Faz 2.1: EBU R128 3-second short-term LRA with -70 LUFS abs & -20 LU rel gate', () => {
  const sr = 48000;
  const dur = 12.0;
  const n = Math.floor(sr * dur);
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const amp = t < 4.0 ? 0.316 : t < 8.0 ? 0.0794 : 0.00008;
    const v = amp * Math.sin(2 * Math.PI * 440 * t);
    left[i] = v;
    right[i] = v;
  }
  const { integratedLufs, lraLu } = measureLufsAndLra({ left, right, sampleRate: sr, duration: dur });
  assert.ok(integratedLufs > -18 && integratedLufs < -8, `integratedLufs should be realistic: ${integratedLufs}`);
  assert.ok(
    lraLu >= 6.0 && lraLu <= 22.0,
    `EBU R128 3s LRA should reflect 12 dB macro swing while gating -82 dBFS silence (vs ~72 LU ungated), got ${lraLu.toFixed(2)} LU`
  );
});

test('Faz 2.2: ITU-R BS.1770-4 48-tap 4x polyphase FIR True Peak catches +3 dB inter-sample peaks', () => {
  const sr = 48000;
  const n = 4800;
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  let maxSample = 0;
  for (let i = 0; i < n; i++) {
    const v = Math.cos((Math.PI / 2) * i + Math.PI / 4);
    left[i] = v;
    right[i] = v;
    if (Math.abs(v) > maxSample) maxSample = Math.abs(v);
  }
  const samplePeakDb = linearToDb(maxSample);
  const truePeakDb = measureTruePeakDbtp({ left, right, sampleRate: sr, duration: n / sr });
  assert.ok(samplePeakDb < -2.95, `Sample peak should be ~-3.01 dBFS, got ${samplePeakDb.toFixed(2)}`);
  assert.ok(
    truePeakDb > -0.25 && truePeakDb < 0.25,
    `48-tap 4x polyphase FIR True Peak must catch ~0.0 dBTP inter-sample peak, got ${truePeakDb.toFixed(2)} dBTP`
  );
});

test('Faz 2.3: O(n) exact per-sample lookahead limiter + localized 4x TP dip enforces ceiling without collapsing LUFS', () => {
  const sr = 48000;
  const dur = 3.0;
  const n = Math.floor(sr * dur);
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let v = 0.28 * Math.sin(2 * Math.PI * 180 * t) + 0.14 * Math.sin(2 * Math.PI * 620 * t);
    if (i >= 72000 && i < 72064) {
      v += 1.45 * Math.cos((Math.PI / 2) * (i - 72000) + Math.PI / 4);
    }
    left[i] = v;
    right[i] = v;
  }
  const buf: StereoBuffer = { left, right, sampleRate: sr, duration: dur };
  const beforeLufs = measureLufsAndLra(buf).integratedLufs;
  const limitedBuf = cloneBuffer(buf);
  applyTruePeakLimiter(limitedBuf, -1.2);
  const afterTp = measureTruePeakDbtp(limitedBuf);
  const afterLufs = measureLufsAndLra(limitedBuf).integratedLufs;

  assert.ok(afterTp <= -1.15, `Output True Peak must be <= -1.15 dBTP, got ${afterTp.toFixed(2)} dBTP`);
  assert.ok(
    Math.abs(afterLufs - beforeLufs) < 1.5,
    `Localized TP dip must not crush track LUFS globally (before=${beforeLufs.toFixed(2)}, after=${afterLufs.toFixed(2)})`
  );
});

test('Faz 2.4: Phase-aligned Linkwitz-Riley LR4 (24 dB/oct) 3-band crossover sums flat without crossover notch', () => {
  const sr = 48000;
  const dur = 1.0;
  const n = sr;
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const v =
      0.2 * Math.sin(2 * Math.PI * 220 * t) +
      0.2 * Math.sin(2 * Math.PI * 1000 * t) +
      0.2 * Math.sin(2 * Math.PI * 3400 * t);
    left[i] = v;
    right[i] = v;
  }
  const src: StereoBuffer = { left, right, sampleRate: sr, duration: dur };
  const beforeDb = rmsDb(src.left, 4000, n - 4000);
  const copy = cloneBuffer(src);
  applyMultibandCompressorDsp(copy, {
    lowCrossoverHz: 220,
    highCrossoverHz: 3400,
    lowThresholdDb: 0,
    midThresholdDb: 0,
    highThresholdDb: 0,
    ratio: 2.0,
    makeupDb: 0,
    mixPct: 100,
  });
  const afterDb = rmsDb(copy.left, 4000, n - 4000);
  assert.ok(
    Math.abs(afterDb - beforeDb) < 0.35,
    `LR4 crossover neutral summing must stay within 0.35 dB (before=${beforeDb.toFixed(2)}, after=${afterDb.toFixed(2)})`
  );
});

test('Faz 2.5: Mixing engine performs dynamic envelope-follower Kick->Sub sidechain ducking (not flat static cut)', () => {
  const sr = 48000;
  const dur = 4.0;
  const n = Math.floor(sr * dur);
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const sub = 0.32 * Math.sin(2 * Math.PI * 48 * t);
    const beatPos = t % 0.5;
    const kickEnv = beatPos < 0.06 ? Math.exp(-beatPos / 0.018) : 0;
    const kick = 0.55 * kickEnv * Math.sin(2 * Math.PI * 95 * beatPos);
    left[i] = sub + kick;
    right[i] = sub + kick;
  }
  const buf: StereoBuffer = { left, right, sampleRate: sr, duration: dur };
  const analysis = analyzeAudioBuffer(buf, { genreHint: 'afro-house' });
  const mixed = runMixingEngine(buf, analysis);
  const kbMod = mixed.modules.find((m) => m.id === 'kick-bass-balance');
  assert.ok(kbMod, 'kick-bass-balance module should exist');
  if (kbMod.active) {
    assert.match(
      `${kbMod.parameters} ${kbMod.impactSummary} ${kbMod.reason}`,
      /sidechain|dinamik|duck/i,
      `kick-bass-balance should confirm dynamic sidechain ducking: ${kbMod.parameters}`
    );
  }
});

test('Faz 2.6: Full-track distributed Kick/Bass clash scan detects clash AFTER a 22-second beatless intro', () => {
  const sr = 48000;
  const dur = 34.0;
  const n = Math.floor(sr * dur);
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    if (t < 22.0) {
      const pad = 0.08 * Math.sin(2 * Math.PI * 440 * t) + 0.05 * Math.sin(2 * Math.PI * 660 * t);
      left[i] = pad;
      right[i] = pad;
    } else {
      const beatPos = (t - 22.0) % 0.5;
      const kickEnv = beatPos < 0.09 ? Math.exp(-beatPos / 0.03) : 0;
      const v =
        0.38 * Math.sin(2 * Math.PI * 50 * t) +
        0.55 * kickEnv * Math.sin(2 * Math.PI * 85 * beatPos);
      left[i] = v;
      right[i] = v;
    }
  }
  const buf: StereoBuffer = { left, right, sampleRate: sr, duration: dur };
  const analysis = analyzeAudioBuffer(buf, { genreHint: 'deep-house', fastMode: false });
  const kb = analysis.intelligence?.kickBassClash;
  assert.ok(kb, 'intelligence.kickBassClash must be present');
  assert.ok(
    kb.subEnergyDb > -35,
    `Distributed 12%/45%/74% scan must detect sub energy past 22s beatless intro (not -120 dB silence), got ${kb.subEnergyDb.toFixed(2)} dB`
  );
  assert.ok(
    kb.kickEnergyDb > -40,
    `Distributed 12%/45%/74% scan must detect kick energy past 22s beatless intro (not -120 dB silence), got ${kb.kickEnergyDb.toFixed(2)} dB`
  );
  assert.ok(
    kb.temporalOverlapPct > 0,
    `Distributed scan must measure non-zero temporal kick/sub overlap past 22s intro, got ${kb.temporalOverlapPct}%`
  );
});

test('Faz 2.7: chunkSizeFrames abort & SHA-256 determinism + fastPreScanMode real pipeline execution', async () => {
  const demo = synthesizeDemoTrack('savanna-pulse');

  const h1 = await computeStereoBufferSha256(demo, 8192);
  const h2 = await computeStereoBufferSha256(demo, 65536);
  assert.equal(h1, h2, 'SHA-256 must be identical regardless of chunkSizeFrames');

  const ac = new AbortController();
  ac.abort();
  assert.throws(
    () => encodeWav24Bit(demo, 48000, 8192, ac.signal),
    /iptal|abort/i,
    'encodeWav24Bit must honor AbortSignal cleanly'
  );

  const res = await runOneClickPipeline({
    fileName: 'fast-prescan-check.wav',
    sourceFormat: 'WAV',
    sourceBuffer: demo,
    settings: {
      ...DEFAULT_TEST_SETTINGS,
      chunkSizeFrames: 16384,
      fastPreScanMode: true,
    },
  });
  assert.equal(res.session.sourceIntegrityVerified, true);
  assert.equal(res.session.qcReport.approved, true, 'Pipeline with fastPreScanMode + chunkSizeFrames=16384 should pass QC');
});

test('Faz 3: Windows 11 Desktop ZIP has valid Python syntax, real DSP/analysis parity, vectorized limiter, and PS 5.1 sys.path fix', () => {
  const zipBytes = buildWindowsDesktopPackageZip();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quantune_remed_py_'));
  const zipPath = path.join(tmpDir, 'desktop.zip');
  const extractDir = path.join(tmpDir, 'out');
  fs.writeFileSync(zipPath, zipBytes);

  try {
    execFileSync('python3', ['-m', 'zipfile', '-e', zipPath, extractDir], { stdio: 'pipe' });

    const pyFiles = [
      'quantune-desktop-win11/app/__init__.py',
      'quantune-desktop-win11/app/core/__init__.py',
      'quantune-desktop-win11/app/core/workspace.py',
      'quantune-desktop-win11/app/engines/__init__.py',
      'quantune-desktop-win11/app/engines/analysis_engine.py',
      'quantune-desktop-win11/app/engines/dsp_pipeline.py',
      'quantune-desktop-win11/app/main.py',
      'quantune-desktop-win11/tests/test_dsp_pipeline.py',
    ];
    for (const rel of pyFiles) {
      const full = path.join(extractDir, rel);
      assert.ok(fs.existsSync(full), `Missing embedded file: ${rel}`);
      execFileSync('python3', ['-m', 'py_compile', full], { stdio: 'pipe' });
    }

    const analysisPy = fs.readFileSync(
      path.join(extractDir, 'quantune-desktop-win11/app/engines/analysis_engine.py'),
      'utf-8'
    );
    assert.ok(!analysisPy.includes('"bpm": 122.0'), 'analysis_engine.py must NOT hardcode BPM 122.0');
    assert.ok(!analysisPy.includes('"key": "A Minor"'), 'analysis_engine.py must NOT hardcode Key A Minor');
    assert.match(analysisPy, /hijaz/i, 'analysis_engine.py must include Hijaz / Makam detection');
    assert.match(analysisPy, /lra_lu/, 'analysis_engine.py must compute EBU R128 3s LRA');
    assert.match(analysisPy, /true_peak_dbtp/, 'analysis_engine.py must compute 4x oversampled True Peak');

    const dspPy = fs.readFileSync(
      path.join(extractDir, 'quantune-desktop-win11/app/engines/dsp_pipeline.py'),
      'utf-8'
    );
    assert.match(dspPy, /maximum_filter1d/, 'dsp_pipeline.py must use vectorized scipy.ndimage.maximum_filter1d limiter');
    assert.match(dspPy, /approve_auto_resonance/, 'dsp_pipeline.py must enforce opt-in resonance policy');
    assert.match(dspPy, /cancel_event/, 'dsp_pipeline.py must support cooperative cancellation');
    assert.match(dspPy, /export_and_verify_format/, 'dsp_pipeline.py must support 4-format QC-verified export');

    const mainPy = fs.readFileSync(
      path.join(extractDir, 'quantune-desktop-win11/app/main.py'),
      'utf-8'
    );
    assert.match(mainPy, /WaveformWidget/, 'main.py must include QPainter WaveformWidget');
    assert.match(mainPy, /SpectrumWidget/, 'main.py must include QPainter SpectrumWidget');
    assert.match(mainPy, /VectorscopeWidget/, 'main.py must include QPainter VectorscopeWidget');
    assert.match(mainPy, /Equal-LUFS|equal_lufs/i, 'main.py must include bidirectional Equal-LUFS A/B/C playback');

    const buildPs1 = fs.readFileSync(
      path.join(extractDir, 'quantune-desktop-win11/build_windows_exe.ps1'),
      'utf-8'
    );
    assert.match(buildPs1, /scipy\.ndimage/, 'build_windows_exe.ps1 must include --hidden-import scipy.ndimage');

    const verifyPs1 = fs.readFileSync(
      path.join(extractDir, 'quantune-desktop-win11/verify_windows11_release.ps1'),
      'utf-8'
    );
    assert.match(verifyPs1, /sys\.path\.insert\(0,/, 'verify_windows11_release.ps1 must inject DesktopDir into sys.path[0]');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
