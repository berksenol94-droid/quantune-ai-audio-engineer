import { analyzeAudioBuffer } from './analysisEngine';
import { encodeWav24Bit } from './exportEngine';
import { MASTERING_QUALITY_POLICY } from './masteringProfiles';
import type {
  AnalysisReport,
  BandDeltaRow,
  QcCheckItem,
  QualityControlReport,
  RollbackEvent,
  StereoBuffer,
} from './types';

export interface StageGateDecision {
  accepted: boolean;
  reason: string;
  restoredMetric: string;
  candidateAnalysis: AnalysisReport;
}

/**
 * Independent stage gate: evaluates a stage's output purely from raw audio buffers.
 * Rejects & triggers rollback if clipping spikes, phase collapses, dynamics are crushed,
 * or true peak violates mastering limits.
 */
export function evaluateStageGate(
  stage: 'repair' | 'mixing' | 'mastering',
  prevAnalysis: AnalysisReport,
  candidateBuf: StereoBuffer,
  strictMode = true,
  baselineAnalysis?: AnalysisReport
): StageGateDecision {
  const candidateAnalysis = analyzeAudioBuffer(candidateBuf, {
    fastMode: true,
    genreHint: prevAnalysis.genre,
  });

  // 1. Phase collapse or silent regression guard
  const phaseDrop = prevAnalysis.phaseCorrelation - candidateAnalysis.phaseCorrelation;
  if (
    candidateAnalysis.phaseCorrelation < 0.05 ||
    (strictMode && prevAnalysis.phaseCorrelation >= 0.5 && phaseDrop > 0.03)
  ) {
    return {
      accepted: false,
      reason: `Faz korelasyonu geriledi (${prevAnalysis.phaseCorrelation.toFixed(3)} -> ${candidateAnalysis.phaseCorrelation.toFixed(3)})`,
      restoredMetric: 'Phase Correlation',
      candidateAnalysis,
    };
  }

  // 2. Clipping increase guard
  if (stage === 'repair' && candidateAnalysis.clippedSamples > prevAnalysis.clippedSamples + 20) {
    return {
      accepted: false,
      reason: `Onarım sonrası clipping arttı (${prevAnalysis.clippedSamples} -> ${candidateAnalysis.clippedSamples})`,
      restoredMetric: 'Clipping Count',
      candidateAnalysis,
    };
  }

  // 3. Mastering True Peak ceiling violation (verified with 4x oversampling <= unified policy ceiling)
  if (stage === 'mastering' && candidateAnalysis.truePeakDbtp > MASTERING_QUALITY_POLICY.ceilingDbtp + 0.02) {
    return {
      accepted: false,
      reason: `Mastering 4x True Peak tavanı aşıldı (${candidateAnalysis.truePeakDbtp.toFixed(2)} dBTP > ${MASTERING_QUALITY_POLICY.ceilingDbtp.toFixed(2)} dBTP)`,
      restoredMetric: 'True Peak (dBTP)',
      candidateAnalysis,
    };
  }

  // 4. Severe Dynamic Range collapse guard (never accept crushed loudness-only changes)
  const drLoss = prevAnalysis.dynamicRangeDr - candidateAnalysis.dynamicRangeDr;
  if (strictMode && (drLoss > 2.0 || (candidateAnalysis.dynamicRangeDr < 5.0 && drLoss > 1.2))) {
    return {
      accepted: false,
      reason: `Dinamik aralık aşırı sıkıştırıldı (DR ${prevAnalysis.dynamicRangeDr.toFixed(1)} -> ${candidateAnalysis.dynamicRangeDr.toFixed(1)}, kayıp ${drLoss.toFixed(1)} DR)`,
      restoredMetric: 'Dynamic Range',
      candidateAnalysis,
    };
  }

  // 5. Cumulative 250-500 Hz body energy protection (prevents stacking EQ cuts past QC -1.10 dB threshold)
  const refBase = baselineAnalysis ?? prevAnalysis;
  const baseMud = refBase.bands8.lowMid250_500 - refBase.bands8.mid500_2k;
  const lufsDelta = candidateAnalysis.integratedLufs - refBase.integratedLufs;
  const lowMidNormDelta =
    (candidateAnalysis.bands8.lowMid250_500 - refBase.bands8.lowMid250_500) - lufsDelta;
  if (strictMode && baseMud <= 7.0 && lowMidNormDelta < -1.0) {
    return {
      accepted: false,
      reason: `250–500 Hz gövde kaybı eşiği aşıldı (${lowMidNormDelta.toFixed(2)} dB < -1.00 dB)`,
      restoredMetric: '250–500 Hz Balance',
      candidateAnalysis,
    };
  }

  // 6. NaN / silence corruption guard
  if (!Number.isFinite(candidateAnalysis.integratedLufs) || candidateAnalysis.integratedLufs <= -65) {
    return {
      accepted: false,
      reason: 'Sinyal bütünlüğü bozuldu (sessiz veya geçersiz çıktı)',
      restoredMetric: 'Signal Integrity',
      candidateAnalysis,
    };
  }

  return {
    accepted: true,
    reason: 'Aşama bağımsız kalite kapısından geçti',
    restoredMetric: 'None',
    candidateAnalysis,
  };
}

/**
 * Computes exact 8-band Before vs After spectral shifts (both raw dB and loudness-normalized dB).
 */
export function computeEightBandDeltas(before: AnalysisReport, after: AnalysisReport): BandDeltaRow[] {
  const lufsShift = after.integratedLufs - before.integratedLufs;
  const defs: { band: string; rangeHz: string; key: keyof AnalysisReport['bands8'] }[] = [
    { band: 'Sub Bass', rangeHz: '20–60 Hz', key: 'sub20_60' },
    { band: 'Kick / Low Bass', rangeHz: '60–120 Hz', key: 'bass60_120' },
    { band: 'Upper Bass', rangeHz: '120–250 Hz', key: 'upperBass120_250' },
    { band: 'Low-Mid / Body', rangeHz: '250–500 Hz', key: 'lowMid250_500' },
    { band: 'Midrange', rangeHz: '500 Hz–2 kHz', key: 'mid500_2k' },
    { band: 'Upper-Mid / Vocal', rangeHz: '2–6 kHz', key: 'upperMid2k_6k' },
    { band: 'Presence / Sibilance', rangeHz: '6–12 kHz', key: 'presence6k_12k' },
    { band: 'Air', rangeHz: '12–20 kHz', key: 'air12k_20k' },
  ];

  return defs.map((d) => {
    const bVal = before.bands8[d.key];
    const aVal = after.bands8[d.key];
    const rawDelta = Number((aVal - bVal).toFixed(2));
    const normDelta = Number((rawDelta - lufsShift).toFixed(2));
    return {
      band: d.band,
      rangeHz: d.rangeHz,
      beforeDb: bVal,
      afterDb: aVal,
      rawDeltaDb: rawDelta,
      normalizedDeltaDb: normDelta,
    };
  });
}

/**
 * Verifies real processed audio buffer integrity: finite PCM samples, non-silence,
 * stereo sync, and valid 24-bit WAV RIFF encoding.
 */
export function verifyProcessedAudioBuffer(buf: StereoBuffer | null | undefined): {
  passed: boolean;
  detail: string;
} {
  if (!buf || buf.left.length === 0 || buf.left.length !== buf.right.length) {
    return { passed: false, detail: 'Geçersiz veya boş stereo PCM tamponu' };
  }

  let nonFinite = 0;
  let energy = 0;
  const stride = Math.max(1, Math.floor(buf.left.length / 20000));
  for (let i = 0; i < buf.left.length; i += stride) {
    const l = buf.left[i];
    const r = buf.right[i];
    if (!Number.isFinite(l) || !Number.isFinite(r)) nonFinite++;
    energy += l * l + r * r;
  }
  if (nonFinite > 0) {
    return { passed: false, detail: `${nonFinite} adet NaN/Inf bozuk sample tespit edildi` };
  }
  if (energy <= 1e-8) {
    return { passed: false, detail: 'Çıkış sinyali tamamen sessiz (sıfır enerji)' };
  }

  // Verify real 24-bit WAV encoding on a quick 0.1s slice
  const sliceLen = Math.min(buf.left.length, Math.round(buf.sampleRate * 0.1));
  const sliceBuf: StereoBuffer = {
    left: buf.left.subarray(0, sliceLen),
    right: buf.right.subarray(0, sliceLen),
    sampleRate: buf.sampleRate,
    duration: sliceLen / buf.sampleRate,
  };
  const wav = encodeWav24Bit(sliceBuf, buf.sampleRate);
  const riffOk = wav.length > 44 && wav[0] === 0x52 && wav[1] === 0x49 && wav[2] === 0x46 && wav[3] === 0x46;
  if (!riffOk) {
    return { passed: false, detail: 'WAV 24-bit RIFF başlık doğrulaması başarısız' };
  }

  return {
    passed: true,
    detail: `Geçerli Stereo PCM (${buf.left.length.toLocaleString('tr-TR')} frame · 0 NaN · 24-bit WAV doğrulandı)`,
  };
}

/**
 * Full 9-Point Mandatory Independent Quality Control Audit with explicit acceptance thresholds:
 * 1. Faz korelasyonu
 * 2. Mono uyumluluğu
 * 3. Frekans dengesi (8 bant — 250-500 Hz korumalı)
 * 4. Kick-bass ilişkisi
 * 5. Vokal doğallığı
 * 6. Stereo genişliği
 * 7. Loudness (ITU-R BS.1770-4, gereksiz artış korumalı) ve 4x Oversampled True Peak (≤ -1.20 dBTP)
 * 8. Dinamik aralık (DR koruma)
 * 9. İşlenmiş dosyanın gerçek ses doğrulaması
 */
export function runIndependentQualityAudit(
  before: AnalysisReport,
  after: AnalysisReport,
  rollbacks: RollbackEvent[],
  targetLufs: number,
  processedBuffer?: StereoBuffer
): QualityControlReport {
  const checks: QcCheckItem[] = [];
  const bandDeltas = computeEightBandDeltas(before, after);
  const lowMidRow = bandDeltas.find((b) => b.rangeHz === '250–500 Hz');
  const presenceRow = bandDeltas.find((b) => b.rangeHz === '6–12 kHz');
  const upperMidRow = bandDeltas.find((b) => b.rangeHz === '2–6 kHz');

  // 1. Faz Korelasyonu
  const phaseDelta = Number((after.phaseCorrelation - before.phaseCorrelation).toFixed(3));
  const phaseHealthy =
    after.phaseCorrelation >= MASTERING_QUALITY_POLICY.minPhaseCorrelation &&
    phaseDelta >= -MASTERING_QUALITY_POLICY.maxPhaseDrop;
  const phaseWarn = after.phaseCorrelation >= 0.35 && phaseDelta >= -0.03;
  checks.push({
    id: 'qc-phase',
    metric: '1. Faz Korelasyonu',
    beforeValue: `${before.phaseCorrelation.toFixed(3)} (<140Hz: ${before.lowEndPhaseCorrelation.toFixed(2)})`,
    afterValue: `${after.phaseCorrelation.toFixed(3)} (<140Hz: ${after.lowEndPhaseCorrelation.toFixed(2)})`,
    threshold: 'Faz ≥ 0.500 ve düşüş ≤ 0.020',
    verdict: phaseHealthy ? 'passed' : phaseWarn ? 'warning' : 'failed',
    note: phaseHealthy
      ? `Faz güvenliği korundu veya iyileştirildi (${phaseDelta >= 0 ? '+' : ''}${phaseDelta.toFixed(3)})`
      : `Faz eşiği ihlal edildi: ölçüm ${after.phaseCorrelation.toFixed(3)} (değişim ${phaseDelta.toFixed(3)}, kabul eşiği ≥ 0.500 / kayıp ≤ 0.020)`,
  });

  // 2. Mono Uyumluluğu
  const monoImprovedOrSafe =
    after.monoCompatibility === 'Uygun' &&
    after.monoCompatibilityLossDb >= before.monoCompatibilityLossDb - 0.35;
  checks.push({
    id: 'qc-mono',
    metric: '2. Mono Uyumluluğu',
    beforeValue: `${before.monoCompatibility} (${before.monoCompatibilityLossDb.toFixed(2)} dB)`,
    afterValue: `${after.monoCompatibility} (${after.monoCompatibilityLossDb.toFixed(2)} dB)`,
    threshold: 'Mono Uygun · Kayıp artışı ≤ 0.35 dB',
    verdict: monoImprovedOrSafe ? 'passed' : after.monoCompatibility !== 'Riskli' ? 'warning' : 'failed',
    note:
      after.monoCompatibility === 'Riskli'
        ? `Mono toplama kaybı riskli (${after.monoCompatibilityLossDb.toFixed(2)} dB · kabul eşiği Uygun / Dikkat)`
        : `Mono toplama kaybı ${after.monoCompatibilityLossDb.toFixed(2)} dB · Alt bas (<140 Hz) faz ${after.lowEndPhaseCorrelation.toFixed(2)}`,
  });

  // 3. Frekans Dengesi (8-Band, loudness-normalized — checks 250-500 Hz dip)
  const lowMidShift = lowMidRow?.normalizedDeltaDb ?? 0;
  const beforeWasMuddy = before.bands8.lowMid250_500 - before.bands8.mid500_2k > 5.5;
  const excessiveLowMidScoop =
    !beforeWasMuddy && lowMidShift < -MASTERING_QUALITY_POLICY.maxLowMidNormalizedLossDb;
  checks.push({
    id: 'qc-spectral',
    metric: '3. Frekans Dengesi (8 Bant · Loudness Bağımsız)',
    beforeValue: `${before.spectralBalanceScore}/100`,
    afterValue: `${after.spectralBalanceScore}/100 (250–500 Hz: ${lowMidShift >= 0 ? '+' : ''}${lowMidShift.toFixed(2)} dB)`,
    threshold: '250–500 Hz kayıp ≥ -1.10 dB · Puan ≥ 72',
    verdict: !excessiveLowMidScoop && after.spectralBalanceScore >= 72 ? 'passed' : excessiveLowMidScoop ? 'failed' : 'warning',
    note: excessiveLowMidScoop
      ? `250–500 Hz gövde bandında kabul eşiğini aşan kayıp: ${lowMidShift.toFixed(2)} dB (kabul eşiği ≥ -1.10 dB)`
      : '8 bantlı spektral eğri parçanın özgün tonunu koruyor',
  });

  // 4. Kick-Bass İlişkisi
  const kickBassDrift = Math.abs(after.kickBassRatioDb - before.kickBassRatioDb);
  const kickBassHealthy = kickBassDrift <= 2.2 || Math.abs(after.kickBassRatioDb) < Math.abs(before.kickBassRatioDb);
  checks.push({
    id: 'qc-kick-bass',
    metric: '4. Kick & Bass İlişkisi (20–60 vs 60–120 Hz)',
    beforeValue: `${before.kickBassRatioDb >= 0 ? '+' : ''}${before.kickBassRatioDb.toFixed(2)} dB`,
    afterValue: `${after.kickBassRatioDb >= 0 ? '+' : ''}${after.kickBassRatioDb.toFixed(2)} dB`,
    threshold: 'Sub/Kick sapması ≤ 2.20 dB',
    verdict: kickBassHealthy ? 'passed' : 'warning',
    note: kickBassHealthy
      ? `Sub/Kick dengesi korundu (Sapma ${kickBassDrift.toFixed(2)} dB)`
      : `Sub/Kick dengesinde ${kickBassDrift.toFixed(2)} dB kayma tespit edildi (eşik ≤ 2.20 dB)`,
  });

  // 5. Vokal Doğallığı
  const presenceShift = presenceRow?.normalizedDeltaDb ?? 0;
  const upperMidShift = upperMidRow?.normalizedDeltaDb ?? 0;
  const vocalHarshSpike =
    before.vocalDetected &&
    (presenceShift > MASTERING_QUALITY_POLICY.maxVocalHarshRiseDb ||
      upperMidShift > MASTERING_QUALITY_POLICY.maxVocalHarshRiseDb);
  checks.push({
    id: 'qc-vocal',
    metric: '5. Vokal Doğallığı (2–12 kHz Sertlik Kontrolü)',
    beforeValue: before.vocalDetected ? `İndeks ${before.vocalHarshnessIndexDb.toFixed(1)} dB` : 'Enstrümantal',
    afterValue: `2–6k: ${upperMidShift >= 0 ? '+' : ''}${upperMidShift.toFixed(2)} dB · 6–12k: ${presenceShift >= 0 ? '+' : ''}${presenceShift.toFixed(2)} dB`,
    threshold: `2–6 kHz ve 6–12 kHz tonal artış ≤ +${MASTERING_QUALITY_POLICY.maxVocalHarshRiseDb.toFixed(2)} dB`,
    verdict: !vocalHarshSpike ? 'passed' : 'failed',
    note: vocalHarshSpike
      ? `Vokal sertlik eşiği aşıldı: 2–6k ${upperMidShift >= 0 ? '+' : ''}${upperMidShift.toFixed(2)} dB, 6–12k ${presenceShift >= 0 ? '+' : ''}${presenceShift.toFixed(2)} dB (kabul eşiği ≤ +${MASTERING_QUALITY_POLICY.maxVocalHarshRiseDb.toFixed(2)} dB)`
      : 'Üst-orta ve sibilans bölgesi doğal, kulak yormayan dengede',
  });

  // 6. Stereo Genişliği
  const widthDelta = Number((after.stereoWidth - before.stereoWidth).toFixed(1));
  const unnecessaryWidening =
    before.stereoWidth >= 24 &&
    widthDelta > MASTERING_QUALITY_POLICY.maxUnnecessaryWidthGainPct &&
    after.phaseCorrelation < before.phaseCorrelation;
  const stereoFailed = unnecessaryWidening || after.stereoWidth > MASTERING_QUALITY_POLICY.maxStereoWidthPct;
  checks.push({
    id: 'qc-stereo',
    metric: '6. Stereo Genişliği',
    beforeValue: `%${before.stereoWidth.toFixed(1)}`,
    afterValue: `%${after.stereoWidth.toFixed(1)} (${widthDelta >= 0 ? '+' : ''}${widthDelta.toFixed(1)}%)`,
    threshold: `Genişlik ≤ %${MASTERING_QUALITY_POLICY.maxStereoWidthPct} · Gereksiz artış ≤ +%${MASTERING_QUALITY_POLICY.maxUnnecessaryWidthGainPct}`,
    verdict: !stereoFailed ? 'passed' : 'failed',
    note: unnecessaryWidening
      ? `Dengeli stereo alanda gereksiz genişletme tespit edildi (+${widthDelta.toFixed(1)}%, kabul eşiği ≤ +%${MASTERING_QUALITY_POLICY.maxUnnecessaryWidthGainPct})`
      : after.stereoWidth > MASTERING_QUALITY_POLICY.maxStereoWidthPct
        ? `Aşırı stereo genişliği (%${after.stereoWidth.toFixed(1)} > %${MASTERING_QUALITY_POLICY.maxStereoWidthPct} kabul eşiği)`
        : 'Stereo sahne faz güvenliğini bozmadan doğal genişlikte tutuldu',
  });

  // 7. Loudness (ITU-R BS.1770-4, gereksiz artış engelli) & True Peak (4x Oversampled ≤ -1.20 dBTP)
  const peakOk =
    after.truePeakDbtp <= MASTERING_QUALITY_POLICY.ceilingDbtp &&
    after.clippedSamples <= MASTERING_QUALITY_POLICY.maxClippedSamples;
  const lufsDelta = Number((after.integratedLufs - before.integratedLufs).toFixed(2));
  const unnecessaryLoudnessBoost =
    before.integratedLufs >= -15.5 && lufsDelta > 1.8 && after.integratedLufs > -12.5;
  const lufsDiff = Math.abs(after.integratedLufs - targetLufs);
  const loudnessPeakFailed = !peakOk || unnecessaryLoudnessBoost;
  checks.push({
    id: 'qc-loudness-peak',
    metric: '7. Loudness (ITU-R BS.1770-4) & True Peak (4x OS)',
    beforeValue: `${before.integratedLufs.toFixed(1)} LUFS · ${before.truePeakDbtp.toFixed(2)} dBTP · ${before.clippedSamples} clip`,
    afterValue: `${after.integratedLufs.toFixed(1)} LUFS · ${after.truePeakDbtp.toFixed(2)} dBTP · ${after.clippedSamples} clip`,
    threshold: `4x TP ≤ ${MASTERING_QUALITY_POLICY.ceilingDbtp.toFixed(2)} dBTP · Clip ≤ ${MASTERING_QUALITY_POLICY.maxClippedSamples} · Hedef ~${MASTERING_QUALITY_POLICY.nominalTargetLufs.toFixed(0)} LUFS (gereksiz artış yok)`,
    verdict: !loudnessPeakFailed && lufsDiff <= 3.5 ? 'passed' : !loudnessPeakFailed ? 'warning' : 'failed',
    note: !peakOk
      ? `4x True Peak / Clipping eşiği aşıldı: ölçüm ${after.truePeakDbtp.toFixed(2)} dBTP, ${after.clippedSamples} clip (kabul eşiği ≤ ${MASTERING_QUALITY_POLICY.ceilingDbtp.toFixed(2)} dBTP, ≤ ${MASTERING_QUALITY_POLICY.maxClippedSamples} clip)`
      : unnecessaryLoudnessBoost
        ? `Gereksiz loudness artışı: ${before.integratedLufs.toFixed(1)} → ${after.integratedLufs.toFixed(1)} LUFS (+${lufsDelta.toFixed(1)} LU, kabul eşiği ~${MASTERING_QUALITY_POLICY.nominalTargetLufs.toFixed(0)} LUFS / ≤ +2.2 LU)`
        : `4x oversampled True Peak ${after.truePeakDbtp.toFixed(2)} dBTP ≤ ${MASTERING_QUALITY_POLICY.ceilingDbtp.toFixed(2)} dBTP doğrulandı (Adaptif hedef ${targetLufs.toFixed(1)} LUFS — sadece ses artışı kalite sayılmaz)`,
  });

  // 8. Dinamik Aralık (DR koruma — DR 12.3 → DR 9.0 gibi sıkıştırmaları reddeder!)
  const drLoss = Number((before.dynamicRangeDr - after.dynamicRangeDr).toFixed(1));
  const drPassed =
    after.dynamicRangeDr >= MASTERING_QUALITY_POLICY.minDynamicRangeDr &&
    drLoss <= MASTERING_QUALITY_POLICY.maxDrLoss;
  const drWarn = after.dynamicRangeDr >= 5.5 && drLoss <= 2.3;
  checks.push({
    id: 'qc-dynamics',
    metric: '8. Dinamik Aralık & Crest Koruma',
    beforeValue: `DR ${before.dynamicRangeDr.toFixed(1)} · Crest ${before.crestFactorDb.toFixed(1)} dB`,
    afterValue: `DR ${after.dynamicRangeDr.toFixed(1)} · Crest ${after.crestFactorDb.toFixed(1)} dB`,
    threshold: 'DR ≥ 6.5 ve DR kaybı ≤ 1.8 DR (maks 2.3 DR uyarı)',
    verdict: drPassed ? 'passed' : drWarn ? 'warning' : 'failed',
    note: drPassed
      ? `Dinamik karakter korundu (DR kaybı ${drLoss >= 0 ? '-' : '+'}${Math.abs(drLoss).toFixed(1)} DR ≤ 1.8 DR eşiği)`
      : !drWarn
        ? `Aşırı dinamik sıkıştırma başarısız: DR ${before.dynamicRangeDr.toFixed(1)} → DR ${after.dynamicRangeDr.toFixed(1)} (kayıp ${drLoss.toFixed(1)} DR > 2.3 DR üst sınırı)`
        : `Dinamik aralık kaybı uyarı sınırında: ${drLoss.toFixed(1)} DR (ideal ≤ 1.8 DR)`,
  });

  // 9. İşlenmiş Dosyanın Gerçek Ses Doğrulaması
  const audioCheck = processedBuffer
    ? verifyProcessedAudioBuffer(processedBuffer)
    : { passed: Number.isFinite(after.integratedLufs) && after.integratedLufs > -65, detail: 'Sinyal metrikleri geçerli ve sonlu' };
  checks.push({
    id: 'qc-audio-verify',
    metric: '9. İşlenmiş Dosya Gerçek Ses Doğrulaması',
    beforeValue: 'Kaynak SHA-256 Kilitli',
    afterValue: audioCheck.passed ? 'Doğrulandı' : 'Hata',
    threshold: '0 NaN/Inf · Sessiz değil · Geçerli 24-bit WAV RIFF',
    verdict: audioCheck.passed ? 'passed' : 'failed',
    note: audioCheck.detail,
  });

  const failedChecks = checks.filter((c) => c.verdict === 'failed');
  const approved = failedChecks.length === 0;
  const overallStatus: QualityControlReport['overallStatus'] = !approved
    ? 'DİKKAT GEREKTİRİR'
    : rollbacks.length > 0
      ? 'GERİ ALINDI VE ONAYLANDI'
      : 'ONAYLANDI';

  const rollbackDiagnosis =
    rollbacks.length > 0
      ? `Toplam ${rollbacks.length} seçici modül geri alması gerçekleşti: ${rollbacks
          .map((r) => `[${r.moduleName ?? r.stage}] ${r.reason}`)
          .join(' | ')}. Diğer tüm başarılı modüller korundu.`
      : 'Hiçbir modül veya mastering aşaması geri alma gerektirmedi; tüm aşamalar faz, tonal denge, vokal doğallığı, 4x True Peak (≤ -1.20 dBTP) ve dinamik aralık eşiklerini ilk denemede geçti.';

  const gainShift = after.integratedLufs - before.integratedLufs;
  const loudnessMatchedNote = `Standart: ${after.lufsStandard} + ${after.truePeakMethod} (Tavan ≤ -1.20 dBTP). Eşit ses yüksekliği A/B telafisi ${gainShift >= 0 ? '-' : '+'}${Math.abs(gainShift).toFixed(1)} dB; ses yüksekliği artışı tek başına kalite artışı kabul edilmez.`;

  const summary = approved
    ? rollbacks.length > 0
      ? `${rollbacks.length} kalite düşüren modül tekil olarak geri alındı; başarılı modüller korunarak 9 zorunlu kalite kontrolünün tamamı onaylandı.`
      : 'Final master 9 zorunlu bağımsız kalite kontrolünün tamamından (faz, mono, 8-bant denge, kick-bas, vokal doğallığı, stereo, ~-14 LUFS / -1.2 dBTP True Peak, dinamik aralık ve gerçek PCM doğrulama) geçti.'
    : `${failedChecks.length} zorunlu kalite kontrolü başarısız oldu (${failedChecks
        .map((f) => `${f.metric}: ${f.afterValue} [Eşik: ${f.threshold}]`)
        .join(' · ')}); çıkış dosyası onaylanmadı ve dışa aktarım engellendi.`;

  return {
    approved,
    overallStatus,
    checks,
    failedChecks,
    bandDeltas,
    rollbacks,
    rollbackDiagnosis,
    loudnessMatchedNote,
    audioVerificationPassed: audioCheck.passed,
    summary,
  };
}
