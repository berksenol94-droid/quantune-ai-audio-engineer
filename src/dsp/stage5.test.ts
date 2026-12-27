import assert from 'node:assert/strict';
import test from 'node:test';
import { encodeWav24Bit } from './exportEngine';
import {
  buildVerifiedExportFileName,
  evaluateExportGate,
  evaluateReopenedExportQc,
  type ReopenedExportMeasurements,
} from './exportVerification';
import { runOneClickPipeline } from './orchestrator';
import {
  assessResonanceCharacter,
  buildUserApprovedDynamicEqPatch,
  createDefaultResonanceAuditionState,
} from './resonanceAudition';
import {
  appendVerifiedExportToHistory,
  buildSessionReportJson,
  buildSessionReportMarkdown,
  compareHistoryRecords,
  createHistoryRecordFromSession,
  sanitizeHistoryRecordForStorage,
} from './sessionHistory';
import { synthesizeDemoTrack } from './synthesizer';
import type { EngineSettings, FrequencyBands8Db, ProjectHistoryRecord, StereoBuffer } from './types';
import {
  detectServerFfmpegCapabilities,
  generateAndVerifyRealExportFile,
} from '../server/ffmpegExportVerifier';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const STAGE5_DEFAULT_SETTINGS: EngineSettings = {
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

const EMPTY_BANDS_8: FrequencyBands8Db = {
  sub20_60: -18,
  bass60_120: -14,
  upperBass120_250: -15,
  lowMid250_500: -16,
  mid500_2k: -15,
  upperMid2k_6k: -18,
  presence6k_12k: -22,
  air12k_20k: -28,
};

function makeClippedStereoBuffer(sampleRate = 48000, durationSec = 2.0): StereoBuffer {
  const length = Math.floor(sampleRate * durationSec);
  const left = new Float32Array(length);
  const right = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    // Deliberately over-driven full-scale square-clipped sine (+3 dB -> hard clipped at ±1.0)
    const raw = Math.sin(2 * Math.PI * 220 * t) * 1.45 + Math.sin(2 * Math.PI * 880 * t) * 0.45;
    const clamped = Math.max(-1.0, Math.min(1.0, raw));
    left[i] = clamped;
    right[i] = clamped;
  }
  return {
    left,
    right,
    sampleRate,
    duration: durationSec,
  };
}

// ---------------------------------------------------------------------------
// 1. Export Gate & Re-opened Export QC Unit Tests
// ---------------------------------------------------------------------------
test('evaluateExportGate hard-blocks when QC fails, SHA-256 fails, or post-export WAV is unverified', async () => {
  const demo = synthesizeDemoTrack('deep-house-clipped', 4, 48000);
  const result = await runOneClickPipeline({
    sourceBuffer: demo,
    fileName: 'gate_test.wav',
    sourceFormat: 'WAV',
    settings: { ...STAGE5_DEFAULT_SETTINGS, referenceMatchEnabled: false },
  });

  // Clean passing session should be allowed
  const passGate = evaluateExportGate(result.session, result.processedBuffer);
  assert.equal(passGate.allowed, true, `Expected allowed=true, got reasons: ${passGate.reasons.join('; ')}`);
  assert.equal(passGate.reasons.length, 0);

  // QC FAIL must strictly block export (Rule 6)
  const failedQcSession = {
    ...result.session,
    qcReport: {
      ...result.session.qcReport,
      approved: false,
      overallStatus: 'DİKKAT GEREKTİRİR' as const,
      failedChecks: [result.session.qcReport.checks[0]],
    },
  };
  const qcBlocked = evaluateExportGate(failedQcSession, result.processedBuffer);
  assert.equal(qcBlocked.allowed, false);
  assert.ok(qcBlocked.reasons.some((r) => r.includes('QC başarısız')));

  // Source SHA-256 mismatch must strictly block export
  const shaBlocked = evaluateExportGate(
    { ...result.session, sourceIntegrityVerified: false },
    result.processedBuffer
  );
  assert.equal(shaBlocked.allowed, false);
  assert.ok(shaBlocked.reasons.some((r) => r.includes('SHA-256')));

  // Missing post-export WAV verification must strictly block export (Rule 5)
  const unverifiedWavBlocked = evaluateExportGate(
    {
      ...result.session,
      finalMasterVerification: result.session.finalMasterVerification
        ? { ...result.session.finalMasterVerification, postExportAnalysisVerified: false }
        : undefined,
    },
    result.processedBuffer
  );
  assert.equal(unverifiedWavBlocked.allowed, false);
  assert.ok(unverifiedWavBlocked.reasons.some((r) => r.includes('yeniden açılan WAV')));
});

test('evaluateReopenedExportQc enforces zero clipping, ceiling, loudness, phase, and DR tolerances', () => {
  const preExport = {
    integratedLufs: -14.0,
    truePeakDbtp: -1.35,
    rmsDb: -16.2,
    dynamicRangeDr: 11.8,
    phaseCorrelation: 0.79,
    stereoWidth: 42.0,
    bands8: EMPTY_BANDS_8,
  };

  const cleanReopened: ReopenedExportMeasurements = {
    integratedLufs: -14.02,
    truePeakDbtp: -1.34,
    rmsDb: -16.2,
    dynamicRangeDr: 11.8,
    phaseCorrelation: 0.79,
    stereoWidth: 42.0,
    clippedSamples: 0,
    sampleRate: 48000,
    durationSec: 4.0,
    bandDeltas: [],
  };

  const passRes = evaluateReopenedExportQc({
    format: 'wav24',
    preExport,
    reopened: cleanReopened,
  });
  assert.equal(passRes.qcApproved, true);
  assert.equal(passRes.qcVerdict, 'PASS');
  assert.equal(passRes.blockReason, null);

  // Clipping > 0 must immediately FAIL and generate a blockReason
  const clippedRes = evaluateReopenedExportQc({
    format: 'flac',
    preExport,
    reopened: { ...cleanReopened, clippedSamples: 3 },
  });
  assert.equal(clippedRes.qcApproved, false);
  assert.equal(clippedRes.qcVerdict, 'FAIL');
  assert.ok(clippedRes.blockReason && clippedRes.blockReason.includes('engellendi'));

  // True Peak ceiling breach must FAIL
  const ceilingFail = evaluateReopenedExportQc({
    format: 'wav24',
    preExport,
    reopened: { ...cleanReopened, truePeakDbtp: -0.4 },
  });
  assert.equal(ceilingFail.qcApproved, false);
  assert.equal(ceilingFail.qcVerdict, 'FAIL');

  // Phase collapse below 0.50 must FAIL
  const phaseFail = evaluateReopenedExportQc({
    format: 'mp3',
    preExport,
    reopened: { ...cleanReopened, phaseCorrelation: 0.25 },
  });
  assert.equal(phaseFail.qcApproved, false);
  assert.equal(phaseFail.qcVerdict, 'FAIL');
});

test('buildVerifiedExportFileName produces collision-free studio filenames for all 4 formats', () => {
  const fixedDate = new Date('2026-12-27T18:30:45Z');
  const base = {
    sourceFileName: 'FIRST LIGHT.mp3',
    sampleRate: 48000 as const,
    runId: 'run_abc123',
    sha256: 'deadbeef0123456789abcdef',
    date: fixedDate,
  };

  const wav24 = buildVerifiedExportFileName({ ...base, format: 'wav24' });
  const wav16 = buildVerifiedExportFileName({ ...base, format: 'wav16', sampleRate: 44100 });
  const flac = buildVerifiedExportFileName({ ...base, format: 'flac' });
  const mp3 = buildVerifiedExportFileName({ ...base, format: 'mp3' });

  assert.ok(wav24.startsWith('FIRST_LIGHT_QUANTUNE_') && wav24.endsWith('_deadbeef_24bit_48kHz.wav'));
  assert.ok(wav16.endsWith('_deadbeef_16bit_44.1kHz.wav'));
  assert.ok(flac.endsWith('_deadbeef_24bit_48kHz.flac'));
  assert.ok(mp3.endsWith('_deadbeef_320kbps_48kHz.mp3'));
  assert.equal(new Set([wav24, wav16, flac, mp3]).size, 4);
});

// ---------------------------------------------------------------------------
// 2. Resonance Listening-First Inspection Tests (Rule 9)
// ---------------------------------------------------------------------------
test('resonanceAudition defaults to bypass, never auto-cuts 1055/1770 Hz, and clamps user-approved Dynamic EQ', () => {
  const def = createDefaultResonanceAuditionState();
  assert.equal(def.mode, 'bypass');
  assert.equal(def.frequencyHz, null);

  const r1055 = assessResonanceCharacter({ frequencyHz: 1055, excessDb: 12.2, qFactor: 5.5 });
  assert.equal(r1055.autoCutApplied, false);
  assert.equal(r1055.frequencyHz, 1055);
  assert.ok(r1055.characterRole.length > 10);
  assert.ok(r1055.staticCutRisk.length > 10);
  assert.ok(r1055.conservativePreviewCutDb <= -1.5 && r1055.conservativePreviewCutDb >= -2.5);

  const r1770 = assessResonanceCharacter({ frequencyHz: 1770, excessDb: 12.1, qFactor: 5.2 });
  assert.equal(r1770.autoCutApplied, false);
  assert.equal(r1770.frequencyHz, 1770);
  assert.ok(r1770.musicalZone.includes('1.4'));

  // User-approved Dynamic EQ patch must stay strictly within conservative studio limits (1.0..3.0 dB)
  const extremePatch = buildUserApprovedDynamicEqPatch(1055, -18);
  assert.equal(extremePatch.bypass, false);
  assert.equal(extremePatch.freqHz, 1055);
  assert.equal(extremePatch.maxCutDb, 3.0);

  const gentlePatch = buildUserApprovedDynamicEqPatch(1770, -2.0);
  assert.equal(gentlePatch.bypass, false);
  assert.equal(gentlePatch.maxCutDb, 2.0);
});

// ---------------------------------------------------------------------------
// 3. Audio-Free Session History & Engineering Report Tests (Rule 4 & Rule 10)
// ---------------------------------------------------------------------------
test('sanitizeHistoryRecordForStorage strips any binary/PCM/audio fields and preserves metrics & SHA-256', () => {
  const dirtyRecord = {
    id: 'sess-1',
    fileName: 'FIRST LIGHT.mp3',
    sha256: 'a'.repeat(64),
    sha256Short: 'aaaaaaaaaaaa',
    genreLabel: 'Organic Electronic',
    beforeLufs: -14.12,
    afterLufs: -14.0,
    beforePeak: -1.08,
    afterPeak: -1.33,
    qcStatus: 'PASS' as const,
    rollbacksCount: 0,
    createdAt: '2026-12-27T18:00:00Z',
    // Attempt to sneak binary audio fields in
    buffer: new Float32Array(2048),
    wavBytes: new Uint8Array(4096),
    audioData: new ArrayBuffer(1024),
    nested: {
      left: new Float32Array(512),
      pcm: [1, 2, 3],
    },
  } as unknown as ProjectHistoryRecord;

  const clean = sanitizeHistoryRecordForStorage(dirtyRecord) as unknown as Record<string, unknown>;
  assert.equal(clean.buffer, undefined);
  assert.equal(clean.wavBytes, undefined);
  assert.equal(clean.audioData, undefined);
  assert.equal(clean.fileName, 'FIRST LIGHT.mp3');
  assert.equal(clean.sha256, 'a'.repeat(64));

  const serialized = JSON.stringify(clean);
  assert.ok(!serialized.includes('wavBytes'));
  assert.ok(!serialized.includes('Float32Array'));
  assert.ok(serialized.length < 2000, 'Audio-free history record must remain compact JSON');
});

test('Session history comparison & JSON/Markdown reports include SHA-256 and honest Windows 11 status', async () => {
  const demo = synthesizeDemoTrack('first-light-benchmark', 4, 48000);
  const res = await runOneClickPipeline({
    sourceBuffer: demo,
    fileName: 'session_report_test.wav',
    sourceFormat: 'WAV',
    settings: { ...STAGE5_DEFAULT_SETTINGS, referenceMatchEnabled: false },
  });

  // Verify default referenceMatchEnabled is strictly false (Rule 8)
  assert.equal(STAGE5_DEFAULT_SETTINGS.referenceMatchEnabled, false);

  const recA = createHistoryRecordFromSession(res.session, STAGE5_DEFAULT_SETTINGS, 'synthetic');
  const recB: ProjectHistoryRecord = {
    ...recA,
    id: 'sess-b',
    afterLufs: Number((recA.afterLufs + 0.45).toFixed(2)),
    afterPeak: Number((recA.afterPeak - 0.1).toFixed(2)),
  };

  const cmp = compareHistoryRecords(recA, recB);
  assert.equal(cmp.sameSourceSha256, true);
  assert.equal(cmp.afterLufsDeltaLu, 0.45);
  assert.equal(cmp.afterPeakDeltaDb, -0.1);

  const reportJsonStr = buildSessionReportJson(res.session, STAGE5_DEFAULT_SETTINGS, [], 'synthetic');
  const parsed = JSON.parse(reportJsonStr) as {
    windows11ExeVerification: string;
    integrity: { pcmSha256Before: string; pcmSha256After: string; finalWavSha256: string };
    settingsSnapshot: { referenceMatchEnabled: boolean };
  };
  assert.ok(parsed.windows11ExeVerification.includes('DOĞRULANMADI'));
  assert.equal(parsed.integrity.pcmSha256Before, res.session.sourceSha256Before);
  assert.equal(parsed.integrity.pcmSha256Before, parsed.integrity.pcmSha256After);
  assert.equal(parsed.settingsSnapshot.referenceMatchEnabled, false);

  const reportMd = buildSessionReportMarkdown(res.session, STAGE5_DEFAULT_SETTINGS, [], 'synthetic');
  assert.ok(reportMd.includes('DOĞRULANMADI'));
  assert.ok(reportMd.includes(res.session.sourceSha256Before));
  assert.ok(reportMd.includes('Otomatik Kesim Uygulanmaz'));
});

// ---------------------------------------------------------------------------
// 4. REAL FILE GENERATION + DISK RE-OPEN INDEPENDENT QC VERIFICATION (FFmpeg)
//    Explicit per-format subtests: 4 PASS + 4 QC FAIL Hard-Block (Rules 5, 6, 7)
// ---------------------------------------------------------------------------
test('REAL FFmpeg export + disk re-open independent QC PASS per format (WAV 24-bit, WAV 16-bit, FLAC 24-bit, MP3 320k)', async (t) => {
  const caps = detectServerFfmpegCapabilities();
  assert.equal(caps.ffmpegAvailable, true, 'Local ffmpeg must be available');
  assert.equal(caps.ffprobeAvailable, true, 'Local ffprobe must be available');
  assert.equal(caps.encoders.pcm24, true);
  assert.equal(caps.encoders.pcm16, true);
  assert.equal(caps.encoders.flac, true);
  assert.equal(caps.encoders.mp3, true);

  // Produce a genuinely pipeline-mastered track first
  const demo = synthesizeDemoTrack('deep-house-clipped', 4, 48000);
  const pipelineRes = await runOneClickPipeline({
    sourceBuffer: demo,
    fileName: 'real_export_verify.wav',
    sourceFormat: 'WAV',
    settings: { ...STAGE5_DEFAULT_SETTINGS, referenceMatchEnabled: false },
  });
  assert.equal(pipelineRes.session.qcReport.approved, true, 'Pipeline master must pass QC');
  const masterWavBytes = pipelineRes.finalWavBytes;
  assert.ok(masterWavBytes && masterWavBytes.length > 44);

  const preExport = {
    integratedLufs: pipelineRes.session.afterAnalysis.integratedLufs,
    truePeakDbtp: pipelineRes.session.afterAnalysis.truePeakDbtp,
    rmsDb: pipelineRes.session.afterAnalysis.rmsDb,
    dynamicRangeDr: pipelineRes.session.afterAnalysis.dynamicRangeDr,
    phaseCorrelation: pipelineRes.session.afterAnalysis.phaseCorrelation,
    stereoWidth: pipelineRes.session.afterAnalysis.stereoWidth,
    bands8: pipelineRes.session.afterAnalysis.bands8,
  };

  await t.test('WAV 24-bit / 48 kHz (pcm_s24le) real file + disk re-open QC PASS', async () => {
    const wav24 = await generateAndVerifyRealExportFile({
      inputWavBytes: masterWavBytes,
      format: 'wav24',
      sampleRate: 48000,
      runId: pipelineRes.session.runId,
      sourceFileName: 'real_export_verify.wav',
      preExportMetrics: preExport,
    });
    assert.equal(wav24.verification.verifiedFromDisk, true);
    assert.equal(wav24.verification.qcApproved, true, `WAV 24-bit failed: ${wav24.verification.blockReason}`);
    assert.equal(wav24.verification.codecName, 'pcm_s24le');
    assert.equal(wav24.verification.sampleRate, 48000);
    assert.equal(wav24.verification.reopened.clippedSamples, 0);
    assert.match(wav24.verification.sha256, /^[a-f0-9]{64}$/);
    assert.ok(wav24.outputBytes && wav24.outputBytes.subarray(0, 4).toString('ascii') === 'RIFF');
    assert.ok(wav24.outputBytes.subarray(8, 12).toString('ascii') === 'WAVE');
  });

  await t.test('WAV 16-bit / 44.1 kHz (pcm_s16le) real file + disk re-open QC PASS', async () => {
    const wav16 = await generateAndVerifyRealExportFile({
      inputWavBytes: masterWavBytes,
      format: 'wav16',
      sampleRate: 44100,
      runId: pipelineRes.session.runId,
      sourceFileName: 'real_export_verify.wav',
      preExportMetrics: preExport,
    });
    assert.equal(wav16.verification.verifiedFromDisk, true);
    assert.equal(wav16.verification.qcApproved, true, `WAV 16-bit failed: ${wav16.verification.blockReason}`);
    assert.equal(wav16.verification.codecName, 'pcm_s16le');
    assert.equal(wav16.verification.sampleRate, 44100);
    assert.equal(wav16.verification.reopened.clippedSamples, 0);
    assert.ok(wav16.outputBytes && wav16.outputBytes.subarray(0, 4).toString('ascii') === 'RIFF');
  });

  await t.test('FLAC 24-bit / 48 kHz (flac) real file + disk re-open QC PASS + history log', async () => {
    const flac = await generateAndVerifyRealExportFile({
      inputWavBytes: masterWavBytes,
      format: 'flac',
      sampleRate: 48000,
      runId: pipelineRes.session.runId,
      sourceFileName: 'real_export_verify.wav',
      preExportMetrics: preExport,
    });
    assert.equal(flac.verification.verifiedFromDisk, true);
    assert.equal(flac.verification.qcApproved, true, `FLAC failed: ${flac.verification.blockReason}`);
    assert.equal(flac.verification.codecName, 'flac');
    assert.equal(flac.verification.sampleRate, 48000);
    assert.equal(flac.verification.reopened.clippedSamples, 0);
    assert.match(flac.verification.sha256, /^[a-f0-9]{64}$/);
    assert.ok(flac.outputBytes && flac.outputBytes.subarray(0, 4).toString('ascii') === 'fLaC');

    const rec = createHistoryRecordFromSession(pipelineRes.session, STAGE5_DEFAULT_SETTINGS, 'synthetic');
    const withExports = appendVerifiedExportToHistory([rec], rec.id, flac.verification);
    assert.equal(withExports[0].exports?.length, 1);
    assert.equal(withExports[0].exports?.[0].format, 'flac');
    assert.equal(withExports[0].exports?.[0].sha256, flac.verification.sha256);
  });

  await t.test('MP3 320 kbps CBR / 48 kHz (libmp3lame) real file + disk re-open QC PASS', async () => {
    const mp3 = await generateAndVerifyRealExportFile({
      inputWavBytes: masterWavBytes,
      format: 'mp3',
      sampleRate: 48000,
      runId: pipelineRes.session.runId,
      sourceFileName: 'real_export_verify.wav',
      preExportMetrics: preExport,
    });
    assert.equal(mp3.verification.verifiedFromDisk, true);
    assert.equal(mp3.verification.qcApproved, true, `MP3 320k failed: ${mp3.verification.blockReason}`);
    assert.equal(mp3.verification.codecName, 'mp3');
    assert.ok((mp3.verification.bitRateKbps ?? 0) >= 300, `Expected >=300 kbps, got ${mp3.verification.bitRateKbps}`);
    assert.equal(mp3.verification.reopened.clippedSamples, 0);
    assert.match(mp3.verification.sha256, /^[a-f0-9]{64}$/);
    assert.ok(mp3.outputBytes && mp3.outputBytes.length > 10000);
    const startsWithId3 = mp3.outputBytes.subarray(0, 3).toString('ascii') === 'ID3';
    const startsWithMpegSync = mp3.outputBytes[0] === 0xff && (mp3.outputBytes[1] & 0xe0) === 0xe0;
    assert.ok(startsWithId3 || startsWithMpegSync, 'MP3 output must have valid ID3 or MPEG sync header');
  });
});

test('REAL FFmpeg export HARD-BLOCKS all 4 formats (outputBytes === null, qcApproved === false) on QC FAIL', async (t) => {
  const clippedBuffer = makeClippedStereoBuffer(48000, 2.0);
  const clippedWavBytes = encodeWav24Bit(clippedBuffer);

  for (const format of ['wav24', 'wav16', 'flac', 'mp3'] as const) {
    await t.test(`${format.toUpperCase()} hard-blocks on clipped/ceiling-violating audio`, async () => {
      const blocked = await generateAndVerifyRealExportFile({
        inputWavBytes: clippedWavBytes,
        format,
        sampleRate: 48000,
        runId: `run_qc_fail_${format}`,
        sourceFileName: 'clipped_source.wav',
      });

      assert.equal(blocked.verification.verifiedFromDisk, true, `${format}: must still verify from disk`);
      assert.equal(blocked.verification.qcApproved, false, `${format}: clipped audio MUST NOT pass QC`);
      assert.equal(blocked.verification.qcVerdict, 'FAIL', `${format}: verdict must be FAIL`);
      assert.equal(blocked.outputBytes, null, `${format}: outputBytes MUST be null on QC FAIL`);
      assert.ok(
        blocked.verification.blockReason && blocked.verification.blockReason.includes('engellendi'),
        `${format}: blockReason must explain export block`
      );
    });
  }
});
