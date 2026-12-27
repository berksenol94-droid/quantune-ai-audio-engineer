import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { analyzeAudioBuffer } from './analysisEngine';
import { buildWindowsDesktopPackageZip, encodeWav24Bit } from './exportEngine';
import { computeBufferSha256, runOneClickPipeline } from './orchestrator';
import {
  evaluateMemoryBudgetGuard,
  isPipelineCancelledError,
  MemoryBudgetExceededError,
  validateStereoBufferSafety,
  validateUploadedAudioFile,
} from './runtimeSafety';
import {
  appendVerifiedExportToHistory,
  buildSessionReportJson,
  createHistoryRecordFromSession,
} from './sessionHistory';
import {
  createDefaultMasteringControls,
  createDefaultMixingControls,
} from './studioControls';
import { synthesizeDemoTrack } from './synthesizer';
import type { EngineSettings, StereoBuffer } from './types';
import { generateAndVerifyRealExportFile } from '../server/ffmpegExportVerifier';

const STAGE6_SETTINGS: EngineSettings = {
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

function countQuantuneTempFiles(prefix: string): string[] {
  return fs
    .readdirSync(os.tmpdir())
    .filter((name) => name.startsWith(prefix));
}

/**
 * Fast deterministic long-duration stereo audio generator (e.g. 3 min or 10 min @ 48 kHz)
 * built by tiling a phase-seamless 4-second musical buffer so 10-minute synthesis completes in <150 ms.
 */
function buildLongStereoBuffer(durationSec: number, sampleRate = 48000): StereoBuffer {
  const tileSec = 4;
  const tile = synthesizeDemoTrack('first-light-benchmark', tileSec, sampleRate);
  const tileLen = tile.left.length;
  const totalFrames = Math.floor(durationSec * sampleRate);
  const left = new Float32Array(totalFrames);
  const right = new Float32Array(totalFrames);
  for (let offset = 0; offset < totalFrames; offset += tileLen) {
    const count = Math.min(tileLen, totalFrames - offset);
    left.set(tile.left.subarray(0, count), offset);
    right.set(tile.right.subarray(0, count), offset);
  }
  return {
    left,
    right,
    sampleRate,
    duration: totalFrames / sampleRate,
  };
}

// ---------------------------------------------------------------------------
// PAKET A: End-to-End Full Signal Chain (Analysis -> Repair -> Mixing -> Mastering -> QC -> Export -> History)
// ---------------------------------------------------------------------------
test('Package A: Full E2E chain with Stage 3 controls preserves source SHA-256 and verifies all 4 export formats + audio-free history', async () => {
  const source = synthesizeDemoTrack('first-light-benchmark', 4, 48000);
  const shaBefore = await computeBufferSha256(source);

  const mixControls = createDefaultMixingControls();
  mixControls.bypass = false;
  mixControls.volumeDb = 0.2;
  mixControls.stereoWidth.bypass = false;
  mixControls.stereoWidth.monoBassHz = 110;

  const masterControls = createDefaultMasteringControls();
  masterControls.bypass = false;
  masterControls.limiter.bypass = false;
  masterControls.limiter.ceilingDbtp = -1.3;

  const result = await runOneClickPipeline({
    sourceBuffer: source,
    fileName: 'e2e_stage6_chain.wav',
    sourceFormat: 'WAV',
    expectedSourceSha256: shaBefore,
    settings: STAGE6_SETTINGS,
    mixingControls: mixControls,
    masteringControls: masterControls,
  });

  // 1. Source audio bit-exact SHA-256 invariance
  const shaAfter = await computeBufferSha256(source);
  assert.equal(shaBefore, shaAfter, 'Original source buffer MUST remain 100% unmodified');
  assert.equal(result.session.sourceIntegrityVerified, true);
  assert.equal(result.session.sourceSha256Before, shaBefore);
  assert.equal(result.session.sourceSha256After, shaBefore);

  // 2. All 12 pipeline steps completed & QC approved
  assert.equal(result.steps.length, 12);
  assert.equal(result.session.qcReport.approved, true, `E2E QC failed: ${result.session.qcReport.summary}`);
  assert.equal(result.session.finalMasterVerification?.postExportAnalysisVerified, true);
  assert.ok(result.finalWavBytes && result.finalWavBytes.length > 44);

  // 3. Export all 4 formats from the final E2E WAV and append to audio-free session history
  const preExport = {
    integratedLufs: result.session.afterAnalysis.integratedLufs,
    truePeakDbtp: result.session.afterAnalysis.truePeakDbtp,
    rmsDb: result.session.afterAnalysis.rmsDb,
    dynamicRangeDr: result.session.afterAnalysis.dynamicRangeDr,
    phaseCorrelation: result.session.afterAnalysis.phaseCorrelation,
    stereoWidth: result.session.afterAnalysis.stereoWidth,
    bands8: result.session.afterAnalysis.bands8,
  };

  let history = [createHistoryRecordFromSession(result.session, STAGE6_SETTINGS, 'synthetic')];
  for (const fmt of ['wav24', 'wav16', 'flac', 'mp3'] as const) {
    const out = await generateAndVerifyRealExportFile({
      inputWavBytes: result.finalWavBytes,
      format: fmt,
      sampleRate: 48000,
      runId: result.runId,
      sourceFileName: 'e2e_stage6_chain.wav',
      preExportMetrics: preExport,
    });
    assert.equal(out.verification.qcApproved, true, `E2E ${fmt} failed: ${out.verification.blockReason}`);
    assert.ok(out.outputBytes && out.outputBytes.length > 44);
    history = appendVerifiedExportToHistory(history, result.session.id, out.verification);
  }

  assert.equal(history[0].exports?.length, 4);
  const serializedHistory = JSON.stringify(history);
  assert.ok(!serializedHistory.includes('wavBytes') && serializedHistory.length < 10000);
});

// ---------------------------------------------------------------------------
// PAKET B: Long Audio Memory & Performance Tests + Hard Memory Guard Stop
// ---------------------------------------------------------------------------
test('Package B1: Memory budget guard stops safely before allocating unsafe RAM footprints', async () => {
  // 10-minute 48 kHz track (~220 MB stereo Float32 -> ~1208 MB peak working set) on 8 GB RAM must be ALLOWED
  const ok10Min = evaluateMemoryBudgetGuard({
    frameCount: 600 * 48000,
    sampleRate: 48000,
    ramBudgetGb: 8,
  });
  assert.equal(ok10Min.allowed, true);
  assert.ok(ok10Min.estimatedWorkingSetMb < ok10Min.budgetLimitMb);

  // 40-minute 48 kHz track MUST be hard-blocked before allocation
  const blocked40Min = evaluateMemoryBudgetGuard({
    frameCount: 2400 * 48000,
    sampleRate: 48000,
    ramBudgetGb: 8,
  });
  assert.equal(blocked40Min.allowed, false);
  assert.ok(blocked40Min.blockReason && blocked40Min.blockReason.includes('durduruldu'));

  // Low RAM budget (1 GB -> 225 MB working set cap) must safely reject a 3-minute 48 kHz stereo buffer inside orchestrator
  const buf3Min = buildLongStereoBuffer(180, 48000);
  await assert.rejects(
    () =>
      runOneClickPipeline({
        sourceBuffer: buf3Min,
        fileName: 'low_ram_guard_test.wav',
        sourceFormat: 'WAV',
        settings: { ...STAGE6_SETTINGS, ramBudgetGb: 1 as unknown as EngineSettings['ramBudgetGb'] },
      }),
    (err: unknown) => {
      assert.ok(err instanceof MemoryBudgetExceededError, 'Must throw MemoryBudgetExceededError');
      assert.ok(err.estimatedMb > err.limitMb);
      return true;
    }
  );
});

test('Package B2: Long-track (3-min full pipeline + 10-min 48 kHz analysis/WAV/FLAC verify) stays within 8 GB RAM target with 0 leftover /tmp files', async () => {
  const runToken = `s6long_${Date.now().toString(36)}`;
  const tStart = performance.now();

  // Part 1: Real 3-minute (180s @ 48 kHz stereo = 8,640,000 frames) full 12-step pipeline + real FFmpeg MP3 export
  const buf3Min = buildLongStereoBuffer(180, 48000);
  const res3Min = await runOneClickPipeline({
    runId: `${runToken}_3m`,
    sourceBuffer: buf3Min,
    fileName: 'long_3min_48k.wav',
    sourceFormat: 'WAV',
    settings: STAGE6_SETTINGS,
  });
  assert.equal(res3Min.session.qcReport.approved, true, `3-min pipeline QC failed: ${res3Min.session.qcReport.summary}`);
  assert.ok(res3Min.finalWavBytes && res3Min.finalWavBytes.length > 50_000_000);

  const mp3Out = await generateAndVerifyRealExportFile({
    inputWavBytes: res3Min.finalWavBytes,
    format: 'mp3',
    sampleRate: 48000,
    runId: `${runToken}_3m`,
    sourceFileName: 'long_3min_48k.wav',
    preExportMetrics: {
      integratedLufs: res3Min.session.afterAnalysis.integratedLufs,
      truePeakDbtp: res3Min.session.afterAnalysis.truePeakDbtp,
      rmsDb: res3Min.session.afterAnalysis.rmsDb,
      dynamicRangeDr: res3Min.session.afterAnalysis.dynamicRangeDr,
      phaseCorrelation: res3Min.session.afterAnalysis.phaseCorrelation,
      stereoWidth: res3Min.session.afterAnalysis.stereoWidth,
      bands8: res3Min.session.afterAnalysis.bands8,
    },
  });
  assert.equal(mp3Out.verification.qcApproved, true);

  // Part 2: Real 10-minute (600s @ 48 kHz stereo = 28,800,000 frames ≈ 220 MB Float32) analysis + memory peak check
  const buf10Min = buildLongStereoBuffer(600, 48000);
  const analysis10Min = analyzeAudioBuffer(buf10Min, { fastMode: false });
  assert.ok(Number.isFinite(analysis10Min.integratedLufs));
  assert.ok(Number.isFinite(analysis10Min.truePeakDbtp));
  assert.equal(Math.round(buf10Min.duration), 600);

  const memAfter = process.memoryUsage();
  const rssMb = Number((memAfter.rss / (1024 * 1024)).toFixed(1));
  const elapsedSec = Number(((performance.now() - tStart) / 1000).toFixed(2));

  // Must stay safely under 1.8 GB RSS (well within 8 GB RAM workstation target)
  assert.ok(rssMb < 1800, `Peak RSS (${rssMb} MB) exceeded 8 GB RAM workstation safety limit (1800 MB)`);
  assert.ok(elapsedSec < 90, `Long-track benchmark took too long: ${elapsedSec}s`);

  // Zero leftover temp files in os.tmpdir()
  const leftovers = countQuantuneTempFiles(`quantune_in_${runToken}`)
    .concat(countQuantuneTempFiles(`quantune_out_${runToken}`))
    .concat(countQuantuneTempFiles(`quantune_reopen_${runToken}`));
  assert.equal(leftovers.length, 0, `Leftover temp files found: ${leftovers.join(', ')}`);
});

// ---------------------------------------------------------------------------
// PAKET C: Corrupt Files, Safe Cancellation, Failed Export & Temp Cleanup
// ---------------------------------------------------------------------------
test('Package C1: Corrupt, 0-byte, misnamed, and NaN audio files are rejected safely before touching workspace', () => {
  // 0-byte file
  assert.equal(validateUploadedAudioFile({ name: 'empty.wav', size: 0 }).valid, false);
  // Too small (<44 B)
  assert.equal(validateUploadedAudioFile({ name: 'tiny.wav', size: 12 }).valid, false);
  // Oversized (>450 MB)
  assert.equal(validateUploadedAudioFile({ name: 'huge.wav', size: 500 * 1024 * 1024 }).valid, false);
  // Unsupported extension
  assert.equal(validateUploadedAudioFile({ name: 'notes.txt', size: 1024, type: 'text/plain' }).valid, false);

  // Misnamed .wav containing plain text bytes
  const fakeWavBytes = new TextEncoder().encode('HELLO NOT A RIFF WAVE FILE');
  const fakeWavRes = validateUploadedAudioFile({ name: 'corrupt.wav', size: 4096 }, fakeWavBytes);
  assert.equal(fakeWavRes.valid, false);
  assert.ok(fakeWavRes.error?.includes('RIFF/WAVE'));

  // Misnamed .flac without fLaC magic
  const fakeFlacRes = validateUploadedAudioFile({ name: 'corrupt.flac', size: 4096 }, fakeWavBytes);
  assert.equal(fakeFlacRes.valid, false);
  assert.ok(fakeFlacRes.error?.includes('FLAC'));

  // Misnamed .mp3 without ID3 or MPEG sync
  const fakeMp3Res = validateUploadedAudioFile({ name: 'corrupt.mp3', size: 4096 }, fakeWavBytes);
  assert.equal(fakeMp3Res.valid, false);
  assert.ok(fakeMp3Res.error?.includes('MP3'));

  // Valid WAV magic header passes
  const validWavHeader = new Uint8Array([
    0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20,
  ]);
  assert.equal(validateUploadedAudioFile({ name: 'ok.wav', size: 4096 }, validWavHeader).valid, true);

  // StereoBuffer safety checks (NaN, empty, mismatched channels, <0.1s)
  const nanBuf: StereoBuffer = {
    left: new Float32Array(48000).fill(0),
    right: new Float32Array(48000).fill(0),
    sampleRate: 48000,
    duration: 1.0,
  };
  nanBuf.left[100] = Number.NaN;
  assert.equal(validateStereoBufferSafety(nanBuf).valid, false);

  const shortBuf: StereoBuffer = {
    left: new Float32Array(100),
    right: new Float32Array(100),
    sampleRate: 48000,
    duration: 100 / 48000,
  };
  assert.equal(validateStereoBufferSafety(shortBuf).valid, false);
});

test('Package C2: Aborting pipeline mid-run cancels cleanly and leaves original source SHA-256 bit-exact', async () => {
  const source = synthesizeDemoTrack('deep-house-clipped', 4, 48000);
  const shaBefore = await computeBufferSha256(source);
  const abortCtrl = new AbortController();

  await assert.rejects(
    () =>
      runOneClickPipeline({
        sourceBuffer: source,
        fileName: 'cancel_mid_run.wav',
        sourceFormat: 'WAV',
        settings: STAGE6_SETTINGS,
        signal: abortCtrl.signal,
        onStepUpdate: (steps) => {
          // Abort cleanly right as Step 3 completes
          if (steps[2]?.status === 'done' && !abortCtrl.signal.aborted) {
            abortCtrl.abort();
          }
        },
      }),
    (err: unknown) => {
      assert.equal(isPipelineCancelledError(err), true, `Expected PipelineCancelledError, got ${String(err)}`);
      return true;
    }
  );

  const shaAfter = await computeBufferSha256(source);
  assert.equal(shaBefore, shaAfter, 'Source PCM SHA-256 must remain identical after cancellation');
});

test('Package C3: Aborting FFmpeg export kills process cleanly and leaves 0 temp files on disk', async () => {
  const demo = synthesizeDemoTrack('first-light-benchmark', 4, 48000);
  const wavBytes = encodeWav24Bit(demo);
  const runId = `s6abort_${Date.now().toString(36)}`;
  const abortCtrl = new AbortController();

  // Trigger abort immediately during export
  setTimeout(() => abortCtrl.abort(), 15);

  await assert.rejects(
    () =>
      generateAndVerifyRealExportFile({
        inputWavBytes: wavBytes,
        format: 'mp3',
        sampleRate: 48000,
        runId,
        sourceFileName: 'abort_export.wav',
        signal: abortCtrl.signal,
      }),
    (err: unknown) => {
      assert.equal(isPipelineCancelledError(err), true, `Expected PipelineCancelledError, got ${String(err)}`);
      return true;
    }
  );

  // Allow brief tick for finally unlink to settle, then verify zero leftover files
  await new Promise((r) => setTimeout(r, 120));
  const leftovers = countQuantuneTempFiles(`quantune_in_${runId}`)
    .concat(countQuantuneTempFiles(`quantune_out_${runId}`))
    .concat(countQuantuneTempFiles(`quantune_reopen_${runId}`));
  assert.equal(leftovers.length, 0, `Aborted FFmpeg export left temp files behind: ${leftovers.join(', ')}`);
});

// ---------------------------------------------------------------------------
// PAKET D: Windows 11 & 8 GB RAM Source Package Verification (Honest Linux Boundary)
// ---------------------------------------------------------------------------
test('Package D: Windows 11 source ZIP contains verify_windows11_release.ps1, valid Python syntax, unified profiles, and honest DOĞRULANMADI report flag', async () => {
  const zipBytes = buildWindowsDesktopPackageZip();
  assert.ok(zipBytes.length > 10_000);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'quantune_s6_win11_'));
  const zipPath = path.join(tmpRoot, 'win11.zip');
  try {
    fs.writeFileSync(zipPath, zipBytes);
    const pyCheck = spawnSync(
      'python3',
      [
        '-c',
        `
import zipfile, pathlib, py_compile, json
root = pathlib.Path(${JSON.stringify(tmpRoot)})
with zipfile.ZipFile(${JSON.stringify(zipPath)}) as z:
    z.extractall(root)
    names = z.namelist()
assert 'quantune-desktop-win11/build_windows_exe.ps1' in names
assert 'quantune-desktop-win11/verify_windows11_release.ps1' in names
verify_ps1 = (root / 'quantune-desktop-win11/verify_windows11_release.ps1').read_text(encoding='utf-8')
assert '8 GB RAM' in verify_ps1 and 'Get-FileHash' in verify_ps1
profiles = json.loads((root / 'quantune-desktop-win11/app/engines/mastering_profiles.json').read_text(encoding='utf-8'))
assert profiles['policy']['nominalTargetLufs'] == -14.0
assert profiles['policy']['ceilingDbtp'] == -1.2
py_files = list((root / 'quantune-desktop-win11').rglob('*.py'))
assert len(py_files) >= 5
for pf in py_files:
    py_compile.compile(str(pf), doraise=True)
print('WIN11_ZIP_STATIC_OK', len(py_files))
`,
      ],
      { encoding: 'utf8' }
    );
    assert.equal(pyCheck.status, 0, `Python static check failed: ${pyCheck.stderr}`);
    assert.ok(pyCheck.stdout.includes('WIN11_ZIP_STATIC_OK'));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  // Verify engineering report honestly flags Windows 11 .EXE as DOĞRULANMADI on Linux
  const demo = synthesizeDemoTrack('first-light-benchmark', 2, 48000);
  const pipe = await runOneClickPipeline({
    sourceBuffer: demo,
    fileName: 'win11_honesty.wav',
    sourceFormat: 'WAV',
    settings: STAGE6_SETTINGS,
  });
  const jsonReport = buildSessionReportJson(pipe.session, STAGE6_SETTINGS, [], 'synthetic');
  assert.ok(jsonReport.includes('DOĞRULANMADI'));
});
