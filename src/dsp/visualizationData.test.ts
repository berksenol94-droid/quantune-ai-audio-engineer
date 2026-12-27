import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeAudioBuffer } from './analysisEngine';
import { runOneClickPipeline } from './orchestrator';
import { synthesizeDemoTrack } from './synthesizer';
import type { EngineSettings, StereoBuffer } from './types';
import {
  buildEightBandComparison,
  buildSevenAxisFindings,
  computeTimeRulerTicks,
  evaluateRealMusicAcceptanceChecks,
  extractVectorscopePoints,
  extractWaveformEnvelope,
  formatPreciseTimestamp,
  formatRealMusicAcceptanceReportText,
  formatTimeAxisLabel,
  sampleSpectrumAtFrequency,
} from './visualizationData';

function makeTone(
  freqHz: number,
  ampL: number,
  ampR: number,
  durationSec = 1.0,
  sampleRate = 44100,
  phaseR = 0
): StereoBuffer {
  const n = Math.floor(durationSec * sampleRate);
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    left[i] = ampL * Math.sin(2 * Math.PI * freqHz * t);
    right[i] = ampR * Math.sin(2 * Math.PI * freqHz * t + phaseR);
  }
  return { left, right, sampleRate, duration: durationSec };
}

test('Viz 1: Waveform envelope computes exact Peak/RMS dBFS, timestamps, and clipping flags from real PCM', () => {
  const fullScale = makeTone(440, 1.0, 1.0, 1.0);
  const envFull = extractWaveformEnvelope(fullScale, 40);
  assert.equal(envFull.length, 40);
  assert.ok(Math.abs(envFull[10].peakDb - 0) < 0.08, `Expected ~0 dBFS peak, got ${envFull[10].peakDb}`);
  assert.ok(Math.abs(envFull[10].rmsDb - -3.01) < 0.25, `Expected ~-3.01 dBFS RMS, got ${envFull[10].rmsDb}`);
  assert.equal(envFull[10].clipped, true, 'Full-scale 1.0 sine must flag digital clipping');
  assert.ok(Math.abs(envFull[0].startSec - 0) < 0.001);
  assert.ok(Math.abs(envFull[39].endSec - 1.0) < 0.01);

  const halfScale = makeTone(440, 0.5, 0.5, 1.0);
  const envHalf = extractWaveformEnvelope(halfScale, 40);
  assert.ok(Math.abs(envHalf[10].peakDb - -6.02) < 0.1, `Expected ~-6.02 dBFS peak, got ${envHalf[10].peakDb}`);
  assert.equal(envHalf.some((c) => c.clipped), false, '-6 dBFS signal must never flag clipping');
});

test('Viz 2: Time ruler ticks and timestamp formatters produce accurate monotonically increasing labels', () => {
  const ticksShort = computeTimeRulerTicks(3.0, 6);
  assert.ok(ticksShort.length >= 3);
  assert.equal(ticksShort[0].sec, 0);
  assert.equal(formatTimeAxisLabel(65), '1:05');
  assert.equal(formatPreciseTimestamp(12.34), '0:12.34');

  const ticksLong = computeTimeRulerTicks(210, 8);
  assert.ok(ticksLong.length >= 4 && ticksLong.length <= 10);
  for (let i = 1; i < ticksLong.length; i++) {
    assert.ok(ticksLong[i].sec > ticksLong[i - 1].sec);
  }
});

test('Viz 3: Logarithmic FFT spectrum interpolation peaks accurately at true sine frequency', () => {
  const tone1k = makeTone(1000, 0.5, 0.5, 1.2);
  const report = analyzeAudioBuffer(tone1k, { fastMode: false });

  const db1k = sampleSpectrumAtFrequency(report, 1000);
  const db100 = sampleSpectrumAtFrequency(report, 100);
  const db8k = sampleSpectrumAtFrequency(report, 8000);

  assert.ok(db1k !== null && db100 !== null && db8k !== null);
  assert.ok(
    db1k > db100 + 20 && db1k > db8k + 20,
    `Expected 1000 Hz tone (${db1k} dB) to dominate 100 Hz (${db100} dB) and 8 kHz (${db8k} dB)`
  );
});

test('Viz 4: Stereo Vectorscope plots pure mono vertically (x=0, +1.0 corr) and anti-phase horizontally (y=0, -1.0 corr)', () => {
  const mono = makeTone(500, 0.5, 0.5, 0.5, 44100, 0);
  const vMono = extractVectorscopePoints(mono, 300);
  assert.ok(vMono.points.length >= 100);
  assert.ok(Math.abs(vMono.correlation - 1.0) < 0.005);
  assert.ok(vMono.points.every((p) => Math.abs(p.x) < 1e-5), 'Pure mono must stay strictly on X=0 Mid axis');

  const anti = makeTone(500, 0.5, 0.5, 0.5, 44100, Math.PI);
  const vAnti = extractVectorscopePoints(anti, 300);
  assert.ok(Math.abs(vAnti.correlation - -1.0) < 0.005);
  assert.ok(vAnti.points.every((p) => Math.abs(p.y) < 1e-4), 'Pure anti-phase must stay strictly on Y=0 Side axis');
});

test('Viz 5: 8-Band comparison and 7-Axis Diagnostic Findings produce complete, measurement-backed cards', () => {
  const track = synthesizeDemoTrack('deep-house', 2.5, 44100);
  const report = analyzeAudioBuffer(track, { fastMode: false });

  const bands = buildEightBandComparison(report, null);
  assert.equal(bands.length, 8);
  for (const b of bands) {
    assert.ok(Number.isFinite(b.beforeDb));
    assert.equal(b.afterDb, null);
  }

  const findings = buildSevenAxisFindings(report, null);
  assert.equal(findings.length, 7, 'Must cover all 7 required acoustic dimensions');
  const ids = new Set(findings.map((f) => f.id));
  for (const reqId of [
    'spectrum',
    'kick-bass',
    'transient-groove',
    'dynamics',
    'stereo-phase',
    'clipping-peak',
    'vocal-sibilance',
  ] as const) {
    assert.ok(ids.has(reqId), `Missing required finding axis: ${reqId}`);
  }
  for (const f of findings) {
    assert.ok(f.confidencePct >= 0 && f.confidencePct <= 100);
    assert.ok(f.measurement.length > 0);
    assert.ok(f.recommendedAction.length > 10);
  }
});

test('Viz 6: Real Music Acceptance Gate NEVER marks synthetic signals as PASS and verifies real user flow accurately', async () => {
  const synthTrack = synthesizeDemoTrack('deep-house', 2.0, 44100);
  const settings: EngineSettings = {
    chunkSizeFrames: 32768,
    fastPreScanMode: false,
    strictQcRollback: true,
    preserveCharacterWeight: 0.7,
    genreOverride: 'auto',
    referenceMatchEnabled: false,
    referenceStrengthPct: 50,
    loudnessMatchedAB: true,
    exportSampleRate: 48000,
    ramBudgetGb: 8,
  };
  const run = await runOneClickPipeline({
    fileName: 'synthetic_demo.wav',
    sourceFormat: 'wav',
    sourceBuffer: synthTrack,
    settings,
  });

  // Synthetic origin must strictly return SKIPPED (never PASS)
  const synthGate = evaluateRealMusicAcceptanceChecks({
    sourceOrigin: 'synthetic',
    fileName: 'synthetic_demo.wav',
    before: run.session.beforeAnalysis,
    session: run.session,
  });
  assert.equal(synthGate.overallStatus, 'SKIPPED');
  assert.equal(synthGate.passCount, 0);
  assert.equal(synthGate.skippedCount, 8);

  // Missing file must strictly return SKIPPED
  const emptyGate = evaluateRealMusicAcceptanceChecks({
    sourceOrigin: 'user',
    fileName: null,
    before: null,
    session: null,
  });
  assert.equal(emptyGate.overallStatus, 'SKIPPED');
  assert.equal(emptyGate.skippedCount, 8);

  // Real user origin with completed approved session evaluates all 8 gates
  const userGate = evaluateRealMusicAcceptanceChecks({
    sourceOrigin: 'user',
    fileName: 'user_track.wav',
    before: run.session.beforeAnalysis,
    session: run.session,
  });
  assert.equal(userGate.gates.length, 8);
  assert.equal(userGate.gates[0].status, 'PASS');
  assert.equal(userGate.gates[1].status, 'PASS');
  assert.equal(userGate.gates[2].status, 'PASS');
  assert.equal(userGate.gates[3].status, 'PASS');
  assert.equal(userGate.gates[4].status, 'PASS');
  assert.equal(userGate.skippedCount, 0);

  // Copyable plain-text report includes SHA-256 before/after, 7-axis findings, and PASS/FAIL/SKIPPED tally
  const reportText = formatRealMusicAcceptanceReportText({
    sourceOrigin: 'user',
    fileName: 'user_track.wav',
    sourceFileSha256: 'a'.repeat(64),
    sourcePcmSha256: run.session.sourceSha256Before,
    before: run.session.beforeAnalysis,
    session: run.session,
  });
  assert.ok(reportText.includes('SHA-256'));
  assert.ok(reportText.includes(run.session.sourceSha256Before));
  assert.ok(reportText.includes(run.session.sourceSha256After));
  assert.ok(reportText.includes('7 Boyutlu Akustik Teşhis'));
  assert.ok(reportText.includes('PASS:'));
});
