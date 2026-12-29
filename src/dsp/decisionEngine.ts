import { clamp } from './fft';
import {
  getMasteringProfile,
  MASTERING_QUALITY_POLICY,
  resolveProcessingProfile,
} from './masteringProfiles';
import type {
  AnalysisReport,
  DecisionDspOverrides,
  DecisionQuestionAnswer,
  EngineSettings,
  GenreId,
  MasteringDecisionPlan,
  PlannedModuleAction,
  ReferenceComparison,
} from './types';

function signed(val: number, digits = 1): string {
  return `${val >= 0 ? '+' : ''}${val.toFixed(digits)}`;
}

/**
 * Intelligent Mastering Decision Engine (Step 5):
 * Inspects multi-dimensional Audio Intelligence + 24-point acoustic metrics and generates
 * a unique, measurable per-track engineering plan answering all 8 professional mastering
 * questions — never applying identical EQ/compression curves to two different tracks.
 */
export function buildMasteringDecisionPlan(
  analysis: AnalysisReport,
  settings: EngineSettings,
  referenceComparison?: ReferenceComparison | null
): MasteringDecisionPlan {
  const effectiveGenre: GenreId =
    settings.genreOverride === 'auto' ? analysis.genre : settings.genreOverride;
  const profile = getMasteringProfile(effectiveGenre);
  const processingProfileSpec = resolveProcessingProfile(settings.processingProfile);
  const tuning = profile.adaptive;
  const intel = analysis.intelligence;
  const b8 = analysis.bands8;

  // Conservative scaling when uncertain dimensions exist, Natural/Transparent profile is active, or user increases character preservation
  const uncertainPenalty = intel && intel.uncertainDimensions.length > 0 ? 0.78 : 1.0;
  const adapt = clamp(
    (1.1 - settings.preserveCharacterWeight * 0.65) *
      processingProfileSpec.adaptationScale *
      uncertainPenalty,
    0.25,
    0.88
  );

  // --- Key measured acoustic deviations ---
  const mudExcess = Number((b8.lowMid250_500 - b8.mid500_2k).toFixed(2));
  const upperBassExcess = Number((b8.upperBass120_250 - b8.mid500_2k).toFixed(2));
  const subDeficit = Number((b8.bass60_120 - b8.sub20_60).toFixed(2));
  const kickRecess = Number((b8.upperBass120_250 - b8.bass60_120).toFixed(2));
  const upperMidExcess = Number((b8.upperMid2k_6k - b8.mid500_2k).toFixed(2));
  const presenceExcess = Number((b8.presence6k_12k - b8.mid500_2k).toFixed(2));
  const upperDull = Number((b8.mid500_2k - b8.upperMid2k_6k).toFixed(2));
  const highDull = Number((b8.mid500_2k - b8.presence6k_12k).toFixed(2));
  const sibilanceIndex = intel?.sibilance.sibilanceIndexDb ?? presenceExcess;
  const peakSibilanceHz = intel?.sibilance.peakSibilanceHz ?? 6800;
  const clashScore = intel?.kickBassClash.clashScore ?? Math.round(Math.abs(analysis.kickBassRatioDb) * 8);
  const clashSeverity = intel?.kickBassClash.severity ?? (Math.abs(analysis.kickBassRatioDb) > 4.5 ? 'Orta' : 'Yok');
  const vocalHarshRisk =
    analysis.vocalDetected &&
    (analysis.vocalHarshnessIndexDb > tuning.vocalHarshGuardDb || sibilanceIndex > -2.0);

  // --- 1. Adaptive De-Esser (level-adaptive & peak-frequency targeted) ---
  const needsDeEsser = presenceExcess > -2.5 || sibilanceIndex > -1.8;
  const deEssSeverity = Math.max(presenceExcess + 2.5, sibilanceIndex + 1.8);
  const deEsserMaxCut = needsDeEsser ? Number(clamp(1.6 + deEssSeverity * 0.48, 1.8, 4.2).toFixed(1)) : 0;
  const deEsser: DecisionDspOverrides['deEsser'] = {
    enabled: needsDeEsser,
    centerHz: peakSibilanceHz,
    q: Number(clamp(2.0 + (sibilanceIndex > 0 ? 0.5 : 0), 1.8, 2.8).toFixed(1)),
    maxCutDb: deEsserMaxCut,
    // Threshold offset above band RMS so De-Esser works accurately on both -20 LUFS and -10 LUFS tracks
    adaptiveHeadroomDb: Number(clamp(4.5 - deEssSeverity * 0.35, 1.8, 5.0).toFixed(1)),
    reason: needsDeEsser
      ? `5–9 kHz sibilans indeksi ${signed(sibilanceIndex)} dB (tepe ~${(peakSibilanceHz / 1000).toFixed(1)} kHz) — seviye adaptif dinamik kesim (-${deEsserMaxCut} dB)`
      : `5–9 kHz sibilans doğal (${signed(sibilanceIndex)} dB) — De-Esser bypass`,
  };

  // --- 2. Adaptive De-Harsher (2.5-5.5 kHz) ---
  const needsDeHarsh = upperMidExcess > 1.2;
  const deHarshCut = needsDeHarsh ? Number(clamp(1.5 + (upperMidExcess - 1.2) * 0.55, 1.5, 3.2).toFixed(1)) : 0;
  const deHarsher: DecisionDspOverrides['deHarsher'] = {
    enabled: needsDeHarsh,
    centerHz: upperMidExcess > 3.2 ? 3200 : 3600,
    q: 1.8,
    maxCutDb: deHarshCut,
    adaptiveHeadroomDb: Number(clamp(4.8 - Math.max(0, upperMidExcess - 1.2) * 0.35, 2.0, 5.2).toFixed(1)),
    reason: needsDeHarsh
      ? `2–6 kHz üst-orta fazlalığı ${signed(upperMidExcess)} dB — seviye adaptif de-harshing (-${deHarshCut} dB)`
      : `2–6 kHz üst-orta bölgesi dengeli (${signed(upperMidExcess)} dB) — bypass`,
  };

  // --- 3. Kick & Bass Balance ---
  const needsKickBass = Math.abs(analysis.kickBassRatioDb) > 4.5 || clashScore >= 60;
  const subAdjDb = needsKickBass
    ? Number(clamp(-analysis.kickBassRatioDb * 0.14 * (0.75 + adapt * 0.35), -0.7, 0.9).toFixed(2))
    : 0;
  // Apply static kick support ONLY when kick body is genuinely recessed (> 3.5 dB); otherwise rely purely on dynamic Kick->Sub sidechain!
  const kickAdjDb =
    needsKickBass && Math.abs(subAdjDb) < 0.35 && clashScore >= 60 && kickRecess > 3.5
      ? Number(clamp(0.45, 0, 0.5).toFixed(2))
      : 0;
  const kickBassBalance: DecisionDspOverrides['kickBassBalance'] = {
    enabled: needsKickBass && (clashScore >= 60 || Math.abs(subAdjDb) >= 0.2 || Math.abs(kickAdjDb) >= 0.2),
    subAdjDb,
    kickFocusHz: effectiveGenre === 'afro-house' ? 88 : 80,
    kickAdjDb,
    reason: needsKickBass
      ? `Kick-bas çakışma skoru ${clashScore}/100 (${clashSeverity}, Sub/Kick ${signed(analysis.kickBassRatioDb)} dB) — dinamik Kick→Sub sidechain ayrımı`
      : `Kick-bas ilişkisi dengeli (Çakışma ${clashScore}/100, Sub/Kick ${signed(analysis.kickBassRatioDb)} dB) — bypass`,
  };

  // --- 4. Level-Anchored Multiband Compression ---
  const needsMultiband = analysis.dynamicRangeDr > 14.5 || analysis.crestFactorDb > 16.0;
  // Anchor thresholds to measured RMS so compression behaves consistently across quiet and loud mixes
  const rmsAnchor = clamp(analysis.rmsDb, -28, -9);
  const multibandComp: DecisionDspOverrides['multibandComp'] = {
    enabled: needsMultiband,
    lowThresholdDb: Number(clamp(rmsAnchor + 3.5, -22, -10).toFixed(1)),
    midThresholdDb: Number(clamp(rmsAnchor + 2.0, -24, -12).toFixed(1)),
    highThresholdDb: Number(clamp(rmsAnchor - 1.5, -28, -15).toFixed(1)),
    lowRatio: Number(clamp(1.25 + (analysis.dynamicRangeDr - 14) * 0.04, 1.25, 1.45).toFixed(2)),
    midRatio: Number(clamp(1.2 + (analysis.dynamicRangeDr - 14) * 0.03, 1.2, 1.35).toFixed(2)),
    highRatio: Number(clamp(1.25 + (analysis.dynamicRangeDr - 14) * 0.03, 1.25, 1.4).toFixed(2)),
    reason: needsMultiband
      ? `Geniş dinamik tepe dalgalanması (DR ${analysis.dynamicRangeDr.toFixed(1)} · Crest ${analysis.crestFactorDb.toFixed(1)} dB) — RMS tabanlı hafif 3 bantlı dengeleme`
      : `Dinamik aralık doğal (DR ${analysis.dynamicRangeDr.toFixed(1)}) — gereksiz multiband sıkıştırma bypass`,
  };

  // --- 5. Transient Control ---
  const transientNeedsEnhance = analysis.transientPunchScore < 50 || analysis.crestFactorDb < 7.2;
  const transientNeedsTame =
    !transientNeedsEnhance && analysis.crestFactorDb > 18.5 && analysis.transientPunchScore > 92;
  const transientControl: DecisionDspOverrides['transientControl'] = {
    enabled: transientNeedsEnhance || transientNeedsTame,
    mode: transientNeedsEnhance ? 'enhance' : transientNeedsTame ? 'tame' : 'bypass',
    strength: transientNeedsEnhance
      ? Number(clamp(0.14 + (50 - Math.min(50, analysis.transientPunchScore)) * 0.004, 0.12, 0.22).toFixed(2))
      : transientNeedsTame
        ? 0.1
        : 0,
    reason: transientNeedsEnhance
      ? `Transient saldırısı zayıf (Punch ${analysis.transientPunchScore}/100 · Crest ${analysis.crestFactorDb.toFixed(1)} dB) — atak kurtarma aktif`
      : transientNeedsTame
        ? `Aşırı sivri perküsyon tepeleri (Crest ${analysis.crestFactorDb.toFixed(1)} dB) — şeffaf tepe yumuşatma`
        : `Transient ve groove yapısı sağlıklı (Punch ${analysis.transientPunchScore}/100) — bypass`,
  };

  // --- 6. Gain-Compensated Harmonic Saturation ---
  const needsHarmonic = analysis.distortionEstimatePct < 1.0 && analysis.integratedLufs < -17.5;
  const harmonicDrive = needsHarmonic
    ? Number(clamp(1.06 + profile.harmonicDrive * 0.9 * adapt, 1.06, 1.22).toFixed(2))
    : 1.0;
  const harmonicSaturation: DecisionDspOverrides['harmonicSaturation'] = {
    enabled: needsHarmonic,
    drive: harmonicDrive,
    reason: needsHarmonic
      ? `Düşük distorsiyon (%${analysis.distortionEstimatePct.toFixed(1)}) ve geniş headroom (${analysis.integratedLufs.toFixed(1)} LUFS) — kazanç telafili harmonik sıcaklık (×${harmonicDrive.toFixed(2)})`
      : `Doğal harmonik yoğunluk yeterli (${analysis.integratedLufs.toFixed(1)} LUFS · %${analysis.distortionEstimatePct.toFixed(1)} dist.) — bypass`,
  };

  // --- 7. Adaptive Tonal EQ (Master) ---
  const subGainDb =
    subDeficit > tuning.subDeficitTriggerDb
      ? Number(clamp((subDeficit - (tuning.subDeficitTriggerDb - 0.5)) * 0.22 * adapt, 0, tuning.maxSubCorrectionDb).toFixed(2))
      : subDeficit < tuning.subExcessTriggerDb
        ? Number(clamp((subDeficit - (tuning.subExcessTriggerDb + 0.5)) * 0.2 * adapt, -tuning.maxSubCorrectionDb, 0).toFixed(2))
        : 0;
  const kickGainDb =
    kickRecess > tuning.kickPunchTriggerDb
      ? Number(clamp((kickRecess - (tuning.kickPunchTriggerDb - 0.4)) * 0.16 * adapt, 0, tuning.maxKickCorrectionDb).toFixed(2))
      : 0;
  const lowMidGainDb =
    mudExcess > tuning.lowMidMudTriggerDb
      ? Number((-clamp((mudExcess - (tuning.lowMidMudTriggerDb - 0.4)) * 0.2 * adapt, 0.2, tuning.maxLowMidCutDb)).toFixed(2))
      : 0;
  const presenceGainDb =
    !vocalHarshRisk && upperDull > tuning.upperDullTriggerDb
      ? Number(clamp((upperDull - (tuning.upperDullTriggerDb - 0.5)) * 0.14 * adapt, 0, tuning.maxPresenceCorrectionDb).toFixed(2))
      : 0;
  const airGainDb =
    !vocalHarshRisk && highDull > tuning.airDullTriggerDb
      ? Number(clamp((highDull - (tuning.airDullTriggerDb - 0.5)) * 0.14 * adapt, 0, tuning.maxAirCorrectionDb).toFixed(2))
      : 0;

  const tonalEqEnabled =
    Math.abs(subGainDb) >= 0.2 ||
    Math.abs(kickGainDb) >= 0.2 ||
    Math.abs(lowMidGainDb) >= 0.2 ||
    Math.abs(presenceGainDb) >= 0.2 ||
    Math.abs(airGainDb) >= 0.2;

  const tonalEq: DecisionDspOverrides['tonalEq'] = {
    enabled: tonalEqEnabled,
    subGainDb,
    kickGainDb,
    lowMidGainDb,
    presenceGainDb,
    airGainDb,
    reason: tonalEqEnabled
      ? `8-bant ölçüme dayalı parçaya özel tonal dengeleme (Sub ${signed(subGainDb, 2)}, Kick ${signed(kickGainDb, 2)}, 320Hz ${signed(lowMidGainDb, 2)}, 3kHz ${signed(presenceGainDb, 2)}, 10kHz ${signed(airGainDb, 2)} dB)`
      : '8-bant frekans dengesi doğal — sabit veya kör mastering EQ uygulanmayacak (Bypass)',
  };

  // --- 8. Mid/Side Tonal EQ (Surgical M/S without artificial widening) ---
  const needsSideLowClean = analysis.lowEndPhaseCorrelation < 0.94 || analysis.stereoWidth > 52;
  const needsMidVocalFocus =
    analysis.vocalDetected &&
    analysis.midrangeClarityDb < -3.4 &&
    !vocalHarshRisk &&
    analysis.vocalHarshnessIndexDb < -6.5;
  const needsSubtleSideAir =
    analysis.stereoWidth < 24 &&
    analysis.phaseCorrelation >= 0.85 &&
    highDull > 12.5 &&
    !vocalHarshRisk;

  const midSideEnabled = needsSideLowClean || needsMidVocalFocus || needsSubtleSideAir;
  const midSideEq: DecisionDspOverrides['midSideEq'] = {
    enabled: midSideEnabled,
    sideHpfHz: needsSideLowClean ? tuning.lowEndMonoCrossoverHz : 0,
    midPresenceHz: 2200,
    midPresenceDb: needsMidVocalFocus ? Number(clamp(0.55 * adapt + 0.2, 0.35, 0.75).toFixed(2)) : 0,
    sideAirDb: needsSubtleSideAir ? Number(clamp(0.45 * adapt + 0.15, 0.3, 0.55).toFixed(2)) : 0,
    reason: midSideEnabled
      ? [
          needsSideLowClean ? `Side <${tuning.lowEndMonoCrossoverHz} Hz temizliği (Alt Faz ${analysis.lowEndPhaseCorrelation.toFixed(2)})` : null,
          needsMidVocalFocus ? 'Mid 2.2 kHz hafif vokal/gövde netleştirme' : null,
          needsSubtleSideAir ? 'Side 9.5 kHz faz-güvenli üst sahne nefesi' : null,
        ]
          .filter(Boolean)
          .join(' · ')
      : `Mid/Side tonal dengesi ve alt faz (${analysis.lowEndPhaseCorrelation.toFixed(2)}) temiz — M/S EQ bypass`,
  };

  // --- 9. Stereo Imaging ---
  const stereoTooWideOrLowPhase =
    analysis.stereoWidth > 72 || analysis.lowEndPhaseCorrelation < 0.92 || analysis.phaseCorrelation < 0.55;
  const stereoTooNarrow =
    !stereoTooWideOrLowPhase && analysis.stereoWidth < 22 && analysis.phaseCorrelation >= 0.82;
  const stereoImaging: DecisionDspOverrides['stereoImaging'] = {
    mode: stereoTooWideOrLowPhase ? 'tighten' : stereoTooNarrow ? 'widen' : 'bypass',
    monoCrossoverHz: tuning.lowEndMonoCrossoverHz,
    sideScale: stereoTooWideOrLowPhase
      ? analysis.stereoWidth > 72
        ? 0.86
        : 1.0
      : stereoTooNarrow
        ? Number(clamp(1.08 + (22 - analysis.stereoWidth) * 0.005, 1.08, 1.15).toFixed(2))
        : 1.0,
    reason: stereoTooWideOrLowPhase
      ? `Stereo/faz koruması gerekli (Faz ${analysis.phaseCorrelation.toFixed(3)} · Alt Faz ${analysis.lowEndPhaseCorrelation.toFixed(2)} · Genişlik %${analysis.stereoWidth.toFixed(0)})`
      : stereoTooNarrow
        ? `Stereo alan dar (%${analysis.stereoWidth.toFixed(0)}) ve faz güçlü (${analysis.phaseCorrelation.toFixed(2)}) — 180 Hz üstü hafif açılım`
        : `Stereo genişlik (%${analysis.stereoWidth.toFixed(0)}) ve faz (${analysis.phaseCorrelation.toFixed(3)}) zaten dengeli — yapay genişletme yasak (Bypass)`,
  };

  // --- 10. Source-Adaptive Transparent 4x True Peak Limiter (-14.0 LUFS / -1.2 dBTP Policy) ---
  let adaptiveTargetLufs = MASTERING_QUALITY_POLICY.nominalTargetLufs;
  if (analysis.dynamicRangeDr >= 11.5) {
    adaptiveTargetLufs = Math.min(adaptiveTargetLufs, -14.0);
  }
  if (analysis.integratedLufs >= -15.2 && analysis.integratedLufs <= -12.8) {
    adaptiveTargetLufs = Math.min(adaptiveTargetLufs, Number((analysis.integratedLufs + 0.5).toFixed(1)));
  } else if (analysis.integratedLufs > -12.8) {
    adaptiveTargetLufs = Number(analysis.integratedLufs.toFixed(1));
  }
  const profileGrCap = Math.min(
    MASTERING_QUALITY_POLICY.maxLimiterGainReductionDb,
    processingProfileSpec.maxLimiterGrCapDb
  );
  const maxGrDb = Number(
    clamp(
      profileGrCap + 0.25 - settings.preserveCharacterWeight * 0.55,
      0.55,
      profileGrCap
    ).toFixed(2)
  );
  const limiterNeeded =
    analysis.truePeakDbtp > MASTERING_QUALITY_POLICY.ceilingDbtp - 0.05 ||
    Math.abs(adaptiveTargetLufs - analysis.integratedLufs) >= 0.25;
  const limiter: DecisionDspOverrides['limiter'] = {
    enabled: limiterNeeded,
    targetLufs: Number(adaptiveTargetLufs.toFixed(1)),
    ceilingDbtp: MASTERING_QUALITY_POLICY.ceilingDbtp,
    maxGrDb,
    reason: limiterNeeded
      ? `Hedef ${adaptiveTargetLufs.toFixed(1)} LUFS · 4x True Peak tavanı ${MASTERING_QUALITY_POLICY.ceilingDbtp.toFixed(1)} dBTP · Maks GR ≤ ${maxGrDb.toFixed(2)} dB (DR korumalı)`
      : `Seviye (${analysis.integratedLufs.toFixed(1)} LUFS) ve True Peak (${analysis.truePeakDbtp.toFixed(2)} dBTP) hedefte — limiter bypass`,
  };

  const dspOverrides: DecisionDspOverrides = {
    deEsser,
    deHarsher,
    kickBassBalance,
    multibandComp,
    transientControl,
    harmonicSaturation,
    midSideEq,
    stereoImaging,
    tonalEq,
    limiter,
  };

  // --- Build the 8 Explicit Mastering Engineering Questions ---
  const freqIssues: string[] = [];
  if (intel?.subBassControl.status === 'Taşma / Rumble') freqIssues.push(`15–30 Hz subsonik taşma (${signed(intel.subBassControl.subsonicRatioDb)} dB)`);
  if (mudExcess > 7.2) freqIssues.push(`250–500 Hz çamurlaşma (+${mudExcess.toFixed(1)} dB)`);
  if (upperBassExcess > 12.5) freqIssues.push(`120–250 Hz üst-bas birikimi (+${upperBassExcess.toFixed(1)} dB)`);
  if (needsDeHarsh) freqIssues.push(`2–6 kHz üst-orta sertlik (${signed(upperMidExcess)} dB)`);
  if (needsDeEsser) freqIssues.push(`5–9 kHz sibilans (${signed(sibilanceIndex)} dB, ~${(peakSibilanceHz / 1000).toFixed(1)} kHz)`);
  if (analysis.resonances.length > 0) {
    freqIssues.push(`${analysis.resonances.length} dar bant rezonans (${analysis.resonances.slice(0, 2).map((r) => `${r.frequencyHz} Hz`).join(', ')})`);
  }
  if (Math.abs(subGainDb) >= 0.2) freqIssues.push(`20–60 Hz sub dengesizliği (${signed(subDeficit)} dB)`);

  const maxFreqSeverity: 'Yüksek' | 'Orta' | 'Hafif' | 'Yok' =
    mudExcess > 9.0 || sibilanceIndex > 1.5 || upperMidExcess > 3.0 || analysis.resonances.some((r) => r.excessDb >= 16)
      ? 'Yüksek'
      : freqIssues.length >= 2 || mudExcess > 7.2 || needsDeEsser
        ? 'Orta'
        : freqIssues.length === 1
          ? 'Hafif'
          : 'Yok';

  const anyEqNeeded =
    mudExcess > 7.2 ||
    upperBassExcess > 12.5 ||
    analysis.resonances.length > 0 ||
    tonalEqEnabled ||
    midSideEnabled ||
    Boolean(referenceComparison);

  const anyCompNeeded =
    multibandComp.enabled ||
    (analysis.crestFactorDb > 16.5 && analysis.integratedLufs < -19.5) ||
    analysis.dynamicRangeDr > 15.0;

  const characterPreservationRisks = [
    ...(intel?.characterRisks ?? []),
    ...(referenceComparison
      ? [`Referans eşleştirme aktif (%${referenceComparison.matchStrengthPct}) — ±3.5 dB sert kelepçe ile parça kimliği korunuyor.`]
      : []),
  ];
  if (characterPreservationRisks.length === 0) {
    characterPreservationRisks.push(
      'Genel tonal ve dinamik yapı dengeli; tüm işlemler seçici rollback korumasıyla minimum müdahale prensibinde uygulanacak.'
    );
  }
  const characterRiskLevel: MasteringDecisionPlan['characterRiskLevel'] =
    characterPreservationRisks.length >= 4 || (intel?.uncertainDimensions.length ?? 0) > 0
      ? 'Yüksek'
      : characterPreservationRisks.length >= 2
        ? 'Orta'
        : 'Düşük';

  const questions: DecisionQuestionAnswer[] = [
    {
      index: 1,
      question: 'Parçada hangi frekans sorunu var?',
      verdict: freqIssues.length > 0 ? `${freqIssues.length} ölçülebilir frekans bulgusu` : 'Belirgin frekans kusuru yok',
      justification:
        freqIssues.length > 0
          ? freqIssues.join(' · ')
          : `8-bant spektral denge puanı ${analysis.spectralBalanceScore}/100; 250–500 Hz (+${mudExcess.toFixed(1)} dB) ve üst bantlar doğal.`,
      status: freqIssues.length > 0 ? 'Müdahale Gerekli' : 'Koruma / Bypass',
    },
    {
      index: 2,
      question: 'Sorun nerede ve ne kadar şiddetli?',
      verdict: `Şiddet: ${maxFreqSeverity}`,
      justification:
        freqIssues.length > 0
          ? `Odak bölgeleri: ${freqIssues.slice(0, 3).join(' | ')} (Centroid ${analysis.spectralCentroidHz} Hz · Spektral Puan ${analysis.spectralBalanceScore}/100).`
          : `Tüm 8 bant kabul edilebilir eğimde (Centroid ${analysis.spectralCentroidHz} Hz · Rezonans 0).`,
      status:
        maxFreqSeverity === 'Yüksek' || maxFreqSeverity === 'Orta'
          ? 'Müdahale Gerekli'
          : maxFreqSeverity === 'Hafif'
            ? 'Dikkat'
            : 'Koruma / Bypass',
    },
    {
      index: 3,
      question: 'EQ gerekli mi? (Parametrik / Dinamik / Mid-Side)',
      verdict: anyEqNeeded ? 'Evet — Yalnızca hedefli EQ' : 'Hayır — Sabit/Kör EQ Bypass',
      justification: anyEqNeeded
        ? [
            mudExcess > 7.2 ? `Parametrik 275 Hz temizlik (+${mudExcess.toFixed(1)} dB)` : null,
            tonalEqEnabled ? tonalEq.reason : null,
            midSideEnabled ? `M/S EQ: ${midSideEq.reason}` : null,
            analysis.resonances.length > 0 ? `Dar bant notch (${analysis.resonances.length} tepe)` : null,
          ]
            .filter(Boolean)
            .join(' · ')
        : 'Mevcut tonal karakter dengeli olduğu için tüm statik EQ katmanları bilinçli olarak bypass edildi.',
      status: anyEqNeeded ? 'Müdahale Gerekli' : 'Koruma / Bypass',
    },
    {
      index: 4,
      question: 'Compression gerekli mi?',
      verdict: anyCompNeeded ? 'Evet — Şeffaf / RMS Tabanlı' : 'Hayır — Doğal Dinamikler Korunacak',
      justification: anyCompNeeded
        ? `DR ${analysis.dynamicRangeDr.toFixed(1)} ve Crest ${analysis.crestFactorDb.toFixed(1)} dB yüksek; RMS (${analysis.rmsDb.toFixed(1)} dBFS) referanslı hafif sıkıştırma planlandı.`
        : `DR ${analysis.dynamicRangeDr.toFixed(1)} ve Crest ${analysis.crestFactorDb.toFixed(1)} dB ideal aralıkta; multiband, paralel ve bus sıkıştırma bypass.`,
      status: anyCompNeeded ? 'Müdahale Gerekli' : 'Koruma / Bypass',
    },
    {
      index: 5,
      question: 'Kick-bass çakışması var mı?',
      verdict:
        clashSeverity === 'Yok'
          ? `Yok (${clashScore}/100)`
          : `${clashSeverity} Çakışma (${clashScore}/100)`,
      justification:
        intel?.kickBassClash.recommendation ??
        `Sub/Kick oranı ${signed(analysis.kickBassRatioDb)} dB — ${kickBassBalance.reason}`,
      status:
        clashSeverity === 'Yüksek' || clashSeverity === 'Orta'
          ? 'Müdahale Gerekli'
          : clashSeverity === 'Hafif'
            ? 'Dikkat'
            : 'Koruma / Bypass',
    },
    {
      index: 6,
      question: 'Stereo düzeltme gerekli mi?',
      verdict:
        stereoImaging.mode === 'tighten'
          ? 'Evet — Faz & Alt-Bas Mono Koruma'
          : stereoImaging.mode === 'widen'
            ? 'Evet — 180 Hz Üstü Hafif Açılım'
            : 'Hayır — Doğal Stereo Korunacak',
      justification: stereoImaging.reason,
      status: stereoImaging.mode === 'bypass' ? 'Koruma / Bypass' : 'Müdahale Gerekli',
    },
    {
      index: 7,
      question: 'Limiter gerekli mi?',
      verdict: limiterNeeded
        ? `Evet — ${limiter.targetLufs.toFixed(1)} LUFS / ${limiter.ceilingDbtp.toFixed(1)} dBTP`
        : 'Hayır — Seviye ve Tavan İdeal',
      justification: limiter.reason,
      status: limiterNeeded ? 'Müdahale Gerekli' : 'Koruma / Bypass',
    },
    {
      index: 8,
      question: 'Hangi işlem bu parçanın müzikal karakterini bozabilir?',
      verdict: `Karakter Risk Seviyesi: ${characterRiskLevel} (${characterPreservationRisks.length} koruma kuralı)`,
      justification: characterPreservationRisks.slice(0, 2).join(' '),
      status: characterRiskLevel === 'Yüksek' ? 'Dikkat' : 'Koruma / Bypass',
    },
  ];

  // --- Structured Per-Module Action Matrix ---
  const moduleActions: PlannedModuleAction[] = [
    {
      id: 'de-clip',
      name: 'Audio Restoration (De-Clip / De-Click)',
      stage: 'repair',
      action: analysis.clippedSamples >= 8 || analysis.truePeakDbtp > -0.15 ? 'active' : 'bypass',
      priority: analysis.clippedSamples >= 8 || analysis.truePeakDbtp > -0.15 ? 'kritik' : 'bypass',
      measurableTrigger: `${analysis.clippedSamples} clip · ${analysis.truePeakDbtp.toFixed(2)} dBTP`,
      rationale:
        analysis.clippedSamples >= 8 || analysis.truePeakDbtp > -0.15
          ? 'Dijital kırpılma ve tavan aşımı mastering öncesi onarılmalı.'
          : 'Kırpılma yok — sinyal temiz.',
      targetParameters:
        analysis.clippedSamples >= 8 || analysis.truePeakDbtp > -0.15
          ? 'Hermite crest onarımı + -2.4 dB headroom'
          : 'Bypass',
    },
    {
      id: 'de-esser',
      name: 'Adaptive De-Esser (5–9 kHz)',
      stage: 'repair',
      action: deEsser.enabled ? 'active' : 'bypass',
      priority: deEsser.enabled ? 'önerilen' : 'bypass',
      measurableTrigger: `5–9 kHz ${signed(sibilanceIndex)} dB · Tepe ${(peakSibilanceHz / 1000).toFixed(1)} kHz`,
      rationale: deEsser.reason,
      targetParameters: deEsser.enabled
        ? `${deEsser.centerHz} Hz · Q=${deEsser.q} · Maks -${deEsser.maxCutDb} dB (RMS Adaptif +${deEsser.adaptiveHeadroomDb} dB)`
        : 'Bypass',
    },
    {
      id: 'de-harshing',
      name: 'Adaptive De-Harshing (2–6 kHz)',
      stage: 'repair',
      action: deHarsher.enabled ? 'active' : 'bypass',
      priority: deHarsher.enabled ? 'önerilen' : 'bypass',
      measurableTrigger: `2–6 kHz / Mid ${signed(upperMidExcess)} dB`,
      rationale: deHarsher.reason,
      targetParameters: deHarsher.enabled
        ? `${deHarsher.centerHz} Hz · Q=${deHarsher.q} · Maks -${deHarsher.maxCutDb} dB`
        : 'Bypass',
    },
    {
      id: 'kick-bass-balance',
      name: 'Kick & Bass Clash Control',
      stage: 'mixing',
      action: kickBassBalance.enabled ? 'active' : 'bypass',
      priority: clashSeverity === 'Yüksek' ? 'kritik' : kickBassBalance.enabled ? 'önerilen' : 'bypass',
      measurableTrigger: `Çakışma ${clashScore}/100 · Sub/Kick ${signed(analysis.kickBassRatioDb)} dB`,
      rationale: kickBassBalance.reason,
      targetParameters: kickBassBalance.enabled
        ? `55 Hz ${signed(kickBassBalance.subAdjDb, 2)} dB${Math.abs(kickBassBalance.kickAdjDb) >= 0.2 ? ` · ${kickBassBalance.kickFocusHz} Hz ${signed(kickBassBalance.kickAdjDb, 2)} dB` : ''}`
        : 'Bypass',
    },
    {
      id: 'multiband-comp',
      name: 'RMS-Anchored Multiband Compression',
      stage: 'mixing',
      action: multibandComp.enabled ? 'active' : 'bypass',
      priority: multibandComp.enabled ? 'opsiyonel' : 'bypass',
      measurableTrigger: `DR ${analysis.dynamicRangeDr.toFixed(1)} · Crest ${analysis.crestFactorDb.toFixed(1)} dB · RMS ${analysis.rmsDb.toFixed(1)} dB`,
      rationale: multibandComp.reason,
      targetParameters: multibandComp.enabled
        ? `Thr ${multibandComp.lowThresholdDb}/${multibandComp.midThresholdDb}/${multibandComp.highThresholdDb} dB · ${multibandComp.lowRatio}:1/${multibandComp.midRatio}:1/${multibandComp.highRatio}:1`
        : 'Bypass',
    },
    {
      id: 'transient-control',
      name: 'Transient Control',
      stage: 'repair',
      action: transientControl.enabled ? 'active' : 'bypass',
      priority: transientControl.enabled ? 'opsiyonel' : 'bypass',
      measurableTrigger: `Punch ${analysis.transientPunchScore}/100 · Crest ${analysis.crestFactorDb.toFixed(1)} dB`,
      rationale: transientControl.reason,
      targetParameters: transientControl.enabled
        ? `${transientControl.mode === 'enhance' ? 'Attack Kurtarma' : 'Tepe Yumuşatma'} · Güç ${(transientControl.strength * 100).toFixed(0)}%`
        : 'Bypass',
    },
    {
      id: 'master-tonal-eq',
      name: 'Adaptive Mastering Tonal EQ',
      stage: 'mastering',
      action: tonalEq.enabled ? 'active' : 'bypass',
      priority: tonalEq.enabled ? 'önerilen' : 'bypass',
      measurableTrigger: `Sub ${signed(subDeficit)} · Mud +${mudExcess.toFixed(1)} · Üst ${signed(-upperDull)} dB`,
      rationale: tonalEq.reason,
      targetParameters: tonalEq.enabled
        ? `Sub ${signed(subGainDb, 2)} · Kick ${signed(kickGainDb, 2)} · 320Hz ${signed(lowMidGainDb, 2)} · 3kHz ${signed(presenceGainDb, 2)} · 10kHz ${signed(airGainDb, 2)} dB`
        : 'Bypass',
    },
    {
      id: 'master-mid-side-eq',
      name: 'Mid/Side Tonal EQ',
      stage: 'mastering',
      action: midSideEq.enabled ? 'active' : 'bypass',
      priority: midSideEq.enabled ? 'önerilen' : 'bypass',
      measurableTrigger: `Alt Faz ${analysis.lowEndPhaseCorrelation.toFixed(2)} · Genişlik %${analysis.stereoWidth.toFixed(0)} · Mid Netlik ${signed(analysis.midrangeClarityDb)} dB`,
      rationale: midSideEq.reason,
      targetParameters: midSideEq.enabled
        ? [
            midSideEq.sideHpfHz > 0 ? `Side HPF ${midSideEq.sideHpfHz} Hz` : null,
            Math.abs(midSideEq.midPresenceDb) >= 0.2 ? `Mid ${midSideEq.midPresenceHz} Hz ${signed(midSideEq.midPresenceDb, 2)} dB` : null,
            Math.abs(midSideEq.sideAirDb) >= 0.2 ? `Side 9.5 kHz ${signed(midSideEq.sideAirDb, 2)} dB` : null,
          ]
            .filter(Boolean)
            .join(' · ')
        : 'Bypass',
    },
    {
      id: 'master-harmonic',
      name: 'Gain-Compensated Harmonic Saturation',
      stage: 'mastering',
      action: harmonicSaturation.enabled ? 'active' : 'bypass',
      priority: harmonicSaturation.enabled ? 'opsiyonel' : 'bypass',
      measurableTrigger: `LUFS ${analysis.integratedLufs.toFixed(1)} · Dist. %${analysis.distortionEstimatePct.toFixed(1)}`,
      rationale: harmonicSaturation.reason,
      targetParameters: harmonicSaturation.enabled
        ? `Tanh Drive ×${harmonicSaturation.drive.toFixed(2)} (0 dB küçük-sinyal telafili)`
        : 'Bypass',
    },
    {
      id: 'master-loudness-limiter',
      name: 'Transparent 4x True Peak Limiter',
      stage: 'mastering',
      action: limiter.enabled ? 'active' : 'bypass',
      priority: limiter.enabled ? 'kritik' : 'bypass',
      measurableTrigger: `${analysis.integratedLufs.toFixed(1)} LUFS · ${analysis.truePeakDbtp.toFixed(2)} dBTP`,
      rationale: limiter.reason,
      targetParameters: limiter.enabled
        ? `Hedef ${limiter.targetLufs.toFixed(1)} LUFS · Tavan ${limiter.ceilingDbtp.toFixed(1)} dBTP · Maks GR -${limiter.maxGrDb.toFixed(2)} dB`
        : 'Bypass',
    },
  ];

  const activePlanCount = moduleActions.filter((m) => m.action === 'active').length;
  const bypassPlanCount = moduleActions.length - activePlanCount;

  const fingerprint = [
    effectiveGenre.toUpperCase(),
    processingProfileSpec.id === 'balanced-studio' ? 'PROF[BAL]' : 'PROF[NAT]',
    `EQ[${signed(subGainDb, 2)}/${signed(kickGainDb, 2)}/${signed(lowMidGainDb, 2)}/${signed(presenceGainDb, 2)}/${signed(airGainDb, 2)}]`,
    deEsser.enabled ? `DEESS[${deEsser.centerHz}Hz,-${deEsser.maxCutDb}]` : 'DEESS[OFF]',
    kickBassBalance.enabled ? `KB[${signed(subAdjDb, 2)}/${signed(kickAdjDb, 2)}]` : 'KB[OFF]',
    midSideEq.enabled ? `MS[${midSideEq.sideHpfHz}/${signed(midSideEq.midPresenceDb, 2)}/${signed(midSideEq.sideAirDb, 2)}]` : 'MS[OFF]',
    `ST[${stereoImaging.mode.toUpperCase()}]`,
    `LIM[${limiter.enabled ? `${limiter.targetLufs}/${limiter.ceilingDbtp}` : 'OFF'}]`,
  ].join('·');

  const summary = `${analysis.genreLabel} (${intel?.subgenre ?? 'Standart'}) · Profil: ${processingProfileSpec.name} · ${activePlanCount} hedefli modül aktif, ${bypassPlanCount} gereksiz modül bypass edildi · Hedef ${limiter.targetLufs.toFixed(1)} LUFS / ${limiter.ceilingDbtp.toFixed(1)} dBTP · Karakter Riski: ${characterRiskLevel}.`;

  return {
    planId: `plan_${Date.now().toString(36)}_${Math.abs(Math.round(analysis.integratedLufs * 100 + analysis.spectralCentroidHz)).toString(36)}`,
    fingerprint,
    genre: effectiveGenre,
    subgenre: intel?.subgenre ?? analysis.genreLabel,
    summary,
    characterRiskLevel,
    characterPreservationRisks,
    questions,
    moduleActions,
    dspOverrides,
  };
}
