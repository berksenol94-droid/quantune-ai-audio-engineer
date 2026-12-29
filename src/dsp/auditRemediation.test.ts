import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  listProjectFilesInDir,
  loadProjectJsonFromDir,
  resolveConfinedProjectFilePath,
  saveProjectJsonToDir,
} from '../../electron/desktopRuntime';
import { createQuantuneServer } from '../../server';
import { analyzeAudioBuffer } from './analysisEngine';
import { buildMasteringDecisionPlan } from './decisionEngine';
import { encodeWav24Bit } from './exportEngine';
import {
  buildVerifiedExportFileName,
  EXPORT_FORMAT_SPECS,
  type VerifiedFormatExportResult,
} from './exportVerification';
import { PROCESSING_PROFILES, resolveProcessingProfile } from './masteringProfiles';
import {
  buildQuantuneProjectFile,
  buildSafeProjectFileName,
  extractRestorableSettingsFromHistory,
  parseQuantuneProjectJson,
  serializeQuantuneProjectFile,
} from './projectPersistence';
import { computeStereoBufferSha256 } from './sha256';
import {
  createDefaultMasteringControls,
  createDefaultMixingControls,
} from './studioControls';
import { synthesizeDemoTrack } from './synthesizer';
import type { EngineSettings, ProjectHistoryRecord } from './types';
import {
  detectServerFfmpegCapabilities,
  generateAndVerifyRealExportFile,
} from '../server/ffmpegExportVerifier';

const BASE_SETTINGS: EngineSettings = {
  chunkSizeFrames: 32768,
  fastPreScanMode: true,
  strictQcRollback: true,
  preserveCharacterWeight: 0.78,
  genreOverride: 'auto',
  processingProfile: 'natural-transparent',
  referenceMatchEnabled: false,
  referenceStrengthPct: 55,
  loudnessMatchedAB: true,
  exportSampleRate: 48000,
  ramBudgetGb: 8,
};

test('Processing Profiles: Natural / Transparent (#1 default) vs Balanced / Studio (#2)', () => {
  const defaultSpec = resolveProcessingProfile(undefined);
  assert.equal(defaultSpec.id, 'natural-transparent');
  assert.equal(defaultSpec.priorityRank, 1);
  assert.equal(PROCESSING_PROFILES['balanced-studio'].priorityRank, 2);

  const trackBuf = synthesizeDemoTrack('first-light-benchmark', 4, 48000);
  const analysis = analyzeAudioBuffer(trackBuf, { fastMode: false });

  const natPlan = buildMasteringDecisionPlan(analysis, {
    ...BASE_SETTINGS,
    processingProfile: 'natural-transparent',
    preserveCharacterWeight: PROCESSING_PROFILES['natural-transparent'].defaultPreserveCharacterWeight,
  });
  const balPlan = buildMasteringDecisionPlan(analysis, {
    ...BASE_SETTINGS,
    processingProfile: 'balanced-studio',
    preserveCharacterWeight: PROCESSING_PROFILES['balanced-studio'].defaultPreserveCharacterWeight,
  });

  assert.ok(natPlan.fingerprint.includes('PROF[NAT]'), `Expected PROF[NAT] in ${natPlan.fingerprint}`);
  assert.ok(balPlan.fingerprint.includes('PROF[BAL]'), `Expected PROF[BAL] in ${balPlan.fingerprint}`);
  assert.ok(
    natPlan.dspOverrides.limiter.maxGrDb <= balPlan.dspOverrides.limiter.maxGrDb,
    `Natural/Transparent GR cap (${natPlan.dspOverrides.limiter.maxGrDb}) should be <= Balanced/Studio (${balPlan.dspOverrides.limiter.maxGrDb})`
  );
  assert.ok(natPlan.summary.includes('Natural / Transparent'));
  assert.ok(balPlan.summary.includes('Balanced / Studio'));
});

test('Project Persistence (.quantune.json): round-trip save/open, zero binary leaks, corruption rejection & history restore', () => {
  const baseMix = createDefaultMixingControls();
  const mix = {
    ...baseMix,
    volumeDb: -1.5,
    stereoWidth: { ...baseMix.stereoWidth, bypass: false, widthPct: 108 },
  };
  const baseMaster = createDefaultMasteringControls();
  const master = {
    ...baseMaster,
    limiter: { ...baseMaster.limiter, bypass: false, ceilingDbtp: -1.2 },
  };

  const proj = buildQuantuneProjectFile({
    projectName: 'Afro_Club_Mix_v3',
    settings: {
      ...BASE_SETTINGS,
      processingProfile: 'balanced-studio',
      preserveCharacterWeight: 0.55,
      exportSampleRate: 44100,
    },
    disabledRepairModules: new Set(['resonance-removal', '__approve-auto-resonance__']),
    mixingControls: mix,
    masteringControls: master,
    session: null,
    sourceMeta: {
      fileName: 'Afro_Club_Mix_v3.wav',
      sourceFormat: 'wav',
      sourceSha256: 'a'.repeat(64),
      sampleRate: 48000,
      durationSec: 212.5,
    },
    historyCount: 4,
  });

  const json = serializeQuantuneProjectFile(proj);
  assert.ok(!json.includes('__approve-auto-resonance__'), 'Internal flags must not leak into saved project');
  assert.ok(buildSafeProjectFileName(proj.projectName).endsWith('.quantune.json'));

  const parsed = parseQuantuneProjectJson(json);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  assert.equal(parsed.project.projectName, 'Afro_Club_Mix_v3');
  assert.equal(parsed.project.settings.processingProfile, 'balanced-studio');
  assert.equal(parsed.project.settings.exportSampleRate, 44100);
  assert.equal(parsed.project.mixingControls.volumeDb, -1.5);
  assert.equal(parsed.project.mixingControls.stereoWidth.widthPct, 108);
  assert.equal(parsed.project.masteringControls.limiter.ceilingDbtp, -1.2);
  assert.deepEqual(parsed.project.disabledRepairModules, ['resonance-removal']);
  assert.equal(parsed.project.track?.sourceSha256, 'a'.repeat(64));

  // Corruption & schema mismatch checks
  assert.equal(parseQuantuneProjectJson('{bad json').ok, false);
  assert.equal(parseQuantuneProjectJson(JSON.stringify({ schemaVersion: 99, app: 'QUANTUNE AI Audio Engineer' })).ok, false);
  assert.equal(parseQuantuneProjectJson(JSON.stringify({ schemaVersion: 1, app: 'OtherApp' })).ok, false);

  // History Restore check
  const historyRec: ProjectHistoryRecord = {
    id: 'proj_hist_1',
    runId: 'run_123',
    fileName: 'TestTrack.wav',
    sha256Short: 'deadbeef1234',
    genreLabel: 'Afro House',
    beforeLufs: -18,
    afterLufs: -14,
    beforePeak: -2,
    afterPeak: -1.2,
    qcStatus: 'ONAYLANDI',
    rollbacksCount: 0,
    settingsSnapshot: {
      exportSampleRate: 44100,
      strictQcRollback: true,
      referenceMatchEnabled: false,
      preserveCharacterWeight: 0.55,
      loudnessMatchedAB: true,
      genreOverride: 'afro-house',
      processingProfile: 'balanced-studio',
    },
    createdAt: new Date().toISOString(),
  };
  const restored = extractRestorableSettingsFromHistory(historyRec, BASE_SETTINGS);
  assert.equal(restored.processingProfile, 'balanced-studio');
  assert.equal(restored.exportSampleRate, 44100);
  assert.equal(restored.genreOverride, 'afro-house');
  assert.equal(restored.preserveCharacterWeight, 0.55);
});

test('Electron Desktop Project Persistence: path confinement rejects traversal and round-trips .quantune.json', async () => {
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'quantune_proj_dir_'));
  try {
    assert.throws(() => resolveConfinedProjectFilePath(tmpDir, '../escape.quantune.json'));
    assert.throws(() => resolveConfinedProjectFilePath(tmpDir, 'nested/file.quantune.json'));
    assert.throws(() => resolveConfinedProjectFilePath(tmpDir, 'bad.txt'));

    const sampleJson = JSON.stringify({ schemaVersion: 1, app: 'QUANTUNE AI Audio Engineer', projectName: 'DesktopTest' });
    const saved = await saveProjectJsonToDir(tmpDir, 'DesktopTest.quantune.json', sampleJson);
    assert.equal(saved.fileName, 'DesktopTest.quantune.json');
    assert.ok(saved.byteLength > 20);

    const listed = await listProjectFilesInDir(tmpDir);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].fileName, 'DesktopTest.quantune.json');

    const loaded = await loadProjectJsonFromDir(tmpDir, 'DesktopTest.quantune.json');
    assert.equal(loaded.jsonContent, sampleJson);
  } finally {
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Export Upgrade: 5 format specs, TPDF WAV 16-bit, AAC/M4A 256k, and O(1) Streaming Express Server Upload', async () => {
  const caps = detectServerFfmpegCapabilities();
  assert.equal(caps.ffmpegAvailable, true, 'Local ffmpeg required');
  assert.equal(caps.ffprobeAvailable, true, 'Local ffprobe required');
  assert.equal(caps.encoders.aac, true, 'FFmpeg AAC encoder required');

  const names = (['wav24', 'wav16', 'flac', 'mp3', 'aac'] as const).map((format) =>
    buildVerifiedExportFileName({
      sourceFileName: 'StudioMaster.wav',
      format,
      sampleRate: 48000,
      runId: 'run_audit',
      sha256: 'abcdef1234567890',
    })
  );
  assert.equal(new Set(names).size, 5);
  assert.ok(names[4].endsWith('_256kbps_48kHz.m4a'));
  assert.equal(EXPORT_FORMAT_SPECS.aac.mimeType, 'audio/mp4');

  // Synthesize a clean master buffer below -1.2 dBTP
  const trackBuf = synthesizeDemoTrack('first-light-benchmark', 3, 48000);
  const scale = 0.72;
  for (let i = 0; i < trackBuf.left.length; i++) {
    trackBuf.left[i] *= scale;
    trackBuf.right[i] *= scale;
  }
  const wavBytes = encodeWav24Bit(trackBuf, 48000);
  const analysis = analyzeAudioBuffer(trackBuf, { fastMode: false });

  // 1. Direct TPDF 16-bit WAV verification
  const wav16 = await generateAndVerifyRealExportFile({
    inputWavBytes: wavBytes,
    format: 'wav16',
    sampleRate: 44100,
    runId: 'run_tpdf',
    sourceFileName: 'StudioMaster.wav',
    preExportMetrics: analysis,
  });
  assert.equal(wav16.verification.qcApproved, true, `TPDF WAV16 failed: ${wav16.verification.blockReason}`);
  assert.equal(wav16.verification.codecName, 'pcm_s16le');
  assert.equal(wav16.verification.reopened.clippedSamples, 0);

  // 2. Direct AAC / M4A 256 kbps verification
  const aac = await generateAndVerifyRealExportFile({
    inputWavBytes: wavBytes,
    format: 'aac',
    sampleRate: 48000,
    runId: 'run_aac',
    sourceFileName: 'StudioMaster.wav',
    preExportMetrics: analysis,
  });
  assert.equal(aac.verification.qcApproved, true, `AAC M4A failed: ${aac.verification.blockReason}`);
  assert.equal(aac.verification.codecName, 'aac');
  assert.equal(aac.verification.reopened.clippedSamples, 0);
  assert.ok(aac.outputBytes && aac.outputBytes.length > 1024);

  // 3. Live O(1) Streaming HTTP test against embedded Express server
  const server = await createQuantuneServer({
    host: '127.0.0.1',
    port: 0,
    isProd: true,
    quiet: true,
  });
  try {
    const healthRes = await fetch(`${server.url}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as {
      ok: boolean;
      encoders: { aac: boolean; flac: boolean; mp3: boolean; pcm16: boolean; pcm24: boolean };
    };
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.encoders.aac, true);

    const wavSha = await computeStereoBufferSha256(trackBuf);
    assert.equal(wavSha.length, 64);

    // Verify /api/export-verify-wav streaming endpoint
    const verifyRes = await fetch(`${server.url}/api/export-verify-wav?runId=stream_test&sampleRate=48000`, {
      method: 'POST',
      headers: { 'Content-Type': 'audio/wav' },
      body: Buffer.from(wavBytes),
    });
    assert.equal(verifyRes.status, 200);
    const verifyJson = (await verifyRes.json()) as { verified: boolean; headerValid: boolean; byteLength: number };
    assert.equal(verifyJson.verified, true);
    assert.equal(verifyJson.headerValid, true);
    assert.equal(verifyJson.byteLength, wavBytes.byteLength);

    // Verify /api/export-transcode-verify streaming endpoint with AAC
    const aacRes = await fetch(
      `${server.url}/api/export-transcode-verify?format=aac&sampleRate=48000&runId=stream_aac`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'audio/wav',
          'X-Source-File-Name': encodeURIComponent('StudioMaster.wav'),
          'X-Pre-Export-Metrics': encodeURIComponent(
            JSON.stringify({
              integratedLufs: analysis.integratedLufs,
              truePeakDbtp: analysis.truePeakDbtp,
              rmsDb: analysis.rmsDb,
              dynamicRangeDr: analysis.dynamicRangeDr,
              phaseCorrelation: analysis.phaseCorrelation,
              stereoWidth: analysis.stereoWidth,
              bands8: analysis.bands8,
            })
          ),
        },
        body: Buffer.from(wavBytes),
      }
    );
    assert.equal(aacRes.status, 200);
    const verifyHeader = aacRes.headers.get('x-quantune-export-verify');
    assert.ok(verifyHeader, 'Expected X-Quantune-Export-Verify header');
    const meta = JSON.parse(Buffer.from(verifyHeader, 'base64').toString('utf8')) as VerifiedFormatExportResult;
    assert.equal(meta.format, 'aac');
    assert.equal(meta.qcApproved, true);
    assert.equal(meta.verifiedFromDisk, true);
    const outArr = new Uint8Array(await aacRes.arrayBuffer());
    assert.equal(outArr.byteLength, meta.byteLength);
  } finally {
    await server.close();
  }
});
