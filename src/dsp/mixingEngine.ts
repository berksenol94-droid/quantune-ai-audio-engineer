import {
  applyBiquadCopy,
  applyStereoBiquad,
  clamp,
  cloneBuffer,
  dbToLinear,
  designBiquad,
  linearToDb,
} from './fft';
import { captureModuleMetrics, runModuleWithSelectiveRollback } from './moduleGuard';
import { monoMakerBelowHz } from './repairEngine';
import type {
  AnalysisReport,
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
  baselineAnalysis?: AnalysisReport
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

  // 2. Kick & Bass Balance (ONLY when Sub 20-60 Hz vs Kick 60-120 Hz actually has an imbalance > 4.5 dB)
  const kickBassImbalance = Math.abs(currentAnalysis.kickBassRatioDb) > 4.5;
  if (kickBassImbalance) {
    const subAdj = clamp(-currentAnalysis.kickBassRatioDb * 0.16, -1.0, 1.0);
    runGuarded(
      'kick-bass-balance',
      'Kick & Bass Balance / Sidechain',
      `Sub (20–60 Hz) ve Kick (60–120 Hz) arasında ${currentAnalysis.kickBassRatioDb.toFixed(1)} dB dengesizlik mevcut`,
      `55 Hz ${subAdj >= 0 ? '+' : ''}${subAdj.toFixed(1)} dB · Q=1.3`,
      'Kick ve sub bas ilişkisi orijinal ağırlığı koruyarak dengelendi',
      (draft) => {
        applyStereoBiquad(draft, 'peaking', 55, 1.3, subAdj);
      }
    );
  } else {
    pushBypass(
      'kick-bass-balance',
      'Kick & Bass Balance / Sidechain',
      `Kick & Bass dengesi doğal (${currentAnalysis.kickBassRatioDb.toFixed(1)} dB) — bozulmadı`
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
        const midEq = designBiquad('peaking', draft.sampleRate, 1600, 1.2, 0.7);
        const mid = new Float32Array(draft.left.length);
        const side = new Float32Array(draft.left.length);
        for (let i = 0; i < draft.left.length; i++) {
          mid[i] = 0.5 * (draft.left[i] + draft.right[i]);
          side[i] = 0.5 * (draft.left[i] - draft.right[i]);
        }
        const midEqd = applyBiquadCopy(mid, midEq);
        for (let i = 0; i < draft.left.length; i++) {
          draft.left[i] = midEqd[i] + side[i];
          draft.right[i] = midEqd[i] - side[i];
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

  // 5. 3-Band Multiband Compression (Conditional — only for excessively spiky / unglued dynamics DR > 14.5)
  const needsMultiband = currentAnalysis.dynamicRangeDr > 14.5 || currentAnalysis.crestFactorDb > 16.0;
  if (needsMultiband) {
    runGuarded(
      'multiband-comp',
      'Multiband Compression',
      `Aşırı geniş dinamik dalgalanma (DR ${currentAnalysis.dynamicRangeDr.toFixed(1)}) — çok hafif 3 bantlı dengeleme`,
      'Crossover 200 Hz / 3.4 kHz · Şeffaf Oran 1.35:1 / 1.25:1 / 1.3:1',
      'Dinamik canlılığı koruyarak hafif bant tutarlılığı sağlandı',
      (draft) => {
        const lpLow = designBiquad('lowpass', draft.sampleRate, 200, 0.7071, 0);
        const lpMid = designBiquad('lowpass', draft.sampleRate, 3400, 0.7071, 0);

        const lowL = applyBiquadCopy(draft.left, lpLow);
        const lowR = applyBiquadCopy(draft.right, lpLow);
        const belowHighL = applyBiquadCopy(draft.left, lpMid);
        const belowHighR = applyBiquadCopy(draft.right, lpMid);

        const midL = new Float32Array(draft.left.length);
        const midR = new Float32Array(draft.left.length);
        const highL = new Float32Array(draft.left.length);
        const highR = new Float32Array(draft.left.length);

        for (let i = 0; i < draft.left.length; i++) {
          midL[i] = belowHighL[i] - lowL[i];
          midR[i] = belowHighR[i] - lowR[i];
          highL[i] = draft.left[i] - belowHighL[i];
          highR[i] = draft.right[i] - belowHighR[i];
        }

        compressBand(lowL, lowR, draft.sampleRate, -15, 1.35, 28, 140, 0.0);
        compressBand(midL, midR, draft.sampleRate, -17, 1.25, 20, 120, 0.0);
        compressBand(highL, highR, draft.sampleRate, -21, 1.3, 12, 90, 0.0);

        for (let i = 0; i < draft.left.length; i++) {
          draft.left[i] = lowL[i] + midL[i] + highL[i];
          draft.right[i] = lowR[i] + midR[i] + highR[i];
        }
      }
    );
  } else {
    pushBypass(
      'multiband-comp',
      'Multiband Compression',
      `Dinamik aralık doğal ve sağlıklı (DR ${currentAnalysis.dynamicRangeDr.toFixed(1)}) — gereksiz sıkıştırma yapılmadı`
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
        const parL = new Float32Array(draft.left);
        const parR = new Float32Array(draft.right);
        compressBand(parL, parR, draft.sampleRate, -26, 2.8, 12, 100, 1.2);
        const wet = 0.08;
        const dry = 1 - wet;
        for (let i = 0; i < draft.left.length; i++) {
          draft.left[i] = draft.left[i] * dry + parL[i] * wet;
          draft.right[i] = draft.right[i] * dry + parR[i] * wet;
        }
      }
    );
  } else {
    pushBypass('parallel-comp', 'Parallel Compression', 'Dinamik yoğunluk yeterli — paralel sıkıştırma atlandı');
  }

  // 7. Analog Saturation (Only when distortion is very low and track is significantly under-levelled)
  const satActive = currentAnalysis.distortionEstimatePct < 1.0 && currentAnalysis.integratedLufs < -17.5;
  if (satActive) {
    runGuarded(
      'analog-saturation',
      'Analog Saturation',
      'Düşük seviye & temiz headroom — şeffaf analog sıcaklık',
      'Soft-Clip Tanh Drive ×1.04',
      'Dinamik aralığı koruyarak çok hafif harmonik sıcaklık eklendi',
      (draft) => {
        const drive = 1.04;
        const invNorm = 1 / Math.tanh(drive);
        for (let i = 0; i < draft.left.length; i++) {
          draft.left[i] = Math.tanh(draft.left[i] * drive) * invNorm;
          draft.right[i] = Math.tanh(draft.right[i] * drive) * invNorm;
        }
      }
    );
  } else {
    pushBypass('analog-saturation', 'Analog Saturation', 'Doğal harmonik doku ve dinamikler korunuyor — ekstra satürasyon atlandı');
  }

  // 8. Stereo Imaging — STRICTLY PHASE-SAFE!
  // NEVER widen stereo if width is already healthy (>=22%) or phase correlation is < 0.82!
  const stereoTooNarrow = currentAnalysis.stereoWidth < 22 && currentAnalysis.phaseCorrelation >= 0.82;
  const stereoTooWideOrLowPhase = currentAnalysis.stereoWidth > 72 || currentAnalysis.lowEndPhaseCorrelation < 0.92;
  if (stereoTooWideOrLowPhase) {
    runGuarded(
      'stereo-imaging',
      'Stereo Imaging (Phase & Mono Guard)',
      `Alt frekans faz güvenliği (<140 Hz: ${currentAnalysis.lowEndPhaseCorrelation.toFixed(2)}) veya aşırı genişlik (%${currentAnalysis.stereoWidth.toFixed(0)})`,
      '<130 Hz Mono Sabitleme + Kontrollü M/S Denge',
      'Faz korelasyonu ve mono uyumluluk iyileştirildi',
      (draft) => {
        monoMakerBelowHz(draft, 130);
        if (currentAnalysis.stereoWidth > 72) {
          for (let i = 0; i < draft.left.length; i++) {
            const m = 0.5 * (draft.left[i] + draft.right[i]);
            const s = 0.5 * (draft.left[i] - draft.right[i]) * 0.86;
            draft.left[i] = m + s;
            draft.right[i] = m - s;
          }
        }
      }
    );
  } else if (stereoTooNarrow) {
    runGuarded(
      'stereo-imaging',
      'Stereo Imaging',
      `Stereo alan belirgin şekilde dar (%${currentAnalysis.stereoWidth.toFixed(0)}) ve faz yüksek (${currentAnalysis.phaseCorrelation.toFixed(2)})`,
      '180 Hz üstü hafif M/S ×1.14 · <140 Hz Mono Kilitli',
      'Faz güvenliğini koruyarak dar stereo alanı hafifçe açıldı',
      (draft) => {
        const hpSide = designBiquad('highpass', draft.sampleRate, 180, 0.7071, 0);
        const side = new Float32Array(draft.left.length);
        const mid = new Float32Array(draft.left.length);
        for (let i = 0; i < draft.left.length; i++) {
          mid[i] = 0.5 * (draft.left[i] + draft.right[i]);
          side[i] = 0.5 * (draft.left[i] - draft.right[i]);
        }
        const sideHigh = applyBiquadCopy(side, hpSide);
        const allpass = designBiquad('allpass', draft.sampleRate, 920, 0.7, 0);
        const monoDecor = applyBiquadCopy(mid, allpass);
        const isNearMono = currentAnalysis.stereoWidth < 8;

        for (let i = 0; i < draft.left.length; i++) {
          const lowSide = side[i] - sideHigh[i];
          const enhancedSide =
            lowSide * 0.65 +
            sideHigh[i] * 1.14 +
            (isNearMono ? (monoDecor[i] - mid[i]) * 0.1 : 0);
          draft.left[i] = mid[i] + enhancedSide;
          draft.right[i] = mid[i] - enhancedSide;
        }
      },
      { allowPhaseDropMax: 0.025 }
    );
  } else {
    pushBypass(
      'stereo-imaging',
      'Stereo Imaging',
      `Stereo genişliği (%${currentAnalysis.stereoWidth.toFixed(0)}) ve faz (${currentAnalysis.phaseCorrelation.toFixed(3)}) zaten dengeli — gereksiz genişletme uygulanmadı`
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

  return {
    buffer: currentBuf,
    modules,
    rollbacks,
    activeCount: modules.filter((m) => m.active).length,
    multitrackUsed: Boolean(multitrackBuf),
  };
}
