import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deriveSignalChainStages,
  deriveWorkflowStage,
  formatDurationLabel,
} from './signalChain';
import { createInitialPipelineSteps } from '../dsp/orchestrator';
import type { AnalysisReport, ModuleExecutionLog, ProjectSession } from '../dsp/types';

function makeMockAnalysis(overrides: Partial<AnalysisReport> = {}): AnalysisReport {
  return {
    genre: 'deep-house',
    genreLabel: 'Deep House',
    genreConfidence: 88,
    genreEvidence: 'test',
    genreScores: [],
    genreFeatures: {
      bpmRhythmScore: 80,
      kickBassCharacter: 'tight',
      percussionDensity: 70,
      offbeatGrooveRatio: 65,
      hijazModalIndex: 10,
      vocalInstrumentCue: 'instrumental',
      stereoCharacter: 'balanced',
    },
    bpm: 122,
    musicalKey: 'A Minor',
    vocalDetected: false,
    vocalPresence: 12,
    instruments: ['Kick', 'Sub Bass'],
    spectralBalanceScore: 84,
    spectralCentroidHz: 1850,
    kickBassRatioDb: 1.2,
    midrangeClarityDb: 0.4,
    highFreqBrightnessDb: -0.6,
    vocalHarshnessIndexDb: -2.1,
    stereoWidth: 38,
    phaseCorrelation: 0.85,
    lowEndPhaseCorrelation: 0.96,
    monoCompatibility: 'Uygun',
    monoCompatibilityLossDb: 0.4,
    lrBalanceDb: 0.0,
    integratedLufs: -14.0,
    truePeakDbtp: -1.25,
    loudnessRangeLu: 6.2,
    crestFactorDb: 9.8,
    dynamicRangeDr: 8.5,
    rmsDb: -15.4,
    clippedSamples: 0,
    clippingRatioPct: 0,
    distortionEstimatePct: 0.1,
    noiseFloorDb: -74,
    transientPunchScore: 76,
    grooveStabilityScore: 82,
    spectrumDb: [],
    spectrumFreqs: [],
    bands: {
      sub: -18,
      bass: -16,
      lowMid: -19,
      mid: -20,
      upperMid: -22,
      high: -27,
    },
    bands8: {
      sub20_60: -18,
      bass60_120: -16,
      upperBass120_250: -18,
      lowMid250_500: -19,
      mid500_2k: -20,
      upperMid2k_6k: -22,
      presence6k_12k: -25,
      air12k_20k: -30,
    },
    resonances: [],
    issues: [],
    problemSegments: [],
    preScanDurationMs: 42,
    deepScanDurationMs: 118,
    lufsStandard: 'ITU-R BS.1770-4',
    truePeakMethod: '4x Oversampling',
    ...overrides,
  };
}

function makeMockSession(overrides: Partial<ProjectSession> = {}): ProjectSession {
  const before = makeMockAnalysis({ integratedLufs: -18.5, truePeakDbtp: -3.2 });
  const after = makeMockAnalysis({ integratedLufs: -14.0, truePeakDbtp: -1.24 });
  const mod = (partial: Partial<ModuleExecutionLog>): ModuleExecutionLog => ({
    id: 'm1',
    name: 'Test Mod',
    stage: 'repair',
    active: true,
    reason: 'Measured issue',
    parameters: 'default',
    impactSummary: 'ok',
    ...partial,
  });

  return {
    id: 'sess_1',
    runId: 'run_1',
    fileName: 'track.wav',
    sourceFormat: 'wav',
    sha256: 'abc123',
    sourceSha256Before: 'abc123',
    sourceSha256After: 'abc123',
    sourceIntegrityVerified: true,
    createdAt: new Date().toISOString(),
    durationSec: 6.0,
    sampleRate: 44100,
    beforeAnalysis: before,
    afterAnalysis: after,
    finalMeasurementsSource: 'exported-wav',
    repairModules: [mod({ id: 'r1', stage: 'repair', active: true })],
    mixingModules: [mod({ id: 'x1', stage: 'mixing', active: true })],
    masteringModules: [mod({ id: 'ms1', stage: 'mastering', active: true })],
    masteringProfile: {
      id: 'deep-house',
      name: 'Deep House Adaptive Master',
      targetLufs: -14,
      ceilingDbtp: -1.2,
      subWeightDb: 0.5,
      bassPunchDb: 0.3,
      lowMidCleanDb: -0.4,
      presenceDb: 0.2,
      airShelfDb: 0.2,
      stereoWidthTarget: 36,
      harmonicDrive: 0.15,
      glueRatio: 1.6,
      characterNote: 'warm',
    },
    qcReport: {
      approved: true,
      overallStatus: 'ONAYLANDI',
      loudnessMatchedNote: 'ok',
      audioVerificationPassed: true,
      checks: [
        {
          id: 'c1',
          metric: 'LUFS',
          beforeValue: '-18.5',
          afterValue: '-14.0',
          threshold: '-14.0 ±1.0',
          verdict: 'passed',
          note: 'ok',
        },
      ],
      failedChecks: [],
      bandDeltas: [],
      rollbacks: [],
      rollbackDiagnosis: 'none',
      summary: '9/9 QC onaylı',
    },
    referenceComparison: null,
    characterPreservationPct: 94,
    totalProcessingMs: 1840,
    ...overrides,
  };
}

test('1. Empty state marks all 6 Signal Chain stages as pending and workflow at step 1/4', () => {
  const steps = createInitialPipelineSteps();
  const nodes = deriveSignalChainStages({
    hasSource: false,
    isLoadingSource: false,
    isProcessing: false,
    previewAnalysis: null,
    session: null,
    pipelineSteps: steps,
    canExport: false,
    lastExportFormat: null,
  });

  assert.equal(nodes.length, 6);
  assert.deepEqual(
    nodes.map((n) => n.id),
    ['analysis', 'repair', 'mixing', 'mastering', 'qc', 'export']
  );
  for (const n of nodes) {
    assert.equal(n.status, 'pending');
  }

  const wf = deriveWorkflowStage({
    hasSource: false,
    isLoadingSource: false,
    isProcessing: false,
    previewAnalysis: null,
    session: null,
    pipelineSteps: steps,
    canExport: false,
    lastExportFormat: null,
  });
  assert.equal(wf.phase, 'upload');
  assert.equal(wf.progressPct, 0);
});

test('2. Loaded source with pre-scan marks Analysis active and workflow ready (2/4)', () => {
  const steps = createInitialPipelineSteps();
  const preview = makeMockAnalysis({ bpm: 124, genreLabel: 'Afro House' });
  const nodes = deriveSignalChainStages({
    hasSource: true,
    isLoadingSource: false,
    isProcessing: false,
    previewAnalysis: preview,
    session: null,
    pipelineSteps: steps,
    canExport: false,
    lastExportFormat: null,
  });

  assert.equal(nodes[0].status, 'active');
  assert.match(nodes[0].summary, /Afro House/);
  assert.equal(nodes[1].status, 'pending');

  const wf = deriveWorkflowStage({
    hasSource: true,
    isLoadingSource: false,
    isProcessing: false,
    previewAnalysis: preview,
    session: null,
    pipelineSteps: steps,
    canExport: false,
    lastExportFormat: null,
  });
  assert.equal(wf.phase, 'ready');
});

test('3. Live processing step 7 marks Mixing active and computes accurate progress percentage', () => {
  const steps = createInitialPipelineSteps().map((s) => {
    if (s.index <= 6) return { ...s, status: 'done' as const };
    if (s.index === 7) return { ...s, status: 'running' as const, detail: 'Kick & Bass ayrıştırma' };
    return s;
  });

  const nodes = deriveSignalChainStages({
    hasSource: true,
    isLoadingSource: false,
    isProcessing: true,
    previewAnalysis: makeMockAnalysis(),
    session: null,
    pipelineSteps: steps,
    canExport: false,
    lastExportFormat: null,
  });

  assert.equal(nodes[0].status, 'completed');
  assert.equal(nodes[1].status, 'completed');
  assert.equal(nodes[2].status, 'active');
  assert.equal(nodes[3].status, 'pending');

  const wf = deriveWorkflowStage({
    hasSource: true,
    isLoadingSource: false,
    isProcessing: true,
    previewAnalysis: makeMockAnalysis(),
    session: null,
    pipelineSteps: steps,
    canExport: false,
    lastExportFormat: null,
  });
  assert.equal(wf.phase, 'processing');
  assert.equal(wf.progressPct, 50);
});

test('4. Clean audio with 0 active Repair modules marks Repair explicitly as skipped', () => {
  const steps = createInitialPipelineSteps().map((s) => ({ ...s, status: 'done' as const }));
  const session = makeMockSession({
    repairModules: [
      {
        id: 'r1',
        name: 'De-Clip',
        stage: 'repair',
        active: false,
        reason: 'Clipping yok',
        parameters: 'bypass',
        impactSummary: 'bypass',
      },
    ],
  });

  const nodes = deriveSignalChainStages({
    hasSource: true,
    isLoadingSource: false,
    isProcessing: false,
    previewAnalysis: session.beforeAnalysis,
    session,
    pipelineSteps: steps,
    canExport: true,
    lastExportFormat: null,
  });

  assert.equal(nodes[0].status, 'completed');
  assert.equal(nodes[1].status, 'skipped');
  assert.equal(nodes[1].statusLabel, 'Atlandı');
  assert.equal(nodes[2].status, 'completed');
  assert.equal(nodes[3].status, 'completed');
  assert.equal(nodes[4].status, 'completed');
  assert.equal(nodes[5].status, 'active'); // Ready for export
});

test('5. Failed QC blocks Export and marks both QC and Export as error', () => {
  const steps = createInitialPipelineSteps().map((s) => ({ ...s, status: 'done' as const }));
  const session = makeMockSession({
    qcReport: {
      approved: false,
      overallStatus: 'DİKKAT GEREKTİRİR',
      loudnessMatchedNote: 'fail',
      audioVerificationPassed: false,
      checks: [
        {
          id: 'tp',
          metric: 'True Peak',
          beforeValue: '-1.0',
          afterValue: '+0.2 dBTP',
          threshold: '<= -1.0 dBTP',
          verdict: 'failed',
          note: 'Ceiling exceeded',
        },
      ],
      failedChecks: [
        {
          id: 'tp',
          metric: 'True Peak',
          beforeValue: '-1.0',
          afterValue: '+0.2 dBTP',
          threshold: '<= -1.0 dBTP',
          verdict: 'failed',
          note: 'Ceiling exceeded',
        },
      ],
      bandDeltas: [],
      rollbacks: [],
      rollbackDiagnosis: 'failed',
      summary: '1 zorunlu kontrol başarısız',
    },
  });

  const nodes = deriveSignalChainStages({
    hasSource: true,
    isLoadingSource: false,
    isProcessing: false,
    previewAnalysis: session.beforeAnalysis,
    session,
    pipelineSteps: steps,
    canExport: false,
    lastExportFormat: null,
  });

  assert.equal(nodes[4].status, 'error');
  assert.equal(nodes[5].status, 'error');
  assert.equal(nodes[5].statusLabel, 'Engellendi');

  const wf = deriveWorkflowStage({
    hasSource: true,
    isLoadingSource: false,
    isProcessing: false,
    previewAnalysis: session.beforeAnalysis,
    session,
    pipelineSteps: steps,
    canExport: false,
    lastExportFormat: null,
  });
  assert.equal(wf.phase, 'blocked');
});

test('6. Selective module rollback marks stage warning and exported format marks Export completed', () => {
  const steps = createInitialPipelineSteps().map((s) => ({ ...s, status: 'done' as const }));
  const session = makeMockSession({
    repairModules: [
      {
        id: 'r1',
        name: 'De-Esser',
        stage: 'repair',
        active: false,
        rolledBack: true,
        rollbackReason: 'Harshness delta',
        reason: 'triggered',
        parameters: '6.8 kHz',
        impactSummary: 'rolled back',
      },
    ],
    qcReport: {
      ...makeMockSession().qcReport,
      overallStatus: 'GERİ ALINDI VE ONAYLANDI',
      rollbacks: [
        {
          stage: 'repair',
          moduleName: 'De-Esser',
          reason: 'Harshness delta',
          restoredMetric: 'Presence 6-12 kHz',
          timestamp: '12:00:00',
        },
      ],
    },
  });

  const nodes = deriveSignalChainStages({
    hasSource: true,
    isLoadingSource: false,
    isProcessing: false,
    previewAnalysis: session.beforeAnalysis,
    session,
    pipelineSteps: steps,
    canExport: true,
    lastExportFormat: 'wav',
  });

  assert.equal(nodes[1].status, 'warning');
  assert.equal(nodes[4].status, 'warning');
  assert.equal(nodes[5].status, 'completed');
  assert.equal(nodes[5].summary, 'WAV oluşturuldu');
});

test('7. Pipeline step error propagates cleanly to stage error and workflow error', () => {
  const steps = createInitialPipelineSteps().map((s) =>
    s.index === 8
      ? {
          ...s,
          status: 'error' as const,
          errorInfo: {
            failedFunction: 'runMasteringEngine',
            errorMessage: 'Buffer nan detected',
            stackTrace: 'Error: ...',
          },
        }
      : s
  );

  const nodes = deriveSignalChainStages({
    hasSource: true,
    isLoadingSource: false,
    isProcessing: false,
    previewAnalysis: makeMockAnalysis(),
    session: null,
    pipelineSteps: steps,
    canExport: false,
    lastExportFormat: null,
  });

  assert.equal(nodes[3].status, 'error');
  assert.equal(nodes[3].summary, 'runMasteringEngine');

  const wf = deriveWorkflowStage({
    hasSource: true,
    isLoadingSource: false,
    isProcessing: false,
    previewAnalysis: makeMockAnalysis(),
    session: null,
    pipelineSteps: steps,
    canExport: false,
    lastExportFormat: null,
  });
  assert.equal(wf.phase, 'error');
  assert.match(wf.stepLabel, /8\/12/);
});

test('8. formatDurationLabel formats milliseconds and seconds cleanly', () => {
  assert.equal(formatDurationLabel(null), '—');
  assert.equal(formatDurationLabel(248.4), '248 ms');
  assert.equal(formatDurationLabel(2345), '2.35 sn');
});
