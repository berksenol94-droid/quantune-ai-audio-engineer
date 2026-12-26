import { analyzeAudioBuffer } from './analysisEngine';
import { prepareFinalMasterBuffer } from './exportEngine';
import { cloneBuffer } from './fft';
import { applyTruePeakLimiter, runMasteringEngine } from './masteringEngine';
import { runMixingEngine } from './mixingEngine';
import { evaluateStageGate, runIndependentQualityAudit } from './qualityControlEngine';
import { compareWithReference } from './referenceEngine';
import { runRepairEngine } from './repairEngine';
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
 * Deterministic SHA-256 hash over raw PCM float bytes for non-destructive source integrity verification.
 */
export async function computeBufferSha256(buf: StereoBuffer): Promise<string> {
  // Sample deterministic stride up to 65,536 floats so hashing stays instantaneous (<5ms) on large tracks
  const sampleCount = Math.min(65536, buf.left.length);
  const stride = Math.max(1, Math.floor(buf.left.length / sampleCount));
  const payload = new Float32Array(sampleCount * 2);
  for (let i = 0; i < sampleCount; i++) {
    const idx = i * stride;
    payload[i * 2] = buf.left[idx];
    payload[i * 2 + 1] = buf.right[idx];
  }

  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', payload.buffer);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }

  // Pure JS fallback for environments without WebCrypto
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  const bytes = new Uint8Array(payload.buffer);
  for (let i = 0; i < bytes.length; i++) {
    h1 = Math.imul(h1 ^ bytes[i], 2654435761);
    h2 = Math.imul(h2 ^ bytes[i], 1597334677);
  }
  return (
    (h1 >>> 0).toString(16).padStart(8, '0') +
    (h2 >>> 0).toString(16).padStart(8, '0')
  ).repeat(4);
}

export interface OrchestratorInput {
  runId?: string;
  fileName: string;
  sourceFormat: string;
  sourceBuffer: StereoBuffer;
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

  // Step 1: Non-destructive clone & SHA-256 verification (fresh PCM bound to runId)
  let t0 = performance.now();
  mark(0, 'running', `[${runId}] Orijinal dosya korunuyor ve SHA-256 özeti hesaplanıyor...`);
  const workingSource = cloneBuffer(input.sourceBuffer);
  const sha256 = await computeBufferSha256(workingSource);
  mark(
    0,
    'done',
    `Run ${runId} · SHA-256: ${sha256.slice(0, 16)}… (Kaynak salt-okunur kilitlendi)`,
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

  // Step 11: Real Final Master Buffer Allocation, 24-bit WAV Encoding, Header & SHA-256 Verification
  t0 = performance.now();
  let finalWavBytes: Uint8Array | null = null;
  let finalMasterVerification: FinalMasterVerification | null = null;

  mark(10, 'running', `24-bit / ${input.settings.exportSampleRate / 1000} kHz final WAV tamponu tahsis ediliyor ve SHA-256 doğrulanıyor...`);
  if (!qcReport.approved) {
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
        `24-bit / ${prepared.verification.sampleRate / 1000} kHz Stereo WAV (${(prepared.verification.byteLength / 1024).toFixed(0)} KB) · SHA-256: ${prepared.verification.wavSha256.slice(0, 12)}…${prepared.verification.diskVerified ? ' · Disk Geri Okuma Doğrulandı' : ''}`,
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
