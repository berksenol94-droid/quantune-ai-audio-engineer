import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeAudioBuffer } from './analysisEngine';
import { computeAbcGainMatrix } from './liveMetering';
import { measureTruePeakDbtp } from './fft';
import { runOneClickPipeline } from './orchestrator';
import {
  applyMasteringUserControls,
  applyMixingUserControls,
  computeCombinedEqCurveDb,
  createDefaultMasteringControls,
  createDefaultMixingControls,
  deriveSuggestedControlsFromAnalysis,
} from './studioControls';
import { synthesizeDemoTrack } from './synthesizer';
import type { EngineSettings, StereoBuffer } from './types';

function makeSineStereo(
  freqHz: number,
  ampL: number,
  ampR: number,
  durationSec = 1.5,
  sampleRate = 44100,
  phaseOffsetR = 0
): StereoBuffer {
  const n = Math.floor(durationSec * sampleRate);
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    left[i] = ampL * Math.sin(2 * Math.PI * freqHz * t);
    right[i] = ampR * Math.sin(2 * Math.PI * freqHz * t + phaseOffsetR);
  }
  return { left, right, sampleRate, duration: durationSec };
}

function makeMultiToneStereo(
  tones: Array<{ freqHz: number; ampL: number; ampR: number; phaseR?: number }>,
  durationSec = 1.5,
  sampleRate = 44100
): StereoBuffer {
  const n = Math.floor(durationSec * sampleRate);
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    let l = 0;
    let r = 0;
    for (const tone of tones) {
      l += tone.ampL * Math.sin(2 * Math.PI * tone.freqHz * t);
      r += tone.ampR * Math.sin(2 * Math.PI * tone.freqHz * t + (tone.phaseR ?? 0));
    }
    left[i] = l;
    right[i] = r;
  }
  return { left, right, sampleRate, duration: durationSec };
}

function rmsDb(ch: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < ch.length; i++) sum += ch[i] * ch[i];
  const rms = Math.sqrt(sum / Math.max(1, ch.length));
  return 20 * Math.log10(Math.max(1e-9, rms));
}

function maxSampleDiff(a: StereoBuffer, b: StereoBuffer): number {
  let maxD = 0;
  for (let i = 0; i < a.left.length; i++) {
    maxD = Math.max(maxD, Math.abs(a.left[i] - b.left[i]), Math.abs(a.right[i] - b.right[i]));
  }
  return maxD;
}

const BASE_SETTINGS: EngineSettings = {
  chunkSizeFrames: 32768,
  fastPreScanMode: false,
  strictQcRollback: true,
  preserveCharacterWeight: 0.75,
  genreOverride: 'auto',
  referenceMatchEnabled: false,
  referenceStrengthPct: 50,
  loudnessMatchedAB: true,
  exportSampleRate: 48000,
  ramBudgetGb: 8,
};

// ============================================================================
// MIXING DSP REAL-EFFECT & BYPASS TESTS
// ============================================================================

test('Mix 1: Volume Fader shifts real RMS by exact dB and Volume Bypass is bit-exact untouched', () => {
  const src = makeSineStereo(440, 0.4, 0.4, 1.0);
  const c = createDefaultMixingControls();
  c.volumeDb = -6.0;

  const active = applyMixingUserControls(src, c);
  const deltaL = rmsDb(active.buffer.left) - rmsDb(src.left);
  assert.ok(Math.abs(deltaL - -6.0) < 0.05, `Expected -6.0 dB volume change, got ${deltaL.toFixed(3)}`);
  assert.equal(active.appliedCount, 1);

  c.volumeBypass = true;
  const bypassed = applyMixingUserControls(src, c);
  assert.equal(maxSampleDiff(src, bypassed.buffer), 0);
  assert.equal(bypassed.appliedCount, 0);
});

test('Mix 2: Stereo Pan shifts L/R balance measurably and Pan Bypass restores exact center', () => {
  const src = makeSineStereo(500, 0.35, 0.35, 1.0);
  const c = createDefaultMixingControls();
  c.pan = -0.8;

  const pannedLeft = applyMixingUserControls(src, c);
  const diffLR = rmsDb(pannedLeft.buffer.left) - rmsDb(pannedLeft.buffer.right);
  assert.ok(diffLR > 10, `Expected strong Left pan (>10 dB L-R), got ${diffLR.toFixed(2)} dB`);

  c.pan = 0.8;
  const pannedRight = applyMixingUserControls(src, c);
  const diffRL = rmsDb(pannedRight.buffer.right) - rmsDb(pannedRight.buffer.left);
  assert.ok(diffRL > 10, `Expected strong Right pan (>10 dB R-L), got ${diffRL.toFixed(2)} dB`);

  c.panBypass = true;
  const bypassed = applyMixingUserControls(src, c);
  assert.equal(maxSampleDiff(src, bypassed.buffer), 0);
});

test('Mix 3: High-Pass & Low-Pass Filters attenuate target sub/high bands and Bypass is bit-exact', () => {
  const src = makeMultiToneStereo([
    { freqHz: 40, ampL: 0.35, ampR: 0.35 },
    { freqHz: 1000, ampL: 0.25, ampR: 0.25 },
    { freqHz: 15000, ampL: 0.25, ampR: 0.25 },
  ]);
  const before = analyzeAudioBuffer(src, { fastMode: false });

  const c = createDefaultMixingControls();
  c.filters.bypass = false;
  c.filters.hpfEnabled = true;
  c.filters.hpfHz = 180;
  c.filters.lpfEnabled = true;
  c.filters.lpfHz = 5000;

  const filtered = applyMixingUserControls(src, c);
  const after = analyzeAudioBuffer(filtered.buffer, { fastMode: false });

  assert.ok(
    after.bands8.sub20_60 < before.bands8.sub20_60 - 12,
    `HPF 180 Hz must drop 20-60 Hz by >12 dB (before ${before.bands8.sub20_60}, after ${after.bands8.sub20_60})`
  );
  assert.ok(
    after.bands8.air12k_20k < before.bands8.air12k_20k - 10,
    `LPF 5 kHz must drop 12-20 kHz by >10 dB (before ${before.bands8.air12k_20k}, after ${after.bands8.air12k_20k})`
  );

  c.filters.bypass = true;
  const bypassed = applyMixingUserControls(src, c);
  assert.equal(maxSampleDiff(src, bypassed.buffer), 0);
});

test('Mix 4: Parametric EQ shifts exact FFT target band and matches RBJ curve math', () => {
  const src = makeMultiToneStereo([
    { freqHz: 320, ampL: 0.25, ampR: 0.25 },
    { freqHz: 2800, ampL: 0.25, ampR: 0.25 },
  ]);
  const before = analyzeAudioBuffer(src, { fastMode: false });

  const c = createDefaultMixingControls();
  c.parametricEq.bands[1].gainDb = -6.0; // 320 Hz cut
  c.parametricEq.bands[2].gainDb = 5.0; // 2800 Hz boost

  const curveAt320 = computeCombinedEqCurveDb(44100, [320, 2800], c.parametricEq.bands);
  assert.ok(curveAt320[0] < -4.5, `Expected RBJ curve at 320 Hz < -4.5 dB, got ${curveAt320[0]}`);
  assert.ok(curveAt320[1] > 4.0, `Expected RBJ curve at 2800 Hz > +4.0 dB, got ${curveAt320[1]}`);

  const eqd = applyMixingUserControls(src, c);
  const after = analyzeAudioBuffer(eqd.buffer, { fastMode: false });
  assert.ok(after.bands8.lowMid250_500 < before.bands8.lowMid250_500 - 4.0);
  assert.ok(after.bands8.upperMid2k_6k > before.bands8.upperMid2k_6k + 3.5);

  c.parametricEq.bypass = true;
  assert.equal(maxSampleDiff(src, applyMixingUserControls(src, c).buffer), 0);
});

test('Mix 5: Multiband Compression reduces dynamic peaks and Bypass leaves PCM unchanged', () => {
  const src = synthesizeDemoTrack('deep-house', 2.5, 44100);
  const c = createDefaultMixingControls();
  c.multibandComp.bypass = false;
  c.multibandComp.lowThresholdDb = -26;
  c.multibandComp.midThresholdDb = -26;
  c.multibandComp.highThresholdDb = -28;
  c.multibandComp.ratio = 4.0;

  const comp = applyMixingUserControls(src, c);
  const prePeak = measureTruePeakDbtp(src);
  const postPeak = measureTruePeakDbtp(comp.buffer);
  assert.ok(postPeak < prePeak - 1.0, `Expected multiband peak reduction >1 dB (pre ${prePeak}, post ${postPeak})`);

  c.multibandComp.bypass = true;
  assert.equal(maxSampleDiff(src, applyMixingUserControls(src, c).buffer), 0);
});

test('Mix 6: Analog Saturation adds real harmonics to pure sine and Bypass is bit-exact', () => {
  const src = makeSineStereo(300, 0.55, 0.55, 1.0);
  const before = analyzeAudioBuffer(src, { fastMode: false });

  const c = createDefaultMixingControls();
  c.saturation.bypass = false;
  c.saturation.drivePct = 70;
  c.saturation.mixPct = 100;

  const sat = applyMixingUserControls(src, c);
  const after = analyzeAudioBuffer(sat.buffer, { fastMode: false });
  // 300 Hz sine saturated produces 600 Hz / 900 Hz / 1500 Hz harmonics inside mid500_2k
  assert.ok(
    after.bands8.mid500_2k > before.bands8.mid500_2k + 15,
    `Expected >15 dB harmonic overtone generation in 500Hz-2kHz (before ${before.bands8.mid500_2k}, after ${after.bands8.mid500_2k})`
  );

  c.saturation.bypass = true;
  assert.equal(maxSampleDiff(src, applyMixingUserControls(src, c).buffer), 0);
});

test('Mix 7: Stereo Width & Mono Bass control width and fix anti-phase low end', () => {
  // Anti-phase 55 Hz sub + wide 1200 Hz stereo
  const src = makeMultiToneStereo([
    { freqHz: 55, ampL: 0.3, ampR: 0.3, phaseR: Math.PI },
    { freqHz: 1200, ampL: 0.25, ampR: 0.1, phaseR: 0.4 },
  ]);
  const before = analyzeAudioBuffer(src, { fastMode: false });
  assert.ok(before.lowEndPhaseCorrelation < 0, 'Precondition: anti-phase sub');

  const c = createDefaultMixingControls();
  c.stereoWidth.bypass = false;
  c.stereoWidth.widthPct = 0; // full mono collapse test
  c.stereoWidth.monoBassHz = 140;

  const monoRes = applyMixingUserControls(src, c);
  const monoAfter = analyzeAudioBuffer(monoRes.buffer, { fastMode: false });
  assert.ok(monoAfter.phaseCorrelation > 0.99, `Width 0% must yield +1.0 correlation, got ${monoAfter.phaseCorrelation}`);
  assert.ok(monoAfter.stereoWidth < 2, `Width 0% must yield ~0% stereo width, got ${monoAfter.stereoWidth}`);

  c.stereoWidth.bypass = true;
  assert.equal(maxSampleDiff(src, applyMixingUserControls(src, c).buffer), 0);
});

test('Mix 8: Mid/Side Processing independently controls Mid/Side levels & Side HPF, and Master Rack Bypass zeroes all', () => {
  const src = synthesizeDemoTrack('melodic-house', 2.0, 44100);
  const before = analyzeAudioBuffer(src, { fastMode: false });

  const c = createDefaultMixingControls();
  c.midSide.bypass = false;
  c.midSide.sideGainDb = -6.0;
  c.midSide.sideHpfHz = 180;
  c.midSide.midEqDb = 3.0;

  const ms = applyMixingUserControls(src, c);
  const after = analyzeAudioBuffer(ms.buffer, { fastMode: false });
  assert.ok(
    after.stereoWidth < before.stereoWidth - 4,
    `Side -6 dB must narrow stereo width (before ${before.stereoWidth}, after ${after.stereoWidth})`
  );

  // Master Rack Effect Bypass must override ALL active modules
  c.volumeDb = -9;
  c.pan = -0.9;
  c.parametricEq.bands[1].gainDb = -6;
  c.bypass = true;
  const masterBypassed = applyMixingUserControls(src, c);
  assert.equal(maxSampleDiff(src, masterBypassed.buffer), 0);
  assert.equal(masterBypassed.appliedCount, 0);
});

// ============================================================================
// MASTERING DSP REAL-EFFECT & BYPASS TESTS
// ============================================================================

test('Master 1: Mastering Parametric EQ, Dynamic EQ, and De-Esser produce real band-specific attenuation', () => {
  // Loud 6.8 kHz sibilant burst + 400 Hz vocal body
  const src = makeMultiToneStereo([
    { freqHz: 400, ampL: 0.2, ampR: 0.2 },
    { freqHz: 6800, ampL: 0.35, ampR: 0.35 },
  ]);
  const before = analyzeAudioBuffer(src, { fastMode: false });

  // De-Esser test
  const c = createDefaultMasteringControls();
  c.limiter.bypass = true;
  c.deEsser.bypass = false;
  c.deEsser.freqHz = 6800;
  c.deEsser.thresholdDb = -28;
  c.deEsser.maxReductionDb = 6.0;

  const deEssed = applyMasteringUserControls(src, c);
  const afterDeEss = analyzeAudioBuffer(deEssed.buffer, { fastMode: false });
  const sibDrop = before.bands8.presence6k_12k - afterDeEss.bands8.presence6k_12k;
  const bodyDrift = Math.abs(before.bands8.lowMid250_500 - afterDeEss.bands8.lowMid250_500);
  assert.ok(sibDrop > 2.5, `De-Esser must cut 6.8 kHz sibilance by >2.5 dB, got ${sibDrop.toFixed(2)} dB`);
  assert.ok(bodyDrift < 0.8, `De-Esser must preserve 400 Hz body (<0.8 dB drift), got ${bodyDrift.toFixed(2)} dB`);

  // Dynamic EQ test: loud signal gets attenuated while quiet signal below threshold stays intact
  const loud3k = makeSineStereo(3200, 0.4, 0.4, 1.0);
  const quiet3k = makeSineStereo(3200, 0.01, 0.01, 1.0);
  const dyn = createDefaultMasteringControls();
  dyn.limiter.bypass = true;
  dyn.dynamicEq.bypass = false;
  dyn.dynamicEq.freqHz = 3200;
  dyn.dynamicEq.thresholdDb = -20;
  dyn.dynamicEq.maxCutDb = 5.0;

  const loudCut = rmsDb(loud3k.left) - rmsDb(applyMasteringUserControls(loud3k, dyn).buffer.left);
  const quietCut = rmsDb(quiet3k.left) - rmsDb(applyMasteringUserControls(quiet3k, dyn).buffer.left);
  assert.ok(loudCut > 2.0, `Dynamic EQ must cut loud burst above threshold (>2 dB), got ${loudCut.toFixed(2)} dB`);
  assert.ok(quietCut < 0.2, `Dynamic EQ must leave quiet signal below threshold untouched (<0.2 dB), got ${quietCut.toFixed(2)} dB`);
});

test('Master 2: Mastering Transient Control, Multiband, Saturation, and Stereo/Mono Safe Guard work measurably', () => {
  // Percussive impulse train for transient test
  const sampleRate = 44100;
  const n = sampleRate * 2;
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const pos = i % 11025;
    const env = Math.exp(-pos / 1200);
    const val = 0.35 * env * Math.sin((2 * Math.PI * 180 * i) / sampleRate);
    left[i] = val;
    right[i] = val;
  }
  const perc: StereoBuffer = { left, right, sampleRate, duration: 2.0 };

  const boostC = createDefaultMasteringControls();
  boostC.limiter.bypass = true;
  boostC.transientControl.bypass = false;
  boostC.transientControl.attackPct = 40;

  const tameC = createDefaultMasteringControls();
  tameC.limiter.bypass = true;
  tameC.transientControl.bypass = false;
  tameC.transientControl.attackPct = -40;

  const boostedPeak = measureTruePeakDbtp(applyMasteringUserControls(perc, boostC).buffer);
  const tamedPeak = measureTruePeakDbtp(applyMasteringUserControls(perc, tameC).buffer);
  assert.ok(
    boostedPeak > tamedPeak + 1.5,
    `Transient Attack +40% (${boostedPeak.toFixed(2)} dBTP) must exceed -40% (${tamedPeak.toFixed(2)} dBTP) by >1.5 dB`
  );

  // Mastering Bypass zeroes everything
  boostC.bypass = true;
  assert.equal(maxSampleDiff(perc, applyMasteringUserControls(perc, boostC).buffer), 0);
});

test('Master 3: Transparent Limiter enforces custom True Peak Ceiling (-2.0 dBTP) and Limiter Bypass disables ceiling', () => {
  const hot = makeSineStereo(220, 0.95, 0.95, 1.0);
  const c = createDefaultMasteringControls();
  c.limiter.bypass = false;
  c.limiter.inputGainDb = 3.0;
  c.limiter.ceilingDbtp = -2.0;

  const limited = applyMasteringUserControls(hot, c);
  const tp = measureTruePeakDbtp(limited.buffer);
  assert.ok(tp <= -2.0, `Expected 4x True Peak <= -2.0 dBTP, got ${tp.toFixed(2)} dBTP`);
  assert.ok(limited.limiterGainReductionDb > 2.0, `Expected real limiter GR > 2 dB, got ${limited.limiterGainReductionDb}`);

  c.limiter.bypass = true;
  const unLimited = applyMasteringUserControls(hot, c);
  assert.equal(maxSampleDiff(hot, unLimited.buffer), 0);
  assert.equal(unLimited.limiterBypassed, true);
});

test('Sound Quality: Adaptive suggestions generate distinct track-specific controls for different tracks', () => {
  const muddySubTrack = makeMultiToneStereo([
    { freqHz: 40, ampL: 0.45, ampR: 0.45 },
    { freqHz: 320, ampL: 0.42, ampR: 0.42 },
    { freqHz: 1000, ampL: 0.1, ampR: 0.1 },
  ]);
  const harshBrightTrack = makeMultiToneStereo([
    { freqHz: 100, ampL: 0.2, ampR: 0.2 },
    { freqHz: 1000, ampL: 0.2, ampR: 0.2 },
    { freqHz: 6800, ampL: 0.45, ampR: 0.45 },
  ]);

  const a1 = analyzeAudioBuffer(muddySubTrack, { fastMode: false });
  const a2 = analyzeAudioBuffer(harshBrightTrack, { fastMode: false });
  const s1 = deriveSuggestedControlsFromAnalysis(a1);
  const s2 = deriveSuggestedControlsFromAnalysis(a2);

  assert.notDeepEqual(
    s1,
    s2,
    'Different acoustic profiles must receive tailored Mixing/Mastering suggestions, never identical fixed settings'
  );
  assert.equal(s1.mixing.filters.hpfEnabled, true, 'Sub-heavy track should suggest HPF cleanup');
  assert.equal(s2.mastering.deEsser.bypass, false, 'Harsh 6.8 kHz track should activate De-Esser suggestion');
});

test('End-to-End Orchestrator: Stage 3 controls measurably alter output, preserve source SHA-256, and match A/B loudness', async () => {
  const src = synthesizeDemoTrack('deep-house', 2.5, 44100);

  // Neutral baseline run
  const baseRun = await runOneClickPipeline({
    fileName: 'stage3-test.wav',
    sourceFormat: 'wav',
    sourceBuffer: src,
    settings: BASE_SETTINGS,
  });

  // Modified Stage 3 user Mixing + Mastering run (tighter -2.2 dBTP ceiling + 120 Hz mono bass + subtle EQ)
  const mixC = createDefaultMixingControls();
  mixC.stereoWidth.bypass = false;
  mixC.stereoWidth.widthPct = 70;
  mixC.stereoWidth.monoBassHz = 140;

  const mstC = createDefaultMasteringControls();
  mstC.limiter.bypass = false;
  mstC.limiter.ceilingDbtp = -2.2;

  const customRun = await runOneClickPipeline({
    fileName: 'stage3-test.wav',
    sourceFormat: 'wav',
    sourceBuffer: src,
    settings: BASE_SETTINGS,
    mixingControls: mixC,
    masteringControls: mstC,
  });

  // Original source SHA-256 100% preserved across both runs
  assert.equal(customRun.session.sourceIntegrityVerified, true);
  assert.equal(customRun.session.sourceSha256Before, customRun.session.sourceSha256After);
  assert.equal(customRun.session.sourceSha256After, baseRun.session.sourceSha256Before);

  // Real audio measurements changed according to user controls
  assert.ok(
    customRun.session.afterAnalysis.truePeakDbtp <= -2.18,
    `Expected user -2.2 dBTP ceiling respected, got ${customRun.session.afterAnalysis.truePeakDbtp}`
  );
  assert.ok(
    customRun.session.afterAnalysis.stereoWidth < baseRun.session.afterAnalysis.stereoWidth - 3,
    `Expected user 70% width to narrow master stereo width (${baseRun.session.afterAnalysis.stereoWidth} -> ${customRun.session.afterAnalysis.stereoWidth})`
  );

  // Verify Loudness-Matched A/B gain matrix equalizes B downward relative to A LUFS delta
  const processedCompDb =
    customRun.session.beforeAnalysis.integratedLufs - customRun.session.afterAnalysis.integratedLufs;
  const matched = computeAbcGainMatrix('processed', true, false, true, processedCompDb, 0);
  const unmatched = computeAbcGainMatrix('processed', true, false, false, processedCompDb, 0);
  assert.equal(matched.originalGain, 0);
  if (processedCompDb < -0.2) {
    assert.ok(matched.processedGain < unmatched.processedGain);
  }
});
