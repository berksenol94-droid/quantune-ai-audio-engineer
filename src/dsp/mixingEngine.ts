import {
  applyStereoBiquad,
  clamp,
  cloneBuffer,
  dbToLinear,
  designBiquad,
  linearToDb,
} from './fft';
import { analyzeAudioBuffer } from './analysisEngine';
import { captureModuleMetrics, runModuleWithSelectiveRollback } from './moduleGuard';
import { monoMakerBelowHz } from './repairEngine';
import {
  applyMixingUserControls,
  hasActiveMixingUserControls,
  type MixingControlsState,
} from './studioControls';
import type {
  AnalysisReport,
  MasteringDecisionPlan,
  MixingResult,
  ModuleExecutionLog,
  RollbackEvent,
  StemTrack,
  StereoBuffer,
} from './types';

function compressBand(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  thresholdDb: number,
  ratio: number,
  attackMs: number,
  releaseMs: number,
  makeupDb = 0
): void {
  const atk = Math.exp(-1 / (sampleRate * (attackMs / 1000)));
  const rel = Math.exp(-1 / (sampleRate * (releaseMs / 1000)));
  const makeup = dbToLinear(makeupDb);
  let envDb = -90;

  for (let i = 0; i < left.length; i++) {
    const peak = Math.max(Math.abs(left[i]), Math.abs(right[i]));
    const inDb = linearToDb(peak);
    envDb = inDb > envDb ? atk * envDb + (1 - atk) * inDb : rel * envDb + (1 - rel) * inDb;

    let gainDb = 0;
    if (envDb > thresholdDb) {
      gainDb = (thresholdDb - envDb) * (1 - 1 / ratio);
    }
    const g = dbToLinear(gainDb) * makeup;
    left[i] *= g;
    right[i] *= g;
  }
}

export function mixMultitrackStems(stems: StemTrack[]): StereoBuffer | null {
  const activeStems = stems.filter((s) => !s.muted);
  const soloStems = activeStems.filter((s) => s.solo);
  const effective = soloStems.length > 0 ? soloStems : activeStems;
  if (effective.length === 0) return null;

  const sampleRate = effective[0].buffer.sampleRate;
  const maxLen = Math.max(...effective.map((s) => s.buffer.left.length));
  const outL = new Float32Array(maxLen);
  const outR = new Float32Array(maxLen);

  for (const stem of effective) {
    const cloned = cloneBuffer(stem.buffer);
    if (stem.role === 'bass') {
      applyStereoBiquad(cloned, 'lowpass', 320, 0.7071, 0);
    } else if (stem.role === 'vocals') {
      applyStereoBiquad(cloned, 'highpass', 100, 0.7071, 0);
    } else if (stem.role === 'synths') {
      applyStereoBiquad(cloned, 'highpass', 120, 0.7071, 0);
    }

    const gain = dbToLinear(stem.gainDb);
    const panAngle = ((clamp(stem.pan, -1, 1) + 1) * Math.PI) / 4;
    const panL = Math.cos(panAngle) * gain;
    const panR = Math.sin(panAngle) * gain;

    const len = cloned.left.length;
    for (let i = 0; i < len; i++) {
      outL[i] += cloned.left[i] * panL;
      outR[i] += cloned.right[i] * panR;
    }
  }

  return {
    left: outL,
    right: outR,
    sampleRate,
    duration: maxLen / sampleRate,
  };
}

/**
 * Professional Mixing Engine (Need-Driven + Selective Per-Module Rollback):
 * - Never widens stereo if stereo width is already healthy (>=24%) or phase is <0.78.
 * - Never scoops 250-500 Hz unless real masking exists (>5.2 dB excess).
 * - Protects vocal naturalness and avoids unnecessary compression on balanced mixes.
 */
export function runMixingEngine(
  source: StereoBuffer,
  initialAnalysis: AnalysisReport,
  stems?: StemTrack[],
  strictRollback = true,
  baselineAnalysis?: AnalysisReport,
  decisionPlan?: MasteringDecisionPlan | null,
  userControls?: MixingControlsState | null
): MixingResult {
  const multitrackBuf = stems && stems.length > 0 ? mixMultitrackStems(stems) : null;
  let currentBuf = multitrackBuf ? multitrackBuf : cloneBuffer(source);
  let currentAnalysis = initialAnalysis;
  const sourceBaseline = baselineAnalysis ?? initialAnalysis;
  const modules: ModuleExecutionLog[] = [];
  const rollbacks: RollbackEvent[] = [];

  const pushBypass = (id: string, name: string, reason: string) => {
    const snap = captureModuleMetrics(currentAnalysis);
    modules.push({
      id,
      name,
      stage: 'mixing',
      active: false,
      rolledBack: false,
      reason,
      parameters: 'Bypass',
      impactSummary: 'Gereksiz işlem uygulanmadı',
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
    extraPolicy?: { allowPhaseDropMax?: number; allowLowMidDropMaxDb?: number }
  ) => {
    const res = runModuleWithSelectiveRollback(
      currentBuf,
      currentAnalysis,
      {
        stage: 'mixing',
        moduleId: id,
        moduleName: name,
        strict: strictRollback,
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
        stage: 'mixing',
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
        stage: 'mixing',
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
  };

  // 1. Multitrack Stem Processing
  const snap0 = captureModuleMetrics(currentAnalysis);
  modules.push({
    id: 'multitrack-mix',
    name: 'Multitrack Processing',
    stage: 'mixing',
    active: Boolean(multitrackBuf),
    rolledBack: false,
    reason: multitrackBuf
      ? `${stems?.length} kanal ayrı role göre EQ, pan ve seviyelendirme ile toplandı`
      : 'Stereo dosya — kanal ayrıştırmasız şeffaf stereo zincir aktif',
    parameters: multitrackBuf ? 'Role-based HPF + Equal-Power Pan' : 'Stereo Mode',
    impactSummary: multitrackBuf ? 'Kanal bazlı miks toplandı' : 'Gereksiz kanal dönüşümü yapılmadı',
    beforeMetrics: snap0,
    afterMetrics: snap0,
  });

  // 2. Kick & Bass Balance (Driven by Decision Plan clash score & Sub/Kick ratio)
  const planKb = decisionPlan?.dspOverrides.kickBassBalance;
  const kickBassImbalance = planKb ? planKb.enabled : Math.abs(currentAnalysis.kickBassRatioDb) > 4.5;
  if (kickBassImbalance) {
    const subAdj = planKb ? planKb.subAdjDb : clamp(-currentAnalysis.kickBassRatioDb * 0.16, -1.0, 1.0);
    const kickFocusHz = planKb?.kickFocusHz ?? 88;
    const kickAdj = planKb?.kickAdjDb ?? 0;
    const paramDesc = [
      Math.abs(subAdj) >= 0.2 ? `55 Hz ${subAdj >= 0 ? '+' : ''}${subAdj.toFixed(2)} dB (Q=1.3)` : null,
      Math.abs(kickAdj) >= 0.2 ? `${kickFocusHz} Hz ${kickAdj >= 0 ? '+' : ''}${kickAdj.toFixed(2)} dB (Q=1.6)` : null,
    ]
      .filter(Boolean)
      .join(' · ');
    runGuarded(
      'kick-bass-balance',
      'Kick & Bass Balance / Sidechain',
      planKb?.reason ?? `Sub (20–60 Hz) ve Kick (60–120 Hz) arasında ${currentAnalysis.kickBassRatioDb.toFixed(1)} dB dengesizlik mevcut`,
      paramDesc || '55 Hz Kontrollü Denge',
      'Kick ve sub bas ilişkisi orijinal ağırlığı koruyarak dengelendi',
      (draft) => {
        if (Math.abs(subAdj) >= 0.2) applyStereoBiquad(draft, 'peaking', 55, 1.3, subAdj);
        if (Math.abs(kickAdj) >= 0.2) applyStereoBiquad(draft, 'peaking', kickFocusHz, 1.6, kickAdj);
      }
    );
  } else {
    pushBypass(
      'kick-bass-balance',
      'Kick & Bass Balance / Sidechain',
      planKb?.reason ?? `Kick & Bass dengesi doğal (${currentAnalysis.kickBassRatioDb.toFixed(1)} dB) — bozulmadı`
    );
  }

  // 3. Frequency Masking Resolution (ONLY when genuine 250-500 Hz masking > 7.2 dB exists!)
  const lowMidMasking = currentAnalysis.bands8.lowMid250_500 - currentAnalysis.bands8.mid500_2k;
  if (lowMidMasking > 7.2) {
    const cutDb = -clamp((lowMidMasking - 6.8) * 0.25, 0.4, 0.8);
    runGuarded(
      'frequency-masking',
      'Frequency Masking Resolution',
      `250–500 Hz bölgesinde maskeleme tespit edildi (+${lowMidMasking.toFixed(1)} dB)`,
      `340 Hz Maskeleme Temizliği (${cutDb.toFixed(1)} dB, Q=1.9)`,
      '250–500 Hz gövde kaybı yaratmadan orta bant açıldı',
      (draft) => {
        applyStereoBiquad(draft, 'peaking', 340, 1.9, cutDb);
      },
      { allowLowMidDropMaxDb: 0.75 }
    );
  } else {
    pushBypass(
      'frequency-masking',
      'Frequency Masking Resolution',
      `250–500 Hz maskeleme yok (+${lowMidMasking.toFixed(1)} dB) — gereksiz kesim atlandı`
    );
  }

  // 4. Vocal Level Optimization (ONLY if vocals are buried AND not bright/harsh)
  const vocalNeedsLift =
    currentAnalysis.vocalDetected &&
    currentAnalysis.midrangeClarityDb < -3.0 &&
    currentAnalysis.vocalHarshnessIndexDb < -6.0;
  if (vocalNeedsLift) {
    runGuarded(
      'vocal-level-opt',
      'Vocal Level Optimization',
      `Vokal orta bandı geri planda (${currentAnalysis.midrangeClarityDb.toFixed(1)} dB)`,
      'Mid 1.6 kHz +0.7 dB (Üst frekans sertlik korumalı)',
      'Vokal doğallığı korunarak miks içinde dengelendi',
      (draft) => {
        const { b0, b1, b2, a1, a2 } = designBiquad('peaking', draft.sampleRate, 1600, 1.2, 0.7);
        let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
        for (let i = 0; i < draft.left.length; i++) {
          const mid = Math.fround(0.5 * (draft.left[i] + draft.right[i]));
          const side = Math.fround(0.5 * (draft.left[i] - draft.right[i]));
          const midEqd = Math.fround(b0 * mid + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2);
          x2 = x1; x1 = mid; y2 = y1; y1 = midEqd;
          draft.left[i] = midEqd + side;
          draft.right[i] = midEqd - side;
        }
      }
    );
  } else {
    pushBypass(
      'vocal-level-opt',
      'Vocal Level Optimization',
      currentAnalysis.vocalDetected
        ? 'Vokal seviyesi ve doğallığı dengeli — ek parlaklık uygulanmadı'
        : 'Enstrümantal ağırlıklı parça'
    );
  }

  // 5. 3-Band Multiband Compression (RMS-anchored & Decision Plan driven; never squashes natural DR 10-14 mixes)
  const planMb = decisionPlan?.dspOverrides.multibandComp;
  const needsMultiband = planMb
    ? planMb.enabled && (currentAnalysis.dynamicRangeDr > 14.0 || currentAnalysis.crestFactorDb > 15.5)
    : currentAnalysis.dynamicRangeDr > 14.5 || currentAnalysis.crestFactorDb > 16.0;
  if (needsMultiband) {
    const lowThr = planMb?.lowThresholdDb ?? -15;
    const midThr = planMb?.midThresholdDb ?? -17;
    const highThr = planMb?.highThresholdDb ?? -21;
    const lowRat = planMb?.lowRatio ?? 1.35;
    const midRat = planMb?.midRatio ?? 1.25;
    const highRat = planMb?.highRatio ?? 1.3;
    runGuarded(
      'multiband-comp',
      'Multiband Compression',
      planMb?.reason ?? `Aşırı geniş dinamik dalgalanma (DR ${currentAnalysis.dynamicRangeDr.toFixed(1)}) — çok hafif 3 bantlı dengeleme`,
      `Crossover 200 Hz / 3.4 kHz · Thr ${lowThr}/${midThr}/${highThr} dB · ${lowRat}:1 / ${midRat}:1 / ${highRat}:1`,
      'Dinamik canlılığı koruyarak parçanın RMS seviyesine uyarlı hafif bant tutarlılığı sağlandı',
      (draft) => {
        const lpLow = designBiquad('lowpass', draft.sampleRate, 200, 0.7071, 0);
        const lpMid = designBiquad('lowpass', draft.sampleRate, 3400, 0.7071, 0);
        const sr = draft.sampleRate;

        const atkL = Math.exp(-1 / (sr * 0.028)), relL = Math.exp(-1 / (sr * 0.14));
        const atkM = Math.exp(-1 / (sr * 0.02)), relM = Math.exp(-1 / (sr * 0.12));
        const atkH = Math.exp(-1 / (sr * 0.012)), relH = Math.exp(-1 / (sr * 0.09));
        let envL = -90, envM = -90, envH = -90;

        let lx1L = 0, lx2L = 0, ly1L = 0, ly2L = 0;
        let lx1R = 0, lx2R = 0, ly1R = 0, ly2R = 0;
        let mx1L = 0, mx2L = 0, my1L = 0, my2L = 0;
        let mx1R = 0, mx2R = 0, my1R = 0, my2R = 0;

        for (let i = 0; i < draft.left.length; i++) {
          const xL = draft.left[i];
          const xR = draft.right[i];

          const lowL = Math.fround(lpLow.b0 * xL + lpLow.b1 * lx1L + lpLow.b2 * lx2L - lpLow.a1 * ly1L - lpLow.a2 * ly2L);
          lx2L = lx1L; lx1L = xL; ly2L = ly1L; ly1L = lowL;
          const lowR = Math.fround(lpLow.b0 * xR + lpLow.b1 * lx1R + lpLow.b2 * lx2R - lpLow.a1 * ly1R - lpLow.a2 * ly2R);
          lx2R = lx1R; lx1R = xR; ly2R = ly1R; ly1R = lowR;

          const bhL = Math.fround(lpMid.b0 * xL + lpMid.b1 * mx1L + lpMid.b2 * mx2L - lpMid.a1 * my1L - lpMid.a2 * my2L);
          mx2L = mx1L; mx1L = xL; my2L = my1L; my1L = bhL;
          const bhR = Math.fround(lpMid.b0 * xR + lpMid.b1 * mx1R + lpMid.b2 * mx2R - lpMid.a1 * my1R - lpMid.a2 * my2R);
          mx2R = mx1R; mx1R = xR; my2R = my1R; my1R = bhR;

          const midL = Math.fround(bhL - lowL);
          const midR = Math.fround(bhR - lowR);
          const highL = Math.fround(xL - bhL);
          const highR = Math.fround(xR - bhR);

          const inL = linearToDb(Math.max(Math.abs(lowL), Math.abs(lowR)));
          envL = inL > envL ? atkL * envL + (1 - atkL) * inL : relL * envL + (1 - relL) * inL;
          const gL = envL > lowThr ? dbToLinear((lowThr - envL) * (1 - 1 / lowRat)) : 1;

          const inM = linearToDb(Math.max(Math.abs(midL), Math.abs(midR)));
          envM = inM > envM ? atkM * envM + (1 - atkM) * inM : relM * envM + (1 - relM) * inM;
          const gM = envM > midThr ? dbToLinear((midThr - envM) * (1 - 1 / midRat)) : 1;

          const inH = linearToDb(Math.max(Math.abs(highL), Math.abs(highR)));
          envH = inH > envH ? atkH * envH + (1 - atkH) * inH : relH * envH + (1 - relH) * inH;
          const gH = envH > highThr ? dbToLinear((highThr - envH) * (1 - 1 / highRat)) : 1;

          draft.left[i] = lowL * gL + midL * gM + highL * gH;
          draft.right[i] = lowR * gL + midR * gM + highR * gH;
        }
      }
    );
  } else {
    pushBypass(
      'multiband-comp',
      'Multiband Compression',
      planMb?.reason ?? `Dinamik aralık doğal ve sağlıklı (DR ${currentAnalysis.dynamicRangeDr.toFixed(1)}) — gereksiz sıkıştırma yapılmadı`
    );
  }

  // 6. Parallel Compression (Only for very quiet / over-dynamic unmastered stems)
  const parallelActive = currentAnalysis.crestFactorDb > 16.5 && currentAnalysis.integratedLufs < -19.5;
  if (parallelActive) {
    runGuarded(
      'parallel-comp',
      'Parallel Compression',
      `Çok yüksek crest (${currentAnalysis.crestFactorDb.toFixed(1)} dB) ve düşük seviye`,
      '2.8:1 Paralel Bus · %8 Wet Blend',
      'Transientleri ezmeden hafif gövde yoğunluğu eklendi',
      (draft) => {
        const atk = Math.exp(-1 / (draft.sampleRate * 0.012));
        const rel = Math.exp(-1 / (draft.sampleRate * 0.1));
        const makeup = dbToLinear(1.2);
        let envDb = -90;
        const wet = 0.08;
        const dry = 1 - wet;
        for (let i = 0; i < draft.left.length; i++) {
          const xL = draft.left[i];
          const xR = draft.right[i];
          const inDb = linearToDb(Math.max(Math.abs(xL), Math.abs(xR)));
          envDb = inDb > envDb ? atk * envDb + (1 - atk) * inDb : rel * envDb + (1 - rel) * inDb;
          const gainDb = envDb > -26 ? (-26 - envDb) * (1 - 1 / 2.8) : 0;
          const g = dbToLinear(gainDb) * makeup;
          draft.left[i] = xL * dry + xL * g * wet;
          draft.right[i] = xR * dry + xR * g * wet;
        }
      }
    );
  } else {
    pushBypass('parallel-comp', 'Parallel Compression', 'Dinamik yoğunluk yeterli — paralel sıkıştırma atlandı');
  }

  // 7. Analog Saturation (Gain-compensated 1/drive unity small-signal warmth — zero unintended +2.3 dB level jump!)
  const planSat = decisionPlan?.dspOverrides.harmonicSaturation;
  const satActive = planSat
    ? planSat.enabled && currentAnalysis.distortionEstimatePct < 1.2
    : currentAnalysis.distortionEstimatePct < 1.0 && currentAnalysis.integratedLufs < -17.5;
  if (satActive) {
    const drive = clamp(planSat?.drive ?? 1.08, 1.04, 1.22);
    runGuarded(
      'analog-saturation',
      'Analog Saturation',
      planSat?.reason ?? 'Düşük seviye & temiz headroom — kazanç telafili şeffaf analog sıcaklık',
      `Soft-Clip Tanh Drive ×${drive.toFixed(2)} (0 dB küçük-sinyal telafili)`,
      'Seviye sıçraması yaratmadan dinamik aralığı koruyan hafif harmonik sıcaklık eklendi',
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
      'analog-saturation',
      'Analog Saturation',
      planSat?.reason ?? 'Doğal harmonik doku ve dinamikler korunuyor — ekstra satürasyon atlandı'
    );
  }

  // 8. Stereo Imaging — STRICTLY PHASE-SAFE & Decision Plan driven!
  const planStereo = decisionPlan?.dspOverrides.stereoImaging;
  const stereoTooWideOrLowPhase =
    currentAnalysis.stereoWidth > 72 ||
    currentAnalysis.lowEndPhaseCorrelation < 0.92 ||
    planStereo?.mode === 'tighten';
  const stereoTooNarrow =
    !stereoTooWideOrLowPhase &&
    (planStereo ? planStereo.mode === 'widen' : currentAnalysis.stereoWidth < 22) &&
    currentAnalysis.phaseCorrelation >= 0.82 &&
    currentAnalysis.stereoWidth < 22;
  const monoXover = planStereo?.monoCrossoverHz ?? 130;
  if (stereoTooWideOrLowPhase) {
    runGuarded(
      'stereo-imaging',
      'Stereo Imaging (Phase & Mono Guard)',
      planStereo?.reason ?? `Alt frekans faz güvenliği (<140 Hz: ${currentAnalysis.lowEndPhaseCorrelation.toFixed(2)}) veya aşırı genişlik (%${currentAnalysis.stereoWidth.toFixed(0)})`,
      `<${monoXover} Hz Mono Sabitleme + Kontrollü M/S Denge`,
      'Faz korelasyonu ve mono uyumluluk iyileştirildi',
      (draft) => {
        monoMakerBelowHz(draft, monoXover);
        if (currentAnalysis.stereoWidth > 72) {
          const sScale = clamp(planStereo?.sideScale ?? 0.86, 0.78, 0.94);
          for (let i = 0; i < draft.left.length; i++) {
            const m = 0.5 * (draft.left[i] + draft.right[i]);
            const s = 0.5 * (draft.left[i] - draft.right[i]) * sScale;
            draft.left[i] = m + s;
            draft.right[i] = m - s;
          }
        }
      }
    );
  } else if (stereoTooNarrow) {
    const sideGain = clamp(planStereo?.sideScale ?? 1.14, 1.06, 1.16);
    runGuarded(
      'stereo-imaging',
      'Stereo Imaging',
      planStereo?.reason ?? `Stereo alan belirgin şekilde dar (%${currentAnalysis.stereoWidth.toFixed(0)}) ve faz yüksek (${currentAnalysis.phaseCorrelation.toFixed(2)})`,
      `180 Hz üstü hafif M/S ×${sideGain.toFixed(2)} · <140 Hz Mono Kilitli`,
      'Faz güvenliğini koruyarak dar stereo alanı hafifçe açıldı',
      (draft) => {
        const hpSide = designBiquad('highpass', draft.sampleRate, 180, 0.7071, 0);
        const allpass = designBiquad('allpass', draft.sampleRate, 920, 0.7, 0);
        const isNearMono = currentAnalysis.stereoWidth < 8;
        let sx1 = 0, sx2 = 0, sy1 = 0, sy2 = 0;
        let ax1 = 0, ax2 = 0, ay1 = 0, ay2 = 0;

        for (let i = 0; i < draft.left.length; i++) {
          const mid = Math.fround(0.5 * (draft.left[i] + draft.right[i]));
          const side = Math.fround(0.5 * (draft.left[i] - draft.right[i]));
          const sideHigh = Math.fround(hpSide.b0 * side + hpSide.b1 * sx1 + hpSide.b2 * sx2 - hpSide.a1 * sy1 - hpSide.a2 * sy2);
          sx2 = sx1; sx1 = side; sy2 = sy1; sy1 = sideHigh;
          const monoDecor = Math.fround(allpass.b0 * mid + allpass.b1 * ax1 + allpass.b2 * ax2 - allpass.a1 * ay1 - allpass.a2 * ay2);
          ax2 = ax1; ax1 = mid; ay2 = ay1; ay1 = monoDecor;

          const lowSide = side - sideHigh;
          const enhancedSide =
            lowSide * 0.65 +
            sideHigh * sideGain +
            (isNearMono ? (monoDecor - mid) * 0.1 : 0);
          draft.left[i] = mid + enhancedSide;
          draft.right[i] = mid - enhancedSide;
        }
      },
      { allowPhaseDropMax: 0.025 }
    );
  } else {
    pushBypass(
      'stereo-imaging',
      'Stereo Imaging',
      planStereo?.reason ?? `Stereo genişliği (%${currentAnalysis.stereoWidth.toFixed(0)}) ve faz (${currentAnalysis.phaseCorrelation.toFixed(3)}) zaten dengeli — gereksiz genişletme uygulanmadı`
    );
  }

  // 9. Bus Glue (Only when dynamic range > 15.0 so natural DR 10-14 mixes are NEVER squashed)
  if (currentAnalysis.dynamicRangeDr > 15.0) {
    runGuarded(
      'bus-glue',
      'Bus Processing & Reverb Control',
      `Çok geniş tepe dinamikleri (DR ${currentAnalysis.dynamicRangeDr.toFixed(1)}) için şeffaf bus bütünlüğü`,
      'Mix Bus Glue 1.2:1 · 35 ms Attack · 140 ms Release',
      'Dinamik aralığı ezmeden yumuşak bütünlük eklendi',
      (draft) => {
        compressBand(draft.left, draft.right, draft.sampleRate, -11, 1.2, 35, 140, 0.0);
      }
    );
  } else {
    pushBypass(
      'bus-glue',
      'Bus Processing & Reverb Control',
      `Dinamik bütünlük zaten doğal (DR ${currentAnalysis.dynamicRangeDr.toFixed(1)}) — gereksiz bus sıkıştırma atlandı`
    );
  }

  // 10. Optional Stage 3 User Mixing Controls (strictly no-op when omitted or neutral)
  if (userControls && (userControls.bypass || hasActiveMixingUserControls(userControls))) {
    const beforeSnap = captureModuleMetrics(currentAnalysis);
    const userRes = applyMixingUserControls(currentBuf, userControls);
    currentBuf = userRes.buffer;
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

  return {
    buffer: currentBuf,
    modules,
    rollbacks,
    activeCount: modules.filter((m) => m.active).length,
    multitrackUsed: Boolean(multitrackBuf),
  };
}
