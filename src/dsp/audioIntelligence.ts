import { applyBiquadCopy, clamp, designBiquad } from './fft';
import type {
  AudioIntelligenceReport,
  ConfidenceLevel,
  DimensionConfidence,
  FrequencyBands8Db,
  GenreFeatureBreakdown,
  GenreId,
  GenreScoreDetail,
  InstrumentSeparationMetrics,
  KickBassClashMetrics,
  SibilanceMetrics,
  SubBassControlMetrics,
} from './types';

export interface AudioIntelligenceInput {
  mono: Float32Array;
  stereoLeft?: Float32Array;
  stereoRight?: Float32Array;
  sampleRate: number;
  powerSpec: Float64Array;
  fftSize: number;
  genre: GenreId;
  genreLabel: string;
  genreConfidence: number;
  genreScores: GenreScoreDetail[];
  genreFeatures: GenreFeatureBreakdown;
  bpm: number;
  grooveScore: number;
  kickRegularity: number;
  percussionDensity: number;
  offbeatGrooveRatio: number;
  onsetVarianceRatio: number;
  musicalKey: string;
  hijazModalIndex: number;
  tonalRichness: number;
  keyCorrelationPeak: number;
  bands8: FrequencyBands8Db;
  spectralCentroidHz: number;
  spectralBalanceScore: number;
  kickBassRatioDb: number;
  midrangeClarityDb: number;
  vocalHarshnessIndexDb: number;
  vocalPresence: number;
  vocalDetected: boolean;
  stereoWidth: number;
  phaseCorrelation: number;
  lowEndPhaseCorrelation: number;
  monoCompatibilityLossDb: number;
  integratedLufs: number;
  truePeakDbtp: number;
  dynamicRangeDr: number;
  crestFactorDb: number;
  transientPunchScore: number;
  clippedSamples: number;
  distortionEstimatePct: number;
  fastMode?: boolean;
}

function confidenceToLevel(pct: number): ConfidenceLevel {
  if (pct >= 74) return 'Yüksek';
  if (pct >= 48) return 'Orta';
  return 'Düşük';
}

function bandEnergyDb(
  powerSpec: Float64Array,
  sampleRate: number,
  fftSize: number,
  lowHz: number,
  highHz: number
): number {
  const binHz = sampleRate / fftSize;
  const start = Math.max(1, Math.floor(lowHz / binHz));
  const end = Math.min(powerSpec.length - 1, Math.ceil(highHz / binHz));
  let sum = 0;
  let count = 0;
  for (let k = start; k <= end; k++) {
    sum += powerSpec[k];
    count++;
  }
  return Number((10 * Math.log10(Math.max(1e-12, count > 0 ? sum / count : 0))).toFixed(2));
}

function detectSubgenre(input: AudioIntelligenceInput): {
  subgenre: string;
  confidencePct: number;
  rationale: string;
} {
  const {
    genre,
    genreConfidence,
    bpm,
    percussionDensity,
    offbeatGrooveRatio,
    hijazModalIndex,
    vocalDetected,
    vocalPresence,
    stereoWidth,
    dynamicRangeDr,
    bands8,
    spectralCentroidHz,
    transientPunchScore,
  } = input;

  const lowMidWarmth = bands8.lowMid250_500 - bands8.mid500_2k;
  const upperBrightness = bands8.upperMid2k_6k - bands8.mid500_2k;

  if (genre === 'unknown-hybrid') {
    if (bpm < 90 || input.grooveScore < 20) {
      return {
        subgenre: 'Ambient / Deneysel veya Ritimsiz Materyal',
        confidencePct: Math.round(clamp(genreConfidence * 0.85, 18, 46)),
        rationale: 'Belirgin 4/4 house ritim kalıbı veya tek tür baskınlığı saptanmadı — kesin alt tür iddiası yapılmadı.',
      };
    }
    return {
      subgenre: 'Hibrit / Çok Türlü Elektronik',
      confidencePct: Math.round(clamp(genreConfidence, 22, 49)),
      rationale: 'Birden fazla house türünün özellikleri yakın skor üretti; güvenli hibrit yaklaşım seçildi.',
    };
  }

  if (genre === 'afro-house') {
    if (percussionDensity >= 72 && transientPunchScore >= 72) {
      return {
        subgenre: 'Tribal / Percussion-Driven Afro House',
        confidencePct: Math.round(clamp(genreConfidence * 0.94, 52, 92)),
        rationale: `Yoğun perküsyon (${percussionDensity}/100) ve yüksek transient vuruş (${transientPunchScore}/100) tribal Afro yapısını doğruluyor.`,
      };
    }
    if (vocalDetected || spectralCentroidHz < 1600) {
      return {
        subgenre: 'Melodic / Vocal Afro House',
        confidencePct: Math.round(clamp(genreConfidence * 0.9, 50, 88)),
        rationale: `Vokal/orta bant varlığı (%${vocalPresence}) ile ritmik offbeat groove (%${offbeatGrooveRatio}) melodik Afro karakteri gösteriyor.`,
      };
    }
    return {
      subgenre: 'Afro Tech / Minimal Afro',
      confidencePct: Math.round(clamp(genreConfidence * 0.86, 48, 86)),
      rationale: `${bpm} BPM sıkı kick-bas sürüşü ve kontrollü stereo sahne (%${stereoWidth.toFixed(0)}) Afro Tech dengesinde.`,
    };
  }

  if (genre === 'arabic-deep-house') {
    if (hijazModalIndex >= 68) {
      return {
        subgenre: 'Oriental Makam / Hijaz Deep House',
        confidencePct: Math.round(clamp(genreConfidence * 0.96, 56, 94)),
        rationale: `Güçlü Hijaz / Phrygian Dominant makamsal imza (${hijazModalIndex}/100) ve derin sub temeli doğrulandı.`,
      };
    }
    return {
      subgenre: 'Ethnic / Anatolian Deep Fusion',
      confidencePct: Math.round(clamp(genreConfidence * 0.85, 46, 84)),
      rationale: `Orta bant etnik enstrüman/vokal dokusu (%${vocalPresence}) ve ${bpm} BPM derin groove birleşimi.`,
    };
  }

  if (genre === 'deep-house') {
    if (lowMidWarmth > 4.5 && upperBrightness < -5) {
      return {
        subgenre: 'Classic Warm Deep House',
        confidencePct: Math.round(clamp(genreConfidence * 0.92, 52, 90)),
        rationale: `Sıcak 250–500 Hz akor gövdesi (+${lowMidWarmth.toFixed(1)} dB) ve yumuşak üst bant klasik Deep House karakterinde.`,
      };
    }
    if (vocalDetected) {
      return {
        subgenre: 'Vocal / Soulful Deep House',
        confidencePct: Math.round(clamp(genreConfidence * 0.9, 50, 88)),
        rationale: `Belirgin vokal orta bandı (%${vocalPresence}) ve dengeli ${bpm} BPM 4/4 yapı.`,
      };
    }
    return {
      subgenre: 'Modern Club Deep House',
      confidencePct: Math.round(clamp(genreConfidence * 0.88, 48, 87)),
      rationale: `Sub-bas ağırlığı ve kontrollü kulüp stereo dengesi (%${stereoWidth.toFixed(0)}) modern Deep House profilinde.`,
    };
  }

  if (genre === 'melodic-house') {
    if (bpm >= 123 || stereoWidth >= 34) {
      return {
        subgenre: 'Progressive / Atmospheric Melodic House',
        confidencePct: Math.round(clamp(genreConfidence * 0.92, 52, 90)),
        rationale: `${bpm} BPM akış, geniş synth sahnesi (%${stereoWidth.toFixed(0)}) ve harmonik orta-üst bant yoğunluğu.`,
      };
    }
    return {
      subgenre: 'Deep Melodic / Emotional House',
      confidencePct: Math.round(clamp(genreConfidence * 0.88, 48, 86)),
      rationale: `Dengeli sub-kick ilişkisi ve melodik lead/vokal odaklanması (%${vocalPresence}).`,
    };
  }

  // organic-house
  if (dynamicRangeDr >= 11.5 && bpm <= 117) {
    return {
      subgenre: 'Acoustic / Downtempo Organic House',
      confidencePct: Math.round(clamp(genreConfidence * 0.92, 52, 90)),
      rationale: `Geniş dinamik aralık (DR ${dynamicRangeDr.toFixed(1)}), ${bpm} BPM sakin tempo ve akustik orta-alt sıcaklık.`,
    };
  }
  return {
    subgenre: 'Groovy / Desert Organic House',
    confidencePct: Math.round(clamp(genreConfidence * 0.86, 48, 85)),
    rationale: `Doğal perküsyon dokusu (${percussionDensity}/100) ve sıcak stereo atmosfer (%${stereoWidth.toFixed(0)}).`,
  };
}

export function measureKickBassClash(
  input: Pick<
    AudioIntelligenceInput,
    'mono' | 'stereoLeft' | 'stereoRight' | 'sampleRate' | 'bands8' | 'kickBassRatioDb' | 'fastMode'
  >
): KickBassClashMetrics {
  const { mono, stereoLeft, stereoRight, sampleRate, bands8, kickBassRatioDb, fastMode } = input;
  const subEnergyDb = bands8.sub20_60;
  const kickEnergyDb = bands8.bass60_120;

  const hasStereo = Boolean(stereoLeft && stereoRight && stereoLeft.length > 0 && stereoRight.length > 0);
  const totalLen = hasStereo
    ? Math.min(stereoLeft!.length, stereoRight!.length)
    : mono.length;

  // Compute temporal envelope overlap between 20-60 Hz (sub bass) and 60-120 Hz (kick body)
  // across distributed windows spanning the FULL track (intro/early, mid/drop, late) while keeping RAM bounded
  let temporalOverlapPct = 50;
  if (!fastMode && totalLen >= 4096) {
    const winSec = 10;
    const winSamples = Math.min(totalLen, Math.round(sampleRate * winSec));
    const lp60 = designBiquad('lowpass', sampleRate, 58, 0.70710678, 0);
    // Dedicated 60-120 Hz kick body bandpass (avoids phase-mismatch leakage from LP120 - LP60 subtraction)
    const bpKick = designBiquad('bandpass', sampleRate, 88, 1.4, 0);
    const envFrameLen = Math.max(256, Math.round(sampleRate * 0.04)); // 40ms envelope frames

    // Build up to 3 distributed segment start offsets covering early, middle/drop, and late sections
    const starts: number[] =
      totalLen <= Math.round(sampleRate * 22)
        ? [0]
        : [
            Math.round(totalLen * 0.12),
            Math.round(totalLen * 0.45),
            Math.max(0, Math.min(totalLen - winSamples, Math.round(totalLen * 0.74))),
          ];

    let weightedOverlapSum = 0;
    let totalWeight = 0;
    const windowScratch = hasStereo ? new Float32Array(starts.length === 1 ? totalLen : winSamples) : null;

    for (const rawStart of starts) {
      const segStart = Math.max(0, Math.min(totalLen - winSamples, rawStart));
      const segLen = starts.length === 1 ? totalLen : winSamples;
      let slice: Float32Array;
      if (hasStereo && windowScratch) {
        const lArr = stereoLeft!;
        const rArr = stereoRight!;
        for (let i = 0; i < segLen; i++) {
          windowScratch[i] = 0.5 * (lArr[segStart + i] + rArr[segStart + i]);
        }
        slice = windowScratch.subarray(0, segLen);
      } else {
        slice = mono.subarray(segStart, segStart + segLen);
      }
      const subSig = applyBiquadCopy(slice, lp60);
      const kickSig = applyBiquadCopy(slice, bpKick);

      const frames = Math.floor(segLen / envFrameLen);
      if (frames < 8) continue;

      const subEnv = new Float64Array(frames);
      const kickEnv = new Float64Array(frames);
      let meanS = 0;
      let meanK = 0;
      for (let f = 0; f < frames; f++) {
        let sSq = 0;
        let kSq = 0;
        const base = f * envFrameLen;
        for (let i = 0; i < envFrameLen; i++) {
          const s = subSig[base + i];
          const k = kickSig[base + i];
          sSq += s * s;
          kSq += k * k;
        }
        subEnv[f] = Math.sqrt(sSq / envFrameLen);
        kickEnv[f] = Math.sqrt(kSq / envFrameLen);
        meanS += subEnv[f];
        meanK += kickEnv[f];
      }
      meanS /= frames;
      meanK /= frames;

      const sectionLowEnergy = meanS + meanK;
      if (sectionLowEnergy < 1e-5) continue; // Skip silent/beatless intros automatically

      let num = 0;
      let denS = 0;
      let denK = 0;
      let simultaneousHigh = 0;
      for (let f = 0; f < frames; f++) {
        const ds = subEnv[f] - meanS;
        const dk = kickEnv[f] - meanK;
        num += ds * dk;
        denS += ds * ds;
        denK += dk * dk;
        if (subEnv[f] > meanS * 1.1 && kickEnv[f] > meanK * 1.1) {
          simultaneousHigh++;
        }
      }
      const corr = denS > 1e-12 && denK > 1e-12 ? clamp(num / Math.sqrt(denS * denK), -1, 1) : 0;
      const coPeakRatio = simultaneousHigh / frames;
      const segOverlap = clamp(corr * 62 + coPeakRatio * 90 + 18, 0, 100);
      // Weight drop/active bass sections quadratically by low-end energy so beatless intros don't dilute drop clash
      const weight = sectionLowEnergy * sectionLowEnergy;
      weightedOverlapSum += segOverlap * weight;
      totalWeight += weight;
    }

    if (totalWeight > 0) {
      temporalOverlapPct = Math.round(clamp(weightedOverlapSum / totalWeight, 0, 100));
    }
  } else {
    // Fast proxy from spectral balance
    temporalOverlapPct = Math.round(clamp(48 + Math.abs(kickBassRatioDb) * 4, 15, 85));
  }

  const spectralImbalance = Math.abs(kickBassRatioDb);
  const upperBassBuildup = Math.max(0, bands8.upperBass120_250 - bands8.bass60_120 + 2);
  const clashScore = Math.round(
    clamp(
      spectralImbalance * 6.5 +
        Math.max(0, temporalOverlapPct - 45) * 0.72 +
        upperBassBuildup * 3.2,
      0,
      100
    )
  );

  const severity: KickBassClashMetrics['severity'] =
    clashScore >= 72 ? 'Yüksek' : clashScore >= 52 ? 'Orta' : clashScore >= 32 ? 'Hafif' : 'Yok';

  let recommendation = 'Kick (60–120 Hz) ve Sub (20–60 Hz) ayrımı temiz — alt frekans ağırlığına dokunma.';
  if (severity === 'Yüksek' || severity === 'Orta') {
    if (kickBassRatioDb > 4.2) {
      recommendation = `Sub-bas (20–60 Hz) kick gövdesini +${kickBassRatioDb.toFixed(1)} dB bastırıyor; 55 Hz kontrollü zayıflatma ve <120 Hz mono hizalama önerilir.`;
    } else if (kickBassRatioDb < -4.2) {
      recommendation = `Sub temeli kick'e göre ${kickBassRatioDb.toFixed(1)} dB geride; 55 Hz kontrollü sub desteği ile denge önerilir.`;
    } else {
      recommendation = `Sub ve kick zarfları %${temporalOverlapPct} eşzamanlı çakışıyor; hafif dinamik alt-bant kontrolü ile temiz ayrım önerilir.`;
    }
  } else if (severity === 'Hafif') {
    recommendation = 'Hafif alt frekans örtüşmesi mevcut; yalnızca faz güvenliği gerekiyorsa <120 Hz mono kontrolü yeterli.';
  }

  return {
    clashScore,
    severity,
    subEnergyDb,
    kickEnergyDb,
    subToKickRatioDb: kickBassRatioDb,
    temporalOverlapPct,
    recommendation,
  };
}

function measureSubBassControl(input: AudioIntelligenceInput): SubBassControlMetrics {
  const { powerSpec, sampleRate, fftSize, bands8, lowEndPhaseCorrelation, genre } = input;
  const subsonic15_30 = bandEnergyDb(powerSpec, sampleRate, fftSize, 15, 30);
  const coreSub30_65 = bandEnergyDb(powerSpec, sampleRate, fftSize, 30, 65);
  const subsonicRatioDb = Number((subsonic15_30 - coreSub30_65).toFixed(2));
  const subVsBass = bands8.sub20_60 - bands8.bass60_120;
  const monoSafetyHz = genre === 'afro-house' ? 120 : genre === 'organic-house' ? 110 : 115;

  let status: SubBassControlMetrics['status'] = 'Dengeli';
  let detail = `Sub (20–60 Hz) enerjisi ve alt faz (${lowEndPhaseCorrelation.toFixed(2)}) kontrollü.`;

  if (lowEndPhaseCorrelation < 0.88) {
    status = 'Faz Riskli';
    detail = `140 Hz altı faz korelasyonu ${lowEndPhaseCorrelation.toFixed(2)} — kulüp mono sisteminde bas kaybı riski; <${monoSafetyHz} Hz mono sabitleme gerekli.`;
  } else if (subsonicRatioDb > 2.5 || subVsBass > 6.5) {
    status = 'Taşma / Rumble';
    detail = `15–30 Hz subsonik oran ${subsonicRatioDb >= 0 ? '+' : ''}${subsonicRatioDb.toFixed(1)} dB (Sub/Kick ${subVsBass >= 0 ? '+' : ''}${subVsBass.toFixed(1)} dB) — headroom koruyan 22 Hz HPF gerekli.`;
  } else if (subVsBass < -6.0) {
    status = 'Eksik';
    detail = `20–60 Hz sub temeli kick bandının ${Math.abs(subVsBass).toFixed(1)} dB altında — kontrollü sub desteği değerlendirilebilir.`;
  }

  return {
    status,
    subsonicRatioDb,
    lowEndPhaseCorrelation,
    monoSafetyHz,
    detail,
  };
}

function measureSibilance5k9k(input: AudioIntelligenceInput): SibilanceMetrics {
  const { powerSpec, sampleRate, fftSize, bands8, vocalDetected } = input;
  const band5k_9kDb = bandEnergyDb(powerSpec, sampleRate, fftSize, 5000, 9000);
  const sibilanceIndexDb = Number((band5k_9kDb - bands8.mid500_2k).toFixed(2));

  // Find dominant frequency peak inside 5000-9000 Hz so De-Esser can target the REAL sibilant frequency!
  const binHz = sampleRate / fftSize;
  const startBin = Math.max(1, Math.floor(5000 / binHz));
  const endBin = Math.min(powerSpec.length - 1, Math.ceil(9000 / binHz));
  let peakBin = Math.round(6800 / binHz);
  let peakPow = -1;
  for (let k = startBin; k <= endBin; k++) {
    if (powerSpec[k] > peakPow) {
      peakPow = powerSpec[k];
      peakBin = k;
    }
  }
  const peakSibilanceHz = Math.round(clamp(peakBin * binHz, 5200, 8800));

  const severity: SibilanceMetrics['severity'] =
    sibilanceIndexDb > 1.5
      ? 'Sert'
      : sibilanceIndexDb > -1.8
        ? 'Belirgin'
        : sibilanceIndexDb > -4.8
          ? 'Hafif'
          : 'Doğal';

  const detail =
    severity === 'Doğal'
      ? `5–9 kHz bandı orta banta göre ${sibilanceIndexDb.toFixed(1)} dB — sibilans doğal aralıkta.`
      : `5–9 kHz enerji yoğunluğu (${sibilanceIndexDb >= 0 ? '+' : ''}${sibilanceIndexDb.toFixed(1)} dB, tepe ~${(peakSibilanceHz / 1000).toFixed(1)} kHz)${vocalDetected ? ' vokal sibilans/hi-hat sertliği' : ' üst perküsyon keskinliği'} oluşturuyor.`;

  return {
    band5k_9kDb,
    sibilanceIndexDb,
    peakSibilanceHz,
    severity,
    detail,
  };
}

function measureInstrumentSeparation(input: AudioIntelligenceInput): InstrumentSeparationMetrics {
  const { bands8, vocalDetected, midrangeClarityDb, percussionDensity, transientPunchScore, stereoWidth } =
    input;
  const lowMidMaskingDb = Number((bands8.lowMid250_500 - bands8.mid500_2k).toFixed(2));
  const mudPenalty = Math.max(0, lowMidMaskingDb - 5.2) * 5.2;
  const stereoPenalty = stereoWidth < 12 ? 10 : stereoWidth > 76 ? 12 : 0;
  const separationScore = Math.round(clamp(92 - mudPenalty - stereoPenalty + (transientPunchScore - 55) * 0.18, 25, 98));

  const vocalClarityStatus: InstrumentSeparationMetrics['vocalClarityStatus'] = !vocalDetected
    ? 'Enstrümantal'
    : midrangeClarityDb < -4.2 || lowMidMaskingDb > 7.0
      ? 'Maskeli'
      : midrangeClarityDb > -1.0
        ? 'Belirgin'
        : 'Dengeli';

  const percussionClarityStatus: InstrumentSeparationMetrics['percussionClarityStatus'] =
    transientPunchScore >= 72 && percussionDensity >= 48
      ? 'Keskin'
      : transientPunchScore < 48
        ? 'Yumuşak'
        : 'Doğal';

  const detail =
    lowMidMaskingDb > 7.0
      ? `250–500 Hz birikimi (+${lowMidMaskingDb.toFixed(1)} dB) orta bant enstrüman/vokal ayrımını kısmen maskeliyor.`
      : `Enstrüman ve perküsyon katmanları ayrışık (Ayrım ${separationScore}/100 · Perküsyon ${percussionClarityStatus}).`;

  return {
    separationScore,
    vocalClarityStatus,
    percussionClarityStatus,
    lowMidMaskingDb,
    detail,
  };
}

/**
 * Professional Multi-Dimensional Audio Intelligence Layer:
 * Enriches the 24-point acoustic measurement with subgenre classification,
 * per-dimension evidence-grounded confidence scores, kick-bass clash detection,
 * sub-bass control diagnostics, 5-9 kHz sibilance targeting, and character-risk profiling.
 */
export function computeAudioIntelligence(input: AudioIntelligenceInput): AudioIntelligenceReport {
  const subgenreRes = detectSubgenre(input);
  const kickBassClash = measureKickBassClash(input);
  const subBassControl = measureSubBassControl(input);
  const sibilance = measureSibilance5k9k(input);
  const instrumentSeparation = measureInstrumentSeparation(input);

  // Harmonic complexity (0..100) from active pitch classes + tonal correlation
  const harmonicComplexityScore = Math.round(
    clamp(input.tonalRichness * 6.5 + Math.max(0, input.keyCorrelationPeak) * 32, 8, 98)
  );

  // Per-dimension real confidence scoring (never claim certainty when acoustic evidence is weak!)
  const top1 = input.genreScores[0];
  const top2 = input.genreScores[1];
  const genreMargin = top1 && top2 ? top1.score - top2.score : 0;

  const bpmConf =
    input.bpm === 0 || input.onsetVarianceRatio < 0.02
      ? 22
      : Math.round(clamp(input.grooveScore * 0.55 + input.kickRegularity * 0.45, 28, 96));

  const keyConf =
    input.tonalRichness < 3
      ? 24
      : Math.round(clamp(30 + Math.max(0, input.keyCorrelationPeak) * 68 + Math.min(12, input.tonalRichness * 1.5), 25, 94));

  // Vocal detection is strongest when mid/upper-mid formant energy clearly stands out or is clearly absent
  const vocalDistanceFromThreshold = Math.abs(input.vocalPresence - 48);
  const vocalConf = Math.round(clamp(44 + vocalDistanceFromThreshold * 1.15, 38, 92));

  const kickBassConf = Math.round(
    clamp(
      (input.bands8.sub20_60 > -55 || input.bands8.bass60_120 > -55 ? 76 : 42) +
        (input.kickRegularity >= 40 ? 14 : 0),
      35,
      95
    )
  );

  const stereoConf = Math.round(
    clamp(input.integratedLufs > -45 ? 92 : 58, 50, 96)
  );

  const dynamicsConf = Math.round(
    clamp(input.integratedLufs > -50 ? 94 : 60, 55, 97)
  );

  const makeDim = (
    dimension: string,
    valueSummary: string,
    confidencePct: number,
    evidence: string
  ): DimensionConfidence => {
    const level = confidenceToLevel(confidencePct);
    return {
      dimension,
      valueSummary,
      confidencePct,
      level,
      evidence,
      uncertainWarning:
        level === 'Düşük'
          ? `Düşük kanıt güveni (%${confidencePct}) — kesin hüküm verilmedi; agresif müdahale kısıtlandı.`
          : undefined,
    };
  };

  const dimensionConfidences: DimensionConfidence[] = [
    makeDim(
      'Tür & Alt Tür',
      `${input.genreLabel} · ${subgenreRes.subgenre}`,
      input.genreConfidence,
      top1 && top2
        ? `6 boyutlu skor ${top1.score.toFixed(1)} vs ${top2.label} ${top2.score.toFixed(1)} (Fark +${genreMargin.toFixed(1)})`
        : 'Çok boyutlu akustik eşleşme'
    ),
    makeDim(
      'BPM & Ritmik Yapı',
      input.bpm > 0 ? `${input.bpm} BPM · Groove ${input.grooveScore}/100` : 'Belirgin Ritim Yok',
      bpmConf,
      `Kick düzenliliği ${input.kickRegularity}/100 · Perküsyon yoğunluğu ${input.percussionDensity}/100`
    ),
    makeDim(
      'Tonalite & Harmonik Yapı',
      `${input.musicalKey} (Karmaşıklık ${harmonicComplexityScore}/100)`,
      keyConf,
      `Aktif nota sınıfı ${input.tonalRichness}/12 · Profil korelasyonu ${input.keyCorrelationPeak.toFixed(2)}${input.hijazModalIndex >= 55 ? ` · Hijaz ${input.hijazModalIndex}/100` : ''}`
    ),
    makeDim(
      'Kick & Bass İlişkisi',
      `Çakışma ${kickBassClash.severity} (${kickBassClash.clashScore}/100)`,
      kickBassConf,
      `Sub/Kick ${input.kickBassRatioDb >= 0 ? '+' : ''}${input.kickBassRatioDb.toFixed(1)} dB · Zarf örtüşmesi %${kickBassClash.temporalOverlapPct}`
    ),
    makeDim(
      'Vokal & Enstrüman Ayrımı',
      `${instrumentSeparation.vocalClarityStatus} · Ayrım ${instrumentSeparation.separationScore}/100`,
      vocalConf,
      `Vokal olasılığı %${input.vocalPresence} · 5–9 kHz sibilans ${sibilance.severity} (${sibilance.sibilanceIndexDb >= 0 ? '+' : ''}${sibilance.sibilanceIndexDb.toFixed(1)} dB)`
    ),
    makeDim(
      'Stereo & Faz Uyumluluğu',
      `Genişlik %${input.stereoWidth.toFixed(0)} · Faz ${input.phaseCorrelation.toFixed(3)}`,
      stereoConf,
      `Alt bas (<140 Hz) faz ${input.lowEndPhaseCorrelation.toFixed(2)} · Mono kayıp ${input.monoCompatibilityLossDb.toFixed(2)} dB`
    ),
    makeDim(
      'Dinamik Aralık & Loudness',
      `${input.integratedLufs.toFixed(1)} LUFS · DR ${input.dynamicRangeDr.toFixed(1)}`,
      dynamicsConf,
      `4x True Peak ${input.truePeakDbtp.toFixed(2)} dBTP · Crest ${input.crestFactorDb.toFixed(1)} dB`
    ),
  ];

  const uncertainDimensions = dimensionConfidences
    .filter((d) => d.level === 'Düşük')
    .map((d) => `${d.dimension} (%${d.confidencePct})`);

  // Character preservation risks — informs Mastering Decision Engine what NOT to damage!
  const characterRisks: string[] = [];
  if (input.dynamicRangeDr >= 11.0) {
    characterRisks.push(
      `Yüksek doğal dinamik aralık (DR ${input.dynamicRangeDr.toFixed(1)}) — agresif limiting veya gereksiz bus kompresyonu groove nefesini öldürebilir.`
    );
  }
  if (input.bands8.lowMid250_500 - input.bands8.mid500_2k <= 6.5) {
    characterRisks.push(
      `250–500 Hz sıcak gövde doğal dengede (+${(input.bands8.lowMid250_500 - input.bands8.mid500_2k).toFixed(1)} dB) — gereksiz EQ kesimi parçayı inceltip soğutabilir.`
    );
  }
  if (input.vocalDetected && sibilance.severity !== 'Doğal') {
    characterRisks.push(
      `Vokal/üst bant zaten keskin (${sibilance.severity}, ~${(sibilance.peakSibilanceHz / 1000).toFixed(1)} kHz) — yüksek raf (air/presence) artışı kulak yorgunluğu yaratır.`
    );
  }
  if (input.hijazModalIndex >= 58 || input.genre === 'arabic-deep-house') {
    characterRisks.push(
      'Makamsal/etnik orta frekans dokusu (ud, ney, vokal) hassastır — agresif orta bant EQ veya aşırı satürasyon doğal tınıyı bozabilir.'
    );
  }
  if (input.stereoWidth >= 24 && input.stereoWidth <= 58) {
    characterRisks.push(
      `Stereo genişliği (%${input.stereoWidth.toFixed(0)}) zaten doğal — ekstra stereo genişletme faz korelasyonunu düşürüp mono uyumluluğu bozabilir.`
    );
  }
  if (input.integratedLufs >= -15.2) {
    characterRisks.push(
      `Parça zaten ideal yayın seviyesinde (${input.integratedLufs.toFixed(1)} LUFS) — yapay loudness artışı transientleri ve punch hissini zedeler.`
    );
  }
  if (uncertainDimensions.length > 0) {
    characterRisks.push(
      `Belirsiz boyutlar mevcut (${uncertainDimensions.join(', ')}) — tür varsayımı yerine yalnızca kesin ölçülen teknik kusurlar işlenmeli.`
    );
  }

  return {
    subgenre: subgenreRes.subgenre,
    subgenreConfidencePct: subgenreRes.confidencePct,
    subgenreRationale: subgenreRes.rationale,
    dimensionConfidences,
    uncertainDimensions,
    kickBassClash,
    subBassControl,
    sibilance,
    instrumentSeparation,
    harmonicComplexityScore,
    characterRisks,
  };
}
