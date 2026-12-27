import {
  analyzeAudioBuffer,
} from './analysisEngine';
import { cloneBuffer } from './fft';
import type {
  AnalysisReport,
  ModuleMetricSnapshot,
  RollbackEvent,
  StereoBuffer,
} from './types';

export function captureModuleMetrics(analysis: AnalysisReport): ModuleMetricSnapshot {
  return {
    integratedLufs: analysis.integratedLufs,
    truePeakDbtp: analysis.truePeakDbtp,
    phaseCorrelation: analysis.phaseCorrelation,
    monoCompatibilityLossDb: analysis.monoCompatibilityLossDb,
    stereoWidth: analysis.stereoWidth,
    dynamicRangeDr: analysis.dynamicRangeDr,
    clippedSamples: analysis.clippedSamples,
    lowMid250_500Db: analysis.bands8.lowMid250_500,
    upperMid2k_6kDb: analysis.bands8.upperMid2k_6k,
    presence6k_12kDb: analysis.bands8.presence6k_12k,
    kickBassRatioDb: analysis.kickBassRatioDb,
  };
}

export interface ModuleGuardResult {
  buffer: StereoBuffer;
  analysis: AnalysisReport;
  beforeMetrics: ModuleMetricSnapshot;
  afterMetrics: ModuleMetricSnapshot;
  accepted: boolean;
  rolledBack: boolean;
  rollbackReason: string | null;
  rollbackEvent: RollbackEvent | null;
}

export interface ModuleGuardPolicy {
  stage: 'repair' | 'mixing' | 'mastering';
  moduleId: string;
  moduleName: string;
  strict: boolean;
  baselineAnalysis?: AnalysisReport; // original untouched source analysis for cumulative drift protection
  allowPhaseDropMax?: number; // default 0.018
  allowLowMidDropMaxDb?: number; // default 0.85 (loudness-normalized)
  allowVocalHarshRiseMaxDb?: number; // default 0.55 (relative to mid)
  allowDrDropMax?: number; // default 1.8
  enforceTruePeakCeiling?: number; // e.g. -1.2 for limiter
}

/**
 * Executes a single DSP module atomically on a cloned buffer, measures real Before/After
 * acoustic metrics, and rolls back ONLY this module if it degrades audio quality—preserving
 * all previously successful modules.
 */
export function runModuleWithSelectiveRollback(
  currentBuf: StereoBuffer,
  currentAnalysis: AnalysisReport,
  policy: ModuleGuardPolicy,
  applyFn: (draft: StereoBuffer) => void
): ModuleGuardResult {
  const beforeMetrics = captureModuleMetrics(currentAnalysis);
  const draft = cloneBuffer(currentBuf);

  applyFn(draft);

  const candidateAnalysis = analyzeAudioBuffer(draft, {
    fastMode: true,
    genreHint: currentAnalysis.genre,
  });
  const afterMetrics = captureModuleMetrics(candidateAnalysis);

  const maxPhaseDrop = policy.allowPhaseDropMax ?? (policy.strict ? 0.018 : 0.045);
  const maxLowMidDrop = policy.allowLowMidDropMaxDb ?? 0.85;
  const maxVocalRise = policy.allowVocalHarshRiseMaxDb ?? 0.6;
  const maxDrDrop = policy.allowDrDropMax ?? (policy.strict ? 1.8 : 2.8);

  let rejectReason: string | null = null;
  let restoredMetric = 'None';

  // 1. Signal integrity (NaN / Inf / sudden silence)
  if (!Number.isFinite(candidateAnalysis.integratedLufs) || candidateAnalysis.integratedLufs <= -68) {
    rejectReason = `${policy.moduleName} geçersiz/sessiz sinyal üretti`;
    restoredMetric = 'Signal Integrity';
  }

  // 2. Phase correlation regression guard (explicitly prevents 0.786 -> 0.756 regressions!)
  if (!rejectReason) {
    const phaseDrop = beforeMetrics.phaseCorrelation - afterMetrics.phaseCorrelation;
    if (
      afterMetrics.phaseCorrelation < 0.08 ||
      (beforeMetrics.phaseCorrelation >= 0.5 && phaseDrop > maxPhaseDrop)
    ) {
      rejectReason = `${policy.moduleName} faz korelasyonunu düşürdü (${beforeMetrics.phaseCorrelation.toFixed(3)} -> ${afterMetrics.phaseCorrelation.toFixed(3)})`;
      restoredMetric = 'Phase Correlation';
    }
  }

  // 3. Clipping regression guard
  if (!rejectReason && policy.stage !== 'mastering') {
    if (afterMetrics.clippedSamples > beforeMetrics.clippedSamples + 12) {
      rejectReason = `${policy.moduleName} clipping sayısını artırdı (${beforeMetrics.clippedSamples} -> ${afterMetrics.clippedSamples})`;
      restoredMetric = 'Clipping';
    }
  }

  // 4. 250-500 Hz tonal body protection (BOTH single-module loudness-normalized shift AND cumulative vs original source!)
  if (!rejectReason) {
    const stepLufsShift = candidateAnalysis.integratedLufs - currentAnalysis.integratedLufs;
    const stepLowMidNormDelta =
      (candidateAnalysis.bands8.lowMid250_500 - currentAnalysis.bands8.lowMid250_500) - stepLufsShift;
    const stepLowMidLoss = -stepLowMidNormDelta;

    const baseline = policy.baselineAnalysis ?? currentAnalysis;
    const baselineMud = baseline.bands8.lowMid250_500 - baseline.bands8.mid500_2k;
    const cumLufsShift = candidateAnalysis.integratedLufs - baseline.integratedLufs;
    const cumLowMidNormDelta =
      (candidateAnalysis.bands8.lowMid250_500 - baseline.bands8.lowMid250_500) - cumLufsShift;
    const cumLowMidLoss = -cumLowMidNormDelta;

    const maxAllowedCumulative = baselineMud > 7.0 ? 1.5 : 0.95;
    const maxAllowedStep =
      baselineMud > 7.0
        ? Math.min(maxAllowedCumulative, Math.max(maxLowMidDrop, 1.35))
        : maxLowMidDrop;
    const stepExceeded = stepLowMidLoss > maxAllowedStep;
    const cumExceeded = cumLowMidLoss > maxAllowedCumulative;
    if (stepExceeded || cumExceeded) {
      rejectReason = cumExceeded
        ? `${policy.moduleName} 250–500 Hz gövde enerjisini gereksiz düşürdü (kümülatif -${cumLowMidLoss.toFixed(2)} dB, limit ≤ ${maxAllowedCumulative.toFixed(2)} dB)`
        : `${policy.moduleName} 250–500 Hz gövde enerjisini tek adımda aşırı düşürdü (adım -${stepLowMidLoss.toFixed(2)} dB, limit ≤ ${maxAllowedStep.toFixed(2)} dB)`;
      restoredMetric = '250–500 Hz Balance';
    }
  }

  // 5. Vocal naturalness / high-frequency harshness guard (loudness-normalized)
  if (!rejectReason && currentAnalysis.vocalDetected) {
    const beforeHighRel = currentAnalysis.bands8.presence6k_12k - currentAnalysis.bands8.mid500_2k;
    const afterHighRel = candidateAnalysis.bands8.presence6k_12k - candidateAnalysis.bands8.mid500_2k;
    const highRise = afterHighRel - beforeHighRel;
    if (beforeHighRel > -8.0 && highRise > maxVocalRise) {
      rejectReason = `${policy.moduleName} 6–12 kHz bölgesinde vokal sertliği artışı oluşturdu (+${highRise.toFixed(2)} dB)`;
      restoredMetric = 'Vocal Naturalness';
    }
  }

  // 6. Dynamic Range over-compression guard (both per-module and cumulative vs original source baseline)
  if (!rejectReason) {
    const drDrop = beforeMetrics.dynamicRangeDr - afterMetrics.dynamicRangeDr;
    const baseline = policy.baselineAnalysis ?? currentAnalysis;
    const cumDrDrop = baseline.dynamicRangeDr - afterMetrics.dynamicRangeDr;
    if (drDrop > maxDrDrop || cumDrDrop > maxDrDrop || (afterMetrics.dynamicRangeDr < 6.0 && drDrop > 1.0)) {
      rejectReason = `${policy.moduleName} dinamik aralığı aşırı sıkıştırdı (DR ${baseline.dynamicRangeDr.toFixed(1)} -> ${afterMetrics.dynamicRangeDr.toFixed(1)}, kümülatif kayıp ${cumDrDrop.toFixed(1)} DR > limit ${maxDrDrop.toFixed(1)} DR)`;
      restoredMetric = 'Dynamic Range';
    }
  }

  // 7. True peak ceiling guard (for limiter / mastering output — 4x oversampled <= -1.2 dBTP)
  if (!rejectReason && policy.enforceTruePeakCeiling !== undefined) {
    if (afterMetrics.truePeakDbtp > policy.enforceTruePeakCeiling) {
      rejectReason = `${policy.moduleName} 4x True Peak tavanını aştı (${afterMetrics.truePeakDbtp.toFixed(2)} dBTP > ${policy.enforceTruePeakCeiling.toFixed(2)} dBTP)`;
      restoredMetric = 'True Peak (dBTP)';
    }
  }

  if (rejectReason) {
    const event: RollbackEvent = {
      stage: policy.stage,
      moduleId: policy.moduleId,
      moduleName: policy.moduleName,
      reason: rejectReason,
      restoredMetric,
      beforeSummary: `Faz ${beforeMetrics.phaseCorrelation.toFixed(3)} · LUFS ${beforeMetrics.integratedLufs.toFixed(1)} · Peak ${beforeMetrics.truePeakDbtp.toFixed(2)} dBTP · DR ${beforeMetrics.dynamicRangeDr.toFixed(1)}`,
      rejectedSummary: `Faz ${afterMetrics.phaseCorrelation.toFixed(3)} · LUFS ${afterMetrics.integratedLufs.toFixed(1)} · Peak ${afterMetrics.truePeakDbtp.toFixed(2)} dBTP · DR ${afterMetrics.dynamicRangeDr.toFixed(1)}`,
      timestamp: new Date().toLocaleTimeString('tr-TR'),
    };
    return {
      buffer: currentBuf,
      analysis: currentAnalysis,
      beforeMetrics,
      afterMetrics,
      accepted: false,
      rolledBack: true,
      rollbackReason: rejectReason,
      rollbackEvent: event,
    };
  }

  return {
    buffer: draft,
    analysis: candidateAnalysis,
    beforeMetrics,
    afterMetrics,
    accepted: true,
    rolledBack: false,
    rollbackReason: null,
    rollbackEvent: null,
  };
}
