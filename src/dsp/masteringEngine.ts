import {
  applyStereoBiquad,
  clamp,
  cloneBuffer,
  dbToLinear,
  linearToDb,
  measureLufsAndLra,
  measureTruePeakDbtp,
} from './fft';
import { captureModuleMetrics, runModuleWithSelectiveRollback } from './moduleGuard';
import { monoMakerBelowHz } from './repairEngine';
import type {
  AnalysisReport,
  GenreId,
  MasteringProfile,
  MasteringResult,
  ModuleExecutionLog,
  ReferenceComparison,
  RollbackEvent,
  StereoBuffer,
} from './types';

export const MASTERING_PROFILES: Record<GenreId, MasteringProfile> = {
  'deep-house': {
    id: 'deep-house',
    name: 'Deep House Reference Master',
    targetLufs: -13.8,
    ceilingDbtp: -1.2,
    subWeightDb: 0.5,
    bassPunchDb: 0.3,
    lowMidCleanDb: -0.3,
    presenceDb: 0.2,
    airShelfDb: 0.2,
    stereoWidthTarget: 36,
    harmonicDrive: 0.08,
    glueRatio: 1.25,
    characterNote: 'Yaklaşık -14 LUFS hedefli, dinamik aralığı ve sıcak sub bası koruyan, -1.2 dBTP güvenli tavanlı master.',
  },
  'afro-house': {
    id: 'afro-house',
    name: 'Afro House Dynamic Master',
    targetLufs: -13.8,
    ceilingDbtp: -1.2,
    subWeightDb: 0.4,
    bassPunchDb: 0.4,
    lowMidCleanDb: -0.3,
    presenceDb: 0.2,
    airShelfDb: 0.2,
    stereoWidthTarget: 38,
    harmonicDrive: 0.08,
    glueRatio: 1.25,
    characterNote: 'Perküsyon transientlerini ve doğal DR değerini koruyan, -13.8 LUFS / -1.2 dBTP hedefli master.',
  },
  'arabic-deep-house': {
    id: 'arabic-deep-house',
    name: 'Arabic Deep House Ethno Master',
    targetLufs: -14.0,
    ceilingDbtp: -1.2,
    subWeightDb: 0.5,
    bassPunchDb: 0.3,
    lowMidCleanDb: -0.2,
    presenceDb: 0.3,
    airShelfDb: 0.2,
    stereoWidthTarget: 38,
    harmonicDrive: 0.08,
    glueRatio: 1.2,
    characterNote: 'Ud, ney ve etnik vokal dinamiklerini ezmeden -14.0 LUFS / -1.2 dBTP dengesinde koruyan master.',
  },
  'melodic-house': {
    id: 'melodic-house',
    name: 'Melodic House Transparent Master',
    targetLufs: -13.6,
    ceilingDbtp: -1.2,
    subWeightDb: 0.4,
    bassPunchDb: 0.3,
    lowMidCleanDb: -0.3,
    presenceDb: 0.2,
    airShelfDb: 0.3,
    stereoWidthTarget: 42,
    harmonicDrive: 0.08,
    glueRatio: 1.25,
    characterNote: 'Doğal vokal, synth ve dinamik canlılığı koruyan, -13.6 LUFS / -1.2 dBTP şeffaf modern master.',
  },
  'organic-house': {
    id: 'organic-house',
    name: 'Organic House Warm Master',
    targetLufs: -14.4,
    ceilingDbtp: -1.2,
    subWeightDb: 0.3,
    bassPunchDb: 0.2,
    lowMidCleanDb: -0.2,
    presenceDb: 0.2,
    airShelfDb: 0.2,
    stereoWidthTarget: 36,
    harmonicDrive: 0.06,
    glueRatio: 1.2,
    characterNote: 'Geniş dinamik aralık (yüksek DR), akustik doğallık ve -14.4 LUFS / -1.2 dBTP şeffaf sınırlama.',
  },
  'general-modern': {
    id: 'general-modern',
    name: 'Modern Streaming Master (-14 LUFS)',
    targetLufs: -14.0,
    ceilingDbtp: -1.2,
    subWeightDb: 0.3,
    bassPunchDb: 0.2,
    lowMidCleanDb: -0.2,
    presenceDb: 0.2,
    airShelfDb: 0.2,
    stereoWidthTarget: 38,
    harmonicDrive: 0.06,
    glueRatio: 1.2,
    characterNote: 'Varsayılan -14.0 LUFS · -1.2 dBTP streaming/dinamik uyumlu, gereksiz sıkıştırmasız şeffaf mastering.',
  },
};

/**
 * Lookahead Brickwall True-Peak Limiter with smooth gain envelope & iterative 4x oversampled
 * True Peak verification guaranteeing ceiling <= -1.2 dBTP (or configured ceilingDbtp).
 */
export function applyTruePeakLimiter(
  buf: StereoBuffer,
  ceilingDbtp = -1.2
): { maxGainReductionDb: number } {
  const ceilingLin = dbToLinear(ceilingDbtp - 0.18);
  const lookahead = Math.max(20, Math.round(buf.sampleRate * 0.003));
  const releaseCoeff = Math.exp(-1 / (buf.sampleRate * 0.085));
  const n = buf.left.length;

  const peakEnv = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let maxWin = Math.max(Math.abs(buf.left[i]), Math.abs(buf.right[i]));
    const end = Math.min(n - 1, i + lookahead);
    for (let j = i + 1; j <= end; j += 4) {
      const p = Math.max(Math.abs(buf.left[j]), Math.abs(buf.right[j]));
      if (p > maxWin) maxWin = p;
    }
    peakEnv[i] = maxWin;
  }

  let gain = 1.0;
  let minGain = 1.0;

  for (let i = 0; i < n; i++) {
    const targetGain = peakEnv[i] > ceilingLin ? ceilingLin / peakEnv[i] : 1.0;
    if (targetGain < gain) {
      gain = gain * 0.35 + targetGain * 0.65;
    } else {
      gain = releaseCoeff * gain + (1 - releaseCoeff) * targetGain;
    }
    if (gain < minGain) minGain = gain;
    buf.left[i] *= gain;
    buf.right[i] *= gain;
  }

  // Final sample-peak ceiling guard
  const hardCeiling = dbToLinear(ceilingDbtp - 0.12);
  for (let i = 0; i < n; i++) {
    if (Math.abs(buf.left[i]) > hardCeiling) {
      buf.left[i] = Math.sign(buf.left[i]) * hardCeiling;
    }
    if (Math.abs(buf.right[i]) > hardCeiling) {
      buf.right[i] = Math.sign(buf.right[i]) * hardCeiling;
    }
  }

  // Iterative 4x Catmull-Rom oversampled True Peak verification pass (guarantees <= ceilingDbtp with margin)
  for (let pass = 0; pass < 3; pass++) {
    const verifiedTp = measureTruePeakDbtp(buf);
    if (verifiedTp <= ceilingDbtp - 0.04) break;
    const trim = dbToLinear(ceilingDbtp - 0.08 - verifiedTp);
    for (let i = 0; i < n; i++) {
      buf.left[i] *= trim;
      buf.right[i] *= trim;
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
  }
): MasteringResult {
  let currentBuf = cloneBuffer(source);
  let currentAnalysis = initialAnalysis;
  const sourceBaseline = options.baselineAnalysis ?? initialAnalysis;
  const strict = options.strictRollback ?? true;
  const genre: GenreId =
    options.genreOverride === 'auto' ? currentAnalysis.genre : options.genreOverride;
  const profile = MASTERING_PROFILES[genre] ?? MASTERING_PROFILES['general-modern'];
  const modules: ModuleExecutionLog[] = [];
  const rollbacks: RollbackEvent[] = [];

  const adapt = clamp(1.1 - options.preserveCharacterWeight * 0.65, 0.3, 0.85);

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

  // 1. Need-Driven Adaptive Tonal Balance EQ (ZERO fixed/blind cuts or boosts!)
  const b8 = currentAnalysis.bands8;
  // Sub vs Kick balance check (20-60 Hz vs 60-120 Hz)
  const subDeficit = b8.bass60_120 - b8.sub20_60;
  const subGain =
    subDeficit > 4.5
      ? Number(clamp((subDeficit - 4.0) * 0.22 * adapt, 0, 0.8).toFixed(2))
      : subDeficit < -5.5
        ? Number(clamp((subDeficit + 5.0) * 0.2 * adapt, -0.8, 0).toFixed(2))
        : 0;

  // 250-500 Hz warmth protection: ONLY trim if genuine mud STILL exceeds +7.2 dB above 500Hz-2kHz
  const lowMidExcess = b8.lowMid250_500 - b8.mid500_2k;
  const lowMidGain =
    lowMidExcess > 7.2
      ? Number((-clamp((lowMidExcess - 6.8) * 0.2 * adapt, 0.2, 0.5)).toFixed(2))
      : 0;

  // 2-6 kHz & 6-20 kHz vocal naturalness protection:
  // Only add gentle air if upper bands are genuinely dull AND vocals aren't already bright/harsh!
  const upperDull = b8.mid500_2k - b8.upperMid2k_6k;
  const highDull = b8.mid500_2k - b8.presence6k_12k;
  const vocalHarshRisk = currentAnalysis.vocalDetected && currentAnalysis.vocalHarshnessIndexDb > -8.5;

  const presGain =
    !vocalHarshRisk && upperDull > 10.5
      ? Number(clamp((upperDull - 10.0) * 0.14 * adapt, 0, 0.45).toFixed(2))
      : 0;
  const airGain =
    !vocalHarshRisk && highDull > 13.5
      ? Number(clamp((highDull - 13.0) * 0.14 * adapt, 0, 0.5).toFixed(2))
      : 0;

  const eqNeeded =
    Math.abs(subGain) >= 0.2 ||
    Math.abs(lowMidGain) >= 0.2 ||
    Math.abs(presGain) >= 0.2 ||
    Math.abs(airGain) >= 0.2;

  if (eqNeeded) {
    const activeParts = [
      Math.abs(subGain) >= 0.2 ? `Sub 55 Hz ${subGain >= 0 ? '+' : ''}${subGain} dB` : null,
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
      '250–500 Hz gövde ve vokal doğallığı korunarak yalnızca gereken bantlar dengelendi',
      (draft) => {
        if (Math.abs(subGain) >= 0.2) applyStereoBiquad(draft, 'lowshelf', 65, 0.7071, subGain);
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

  // 2. Optional Controlled Reference Matching Curve (clamped ±3.5 dB)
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
    pushBypass('master-reference-curve', 'Reference Tonal Matching', 'Referans parça seçilmedi — tür profili esas alındı');
  }

  // 3. Stereo & Phase Optimization — NEVER widen healthy stereo! Improve low-end mono safety when needed.
  const lowPhaseNeedsTightening = currentAnalysis.lowEndPhaseCorrelation < 0.94;
  if (lowPhaseNeedsTightening) {
    runGuarded(
      'master-stereo',
      'Stereo & Low-End Phase Stabilization',
      `Alt frekans (<140 Hz) fazı ${currentAnalysis.lowEndPhaseCorrelation.toFixed(2)} — kulüp mono güvenliği için sabitlendi`,
      '<115 Hz Mono Sabitleme (Genişletme Kapalı)',
      'Stereo genişliği bozmadan mono uyumluluk ve faz güvenliği güçlendirildi',
      (draft) => {
        monoMakerBelowHz(draft, 115);
      }
    );
  } else {
    pushBypass(
      'master-stereo',
      'Stereo & Low-End Phase Stabilization',
      `Faz (${currentAnalysis.phaseCorrelation.toFixed(3)}) ve stereo genişliği (%${currentAnalysis.stereoWidth.toFixed(0)}) sağlıklı — gereksiz genişletme uygulanmadı`
    );
  }

  // 4. Harmonic Enhancement (Skipped unless track is very quiet & low-distortion so peaks/DR aren't shaved)
  const needsHarmonics = currentAnalysis.distortionEstimatePct < 1.0 && currentAnalysis.integratedLufs < -17.5;
  if (needsHarmonics) {
    const drive = 1 + profile.harmonicDrive * 0.25 * adapt;
    runGuarded(
      'master-harmonic',
      'Harmonic Enhancement',
      'Düşük seviyeli ve düşük distorsiyonlu kayıtta şeffaf analog sıcaklık',
      `Soft Harmonic Drive ×${drive.toFixed(2)}`,
      'Dinamik aralığı koruyarak çok hafif analog sıcaklık eklendi',
      (draft) => {
        const invDrive = 1 / Math.tanh(drive);
        for (let i = 0; i < draft.left.length; i++) {
          draft.left[i] = Math.tanh(draft.left[i] * drive) * invDrive;
          draft.right[i] = Math.tanh(draft.right[i] * drive) * invDrive;
        }
      }
    );
  } else {
    pushBypass('master-harmonic', 'Harmonic Enhancement', 'Doğal dinamikler ve harmonik doku korunuyor — ek drive atlandı');
  }

  // 5 & 6. Source-Adaptive Loudness Optimization (~-14 LUFS) + 4x Oversampled True Peak Limiter (-1.2 dBTP)
  const preLufs = measureLufsAndLra(currentBuf).integratedLufs;
  const prePeak = measureTruePeakDbtp(currentBuf);

  // Adapt target to the source track's natural loudness & dynamic character (default ~-14 LUFS).
  // Never force an already-balanced ~-14 LUFS track up to -10 LUFS!
  let adaptiveTargetLufs = profile.targetLufs;
  if (currentAnalysis.dynamicRangeDr >= 11.5) {
    // High dynamic range tracks deserve gentler target around -14.0 LUFS to preserve transient punch
    adaptiveTargetLufs = Math.min(adaptiveTargetLufs, -14.0);
  }
  if (preLufs >= -15.2 && preLufs <= -12.8) {
    // Already in the healthy streaming/mastering loudness zone: cap any upward move to <= +0.5 dB
    adaptiveTargetLufs = Math.min(adaptiveTargetLufs, preLufs + 0.5);
  } else if (preLufs > -12.8) {
    // Source is already louder than streaming target: never push louder, only ensure clean -1.2 dBTP headroom
    adaptiveTargetLufs = preLufs;
  }

  const rawNeededGainDb = adaptiveTargetLufs - preLufs;
  const availableCleanHeadroomDb = profile.ceilingDbtp - prePeak;

  // Dynamic Range Protection: never let brickwall limiter shave more than ~0.9 dB of peaks
  // (scales even gentler when preserveCharacterWeight is higher)
  const maxAllowedLimiterGrDb = clamp(1.25 - options.preserveCharacterWeight * 0.55, 0.55, 1.0);
  const maxDynamicSafeGainDb = availableCleanHeadroomDb + maxAllowedLimiterGrDb;
  const desiredGainDb = Number(
    clamp(Math.min(rawNeededGainDb, maxDynamicSafeGainDb), -4.0, 6.5).toFixed(2)
  );

  let maxLimiterGr = 0;
  let postPeak = prePeak;
  const needsPeakCeilingGuard = prePeak > profile.ceilingDbtp - 0.05;
  const needsLevelAdjustment = Math.abs(desiredGainDb) >= 0.15 || needsPeakCeilingGuard;

  let loudnessAccepted = true;
  if (needsLevelAdjustment) {
    loudnessAccepted = runGuarded(
      'master-loudness-limiter',
      'Loudness Optimization & 4x True Peak Limiter',
      `ITU-R BS.1770-4 adaptif hedef ${adaptiveTargetLufs.toFixed(1)} LUFS · 4x OS tavan ${profile.ceilingDbtp.toFixed(1)} dBTP (DR korumalı)`,
      `Kazanç ${desiredGainDb >= 0 ? '+' : ''}${desiredGainDb.toFixed(1)} dB · Lookahead 3 ms Limiter (${profile.ceilingDbtp.toFixed(1)} dBTP)`,
      'Gereksiz loudness artışı ve limiter baskısı olmadan güvenli True Peak elde edildi',
      (draft) => {
        if (Math.abs(desiredGainDb) >= 0.05) {
          const gainLin = dbToLinear(desiredGainDb);
          for (let i = 0; i < draft.left.length; i++) {
            draft.left[i] *= gainLin;
            draft.right[i] *= gainLin;
          }
        }
        const lim = applyTruePeakLimiter(draft, profile.ceilingDbtp);
        maxLimiterGr = lim.maxGainReductionDb;
        postPeak = measureTruePeakDbtp(draft);
      },
      { enforceTruePeakCeiling: -1.2, allowDrDropMax: 1.5 }
    );

    if (loudnessAccepted && modules[modules.length - 1]?.active) {
      modules[modules.length - 1].parameters = `Kazanç ${desiredGainDb >= 0 ? '+' : ''}${desiredGainDb.toFixed(1)} dB · Maks GR -${maxLimiterGr.toFixed(1)} dB · 4x TP ${postPeak.toFixed(2)} dBTP`;
    } else if (!loudnessAccepted) {
      // Safe fallback: apply ONLY transparent -1.2 dBTP ceiling guard without pushing loudness gain
      const safeBuf = cloneBuffer(currentBuf);
      const lim = applyTruePeakLimiter(safeBuf, profile.ceilingDbtp);
      maxLimiterGr = lim.maxGainReductionDb;
      currentBuf = safeBuf;
    }
  } else {
    pushBypass(
      'master-loudness-limiter',
      'Loudness Optimization & 4x True Peak Limiter',
      `Loudness (${preLufs.toFixed(1)} LUFS) ve 4x True Peak (${prePeak.toFixed(2)} dBTP ≤ ${profile.ceilingDbtp.toFixed(1)} dBTP) zaten ideal — gereksiz kazanç/limiter uygulanmadı`
    );
  }

  const effectiveProfile: MasteringProfile = {
    ...profile,
    targetLufs: Number(adaptiveTargetLufs.toFixed(1)),
  };

  const eqDeltaSum = Math.abs(subGain) + Math.abs(lowMidGain) + Math.abs(presGain) + Math.abs(airGain);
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
