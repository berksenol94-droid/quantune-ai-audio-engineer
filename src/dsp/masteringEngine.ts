import {
  applyStereoBiquad,
  clamp,
  cloneBuffer,
  dbToLinear,
  designBiquad,
  evaluateSampleTruePeak4x,
  linearToDb,
  measureLufsAndLra,
  measureTruePeakDbtp,
} from './fft';
import { analyzeAudioBuffer } from './analysisEngine';
import {
  getMasteringProfile,
  MASTERING_QUALITY_POLICY,
  resolveProcessingProfile,
  UNIFIED_MASTERING_PROFILES,
} from './masteringProfiles';
import { captureModuleMetrics, runModuleWithSelectiveRollback } from './moduleGuard';
import { monoMakerBelowHz } from './repairEngine';
import {
  applyMasteringUserControls,
  hasActiveMasteringUserControls,
  type MasteringControlsState,
} from './studioControls';
import type {
  AnalysisReport,
  GenreId,
  MasteringDecisionPlan,
  MasteringProfile,
  MasteringResult,
  ModuleExecutionLog,
  ProcessingProfileId,
  ReferenceComparison,
  RollbackEvent,
  StereoBuffer,
} from './types';

export { MASTERING_QUALITY_POLICY };
export const MASTERING_PROFILES: Record<GenreId, MasteringProfile> = UNIFIED_MASTERING_PROFILES;

/**
 * Lookahead Brickwall True-Peak Limiter with O(n) exact per-sample sliding-window maximum
 * (zero skipped transients) and localized 4x BS.1770-4 True Peak envelope attenuation
 * (never scales down the entire track for a single inter-sample peak).
 */
export function applyTruePeakLimiter(
  buf: StereoBuffer,
  ceilingDbtp = -1.2
): { maxGainReductionDb: number } {
  const ceilingLin = dbToLinear(ceilingDbtp - 0.14);
  const lookahead = Math.max(20, Math.round(buf.sampleRate * 0.003));
  const releaseCoeff = Math.exp(-1 / (buf.sampleRate * 0.085));
  const n = buf.left.length;
  if (n === 0) return { maxGainReductionDb: 0 };

  let gain = 1.0;
  let minGain = 1.0;

  // O(n) exact sliding-window maximum over [i, min(n-1, i+lookahead)] using a circular monotonic deque.
  // Inspects EVERY sample (j += 1) without allocating a full-track peak array (~2 KB total).
  const dequeCap = lookahead + 4;
  const dqIdx = new Int32Array(dequeCap);
  const dqVal = new Float32Array(dequeCap);
  let head = 0;
  let tail = 0;
  let pushedEnd = -1;

  const pushSample = (idx: number) => {
    const p = Math.max(Math.abs(buf.left[idx]), Math.abs(buf.right[idx]));
    while (tail !== head) {
      const prevPos = (tail - 1 + dequeCap) % dequeCap;
      if (dqVal[prevPos] <= p) {
        tail = prevPos;
      } else {
        break;
      }
    }
    dqIdx[tail] = idx;
    dqVal[tail] = p;
    tail = (tail + 1) % dequeCap;
  };

  for (let i = 0; i < n; i++) {
    const winEnd = Math.min(n - 1, i + lookahead);
    while (pushedEnd < winEnd) {
      pushedEnd++;
      pushSample(pushedEnd);
    }
    while (head !== tail && dqIdx[head] < i) {
      head = (head + 1) % dequeCap;
    }

    const maxWin = head !== tail ? dqVal[head] : Math.max(Math.abs(buf.left[i]), Math.abs(buf.right[i]));
    const targetGain = maxWin > ceilingLin ? ceilingLin / maxWin : 1.0;
    if (targetGain < gain) {
      gain = gain * 0.3 + targetGain * 0.7;
    } else {
      gain = releaseCoeff * gain + (1 - releaseCoeff) * targetGain;
    }
    if (gain < minGain) minGain = gain;
    buf.left[i] *= gain;
    buf.right[i] *= gain;
  }

  // Localized 4x BS.1770-4 True Peak guard: applies smooth local gain dip ONLY around samples
  // where 4x oversampled True Peak exceeds ceilingDbtp — preserves full-track integrated LUFS!
  const tpCeilingLin = dbToLinear(ceilingDbtp - 0.06);
  const localHalfWin = Math.max(24, Math.round(buf.sampleRate * 0.002));
  const localRelCoeff = Math.exp(-1 / (buf.sampleRate * 0.025));

  for (let pass = 0; pass < 3; pass++) {
    let anyExceeded = false;
    let locGain = 1.0;

    for (let i = 0; i < n; i++) {
      const rawPeak = Math.max(Math.abs(buf.left[i]), Math.abs(buf.right[i]));
      let localTp = rawPeak;
      // Only run 12-tap FIR evaluation when sample neighborhood is close to ceiling
      if (rawPeak > tpCeilingLin * 0.7) {
        localTp = Math.max(
          evaluateSampleTruePeak4x(buf.left, i),
          evaluateSampleTruePeak4x(buf.right, i)
        );
      }

      if (localTp > tpCeilingLin) {
        anyExceeded = true;
        const neededGain = (tpCeilingLin / localTp) * 0.992;
        if (neededGain < locGain) {
          // Smooth pre-dip over short lookback window so no click is introduced
          const backStart = Math.max(0, i - localHalfWin);
          const span = Math.max(1, i - backStart);
          for (let b = backStart; b < i; b++) {
            const alpha = (b - backStart + 1) / span;
            const rampGain = 1 - alpha * (1 - neededGain);
            buf.left[b] *= rampGain;
            buf.right[b] *= rampGain;
          }
          locGain = neededGain;
        }
      } else if (locGain < 0.9999) {
        locGain = localRelCoeff * locGain + (1 - localRelCoeff) * 1.0;
        if (locGain > 0.9999) locGain = 1.0;
      }

      if (locGain < 1.0) {
        if (locGain < minGain) minGain = locGain;
        buf.left[i] *= locGain;
        buf.right[i] *= locGain;
      }
    }

    if (!anyExceeded) break;
  }

  // Final safety clamp strictly at ceiling margin (protects edge samples 0..4 and n-6..n-1)
  const hardCeiling = dbToLinear(ceilingDbtp - 0.08);
  for (let i = 0; i < n; i++) {
    if (Math.abs(buf.left[i]) > hardCeiling) {
      buf.left[i] = Math.sign(buf.left[i]) * hardCeiling;
    }
    if (Math.abs(buf.right[i]) > hardCeiling) {
      buf.right[i] = Math.sign(buf.right[i]) * hardCeiling;
    }
  }

  return {
    maxGainReductionDb: Number(Math.abs(linearToDb(minGain)).toFixed(2)),
  };
}

/**
 * Genre-Aware Mastering Engine (Zero Fixed EQ Curves + Selective Per-Module Rollback):
 * - Computes every EQ adjustment strictly from the track's measured 8-band spectral need.
 * - Never scoops 250-500 Hz if balanced, never boosts highs into vocal harshness.
 * - Never widens stereo unnecessarily; improves low-end mono phase compatibility instead.
 * - Dynamically protects Dynamic Range (bounds limiter gain reduction instead of crushing loudness).
 */
export function runMasteringEngine(
  source: StereoBuffer,
  initialAnalysis: AnalysisReport,
  options: {
    genreOverride: GenreId | 'auto';
    preserveCharacterWeight: number;
    referenceComparison?: ReferenceComparison | null;
    strictRollback?: boolean;
    baselineAnalysis?: AnalysisReport;
    decisionPlan?: MasteringDecisionPlan | null;
    userControls?: MasteringControlsState | null;
    processingProfile?: ProcessingProfileId;
  }
): MasteringResult {
  let currentBuf = cloneBuffer(source);
  let currentAnalysis = initialAnalysis;
  const sourceBaseline = options.baselineAnalysis ?? initialAnalysis;
  const strict = options.strictRollback ?? true;
  const genre: GenreId =
    options.genreOverride === 'auto' ? currentAnalysis.genre : options.genreOverride;
  const profile = getMasteringProfile(genre);
  const tuning = profile.adaptive;
  const procProfile = resolveProcessingProfile(options.processingProfile);
  const modules: ModuleExecutionLog[] = [];
  const rollbacks: RollbackEvent[] = [];

  const adapt = clamp(
    (1.1 - options.preserveCharacterWeight * 0.65) * procProfile.adaptationScale,
    0.25,
    0.95
  );

  const pushBypass = (id: string, name: string, reason: string) => {
    const snap = captureModuleMetrics(currentAnalysis);
    modules.push({
      id,
      name,
      stage: 'mastering',
      active: false,
      rolledBack: false,
      reason,
      parameters: 'Bypass',
      impactSummary: 'Parça dengesi korundu — gereksiz işlem uygulanmadı',
      beforeMetrics: snap,
      afterMetrics: snap,
    });
  };

  const runGuarded = (
    id: string,
    name: string,
    reason: string,
    parameters: string,
    impactSummary: string,
    applyFn: (draft: StereoBuffer) => void,
    extraPolicy?: { enforceTruePeakCeiling?: number; allowDrDropMax?: number }
  ) => {
    const res = runModuleWithSelectiveRollback(
      currentBuf,
      currentAnalysis,
      {
        stage: 'mastering',
        moduleId: id,
        moduleName: name,
        strict,
        baselineAnalysis: sourceBaseline,
        ...extraPolicy,
      },
      applyFn
    );
    if (res.accepted) {
      currentBuf = res.buffer;
      currentAnalysis = res.analysis;
      modules.push({
        id,
        name,
        stage: 'mastering',
        active: true,
        rolledBack: false,
        reason,
        parameters,
        impactSummary,
        beforeMetrics: res.beforeMetrics,
        afterMetrics: res.afterMetrics,
      });
    } else {
      if (res.rollbackEvent) rollbacks.push(res.rollbackEvent);
      modules.push({
        id,
        name,
        stage: 'mastering',
        active: false,
        rolledBack: true,
        rollbackReason: res.rollbackReason,
        reason,
        parameters: `${parameters} (Geri Alındı)`,
        impactSummary: res.rollbackReason ?? 'Kalite koruması nedeniyle yalnızca bu modül geri alındı',
        beforeMetrics: res.beforeMetrics,
        afterMetrics: res.afterMetrics,
      });
    }
    return res.accepted;
  };

  // 1. Need-Driven Genre-Adaptive Tonal Balance EQ — honors Decision Engine dspOverrides + uncertainPenalty!
  const b8 = currentAnalysis.bands8;
  const planTonal = options.decisionPlan?.dspOverrides.tonalEq;
  const vocalHarshRisk =
    currentAnalysis.vocalDetected && currentAnalysis.vocalHarshnessIndexDb > tuning.vocalHarshGuardDb;

  let subGain = 0;
  let kickGain = 0;
  let lowMidGain = 0;
  let presGain = 0;
  let airGain = 0;

  // Measure cumulative normalized 250-500 Hz reduction already applied by Repair + Mixing so Mastering never double-cuts warmth
  const priorLowMidDropDb = Math.max(
    0,
    (sourceBaseline.bands8.lowMid250_500 - currentAnalysis.bands8.lowMid250_500) -
      (sourceBaseline.integratedLufs - currentAnalysis.integratedLufs)
  );
  const remainingLowMidCutBudgetDb = Math.max(0, 1.05 - priorLowMidDropDb);

  if (planTonal) {
    // Consume Decision Engine's pre-computed tonalEq (which already applies uncertainPenalty = 0.78 when uncertain dimensions exist)
    if (planTonal.enabled) {
      subGain = Number(clamp(planTonal.subGainDb, -tuning.maxSubCorrectionDb, tuning.maxSubCorrectionDb).toFixed(2));
      kickGain = Number(clamp(planTonal.kickGainDb, -tuning.maxKickCorrectionDb, tuning.maxKickCorrectionDb).toFixed(2));
      const allowedLowMidCut = Math.min(tuning.maxLowMidCutDb, remainingLowMidCutBudgetDb);
      lowMidGain = Number(clamp(planTonal.lowMidGainDb, -allowedLowMidCut, 0).toFixed(2));
      presGain = !vocalHarshRisk
        ? Number(clamp(planTonal.presenceGainDb, 0, tuning.maxPresenceCorrectionDb).toFixed(2))
        : 0;
      airGain = !vocalHarshRisk
        ? Number(clamp(planTonal.airGainDb, 0, tuning.maxAirCorrectionDb).toFixed(2))
        : 0;
    }
  } else {
    // Fallback when runMasteringEngine is invoked standalone without a decisionPlan
    const subDeficit = b8.bass60_120 - b8.sub20_60;
    subGain =
      subDeficit > tuning.subDeficitTriggerDb
        ? Number(clamp((subDeficit - (tuning.subDeficitTriggerDb - 0.5)) * 0.22 * adapt, 0, tuning.maxSubCorrectionDb).toFixed(2))
        : subDeficit < tuning.subExcessTriggerDb
          ? Number(clamp((subDeficit - (tuning.subExcessTriggerDb + 0.5)) * 0.2 * adapt, -tuning.maxSubCorrectionDb, 0).toFixed(2))
          : 0;

    const kickRecess = b8.upperBass120_250 - b8.bass60_120;
    kickGain =
      kickRecess > tuning.kickPunchTriggerDb
        ? Number(clamp((kickRecess - (tuning.kickPunchTriggerDb - 0.4)) * 0.16 * adapt, 0, tuning.maxKickCorrectionDb).toFixed(2))
        : 0;

    const lowMidExcess = b8.lowMid250_500 - b8.mid500_2k;
    lowMidGain =
      lowMidExcess > tuning.lowMidMudTriggerDb
        ? Number((-clamp((lowMidExcess - (tuning.lowMidMudTriggerDb - 0.4)) * 0.2 * adapt, 0.2, tuning.maxLowMidCutDb)).toFixed(2))
        : 0;

    const upperDull = b8.mid500_2k - b8.upperMid2k_6k;
    const highDull = b8.mid500_2k - b8.presence6k_12k;
    presGain =
      !vocalHarshRisk && upperDull > tuning.upperDullTriggerDb
        ? Number(clamp((upperDull - (tuning.upperDullTriggerDb - 0.5)) * 0.14 * adapt, 0, tuning.maxPresenceCorrectionDb).toFixed(2))
        : 0;
    airGain =
      !vocalHarshRisk && highDull > tuning.airDullTriggerDb
        ? Number(clamp((highDull - (tuning.airDullTriggerDb - 0.5)) * 0.14 * adapt, 0, tuning.maxAirCorrectionDb).toFixed(2))
        : 0;
  }

  const eqNeeded =
    Math.abs(subGain) >= 0.2 ||
    Math.abs(kickGain) >= 0.2 ||
    Math.abs(lowMidGain) >= 0.2 ||
    Math.abs(presGain) >= 0.2 ||
    Math.abs(airGain) >= 0.2;

  if (eqNeeded) {
    const activeParts = [
      Math.abs(subGain) >= 0.2 ? `Sub 55 Hz ${subGain >= 0 ? '+' : ''}${subGain} dB` : null,
      Math.abs(kickGain) >= 0.2 ? `Kick 90 Hz +${kickGain} dB` : null,
      Math.abs(lowMidGain) >= 0.2 ? `320 Hz ${lowMidGain} dB` : null,
      Math.abs(presGain) >= 0.2 ? `3 kHz +${presGain} dB` : null,
      Math.abs(airGain) >= 0.2 ? `10 kHz +${airGain} dB` : null,
    ]
      .filter(Boolean)
      .join(' · ');

    runGuarded(
      'master-tonal-eq',
      'Adaptive Tonal Balance EQ',
      `${profile.name} — sabit eğri yerine parçanın gerçek 8-bant ihtiyacına göre uyarlandı`,
      activeParts,
      '250–500 Hz gövde, kick-bas ve vokal doğallığı korunarak yalnızca tespit edilen eksikler dengelendi',
      (draft) => {
        if (Math.abs(subGain) >= 0.2) applyStereoBiquad(draft, 'lowshelf', 65, 0.7071, subGain);
        if (Math.abs(kickGain) >= 0.2) applyStereoBiquad(draft, 'peaking', 90, 1.4, kickGain);
        if (Math.abs(lowMidGain) >= 0.2) applyStereoBiquad(draft, 'peaking', 320, 1.4, lowMidGain);
        if (Math.abs(presGain) >= 0.2) applyStereoBiquad(draft, 'peaking', 3000, 1.1, presGain);
        if (Math.abs(airGain) >= 0.2) applyStereoBiquad(draft, 'highshelf', 10000, 0.7071, airGain);
      }
    );
  } else {
    pushBypass(
      'master-tonal-eq',
      'Adaptive Tonal Balance EQ',
      'Parçanın 8-bant frekans dengesi doğal (250–500 Hz ve üst bantlar dengeli) — sabit EQ eğrisi uygulanmadı'
    );
  }

  // 2. Optional Controlled Reference Matching Curve (ONLY when explicitly enabled by user; clamped ±3.5 dB)
  if (options.referenceComparison) {
    const c = options.referenceComparison.clampedCorrectionsDb;
    runGuarded(
      'master-reference-curve',
      'Reference Tonal Matching',
      `Referans "${options.referenceComparison.referenceName}" ile %${options.referenceComparison.matchStrengthPct} kontrollü uyum`,
      `Bass ${c.bass >= 0 ? '+' : ''}${c.bass.toFixed(1)} dB · Mid ${c.mid >= 0 ? '+' : ''}${c.mid.toFixed(1)} dB · High ${c.high >= 0 ? '+' : ''}${c.high.toFixed(1)} dB`,
      'Referans kopyalanmadan tonal denge yaklaştırıldı',
      (draft) => {
        applyStereoBiquad(draft, 'lowshelf', 80, 0.7071, c.sub * 0.5 + c.bass * 0.5);
        applyStereoBiquad(draft, 'peaking', 340, 1.2, c.lowMid * 0.65);
        applyStereoBiquad(draft, 'peaking', 1200, 1.0, c.mid);
        applyStereoBiquad(draft, 'peaking', 3800, 1.1, c.upperMid * 0.75);
        applyStereoBiquad(draft, 'highshelf', 9500, 0.7071, c.high * 0.75);
      }
    );
  } else {
    pushBypass('master-reference-curve', 'Reference Tonal Matching', 'Referans eşleştirme kapalı — yalnızca parçanın kendi karakteri ve tür profili esas alındı');
  }

  // 3. Mid/Side Tonal EQ (Surgical Side HPF / Mid Clarity / Subtle Side Air / Width Drift Restoration)
  const planMs = options.decisionPlan?.dspOverrides.midSideEq;
  const widthDriftFromSource = currentAnalysis.stereoWidth - sourceBaseline.stereoWidth;
  const needsWidthDriftRestore = sourceBaseline.stereoWidth >= 24 && widthDriftFromSource > 3.0;
  const msSideHpfHz = Math.max(
    planMs?.sideHpfHz ?? (currentAnalysis.lowEndPhaseCorrelation < 0.94 ? tuning.lowEndMonoCrossoverHz : 0),
    needsWidthDriftRestore ? tuning.lowEndMonoCrossoverHz : 0
  );
  const msSideBalanceScale = needsWidthDriftRestore
    ? Number(clamp(1 - (widthDriftFromSource - 2.0) * 0.032, 0.88, 0.96).toFixed(3))
    : 1.0;
  const msMidPresenceDb =
    planMs && currentAnalysis.vocalHarshnessIndexDb < tuning.vocalHarshGuardDb
      ? planMs.midPresenceDb
      : 0;
  const msSideAirDb =
    planMs &&
    !needsWidthDriftRestore &&
    currentAnalysis.stereoWidth < 26 &&
    currentAnalysis.phaseCorrelation >= 0.85 &&
    !vocalHarshRisk
      ? planMs.sideAirDb
      : 0;
  const msEqNeeded =
    msSideHpfHz > 0 ||
    msSideBalanceScale < 0.995 ||
    Math.abs(msMidPresenceDb) >= 0.2 ||
    Math.abs(msSideAirDb) >= 0.2;

  if (msEqNeeded) {
    const msParams = [
      msSideHpfHz > 0 ? `Side HPF ${msSideHpfHz} Hz` : null,
      msSideBalanceScale < 0.995 ? `Side Denge ×${msSideBalanceScale.toFixed(2)}` : null,
      Math.abs(msMidPresenceDb) >= 0.2 ? `Mid ${planMs?.midPresenceHz ?? 2200} Hz +${msMidPresenceDb.toFixed(2)} dB` : null,
      Math.abs(msSideAirDb) >= 0.2 ? `Side 9.5 kHz +${msSideAirDb.toFixed(2)} dB` : null,
    ]
      .filter(Boolean)
      .join(' · ');

    runGuarded(
      'master-mid-side-eq',
      'Mid/Side Tonal EQ',
      needsWidthDriftRestore
        ? `Mono onarım sonrası yan/orta oranı +${widthDriftFromSource.toFixed(1)}% kaydı — kaynak stereo dengesi korunuyor`
        : (planMs?.reason ?? 'Mid/Side kanal dengesinde hedefli alt-yan temizliği veya orta netleştirme'),
      msParams,
      'Yapay stereo genişletme olmadan Mid/Side tonal ayrımı ve alt-bas faz güvenliği güçlendirildi',
      (draft) => {
        const len = draft.left.length;
        const hp = msSideHpfHz > 0 ? designBiquad('highpass', draft.sampleRate, msSideHpfHz, 0.7071, 0) : null;
        const midPeak =
          Math.abs(msMidPresenceDb) >= 0.2
            ? designBiquad('peaking', draft.sampleRate, planMs?.midPresenceHz ?? 2200, 1.2, msMidPresenceDb)
            : null;
        const sideShelf =
          Math.abs(msSideAirDb) >= 0.2
            ? designBiquad('highshelf', draft.sampleRate, 9500, 0.7071, msSideAirDb)
            : null;

        let hx1 = 0, hx2 = 0, hy1 = 0, hy2 = 0;
        let mx1 = 0, mx2 = 0, my1 = 0, my2 = 0;
        let sx1 = 0, sx2 = 0, sy1 = 0, sy2 = 0;

        for (let i = 0; i < len; i++) {
          let m = Math.fround(0.5 * (draft.left[i] + draft.right[i]));
          let s = Math.fround(0.5 * (draft.left[i] - draft.right[i]));

          if (hp) {
            const y = Math.fround(hp.b0 * s + hp.b1 * hx1 + hp.b2 * hx2 - hp.a1 * hy1 - hp.a2 * hy2);
            hx2 = hx1; hx1 = s; hy2 = hy1; hy1 = y;
            s = y;
          }
          if (msSideBalanceScale < 0.995) {
            s = Math.fround(s * msSideBalanceScale);
          }
          if (midPeak) {
            const y = Math.fround(midPeak.b0 * m + midPeak.b1 * mx1 + midPeak.b2 * mx2 - midPeak.a1 * my1 - midPeak.a2 * my2);
            mx2 = mx1; mx1 = m; my2 = my1; my1 = y;
            m = y;
          }
          if (sideShelf) {
            const y = Math.fround(sideShelf.b0 * s + sideShelf.b1 * sx1 + sideShelf.b2 * sx2 - sideShelf.a1 * sy1 - sideShelf.a2 * sy2);
            sx2 = sx1; sx1 = s; sy2 = sy1; sy1 = y;
            s = y;
          }

          draft.left[i] = m + s;
          draft.right[i] = m - s;
        }
      }
    );
  } else {
    pushBypass(
      'master-mid-side-eq',
      'Mid/Side Tonal EQ',
      planMs?.reason ?? 'Mid ve Side tonal dengesi doğal — ek M/S EQ uygulanmadı'
    );
  }

  // 4. Stereo & Phase Optimization — NEVER widen healthy stereo! Improve low-end mono safety when needed.
  const lowPhaseNeedsTightening = currentAnalysis.lowEndPhaseCorrelation < 0.94;
  if (lowPhaseNeedsTightening) {
    runGuarded(
      'master-stereo',
      'Stereo & Low-End Phase Stabilization',
      `Alt frekans (<140 Hz) fazı ${currentAnalysis.lowEndPhaseCorrelation.toFixed(2)} — kulüp mono güvenliği için sabitlendi`,
      `<${tuning.lowEndMonoCrossoverHz} Hz Mono Sabitleme (Genişletme Kapalı)`,
      'Stereo genişliği bozmadan mono uyumluluk ve faz güvenliği güçlendirildi',
      (draft) => {
        monoMakerBelowHz(draft, tuning.lowEndMonoCrossoverHz);
      }
    );
  } else {
    pushBypass(
      'master-stereo',
      'Stereo & Low-End Phase Stabilization',
      `Faz (${currentAnalysis.phaseCorrelation.toFixed(3)}) ve stereo genişliği (%${currentAnalysis.stereoWidth.toFixed(0)}) sağlıklı — gereksiz genişletme uygulanmadı`
    );
  }

  // 5. Gain-Compensated Harmonic Enhancement (Small-signal unity 1/drive — zero unintended +2.3 dB level boost!)
  const planHarmonic = options.decisionPlan?.dspOverrides.harmonicSaturation;
  const needsHarmonics = planHarmonic
    ? planHarmonic.enabled && currentAnalysis.distortionEstimatePct < 1.2 && currentAnalysis.integratedLufs < -17.0
    : currentAnalysis.distortionEstimatePct < 1.0 && currentAnalysis.integratedLufs < -17.5;
  if (needsHarmonics) {
    const drive = clamp(planHarmonic?.drive ?? 1 + profile.harmonicDrive * 0.8 * adapt, 1.04, 1.2);
    runGuarded(
      'master-harmonic',
      'Harmonic Enhancement',
      planHarmonic?.reason ?? 'Düşük seviyeli ve düşük distorsiyonlu kayıtta kazanç telafili şeffaf analog sıcaklık',
      `Soft Harmonic Drive ×${drive.toFixed(2)} (0 dB küçük-sinyal telafili)`,
      'Seviye sıçraması olmadan dinamik aralığı koruyan hafif analog sıcaklık eklendi',
      (draft) => {
        const unityScale = 1 / drive;
        for (let i = 0; i < draft.left.length; i++) {
          draft.left[i] = Math.tanh(draft.left[i] * drive) * unityScale;
          draft.right[i] = Math.tanh(draft.right[i] * drive) * unityScale;
        }
      }
    );
  } else {
    pushBypass(
      'master-harmonic',
      'Harmonic Enhancement',
      planHarmonic?.reason ?? 'Doğal dinamikler ve harmonik doku korunuyor — ek drive atlandı'
    );
  }

  const userControls = options.userControls;
  const userMasteringBypassed = Boolean(userControls?.bypass);
  const userLimiterBypassed = Boolean(userControls && (userControls.bypass || userControls.limiter.bypass));
  const planLimiter = options.decisionPlan?.dspOverrides.limiter;
  const effectiveCeilingDbtp =
    userControls && !userControls.bypass && !userControls.limiter.bypass
      ? clamp(userControls.limiter.ceilingDbtp, -3.0, -0.3)
      : clamp(planLimiter?.ceilingDbtp ?? MASTERING_QUALITY_POLICY.ceilingDbtp, -3.0, -0.3);

  // 5 & 6. Source-Adaptive Loudness Optimization (~-14 LUFS) + Oversampled True Peak Limiter
  const preLufs = measureLufsAndLra(currentBuf).integratedLufs;
  const prePeak = measureTruePeakDbtp(currentBuf);

  let adaptiveTargetLufs = planLimiter ? planLimiter.targetLufs : profile.targetLufs;
  if (currentAnalysis.dynamicRangeDr >= 11.5) {
    adaptiveTargetLufs = Math.min(adaptiveTargetLufs, -14.0);
  }
  if (preLufs >= -15.2 && preLufs <= -12.8) {
    adaptiveTargetLufs = Math.min(adaptiveTargetLufs, preLufs + 0.5);
  } else if (preLufs > -12.8) {
    adaptiveTargetLufs = preLufs;
  }

  const rawNeededGainDb = adaptiveTargetLufs - preLufs;
  const availableCleanHeadroomDb = effectiveCeilingDbtp - prePeak;

  const planMaxGrDb = planLimiter?.maxGrDb ?? MASTERING_QUALITY_POLICY.maxLimiterGainReductionDb;
  const maxAllowedLimiterGrDb = clamp(
    Math.min(planMaxGrDb, MASTERING_QUALITY_POLICY.maxLimiterGainReductionDb + 0.25 - options.preserveCharacterWeight * 0.55),
    0.55,
    MASTERING_QUALITY_POLICY.maxLimiterGainReductionDb
  );
  const maxDynamicSafeGainDb = availableCleanHeadroomDb + maxAllowedLimiterGrDb;
  const desiredGainDb = Number(
    clamp(Math.min(rawNeededGainDb, maxDynamicSafeGainDb), -4.0, 6.5).toFixed(2)
  );

  let maxLimiterGr = 0;
  let postPeak = prePeak;
  const needsPeakCeilingGuard = prePeak > effectiveCeilingDbtp - 0.05;
  const needsLevelAdjustment =
    !userLimiterBypassed && (Math.abs(desiredGainDb) >= 0.15 || needsPeakCeilingGuard);

  let loudnessAccepted = true;
  if (needsLevelAdjustment) {
    loudnessAccepted = runGuarded(
      'master-loudness-limiter',
      'Loudness Optimization & 4x True Peak Limiter',
      `ITU-R BS.1770-4 adaptif hedef ${adaptiveTargetLufs.toFixed(1)} LUFS · 4x OS tavan ${effectiveCeilingDbtp.toFixed(1)} dBTP (DR korumalı)`,
      `Kazanç ${desiredGainDb >= 0 ? '+' : ''}${desiredGainDb.toFixed(1)} dB · Lookahead 3 ms Limiter (${effectiveCeilingDbtp.toFixed(1)} dBTP)`,
      'Gereksiz loudness artışı ve limiter baskısı olmadan güvenli True Peak elde edildi',
      (draft) => {
        if (Math.abs(desiredGainDb) >= 0.05) {
          const gainLin = dbToLinear(desiredGainDb);
          for (let i = 0; i < draft.left.length; i++) {
            draft.left[i] *= gainLin;
            draft.right[i] *= gainLin;
          }
        }
        const lim = applyTruePeakLimiter(draft, effectiveCeilingDbtp);
        maxLimiterGr = lim.maxGainReductionDb;
        postPeak = measureTruePeakDbtp(draft);
      },
      {
        enforceTruePeakCeiling: effectiveCeilingDbtp,
        allowDrDropMax: MASTERING_QUALITY_POLICY.maxDrLoss,
      }
    );

    if (loudnessAccepted && modules[modules.length - 1]?.active) {
      modules[modules.length - 1].parameters = `Kazanç ${desiredGainDb >= 0 ? '+' : ''}${desiredGainDb.toFixed(1)} dB · Maks GR -${maxLimiterGr.toFixed(1)} dB · 4x TP ${postPeak.toFixed(2)} dBTP`;
    } else if (!loudnessAccepted) {
      const safeBuf = cloneBuffer(currentBuf);
      const lim = applyTruePeakLimiter(safeBuf, effectiveCeilingDbtp);
      maxLimiterGr = lim.maxGainReductionDb;
      currentBuf = safeBuf;
      // Refresh analysis immediately so downstream mastering rack logs reflect true post-limiter state
      currentAnalysis = analyzeAudioBuffer(currentBuf, { fastMode: true, genreHint: genre });
    }
  } else {
    pushBypass(
      'master-loudness-limiter',
      'Loudness Optimization & 4x True Peak Limiter',
      userLimiterBypassed
        ? 'Kullanıcı Mastering Limiter Bypass aktif — otomatik sınırlayıcı devreden çıkarıldı'
        : `Loudness (${preLufs.toFixed(1)} LUFS) ve 4x True Peak (${prePeak.toFixed(2)} dBTP ≤ ${effectiveCeilingDbtp.toFixed(1)} dBTP) zaten ideal — gereksiz kazanç/limiter uygulanmadı`
    );
  }

  // 7. Optional Stage 3 User Mastering Rack Controls (strictly no-op when omitted or neutral)
  if (userControls && (userMasteringBypassed || hasActiveMasteringUserControls(userControls))) {
    const beforeSnap = captureModuleMetrics(currentAnalysis);
    const userRes = applyMasteringUserControls(currentBuf, userControls);
    currentBuf = userRes.buffer;
    if (userRes.limiterGainReductionDb > maxLimiterGr) {
      maxLimiterGr = userRes.limiterGainReductionDb;
    }
    if (userRes.appliedCount > 0) {
      currentAnalysis = analyzeAudioBuffer(currentBuf, { fastMode: false });
    }
    const afterSnap = captureModuleMetrics(currentAnalysis);
    for (const m of userRes.modules) {
      modules.push({
        ...m,
        beforeMetrics: beforeSnap,
        afterMetrics: afterSnap,
      });
    }
  }

  const effectiveProfile: MasteringProfile = {
    ...profile,
    targetLufs: Number(adaptiveTargetLufs.toFixed(1)),
    ceilingDbtp: effectiveCeilingDbtp,
  };

  const eqDeltaSum = Math.abs(subGain) + Math.abs(kickGain) + Math.abs(lowMidGain) + Math.abs(presGain) + Math.abs(airGain);
  const characterPreservationPct = Math.round(clamp(99 - eqDeltaSum * 2.5 - maxLimiterGr * 1.8, 82, 99));

  return {
    buffer: currentBuf,
    profile: effectiveProfile,
    modules,
    rollbacks,
    appliedGainDb: loudnessAccepted && needsLevelAdjustment ? desiredGainDb : 0,
    limiterReductionMaxDb: maxLimiterGr,
    characterPreservationPct,
  };
}
