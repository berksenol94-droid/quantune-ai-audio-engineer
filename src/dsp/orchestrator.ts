import { analyzeAudioBuffer } from './analysisEngine';
import { prepareFinalMasterBuffer } from './exportEngine';
import { cloneBuffer } from './fft';
import { applyTruePeakLimiter, runMasteringEngine } from './masteringEngine';
import { runMixingEngine } from './mixingEngine';
import { evaluateStageGate, runIndependentQualityAudit } from './qualityControlEngine';
import { compareWithReference } from './referenceEngine';
import { runRepairEngine } from './repairEngine';
import { computeBlobSha256, computeStereoBufferSha256 } from './sha256';
import type {
  AnalysisReport,
  EngineSettings,
  FinalMasterVerification,
  PipelineStep,
  ProjectSession,
  ReferenceComparison,
  RollbackEvent,
  StemTrack,
  StepErrorInfo,
  StereoBuffer,
} from './types';

export const PIPELINE_STEP_TITLES = [
  'Dosya Doğrulama & SHA-256 Çalışma Alanı',
  'Teknik Ön Tarama & Ölçüm',
  'Müzikal Karakter & Tür Tespiti',
  'Sorun Tespiti & Hedefli Derin Analiz',
  'Otomatik Düzeltme Planı Oluşturma',
  'Intelligent Audio Repair (DSP)',
  'Professional Mixing Engine',
  'Genre-Aware Mastering Engine',
  'Bağımsız Kalite Kontrol Denetimi',
  'Güvenli Rollback & Doğrulama Kontrolü',
  'Final Master Tamponu Hazırlama',
  'Sonuç Raporu & A/B Eşitleme',
];

export function createInitialPipelineSteps(runId?: string): PipelineStep[] {
  return PIPELINE_STEP_TITLES.map((title, index) => ({
    index: index + 1,
    title,
    status: 'pending',
    detail: 'Bekliyor',
    runId,
  }));
}

export function generateRunId(): string {
  const rand = Math.random().toString(16).slice(2, 8);
  return `run_${Date.now().toString(36)}_${rand}`;
}

/**
 * Full-data streaming FIPS 180-4 SHA-256 hash over 100% of PCM stereo samples
 * (fixed ~512 KB chunk window — zero strided skipping, zero non-SHA-256 fallback).
 */
export async function computeBufferSha256(buf: StereoBuffer): Promise<string> {
  return computeStereoBufferSha256(buf);
}

export interface OrchestratorInput {
  runId?: string;
  fileName: string;
  sourceFormat: string;
  sourceBuffer: StereoBuffer;
  /** Expected full PCM SHA-256 of `sourceBuffer` (PCM domain only — never raw MP3/container hash). */
  expectedSourceSha256?: string;
  /** Original read-only uploaded File/Blob when user loaded a real file from disk. */
  sourceFile?: Blob | null;
  /** Expected full raw-file SHA-256 of `sourceFile` (container file domain only). */
  sourceFileSha256?: string;
  settings: EngineSettings;
  disabledRepairModules?: Set<string>;
  stems?: StemTrack[];
  referenceAudio?: { name: string; buffer: StereoBuffer; analysis?: AnalysisReport } | null;
  onStepUpdate?: (steps: PipelineStep[], runId: string) => void;
}

export interface OrchestratorOutput {
  runId: string;
  session: ProjectSession;
  processedBuffer: StereoBuffer;
  finalWavBytes: Uint8Array | null;
  steps: PipelineStep[];
}

const yieldFrame = () => new Promise<void>((resolve) => setTimeout(resolve, 18));

function extractErrorInfo(err: unknown, fallbackFunction: string): StepErrorInfo {
  if (err instanceof Error) {
    const stack = err.stack || `${err.name}: ${err.message}`;
    const firstFrame = stack
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.startsWith('at '));
    const parsedFn = firstFrame ? firstFrame.replace(/^at\s+/, '').split(/\s+/)[0] : fallbackFunction;
    return {
      failedFunction: parsedFn || fallbackFunction,
      errorMessage: err.message || 'Bilinmeyen hata',
      stackTrace: stack,
    };
  }
  const msg = String(err);
  return {
    failedFunction: fallbackFunction,
    errorMessage: msg,
    stackTrace: new Error(msg).stack || msg,
  };
}

/**
 * One-Click Automation Engine: executes the entire 12-step non-destructive studio workflow
 * bound to a unique runId, enforces cumulative 250-500 Hz & independent QC gates,
 * prepares & SHA-256 verifies the final 24-bit Stereo WAV master buffer in Step 11,
 * and never mutates the original source buffer.
 */
export async function runOneClickPipeline(input: OrchestratorInput): Promise<OrchestratorOutput> {
  const runId = input.runId || generateRunId();
  const totalStart = performance.now();
  const steps = createInitialPipelineSteps(runId);
  const emit = () => input.onStepUpdate?.(steps.map((s) => ({ ...s })), runId);

  const mark = (
    idx: number,
    status: PipelineStep['status'],
    detail: string,
    durationMs?: number,
    errorInfo?: StepErrorInfo
  ) => {
    steps[idx] = { ...steps[idx], status, detail, durationMs, runId, errorInfo };
    emit();
  };

  // Step 1: Full-data SHA-256 verification on untouched source BEFORE cloning
  // Raw container File/Blob hash and decoded Float32 PCM hash are tracked in separate domains (never cross-compared).
  let t0 = performance.now();
  mark(0, 'running', `[${runId}] Orijinal verinin tamamı üzerinden akışlı SHA-256 hesaplanıyor...`);
  const [sourceSha256Before, sourceFileSha256Before] = await Promise.all([
    computeBufferSha256(input.sourceBuffer),
    input.sourceFile ? computeBlobSha256(input.sourceFile) : Promise.resolve(undefined),
  ]);
  const workingSource = cloneBuffer(input.sourceBuffer);
  const sha256 = sourceFileSha256Before ?? sourceSha256Before;
  const pcmExpectedMatchBefore =
    !input.expectedSourceSha256 ||
    input.expectedSourceSha256.toLowerCase() === sourceSha256Before.toLowerCase();
  const fileExpectedMatchBefore =
    !sourceFileSha256Before ||
    !input.sourceFileSha256 ||
    input.sourceFileSha256.toLowerCase() === sourceFileSha256Before.toLowerCase();
  const expectedMatchBefore = pcmExpectedMatchBefore && fileExpectedMatchBefore;
  mark(
    0,
    expectedMatchBefore ? 'done' : 'error',
    expectedMatchBefore
      ? `Run ${runId} · Tam SHA-256: ${sha256.slice(0, 16)}… (${input.sourceBuffer.left.length.toLocaleString('tr-TR')} PCM örnek${sourceFileSha256Before ? ' + ham dosya' : ''} doğrulandı)`
      : `SHA-256 UYUŞMAZLIĞI: ${!pcmExpectedMatchBefore ? `PCM Beklenen ${input.expectedSourceSha256?.slice(0, 12)}… != Ölçülen ${sourceSha256Before.slice(0, 12)}…` : `Dosya Beklenen ${input.sourceFileSha256?.slice(0, 12)}… != Ölçülen ${sourceFileSha256Before?.slice(0, 12)}…`}`,
    Math.round(performance.now() - t0)
  );
  await yieldFrame();

  // Step 2: Technical Pre-Scan (deterministic 48-frame FFT grid so Before/After match identically)
  t0 = performance.now();
  mark(1, 'running', 'LUFS, 4x True Peak, Faz ve 8-bant spektrum ölçümü çalışıyor...');
  const beforeAnalysis = analyzeAudioBuffer(workingSource, {
    fastMode: false,
    genreHint: input.settings.genreOverride === 'auto' ? undefined : input.settings.genreOverride,
  });
  mark(
    1,
    'done',
    `${beforeAnalysis.integratedLufs.toFixed(1)} LUFS · ${beforeAnalysis.truePeakDbtp.toFixed(2)} dBTP · Faz ${beforeAnalysis.phaseCorrelation.toFixed(2)}`,
    beforeAnalysis.preScanDurationMs
  );
  await yieldFrame();

  // Step 3: Musical Character & Genre
  t0 = performance.now();
  mark(2, 'running', 'Tür, BPM, ton ve enstrüman profili belirleniyor...');
  const effectiveGenre =
    input.settings.genreOverride === 'auto' ? beforeAnalysis.genre : input.settings.genreOverride;
  mark(
    2,
    'done',
    `${beforeAnalysis.genreLabel} (%${beforeAnalysis.genreConfidence}) · ${beforeAnalysis.bpm} BPM · ${beforeAnalysis.musicalKey}`,
    Math.max(2, Math.round(performance.now() - t0))
  );
  await yieldFrame();

  // Step 4: Targeted Deep Analysis & Issue Detection
  t0 = performance.now();
  mark(3, 'running', 'Rezonans, clipping ve spektral sorunlar taranıyor...');
  mark(
    3,
    'done',
    `${beforeAnalysis.issues.length} teknik sorun · ${beforeAnalysis.resonances.length} rezonans · ${beforeAnalysis.problemSegments.length} riskli kesit`,
    beforeAnalysis.deepScanDurationMs
  );
  await yieldFrame();

  // Step 5: Automatic Repair & Reference Plan
  t0 = performance.now();
  mark(4, 'running', 'Akıllı düzeltme zinciri ve referans hedefleri planlanıyor...');
  let referenceComparison: ReferenceComparison | null = null;
  if (input.settings.referenceMatchEnabled && input.referenceAudio) {
    const refAnalysis =
      input.referenceAudio.analysis ??
      analyzeAudioBuffer(input.referenceAudio.buffer, { fastMode: false });
    referenceComparison = compareWithReference(
      beforeAnalysis,
      refAnalysis,
      input.referenceAudio.name,
      input.settings.referenceStrengthPct
    );
  }
  mark(
    4,
    'done',
    referenceComparison
      ? `Otomatik plan + "${referenceComparison.referenceName}" referans uyumu hazır`
      : 'Parçaya özel koşullu onarım, mixing ve mastering planı oluşturuldu',
    Math.max(2, Math.round(performance.now() - t0))
  );
  await yieldFrame();

  const rollbacks: RollbackEvent[] = [];
  let currentBuf = cloneBuffer(workingSource);
  let currentAnalysis = beforeAnalysis;

  // Step 6: Intelligent Audio Repair (with per-module selective rollback + source baseline guard)
  t0 = performance.now();
  mark(5, 'running', 'Yalnızca gerekli onarım modülleri seçici rollback korumasıyla uygulanıyor...');
  const repairResult = runRepairEngine(
    currentBuf,
    beforeAnalysis,
    input.disabledRepairModules,
    input.settings.strictQcRollback
  );
  rollbacks.push(...repairResult.rollbacks);
  const repairGate = evaluateStageGate(
    'repair',
    currentAnalysis,
    repairResult.buffer,
    input.settings.strictQcRollback,
    beforeAnalysis
  );
  if (repairGate.accepted) {
    currentBuf = repairResult.buffer;
    currentAnalysis = repairGate.candidateAnalysis;
    mark(
      5,
      repairResult.rollbacks.length > 0 ? 'rolled_back' : 'done',
      `${repairResult.activeCount}/14 modül uygulandı${repairResult.rollbacks.length > 0 ? ` · ${repairResult.rollbacks.length} modül seçici geri alındı` : ''}`,
      Math.round(performance.now() - t0)
    );
  } else {
    rollbacks.push({
      stage: 'repair',
      moduleName: 'Repair Stage Gate',
      reason: repairGate.reason,
      restoredMetric: repairGate.restoredMetric,
      timestamp: new Date().toLocaleTimeString('tr-TR'),
    });
    mark(5, 'rolled_back', `Aşama geri alındı: ${repairGate.reason}`, Math.round(performance.now() - t0));
  }
  await yieldFrame();

  // Step 7: Professional Mixing Engine (with per-module selective rollback + source baseline guard)
  t0 = performance.now();
  mark(6, 'running', 'İhtiyaca dayalı mixing ve faz-güvenli stereo kontrolü işleniyor...');
  const mixingResult = runMixingEngine(
    currentBuf,
    currentAnalysis,
    input.stems,
    input.settings.strictQcRollback,
    beforeAnalysis
  );
  rollbacks.push(...mixingResult.rollbacks);
  const mixGate = evaluateStageGate(
    'mixing',
    currentAnalysis,
    mixingResult.buffer,
    input.settings.strictQcRollback,
    beforeAnalysis
  );
  if (mixGate.accepted) {
    currentBuf = mixingResult.buffer;
    currentAnalysis = mixGate.candidateAnalysis;
    mark(
      6,
      mixingResult.rollbacks.length > 0 ? 'rolled_back' : 'done',
      `${mixingResult.activeCount} mixing modülü uygulandı${mixingResult.rollbacks.length > 0 ? ` · ${mixingResult.rollbacks.length} modül seçici geri alındı` : ''}`,
      Math.round(performance.now() - t0)
    );
  } else {
    rollbacks.push({
      stage: 'mixing',
      moduleName: 'Mixing Stage Gate',
      reason: mixGate.reason,
      restoredMetric: mixGate.restoredMetric,
      timestamp: new Date().toLocaleTimeString('tr-TR'),
    });
    mark(6, 'rolled_back', `Aşama geri alındı: ${mixGate.reason}`, Math.round(performance.now() - t0));
  }
  await yieldFrame();

  // Step 8: Genre-Aware Mastering Engine (with per-module selective rollback & adaptive EQ)
  t0 = performance.now();
  mark(7, 'running', 'Adaptif mastering (sabit EQ yok) ve 4x True Peak sınırlama uygulanıyor...');
  const masteringResult = runMasteringEngine(currentBuf, currentAnalysis, {
    genreOverride: effectiveGenre,
    preserveCharacterWeight: input.settings.preserveCharacterWeight,
    referenceComparison,
    strictRollback: input.settings.strictQcRollback,
    baselineAnalysis: beforeAnalysis,
  });
  rollbacks.push(...masteringResult.rollbacks);
  const masterGate = evaluateStageGate(
    'mastering',
    currentAnalysis,
    masteringResult.buffer,
    input.settings.strictQcRollback,
    beforeAnalysis
  );
  if (masterGate.accepted) {
    currentBuf = masteringResult.buffer;
    mark(
      7,
      masteringResult.rollbacks.length > 0 ? 'rolled_back' : 'done',
      `${masteringResult.profile.name} · Kazanç ${masteringResult.appliedGainDb >= 0 ? '+' : ''}${masteringResult.appliedGainDb} dB · Maks GR -${masteringResult.limiterReductionMaxDb} dB`,
      Math.round(performance.now() - t0)
    );
  } else {
    rollbacks.push({
      stage: 'mastering',
      moduleName: 'Mastering Stage Gate',
      reason: masterGate.reason,
      restoredMetric: masterGate.restoredMetric,
      timestamp: new Date().toLocaleTimeString('tr-TR'),
    });
    mark(7, 'rolled_back', `Aşama geri alındı: ${masterGate.reason}`, Math.round(performance.now() - t0));
  }
  await yieldFrame();

  // Step 9: 9-Point Mandatory Independent Quality Control
  t0 = performance.now();
  mark(8, 'running', '9 zorunlu bağımsız kalite kontrolü ve gerçek PCM doğrulaması yapılıyor...');
  const manualGenreHint =
    input.settings.genreOverride === 'auto' ? undefined : input.settings.genreOverride;
  let afterAnalysis = analyzeAudioBuffer(currentBuf, {
    fastMode: false,
    genreHint: manualGenreHint,
  });
  let qcReport = runIndependentQualityAudit(
    beforeAnalysis,
    afterAnalysis,
    rollbacks,
    masteringResult.profile.targetLufs,
    currentBuf
  );
  mark(8, 'done', `Karar: ${qcReport.overallStatus}`, Math.round(performance.now() - t0));
  await yieldFrame();

  // Step 10: Rollback Verification, Safe Recovery & Independent QC Re-Audit
  t0 = performance.now();
  mark(9, 'running', 'Seçici geri alma ve güvenlik kayıtları doğrulanıyor...');
  if (!qcReport.approved && input.settings.strictQcRollback) {
    const failedSummary = qcReport.failedChecks.map((c) => `${c.metric} (${c.afterValue})`).join('; ');
    // Attempt non-destructive transparent recovery directly from untouched workingSource (zero EQ scoop, -1.2 dBTP guard only)
    const recoveredBuf = cloneBuffer(workingSource);
    applyTruePeakLimiter(recoveredBuf, masteringResult.profile.ceilingDbtp);
    const recoveredAnalysis = analyzeAudioBuffer(recoveredBuf, {
      fastMode: false,
      genreHint: manualGenreHint,
    });
    const recoveryRollback: RollbackEvent = {
      stage: 'mastering',
      moduleId: 'qc-safe-recovery',
      moduleName: 'Independent QC Safe Recovery',
      reason: `QC ihlali (${failedSummary}) sonrası kaynak tonu korunarak şeffaf -1.2 dBTP tavan korumasına geri dönüldü ve QC yeniden çalıştırıldı`,
      restoredMetric: qcReport.failedChecks[0]?.metric ?? 'Independent QC',
      timestamp: new Date().toLocaleTimeString('tr-TR'),
    };
    const reAuditRollbacks = [...rollbacks, recoveryRollback];
    const reAuditReport = runIndependentQualityAudit(
      beforeAnalysis,
      recoveredAnalysis,
      reAuditRollbacks,
      masteringResult.profile.targetLufs,
      recoveredBuf
    );

    if (reAuditReport.approved) {
      rollbacks.push(recoveryRollback);
      currentBuf = recoveredBuf;
      afterAnalysis = recoveredAnalysis;
      qcReport = reAuditReport;
      mark(
        9,
        'rolled_back',
        `QC kurtarma uygulandı ve bağımsız QC yeniden çalıştırıldı: ${qcReport.overallStatus}`,
        Math.max(2, Math.round(performance.now() - t0))
      );
    } else {
      mark(
        9,
        'done',
        `Güvenli kurtarma denendi ancak ${qcReport.failedChecks.length} QC kontrolü hâlâ başarısız — dışa aktarım engellendi`,
        Math.max(2, Math.round(performance.now() - t0))
      );
    }
  } else {
    mark(
      9,
      'done',
      rollbacks.length > 0
        ? `${rollbacks.length} seçici geri alma kaydedildi — başarılı modüller korundu`
        : 'Geri alma gerekmedi — tüm modüller kaliteyi korudu/iyileştirdi',
      Math.max(1, Math.round(performance.now() - t0))
    );
  }
  await yieldFrame();

  // Step 11: Post-Processing Source SHA-256 Integrity Check + Real 24-bit WAV Master Verification
  t0 = performance.now();
  let finalWavBytes: Uint8Array | null = null;
  let finalMasterVerification: FinalMasterVerification | null = null;

  mark(
    10,
    'running',
    `Orijinal ses bütünlüğü (tam SHA-256) ve 24-bit / ${input.settings.exportSampleRate / 1000} kHz final WAV doğrulanıyor...`
  );

  // Re-hash 100% of original sourceBuffer (PCM) AND original sourceFile (if present) AFTER full pipeline execution
  const [sourceSha256After, sourceFileSha256After] = await Promise.all([
    computeBufferSha256(input.sourceBuffer),
    input.sourceFile ? computeBlobSha256(input.sourceFile) : Promise.resolve(undefined),
  ]);

  const pcmIntegrityVerified =
    sourceSha256After === sourceSha256Before &&
    (!input.expectedSourceSha256 ||
      sourceSha256After.toLowerCase() === input.expectedSourceSha256.toLowerCase());

  const rawFileIntegrityVerified =
    !sourceFileSha256Before ||
    (sourceFileSha256After === sourceFileSha256Before &&
      (!input.sourceFileSha256 ||
        sourceFileSha256After?.toLowerCase() === input.sourceFileSha256.toLowerCase()));

  const sourceIntegrityVerified = pcmIntegrityVerified && rawFileIntegrityVerified;

  const displayBeforeSha = sourceFileSha256Before ?? sourceSha256Before;
  const displayAfterSha = sourceFileSha256After ?? sourceSha256After;

  const integrityCheckItem = {
    id: 'qc-source-integrity',
    metric: 'Orijinal Dosya Tam SHA-256 Bütünlüğü',
    beforeValue: `${displayBeforeSha.slice(0, 16)}…`,
    afterValue: `${displayAfterSha.slice(0, 16)}…`,
    threshold: 'Birebir Eşit (0 Değişiklik)',
    verdict: sourceIntegrityVerified ? ('passed' as const) : ('failed' as const),
    note: sourceIntegrityVerified
      ? sourceFileSha256Before
        ? 'İşlem öncesi ve sonrası ham orijinal dosya + çözümlenmiş PCM tam SHA-256 özetleri birebir eşleşti; orijinal dosya değiştirilmedi.'
        : 'İşlem öncesi ve sonrası tüm PCM örneklerinin tam SHA-256 özeti birebir eşleşti; orijinal veri değiştirilmedi.'
      : 'KRİTİK: Orijinal kaynak verinin tam SHA-256 özeti işlem öncesi veya beklenen değerle uyuşmuyor — dışa aktarım engellendi.',
  };

  qcReport = {
    ...qcReport,
    checks: [...qcReport.checks, integrityCheckItem],
    failedChecks: sourceIntegrityVerified
      ? qcReport.failedChecks
      : [...qcReport.failedChecks, integrityCheckItem],
    approved: sourceIntegrityVerified ? qcReport.approved : false,
    overallStatus: sourceIntegrityVerified ? qcReport.overallStatus : 'DİKKAT GEREKTİRİR',
    summary: sourceIntegrityVerified
      ? qcReport.summary
      : `KRİTİK SHA-256 Bütünlük Hatası: Orijinal kaynak özet uyuşmazlığı nedeniyle dışa aktarım engellendi.`,
  };

  if (!sourceIntegrityVerified) {
    const mismatchDetail = !rawFileIntegrityVerified
      ? `Ham Dosya SHA-256 (Önce: ${sourceFileSha256Before?.slice(0, 16)}…, Sonra: ${sourceFileSha256After?.slice(0, 16)}…${input.sourceFileSha256 ? `, Beklenen: ${input.sourceFileSha256.slice(0, 16)}…` : ''})`
      : `PCM SHA-256 (Önce: ${sourceSha256Before.slice(0, 16)}…, Sonra: ${sourceSha256After.slice(0, 16)}…${input.expectedSourceSha256 ? `, Beklenen: ${input.expectedSourceSha256.slice(0, 16)}…` : ''})`;
    const hashErr = new Error(`Dışa aktarım engellendi — Orijinal ses ${mismatchDetail} uyuşmazlığı`);
    mark(
      10,
      'error',
      'Dışa aktarım engellendi — Orijinal dosya SHA-256 uyuşmazlığı tespit edildi',
      Math.max(2, Math.round(performance.now() - t0)),
      {
        failedFunction: 'runOneClickPipeline → Step11_SourceSha256IntegrityGate',
        errorMessage: hashErr.message,
        stackTrace: hashErr.stack || hashErr.message,
      }
    );
  } else if (!qcReport.approved) {
    const failedDesc = qcReport.failedChecks
      .map((f) => `${f.metric}: ${f.afterValue} (Eşik: ${f.threshold})`)
      .join(' | ');
    const qcBlockErr = new Error(
      `Dışa aktarım engellendi — ${qcReport.failedChecks.length} zorunlu QC kontrolü başarısız: ${failedDesc}`
    );
    mark(
      10,
      'error',
      `Dışa aktarım engellendi — ${qcReport.failedChecks.length} zorunlu QC kontrolü başarısız`,
      Math.max(2, Math.round(performance.now() - t0)),
      {
        failedFunction: 'runOneClickPipeline → Step11_QcApprovalGate',
        errorMessage: qcBlockErr.message,
        stackTrace: qcBlockErr.stack || qcBlockErr.message,
      }
    );
  } else {
    try {
      const prepared = await prepareFinalMasterBuffer(
        currentBuf,
        input.settings.exportSampleRate,
        runId
      );
      finalWavBytes = prepared.wavBytes;
      finalMasterVerification = prepared.verification;
      mark(
        10,
        'done',
        `Kaynak SHA-256 doğrulandı · 24-bit / ${prepared.verification.sampleRate / 1000} kHz WAV (${(prepared.verification.byteLength / 1024).toFixed(0)} KB) · WAV SHA-256: ${prepared.verification.wavSha256.slice(0, 12)}…${prepared.verification.diskVerified ? ' · Disk Doğrulandı' : ''}`,
        Math.max(2, Math.round(performance.now() - t0))
      );
    } catch (err) {
      const info = extractErrorInfo(err, 'prepareFinalMasterBuffer');
      finalWavBytes = null;
      finalMasterVerification = null;
      // Block export approval if final WAV buffer preparation genuinely failed
      qcReport = {
        ...qcReport,
        approved: false,
        overallStatus: 'DİKKAT GEREKTİRİR',
        summary: `Final Master Tamponu Hazırlama başarısız (${info.failedFunction}): ${info.errorMessage}`,
      };
      mark(
        10,
        'error',
        `HATA [${info.failedFunction}]: ${info.errorMessage}`,
        Math.max(2, Math.round(performance.now() - t0)),
        info
      );
    }
  }
  await yieldFrame();

  // Step 12: Summary Report
  const totalProcessingMs = Math.max(10, Math.round(performance.now() - totalStart));
  mark(
    11,
    'done',
    `Tamamlandı (${(totalProcessingMs / 1000).toFixed(2)} sn) · Run ${runId} · ${beforeAnalysis.integratedLufs.toFixed(1)} -> ${afterAnalysis.integratedLufs.toFixed(1)} LUFS`,
    2
  );

  const session: ProjectSession = {
    id: `proj_${Date.now()}`,
    runId,
    fileName: input.fileName,
    sourceFormat: input.sourceFormat,
    sha256,
    sourceSha256Before,
    sourceSha256After,
    sourceIntegrityVerified,
    sourceFileSha256: sourceFileSha256Before ?? input.sourceFileSha256,
    sourceFileSha256Before,
    sourceFileSha256After,
    sampleRate: currentBuf.sampleRate,
    durationSec: currentBuf.duration,
    createdAt: new Date().toISOString(),
    beforeAnalysis,
    afterAnalysis,
    repairModules: repairResult.modules,
    mixingModules: mixingResult.modules,
    masteringProfile: masteringResult.profile,
    masteringModules: masteringResult.modules,
    characterPreservationPct: masteringResult.characterPreservationPct,
    referenceComparison,
    qcReport,
    finalMasterVerification,
    totalProcessingMs,
  };

  return {
    runId,
    session,
    processedBuffer: currentBuf,
    finalWavBytes,
    steps,
  };
}
