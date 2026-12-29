import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { analyzeAudioBuffer } from './analysisEngine';
import { measureKickBassClash } from './audioIntelligence';
import { buildMasteringDecisionPlan } from './decisionEngine';
import { decodeWavBytes, encodeWav16BitTpdf } from './exportEngine';
import { cloneBuffer, linearToDb } from './fft';
import { runMasteringEngine } from './masteringEngine';
import { runMixingEngine } from './mixingEngine';
import {
  clearWorkspaceRecoveryDraft,
  loadWorkspaceRecoveryDraft,
  saveWorkspaceRecoveryDraft,
  type StorageLike,
  WORKSPACE_RECOVERY_STORAGE_KEY,
} from './projectPersistence';
import { evaluateStageGate, runIndependentQualityAudit } from './qualityControlEngine';
import { monoMakerBelowHz } from './repairEngine';
import { createDefaultMasteringControls, createDefaultMixingControls } from './studioControls';
import type { EngineSettings, StemTrack, StereoBuffer } from './types';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => (map.has(k) ? map.get(k)! : null),
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

function makeRichTrack(durationSec = 4, sampleRate = 48000): StereoBuffer {
  const len = Math.floor(durationSec * sampleRate);
  const left = new Float32Array(len);
  const right = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / sampleRate;
    const beatPhase = (t * 2) % 1;
    const kick = Math.exp(-beatPhase * 22) * Math.sin(2 * Math.PI * (52 + 85 * Math.exp(-beatPhase * 32)) * t) * 0.42;
    const sub = Math.sin(2 * Math.PI * 46 * t) * 0.2;
    const padL = Math.sin(2 * Math.PI * 330 * t) * 0.1 + Math.sin(2 * Math.PI * 990 * t) * 0.06;
    const padR = Math.sin(2 * Math.PI * 330 * t + 0.4) * 0.1 + Math.sin(2 * Math.PI * 990 * t + 0.6) * 0.06;
    const airL = Math.sin(2 * Math.PI * 6400 * t) * 0.03;
    const airR = Math.sin(2 * Math.PI * 6400 * t + 0.8) * 0.03;
    left[i] = kick + sub + padL + airL;
    right[i] = kick + sub + padR + airR;
  }
  return { left, right, sampleRate, duration: durationSec };
}

test('1. monoMakerBelowHz M/S LR4 HPF leaves pure mono 100% bit-exact and attenuates stereo sub side without crossover bump', () => {
  const sr = 48000;
  const len = sr * 2;
  // Part A: pure mono signal -> must be bit-exact identical
  const monoL = new Float32Array(len);
  const monoR = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    const s = 0.4 * Math.sin(2 * Math.PI * 60 * t) + 0.3 * Math.sin(2 * Math.PI * 120 * t) + 0.2 * Math.sin(2 * Math.PI * 1000 * t);
    monoL[i] = s;
    monoR[i] = s;
  }
  const monoBuf: StereoBuffer = { left: monoL, right: monoR, sampleRate: sr, duration: 2 };
  const monoBefore = cloneBuffer(monoBuf);
  monoMakerBelowHz(monoBuf, 120);
  let maxMonoDiff = 0;
  for (let i = 0; i < len; i++) {
    maxMonoDiff = Math.max(maxMonoDiff, Math.abs(monoBuf.left[i] - monoBefore.left[i]), Math.abs(monoBuf.right[i] - monoBefore.right[i]));
  }
  assert.equal(maxMonoDiff, 0, `Pure mono signal must be 100% bit-exact (got max diff ${maxMonoDiff})`);

  // Part B: 50 Hz stereo side signal + 1000 Hz stereo side signal
  const stL = new Float32Array(len);
  const stR = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    const mid = 0.3 * Math.sin(2 * Math.PI * 120 * t);
    const subSide = 0.3 * Math.sin(2 * Math.PI * 45 * t); // below 120 Hz -> should be strongly attenuated
    const highSide = 0.2 * Math.sin(2 * Math.PI * 1500 * t); // well above 120 Hz -> should pass cleanly
    stL[i] = mid + subSide + highSide;
    stR[i] = mid - subSide - highSide;
  }
  const stBuf: StereoBuffer = { left: stL, right: stR, sampleRate: sr, duration: 2 };
  monoMakerBelowHz(stBuf, 120);

  // Measure steady-state Mid preservation (at 120 Hz) and Side energy
  let maxMidErr = 0;
  let highSideRefSq = 0;
  let outSideSq = 0;
  for (let i = sr; i < len; i++) {
    const t = i / sr;
    const expectedMid = 0.3 * Math.sin(2 * Math.PI * 120 * t);
    const outMid = 0.5 * (stBuf.left[i] + stBuf.right[i]);
    maxMidErr = Math.max(maxMidErr, Math.abs(outMid - expectedMid));
    const expectedHighSide = 0.2 * Math.sin(2 * Math.PI * 1500 * t);
    const outSide = 0.5 * (stBuf.left[i] - stBuf.right[i]);
    highSideRefSq += expectedHighSide * expectedHighSide;
    outSideSq += outSide * outSide;
  }
  assert.ok(maxMidErr < 1e-5, `Mid channel must remain untouched at crossover (maxMidErr=${maxMidErr})`);
  // Output side RMS should be close to the 1500 Hz side alone (sub 45 Hz side attenuated by >25 dB)
  const sideRatioDb = linearToDb(Math.sqrt(outSideSq / Math.max(1e-12, highSideRefSq)));
  assert.ok(Math.abs(sideRatioDb) < 0.35, `45 Hz side should be attenuated while 1500 Hz side stays intact (ratio=${sideRatioDb.toFixed(2)} dB)`);
});

test('2. detectResonances achieves sub-bin parabolic frequency accuracy within ±2 Hz on off-bin sine spike', () => {
  const sr = 48000;
  const len = sr * 2;
  // 2441.5 Hz falls right between FFT bins at 48kHz/4096 (bin 208=2437.5Hz, bin 209=2449.2Hz)
  const targetHz = 2442;
  const left = new Float32Array(len);
  const right = new Float32Array(len);
  let seed = 0x12345678;
  const rand = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return ((seed >>> 0) / 4294967296) * 2 - 1;
  };
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    const noise = rand() * 0.03;
    const spike = 0.28 * Math.sin(2 * Math.PI * targetHz * t);
    left[i] = noise + spike;
    right[i] = noise + spike;
  }
  const analysis = analyzeAudioBuffer({ left, right, sampleRate: sr, duration: 2 }, { fastMode: false });
  assert.ok(analysis.resonances.length >= 1, 'Expected at least one detected resonance');
  const closest = analysis.resonances.reduce((best, cur) =>
    Math.abs(cur.frequencyHz - targetHz) < Math.abs(best.frequencyHz - targetHz) ? cur : best
  );
  assert.ok(
    Math.abs(closest.frequencyHz - targetHz) <= 2,
    `Expected parabolic resonance freq within ±2 Hz of ${targetHz} Hz, got ${closest.frequencyHz} Hz`
  );
});

test('3. measureKickBassClash cleanly separates alternating 45 Hz sub and 92 Hz kick without LP120-LP60 phase bleed', () => {
  const sr = 48000;
  const dur = 4;
  const len = sr * dur;
  const alternating = new Float32Array(len);
  const overlapping = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    const beat = (t * 2) % 1; // 120 BPM (0.5s per beat)
    // Kick plays on [0.0..0.18], sub plays either on off-beat [0.45..0.85] (alternating) or simultaneously [0.0..0.22] (overlapping)
    const kickEnv = beat < 0.18 ? Math.sin((Math.PI * beat) / 0.18) : 0;
    const subAltEnv = beat >= 0.45 && beat < 0.85 ? Math.sin((Math.PI * (beat - 0.45)) / 0.4) : 0;
    const subOvlEnv = beat < 0.22 ? Math.sin((Math.PI * beat) / 0.22) : 0;
    const kickSig = kickEnv * 0.45 * Math.sin(2 * Math.PI * 92 * t);
    const subSigAlt = subAltEnv * 0.45 * Math.sin(2 * Math.PI * 42 * t);
    const subSigOvl = subOvlEnv * 0.45 * Math.sin(2 * Math.PI * 42 * t);
    alternating[i] = kickSig + subSigAlt;
    overlapping[i] = kickSig + subSigOvl;
  }
  const bandsNeutral = {
    sub20_60: -18,
    bass60_120: -18,
    upperBass120_250: -24,
    lowMid250_500: -28,
    mid500_2k: -30,
    upperMid2k_6k: -32,
    presence6k_12k: -34,
    air12k_20k: -38,
  };
  const makeInput = (mono: Float32Array) => ({
    mono,
    sampleRate: sr,
    bands8: bandsNeutral,
    kickBassRatioDb: 0,
    genre: 'deep-house' as const,
    genreConfidence: 85,
    bpm: 120,
    dynamicRangeDr: 10,
    crestFactorDb: 12,
    transientPunchScore: 70,
    percussionDensity: 55,
    stereoWidth: 25,
    phaseCorrelation: 0.9,
    vocalPresence: 0.2,
    hijazModalIndex: 0,
    fastMode: false,
  });
  const altRes = measureKickBassClash(makeInput(alternating));
  const ovlRes = measureKickBassClash(makeInput(overlapping));
  assert.ok(
    ovlRes.temporalOverlapPct > altRes.temporalOverlapPct + 20,
    `Overlapping kick+sub (${ovlRes.temporalOverlapPct}%) must score far higher than alternating kick/sub (${altRes.temporalOverlapPct}%)`
  );
  assert.ok(ovlRes.clashScore > altRes.clashScore, 'Overlapping kick+sub clashScore must exceed alternating track');
});

test('4. runMixingEngine re-analyzes summed multitrack stems instead of using stale single-file initialAnalysis', () => {
  const sr = 48000;
  const len = sr * 2;
  // Stale quiet dummy source
  const dummySrc: StereoBuffer = {
    left: new Float32Array(len).fill(0.001),
    right: new Float32Array(len).fill(0.001),
    sampleRate: sr,
    duration: 2,
  };
  const staleAnalysis = analyzeAudioBuffer(dummySrc, { fastMode: true });

  // Loud stereo stems with wide harmonic content
  const stemL = new Float32Array(len);
  const stemR = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    stemL[i] = 0.4 * Math.sin(2 * Math.PI * 110 * t) + 0.2 * Math.sin(2 * Math.PI * 350 * t);
    stemR[i] = 0.4 * Math.sin(2 * Math.PI * 110 * t) + 0.2 * Math.sin(2 * Math.PI * 350 * t + 0.3);
  }
  const stems: StemTrack[] = [
    {
      id: 'stem-bass',
      name: 'Bass Stem',
      role: 'bass',
      buffer: { left: stemL, right: stemR, sampleRate: sr, duration: 2 },
      gainDb: 0,
      pan: 0,
      muted: false,
      solo: false,
    },
  ];
  const mixRes = runMixingEngine(dummySrc, staleAnalysis, stems, true);
  const multitrackMod = mixRes.modules.find((m) => m.id === 'multitrack-mix');
  assert.ok(multitrackMod?.active, 'Multitrack module must be active');
  assert.ok(multitrackMod.afterMetrics, 'Multitrack module must record afterMetrics');
  // The captured metrics on multitrack-mix should reflect the real summed stem loudness (> -30 LUFS), NOT the stale -60 dB dummy source
  assert.ok(
    multitrackMod.afterMetrics.integratedLufs > -30,
    `Multitrack metrics must reflect summed stems (got ${multitrackMod.afterMetrics.integratedLufs} LUFS vs stale ${staleAnalysis.integratedLufs} LUFS)`
  );
});

test('5. Standalone runMasteringEngine differentiates Natural/Transparent vs Balanced/Studio processingProfile', () => {
  const track = makeRichTrack(4, 48000);
  // Make it slightly dark and quiet so both profiles engage legitimately
  for (let i = 0; i < track.left.length; i++) {
    track.left[i] *= 0.45;
    track.right[i] *= 0.45;
  }
  const analysis = analyzeAudioBuffer(track, { fastMode: false });
  const baseSettings: EngineSettings = {
    chunkSizeFrames: 32768,
    fastPreScanMode: false,
    strictQcRollback: true,
    preserveCharacterWeight: 0.78,
    genreOverride: 'deep-house',
    processingProfile: 'natural-transparent',
    referenceMatchEnabled: false,
    referenceStrengthPct: 55,
    loudnessMatchedAB: true,
    exportSampleRate: 48000,
    ramBudgetGb: 8,
  };
  const naturalPlan = buildMasteringDecisionPlan(analysis, baseSettings);
  const studioPlan = buildMasteringDecisionPlan(analysis, {
    ...baseSettings,
    preserveCharacterWeight: 0.55,
    processingProfile: 'balanced-studio',
  });

  const naturalMaster = runMasteringEngine(track, analysis, {
    genreOverride: 'deep-house',
    preserveCharacterWeight: 0.78,
    decisionPlan: naturalPlan,
    processingProfile: 'natural-transparent',
  });
  const studioMaster = runMasteringEngine(track, analysis, {
    genreOverride: 'deep-house',
    preserveCharacterWeight: 0.55,
    decisionPlan: studioPlan,
    processingProfile: 'balanced-studio',
  });

  const natPost = analyzeAudioBuffer(naturalMaster.buffer, { fastMode: false });
  const stuPost = analyzeAudioBuffer(studioMaster.buffer, { fastMode: false });
  assert.ok(natPost.truePeakDbtp <= -1.18, `Natural TP must respect ceiling (got ${natPost.truePeakDbtp})`);
  assert.ok(stuPost.truePeakDbtp <= -1.18, `Studio TP must respect ceiling (got ${stuPost.truePeakDbtp})`);
  // Verify Natural preserves more original dynamics/character or stays more conservative than Balanced Studio
  assert.ok(
    naturalMaster.characterPreservationPct >= studioMaster.characterPreservationPct - 2,
    `Natural preservation (${naturalMaster.characterPreservationPct}%) should remain >= Balanced Studio (${studioMaster.characterPreservationPct}%)`
  );
});

test('6. QC evaluateStageGate and runIndependentQualityAudit enforce stricter custom limiter ceiling without loosening -1.20 dBTP', () => {
  const track = makeRichTrack(3, 48000);
  // Scale so truePeak is around -1.4 dBTP (passes -1.20 dBTP default, MUST FAIL stricter -2.0 dBTP custom ceiling)
  const pre = analyzeAudioBuffer(track, { fastMode: false });
  const scale = Math.pow(10, (-1.4 - pre.truePeakDbtp) / 20);
  const scaled = cloneBuffer(track);
  for (let i = 0; i < scaled.left.length; i++) {
    scaled.left[i] *= scale;
    scaled.right[i] *= scale;
  }
  const scaledAnalysis = analyzeAudioBuffer(scaled, { fastMode: false });

  const defaultGate = evaluateStageGate('mastering', pre, scaled, true, pre);
  assert.equal(defaultGate.accepted, true, 'Track at -1.4 dBTP should pass default -1.20 dBTP gate');

  const strictGate = evaluateStageGate('mastering', pre, scaled, true, pre, -2.0);
  assert.equal(strictGate.accepted, false, 'Track at -1.4 dBTP must be rejected when user sets strict -2.0 dBTP ceiling');

  const strictQc = runIndependentQualityAudit(pre, scaledAnalysis, [], -14, scaled, null, -2.0);
  const tpCheck = strictQc.checks.find((c) => c.id === 'qc-loudness-peak');
  assert.equal(tpCheck?.verdict, 'failed', 'QC Check #7 must fail when -1.4 dBTP exceeds custom -2.0 dBTP ceiling');
});

test('7. encodeWav16BitTpdf produces valid 16-bit RIFF WAV with zero-DC TPDF dither and faithful round-trip audio', () => {
  const sr = 44100;
  const len = sr * 1;
  const left = new Float32Array(len);
  const right = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    left[i] = 0.25 * Math.sin(2 * Math.PI * 440 * t);
    right[i] = 0.25 * Math.sin(2 * Math.PI * 880 * t);
  }
  const wav16 = encodeWav16BitTpdf({ left, right, sampleRate: sr, duration: 1 }, 44100);
  assert.equal(wav16.length, 44 + len * 4);
  const decoded = decodeWavBytes(wav16);
  assert.equal(decoded.header.bitsPerSample, 16);
  assert.equal(decoded.header.channels, 2);
  assert.equal(decoded.header.sampleRate, 44100);

  // Verify near-zero DC bias and low quantization error (< -80 dB RMS error)
  let errSq = 0;
  let dcSum = 0;
  for (let i = 0; i < len; i++) {
    const diff = decoded.buffer.left[i] - left[i];
    errSq += diff * diff;
    dcSum += diff;
  }
  const rmsErrDb = linearToDb(Math.sqrt(errSq / len));
  const dcMean = Math.abs(dcSum / len);
  assert.ok(rmsErrDb < -85, `Expected 16-bit TPDF RMS noise floor < -85 dB, got ${rmsErrDb.toFixed(1)} dB`);
  assert.ok(dcMean < 5e-5, `TPDF dither must have zero DC bias (got ${dcMean})`);
});

test('8. Workspace recovery draft round-trips rack & repair controls and auto-quarantines corrupt JSON', () => {
  const storage = createMemoryStorage();
  const mix = createDefaultMixingControls();
  mix.volumeDb = -2.5;
  mix.stereoWidth.widthPct = 112;
  const master = createDefaultMasteringControls();
  master.limiter.ceilingDbtp = -1.5;

  const saved = saveWorkspaceRecoveryDraft(
    {
      disabledRepairModules: ['resonance-removal', 'de-esser'],
      mixingControls: mix,
      masteringControls: master,
      lastTrackName: 'deep_house_demo.wav',
    },
    storage
  );
  assert.equal(saved, true);

  const loaded = loadWorkspaceRecoveryDraft(storage);
  assert.ok(loaded !== null);
  assert.equal(loaded.mixingControls.volumeDb, -2.5);
  assert.equal(loaded.mixingControls.stereoWidth.widthPct, 112);
  assert.equal(loaded.masteringControls.limiter.ceilingDbtp, -1.5);
  assert.deepEqual(loaded.disabledRepairModules, ['de-esser', 'resonance-removal']);

  // Corrupt storage must not throw and must auto-quarantine (remove bad key)
  storage.setItem(WORKSPACE_RECOVERY_STORAGE_KEY, '{broken_json');
  const recovered = loadWorkspaceRecoveryDraft(storage);
  assert.equal(recovered, null);
  assert.equal(storage.getItem(WORKSPACE_RECOVERY_STORAGE_KEY), null);

  clearWorkspaceRecoveryDraft(storage);
});

test('9. Electron Windows 11 icon.ico has valid multi-size ICO header and preflight checker reports honest readiness', async () => {
  const icoPath = path.resolve(process.cwd(), 'electron/resources/icon.ico');
  assert.ok(fs.existsSync(icoPath), 'electron/resources/icon.ico must exist');
  const ico = fs.readFileSync(icoPath);
  assert.ok(ico.length > 500, 'icon.ico must contain real multi-size PNG frames');
  assert.equal(ico.readUInt16LE(0), 0, 'ICO reserved header must be 0');
  assert.equal(ico.readUInt16LE(2), 1, 'ICO type header must be 1 (icon)');
  assert.equal(ico.readUInt16LE(4), 4, 'ICO must embed 4 resolutions (16/32/48/256)');

  const preflightMod = (await import('../../electron/check-win-packaging.mjs')) as {
    evaluateWindowsPackagingReadiness: () => {
      checks: Array<{ id: string; exists: boolean }>;
      isWindowsHost: boolean;
      readyForWindowsInstallerBuild: boolean;
    };
  };
  const report = preflightMod.evaluateWindowsPackagingReadiness();
  const iconCheck = report.checks.find((c) => c.id === 'win-icon');
  assert.equal(iconCheck?.exists, true);
  if (process.platform !== 'win32') {
    assert.equal(report.isWindowsHost, false);
    assert.equal(report.readyForWindowsInstallerBuild, false);
  }
});
