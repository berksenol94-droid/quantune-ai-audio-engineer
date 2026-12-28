import {
  applyBiquadCopy,
  applyStereoBiquad,
  clamp,
  cloneBuffer,
  dbToLinear,
  designBiquad,
  linearToDb,
  measureLufsAndLra,
  measureTruePeakDbtp,
  type BiquadCoeffs,
  type BiquadType,
} from './fft';
import { applyTruePeakLimiter } from './masteringEngine';
import { monoMakerBelowHz } from './repairEngine';
import type {
  AnalysisReport,
  MasteringDecisionPlan,
  ModuleExecutionLog,
  StereoBuffer,
} from './types';

export interface ParametricEqBand {
  id: string;
  label: string;
  type: 'lowshelf' | 'peaking' | 'highshelf';
  enabled: boolean;
  freqHz: number;
  gainDb: number;
  q: number;
}

export interface MixingControlsState {
  bypass: boolean;
  volumeBypass: boolean;
  volumeDb: number; // -18..+6 dB
  panBypass: boolean;
  pan: number; // -1 (L) .. +1 (R)
  filters: {
    bypass: boolean;
    hpfEnabled: boolean;
    hpfHz: number; // 20..300 Hz
    lpfEnabled: boolean;
    lpfHz: number; // 4000..20000 Hz
  };
  parametricEq: {
    bypass: boolean;
    bands: ParametricEqBand[];
  };
  multibandComp: {
    bypass: boolean;
    lowCrossoverHz: number; // 120..400 Hz
    highCrossoverHz: number; // 2000..6000 Hz
    lowThresholdDb: number; // -36..-6 dB
    midThresholdDb: number; // -36..-6 dB
    highThresholdDb: number; // -36..-6 dB
    ratio: number; // 1.0..6.0
    makeupDb: number; // 0..6 dB
  };
  saturation: {
    bypass: boolean;
    drivePct: number; // 0..100
    mixPct: number; // 0..100
  };
  stereoWidth: {
    bypass: boolean;
    widthPct: number; // 0..180 (100 = neutral)
    monoBassHz: number; // 0..220 (0 = off)
  };
  midSide: {
    bypass: boolean;
    midGainDb: number; // -6..+6 dB
    sideGainDb: number; // -6..+6 dB
    midEqHz: number; // 400..4500 Hz
    midEqDb: number; // -6..+6 dB
    sideHpfHz: number; // 0..300 Hz (0 = off)
  };
}

export interface MasteringControlsState {
  bypass: boolean;
  parametricEq: {
    bypass: boolean;
    bands: ParametricEqBand[];
  };
  dynamicEq: {
    bypass: boolean;
    freqHz: number; // 100..10000 Hz
    q: number; // 0.8..6.0
    thresholdDb: number; // -36..-6 dB
    maxCutDb: number; // 0..6 dB
  };
  multibandComp: {
    bypass: boolean;
    lowThresholdDb: number; // -32..-6 dB
    midThresholdDb: number; // -32..-6 dB
    highThresholdDb: number; // -32..-6 dB
    ratio: number; // 1.0..4.0
    mixPct: number; // 0..100
  };
  deEsser: {
    bypass: boolean;
    freqHz: number; // 4500..9500 Hz
    thresholdDb: number; // -36..-8 dB
    maxReductionDb: number; // 0..8 dB
  };
  harmonicSaturation: {
    bypass: boolean;
    drivePct: number; // 0..100
    mixPct: number; // 0..100
  };
  transientControl: {
    bypass: boolean;
    attackPct: number; // -50..+50
    sustainPct: number; // -50..+50
  };
  stereoControl: {
    bypass: boolean;
    widthPct: number; // 50..140 (100 = neutral)
    monoBassHz: number; // 0..220 Hz
    monoCheckSafe: boolean;
  };
  limiter: {
    bypass: boolean;
    inputGainDb: number; // -4..+8 dB
    ceilingDbtp: number; // -3.0..-0.3 dBTP
  };
}

export function createDefaultMixingControls(): MixingControlsState {
  return {
    bypass: false,
    volumeBypass: false,
    volumeDb: 0,
    panBypass: false,
    pan: 0,
    filters: {
      bypass: true,
      hpfEnabled: false,
      hpfHz: 30,
      lpfEnabled: false,
      lpfHz: 18500,
    },
    parametricEq: {
      bypass: false,
      bands: [
        { id: 'mix-eq-low', label: 'Low', type: 'lowshelf', enabled: true, freqHz: 80, gainDb: 0, q: 0.71 },
        { id: 'mix-eq-lowmid', label: 'Low-Mid', type: 'peaking', enabled: true, freqHz: 320, gainDb: 0, q: 1.4 },
        { id: 'mix-eq-pres', label: 'Presence', type: 'peaking', enabled: true, freqHz: 2800, gainDb: 0, q: 1.2 },
        { id: 'mix-eq-high', label: 'Air', type: 'highshelf', enabled: true, freqHz: 10000, gainDb: 0, q: 0.71 },
      ],
    },
    multibandComp: {
      bypass: true,
      lowCrossoverHz: 200,
      highCrossoverHz: 3400,
      lowThresholdDb: -18,
      midThresholdDb: -20,
      highThresholdDb: -22,
      ratio: 1.6,
      makeupDb: 0,
    },
    saturation: {
      bypass: true,
      drivePct: 0,
      mixPct: 35,
    },
    stereoWidth: {
      bypass: false,
      widthPct: 100,
      monoBassHz: 0,
    },
    midSide: {
      bypass: true,
      midGainDb: 0,
      sideGainDb: 0,
      midEqHz: 1800,
      midEqDb: 0,
      sideHpfHz: 0,
    },
  };
}

export function createDefaultMasteringControls(): MasteringControlsState {
  return {
    bypass: false,
    parametricEq: {
      bypass: false,
      bands: [
        { id: 'mst-eq-sub', label: 'Sub / Bass', type: 'lowshelf', enabled: true, freqHz: 65, gainDb: 0, q: 0.71 },
        { id: 'mst-eq-body', label: 'Body', type: 'peaking', enabled: true, freqHz: 300, gainDb: 0, q: 1.3 },
        { id: 'mst-eq-clar', label: 'Clarity', type: 'peaking', enabled: true, freqHz: 3200, gainDb: 0, q: 1.2 },
        { id: 'mst-eq-air', label: 'Air Shelf', type: 'highshelf', enabled: true, freqHz: 11000, gainDb: 0, q: 0.71 },
      ],
    },
    dynamicEq: {
      bypass: true,
      freqHz: 3200,
      q: 2.2,
      thresholdDb: -20,
      maxCutDb: 0,
    },
    multibandComp: {
      bypass: true,
      lowThresholdDb: -18,
      midThresholdDb: -20,
      highThresholdDb: -22,
      ratio: 1.4,
      mixPct: 50,
    },
    deEsser: {
      bypass: true,
      freqHz: 6800,
      thresholdDb: -22,
      maxReductionDb: 0,
    },
    harmonicSaturation: {
      bypass: true,
      drivePct: 0,
      mixPct: 30,
    },
    transientControl: {
      bypass: true,
      attackPct: 0,
      sustainPct: 0,
    },
    stereoControl: {
      bypass: false,
      widthPct: 100,
      monoBassHz: 0,
      monoCheckSafe: true,
    },
    limiter: {
      bypass: false,
      inputGainDb: 0,
      ceilingDbtp: -1.2,
    },
  };
}

/**
 * Checks whether any manual Mixing control has a non-neutral active value.
 */
export function hasActiveMixingUserControls(c?: MixingControlsState | null): boolean {
  if (!c || c.bypass) return false;
  if (!c.volumeBypass && Math.abs(c.volumeDb) >= 0.05) return true;
  if (!c.panBypass && Math.abs(c.pan) >= 0.01) return true;
  if (!c.filters.bypass && (c.filters.hpfEnabled || c.filters.lpfEnabled)) return true;
  if (
    !c.parametricEq.bypass &&
    c.parametricEq.bands.some((b) => b.enabled && Math.abs(b.gainDb) >= 0.05)
  ) {
    return true;
  }
  if (!c.multibandComp.bypass && (c.multibandComp.ratio > 1.02 || c.multibandComp.makeupDb >= 0.1)) {
    return true;
  }
  if (!c.saturation.bypass && c.saturation.drivePct >= 1 && c.saturation.mixPct >= 1) {
    return true;
  }
  if (
    !c.stereoWidth.bypass &&
    (Math.abs(c.stereoWidth.widthPct - 100) >= 1 || c.stereoWidth.monoBassHz >= 20)
  ) {
    return true;
  }
  if (
    !c.midSide.bypass &&
    (Math.abs(c.midSide.midGainDb) >= 0.05 ||
      Math.abs(c.midSide.sideGainDb) >= 0.05 ||
      Math.abs(c.midSide.midEqDb) >= 0.05 ||
      c.midSide.sideHpfHz >= 20)
  ) {
    return true;
  }
  return false;
}

/**
 * Checks whether any manual Mastering control has a non-neutral active value.
 */
export function hasActiveMasteringUserControls(c?: MasteringControlsState | null): boolean {
  if (!c || c.bypass) return false;
  if (
    !c.parametricEq.bypass &&
    c.parametricEq.bands.some((b) => b.enabled && Math.abs(b.gainDb) >= 0.05)
  ) {
    return true;
  }
  if (!c.dynamicEq.bypass && c.dynamicEq.maxCutDb >= 0.1) return true;
  if (!c.multibandComp.bypass && c.multibandComp.ratio > 1.02 && c.multibandComp.mixPct >= 1) {
    return true;
  }
  if (!c.deEsser.bypass && c.deEsser.maxReductionDb >= 0.1) return true;
  if (!c.harmonicSaturation.bypass && c.harmonicSaturation.drivePct >= 1 && c.harmonicSaturation.mixPct >= 1) {
    return true;
  }
  if (
    !c.transientControl.bypass &&
    (Math.abs(c.transientControl.attackPct) >= 1 || Math.abs(c.transientControl.sustainPct) >= 1)
  ) {
    return true;
  }
  if (
    !c.stereoControl.bypass &&
    (Math.abs(c.stereoControl.widthPct - 100) >= 1 || c.stereoControl.monoBassHz >= 20)
  ) {
    return true;
  }
  if (
    !c.limiter.bypass &&
    (Math.abs(c.limiter.inputGainDb) >= 0.05 || Math.abs(c.limiter.ceilingDbtp - -1.2) >= 0.05)
  ) {
    return true;
  }
  return false;
}

/**
 * Computes track-specific suggested Mixing & Mastering controls strictly from the track's
 * acoustic measurements (Kick/Bass clash, sub rumble, masking, vocal sibilance, stereo phase, DR).
 * Never applies identical static EQ/compression curves to different tracks.
 */
export function deriveSuggestedControlsFromAnalysis(
  analysis: AnalysisReport,
  decisionPlan?: MasteringDecisionPlan | null
): { mixing: MixingControlsState; mastering: MasteringControlsState } {
  const mixing = createDefaultMixingControls();
  const mastering = createDefaultMasteringControls();

  const intel = analysis.intelligence;
  const subExcess = analysis.bands8.sub20_60 - analysis.bands8.bass60_120;
  const lowMidMasking = analysis.bands8.lowMid250_500 - analysis.bands8.mid500_2k;
  const upperDeficit = analysis.bands8.mid500_2k - analysis.bands8.upperMid2k_6k;

  // 1. Sub-bass rumble cleanup HPF only when sub rumble or excessive sub energy exists
  if (intel?.subBassControl.status === 'Taşma / Rumble' || subExcess > 2.8) {
    mixing.filters.bypass = false;
    mixing.filters.hpfEnabled = true;
    mixing.filters.hpfHz = subExcess > 4.5 ? 36 : 28;
  }

  // 2. Kick-Bass clash & low-mid masking EQ (tailored strictly to measured imbalance)
  const kbClash = intel?.kickBassClash.clashScore ?? 0;
  if (kbClash >= 48 || Math.abs(analysis.kickBassRatioDb) > 3.5) {
    mixing.parametricEq.bands[0].gainDb = Number(
      clamp(-analysis.kickBassRatioDb * 0.22, -2.2, 1.8).toFixed(1)
    );
  }
  if (lowMidMasking > 5.0) {
    mixing.parametricEq.bands[1].gainDb = Number(
      clamp(-(lowMidMasking - 4.5) * 0.35, -2.5, -0.5).toFixed(1)
    );
    mixing.parametricEq.bands[1].freqHz = 310;
  }

  // 3. Vocal clarity vs harshness protection
  if (analysis.vocalDetected && analysis.midrangeClarityDb < -1.5 && analysis.vocalHarshnessIndexDb < -4.0) {
    mixing.parametricEq.bands[2].gainDb = Number(
      clamp((-analysis.midrangeClarityDb - 1.0) * 0.35, 0.5, 1.8).toFixed(1)
    );
    mixing.parametricEq.bands[2].freqHz = 2600;
  } else if (analysis.vocalHarshnessIndexDb > -1.5) {
    mastering.dynamicEq.bypass = false;
    mastering.dynamicEq.freqHz = 3400;
    mastering.dynamicEq.q = 2.4;
    mastering.dynamicEq.thresholdDb = -20;
    mastering.dynamicEq.maxCutDb = Number(
      clamp((analysis.vocalHarshnessIndexDb + 2.0) * 0.55, 1.0, 3.2).toFixed(1)
    );
  }

  // 4. Sibilance-driven Mastering De-Esser
  if (
    intel?.sibilance.severity === 'Belirgin' ||
    intel?.sibilance.severity === 'Sert' ||
    analysis.vocalHarshnessIndexDb > -1.0
  ) {
    mastering.deEsser.bypass = false;
    mastering.deEsser.freqHz = clamp(Math.round(intel?.sibilance.peakSibilanceHz ?? 6800), 5000, 8800);
    mastering.deEsser.thresholdDb = intel?.sibilance.severity === 'Sert' ? -24 : -20;
    mastering.deEsser.maxReductionDb = intel?.sibilance.severity === 'Sert' ? 3.5 : 2.0;
  }

  // 5. Multiband compression ONLY when dynamic range is excessively wide (never squash tight mixes!)
  if (analysis.dynamicRangeDr > 13.0 || analysis.crestFactorDb > 14.5) {
    mixing.multibandComp.bypass = false;
    mixing.multibandComp.ratio = analysis.dynamicRangeDr > 15.5 ? 2.0 : 1.5;
    mastering.multibandComp.bypass = false;
    mastering.multibandComp.ratio = 1.4;
    mastering.multibandComp.mixPct = 40;
  }

  // 6. Transient preservation / groove enhancement only when track is dull/soft on transients
  if (analysis.transientPunchScore < 52 && analysis.dynamicRangeDr < 10.5) {
    mastering.transientControl.bypass = false;
    mastering.transientControl.attackPct = 15;
    mastering.transientControl.sustainPct = -5;
  }

  // 7. Stereo & Mono phase control strictly based on measured phase & width
  if (analysis.lowEndPhaseCorrelation < 0.94 || analysis.stereoWidth > 70) {
    mixing.stereoWidth.bypass = false;
    mixing.stereoWidth.monoBassHz = 135;
    mixing.stereoWidth.widthPct = analysis.stereoWidth > 70 ? 90 : 100;
    mixing.midSide.bypass = false;
    mixing.midSide.sideHpfHz = 125;
    mastering.stereoControl.monoBassHz = 130;
    mastering.stereoControl.monoCheckSafe = true;
  } else if (analysis.stereoWidth < 24 && analysis.phaseCorrelation >= 0.85) {
    mixing.stereoWidth.bypass = false;
    mixing.stereoWidth.widthPct = 112;
    mixing.stereoWidth.monoBassHz = 120;
  }

  // 8. Gentle air lift ONLY when genuinely dull and zero sibilance risk
  if (upperDeficit > 5.5 && mastering.deEsser.bypass) {
    mastering.parametricEq.bands[3].gainDb = Number(
      clamp((upperDeficit - 5.0) * 0.25, 0.4, 1.5).toFixed(1)
    );
  }

  // 9. Harmonic warmth only for low-distortion, low-LUFS recordings
  if (analysis.distortionEstimatePct < 0.9 && analysis.integratedLufs < -17.0) {
    mastering.harmonicSaturation.bypass = false;
    mastering.harmonicSaturation.drivePct = 18;
    mastering.harmonicSaturation.mixPct = 35;
  }

  // 10. Limiter ceiling from decision plan / unified -1.2 dBTP policy
  mastering.limiter.bypass = false;
  mastering.limiter.ceilingDbtp = decisionPlan?.dspOverrides.limiter.ceilingDbtp ?? -1.2;
  mastering.limiter.inputGainDb = 0;

  return { mixing, mastering };
}

/**
 * Evaluates exact magnitude response (in dB) of a biquad filter at frequency `freqHz`
 * directly from its RBJ transfer function coefficients H(z). Used for accurate real-time EQ curve rendering.
 */
export function evaluateBiquadMagnitudeDb(
  coeffs: BiquadCoeffs,
  freqHz: number,
  sampleRate: number
): number {
  const w = (2 * Math.PI * clamp(freqHz, 10, sampleRate * 0.49)) / sampleRate;
  const cosW = Math.cos(w);
  const sinW = Math.sin(w);
  const cos2W = Math.cos(2 * w);
  const sin2W = Math.sin(2 * w);

  const numR = coeffs.b0 + coeffs.b1 * cosW + coeffs.b2 * cos2W;
  const numI = -(coeffs.b1 * sinW + coeffs.b2 * sin2W);
  const denR = 1 + coeffs.a1 * cosW + coeffs.a2 * cos2W;
  const denI = -(coeffs.a1 * sinW + coeffs.a2 * sin2W);

  const numMagSq = numR * numR + numI * numI;
  const denMagSq = Math.max(1e-12, denR * denR + denI * denI);
  return 10 * Math.log10(Math.max(1e-12, numMagSq / denMagSq));
}

export function computeCombinedEqCurveDb(
  sampleRate: number,
  freqs: number[],
  bands: ParametricEqBand[],
  filters?: { bypass: boolean; hpfEnabled: boolean; hpfHz: number; lpfEnabled: boolean; lpfHz: number },
  eqBypass = false
): number[] {
  const activeCoeffs: BiquadCoeffs[] = [];
  if (filters && !filters.bypass) {
    if (filters.hpfEnabled) {
      activeCoeffs.push(designBiquad('highpass', sampleRate, filters.hpfHz, 0.7071, 0));
    }
    if (filters.lpfEnabled) {
      activeCoeffs.push(designBiquad('lowpass', sampleRate, filters.lpfHz, 0.7071, 0));
    }
  }
  if (!eqBypass) {
    for (const band of bands) {
      if (band.enabled && Math.abs(band.gainDb) >= 0.05) {
        activeCoeffs.push(designBiquad(band.type as BiquadType, sampleRate, band.freqHz, band.q, band.gainDb));
      }
    }
  }
  if (activeCoeffs.length === 0) {
    return freqs.map(() => 0);
  }
  return freqs.map((f) => {
    let db = 0;
    for (const c of activeCoeffs) {
      db += evaluateBiquadMagnitudeDb(c, f, sampleRate);
    }
    return clamp(db, -24, 18);
  });
}

// ============================================================================
// REAL DSP PROCESSORS (All Non-Destructive via Cloned Buffer / In-Place Draft)
// ============================================================================

function compressStereoBand(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  thresholdDb: number,
  ratio: number,
  attackMs: number,
  releaseMs: number,
  makeupDb: number
): number {
  const atk = Math.exp(-1 / (sampleRate * (attackMs / 1000)));
  const rel = Math.exp(-1 / (sampleRate * (releaseMs / 1000)));
  const makeup = dbToLinear(makeupDb);
  const effRatio = Math.max(1.0, ratio);
  let envDb = -90;
  let maxGrDb = 0;

  for (let i = 0; i < left.length; i++) {
    const peak = Math.max(Math.abs(left[i]), Math.abs(right[i]));
    const inDb = linearToDb(peak);
    envDb = inDb > envDb ? atk * envDb + (1 - atk) * inDb : rel * envDb + (1 - rel) * inDb;

    let gainDb = 0;
    if (envDb > thresholdDb && effRatio > 1.001) {
      gainDb = (thresholdDb - envDb) * (1 - 1 / effRatio);
      if (-gainDb > maxGrDb) maxGrDb = -gainDb;
    }
    const g = dbToLinear(gainDb) * makeup;
    left[i] *= g;
    right[i] *= g;
  }
  return maxGrDb;
}

export function applyMultibandCompressorDsp(
  buf: StereoBuffer,
  params: {
    lowCrossoverHz: number;
    highCrossoverHz: number;
    lowThresholdDb: number;
    midThresholdDb: number;
    highThresholdDb: number;
    ratio: number;
    makeupDb?: number;
    mixPct?: number;
  }
): { maxGrDb: number } {
  const n = buf.left.length;
  const wet = clamp((params.mixPct ?? 100) / 100, 0, 1);
  if (wet <= 0 || params.ratio <= 1.01) return { maxGrDb: 0 };

  const dryL = wet < 0.999 ? new Float32Array(buf.left) : null;
  const dryR = wet < 0.999 ? new Float32Array(buf.right) : null;

  // Phase-coherent Linkwitz-Riley 4th-order (LR4 = cascaded 2nd-order Butterworth) 3-band crossover
  const fLow = clamp(params.lowCrossoverHz, 80, 600);
  const fHigh = clamp(params.highCrossoverHz, 1200, 8000);
  const lpLow = designBiquad('lowpass', buf.sampleRate, fLow, 0.70710678, 0);
  const hpLow = designBiquad('highpass', buf.sampleRate, fLow, 0.70710678, 0);
  const lpHigh = designBiquad('lowpass', buf.sampleRate, fHigh, 0.70710678, 0);
  const hpHigh = designBiquad('highpass', buf.sampleRate, fHigh, 0.70710678, 0);

  // LR4 Low band (double LP at fLow) + matching all-pass phase shift at fHigh (LR4 LP + LR4 HP sum)
  const rawLowL = applyBiquadCopy(applyBiquadCopy(buf.left, lpLow), lpLow);
  const rawLowR = applyBiquadCopy(applyBiquadCopy(buf.right, lpLow), lpLow);
  const lowLpL = applyBiquadCopy(applyBiquadCopy(rawLowL, lpHigh), lpHigh);
  const lowHpL = applyBiquadCopy(applyBiquadCopy(rawLowL, hpHigh), hpHigh);
  const lowLpR = applyBiquadCopy(applyBiquadCopy(rawLowR, lpHigh), lpHigh);
  const lowHpR = applyBiquadCopy(applyBiquadCopy(rawLowR, hpHigh), hpHigh);
  const lowL = new Float32Array(n);
  const lowR = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    lowL[i] = lowLpL[i] + lowHpL[i];
    lowR[i] = lowLpR[i] + lowHpR[i];
  }

  // LR4 Above-Low band (double HP at fLow), split by LR4 at fHigh into Mid & High
  const aboveLowL = applyBiquadCopy(applyBiquadCopy(buf.left, hpLow), hpLow);
  const aboveLowR = applyBiquadCopy(applyBiquadCopy(buf.right, hpLow), hpLow);

  const midL = applyBiquadCopy(applyBiquadCopy(aboveLowL, lpHigh), lpHigh);
  const midR = applyBiquadCopy(applyBiquadCopy(aboveLowR, lpHigh), lpHigh);
  const highL = applyBiquadCopy(applyBiquadCopy(aboveLowL, hpHigh), hpHigh);
  const highR = applyBiquadCopy(applyBiquadCopy(aboveLowR, hpHigh), hpHigh);

  const makeup = params.makeupDb ?? 0;
  const grL = compressStereoBand(lowL, lowR, buf.sampleRate, params.lowThresholdDb, params.ratio, 26, 140, makeup);
  const grM = compressStereoBand(midL, midR, buf.sampleRate, params.midThresholdDb, params.ratio, 18, 115, makeup);
  const grH = compressStereoBand(highL, highR, buf.sampleRate, params.highThresholdDb, params.ratio, 10, 80, makeup);

  const dry = 1 - wet;
  for (let i = 0; i < n; i++) {
    const procL = lowL[i] + midL[i] + highL[i];
    const procR = lowR[i] + midR[i] + highR[i];
    buf.left[i] = dryL ? dryL[i] * dry + procL * wet : procL;
    buf.right[i] = dryR ? dryR[i] * dry + procR * wet : procR;
  }
  return { maxGrDb: Number(Math.max(grL, grM, grH).toFixed(2)) };
}

export function applyHarmonicSaturationDsp(
  buf: StereoBuffer,
  drivePct: number,
  mixPct: number,
  evenWarmth = 0.06
): void {
  const driveNorm = clamp(drivePct / 100, 0, 1);
  const wet = clamp(mixPct / 100, 0, 1);
  if (driveNorm <= 0.005 || wet <= 0.005) return;

  // Gain-compensated nonlinear transfer: small-signal gain stays ~unity while harmonics grow with drive
  const drive = 1 + driveNorm * 3.2;
  const unity = 1 / Math.tanh(drive);
  const bias = evenWarmth * driveNorm;
  const dcOffset = Math.tanh(bias) * unity;
  const dry = 1 - wet;

  for (let i = 0; i < buf.left.length; i++) {
    const xL = buf.left[i];
    const xR = buf.right[i];
    const satL = Math.tanh(xL * drive + bias) * unity - dcOffset;
    const satR = Math.tanh(xR * drive + bias) * unity - dcOffset;
    buf.left[i] = xL * dry + satL * wet;
    buf.right[i] = xR * dry + satR * wet;
  }
}

export function applyDynamicBandAttenuationDsp(
  buf: StereoBuffer,
  freqHz: number,
  q: number,
  thresholdDb: number,
  maxCutDb: number,
  attackMs = 5,
  releaseMs = 55
): { maxAttenuationDb: number } {
  if (maxCutDb < 0.05) return { maxAttenuationDb: 0 };

  const bp = designBiquad('bandpass', buf.sampleRate, clamp(freqHz, 60, buf.sampleRate * 0.45), clamp(q, 0.5, 8.0), 0);
  const bandL = applyBiquadCopy(buf.left, bp);
  const bandR = applyBiquadCopy(buf.right, bp);

  const thrLin = dbToLinear(clamp(thresholdDb, -48, -2));
  const attack = Math.exp(-1 / (buf.sampleRate * (attackMs / 1000)));
  const release = Math.exp(-1 / (buf.sampleRate * (releaseMs / 1000)));
  const maxReduction = 1 - dbToLinear(-Math.abs(maxCutDb));

  let env = 0;
  let peakCut = 0;
  for (let i = 0; i < buf.left.length; i++) {
    const det = Math.max(Math.abs(bandL[i]), Math.abs(bandR[i]));
    env = det > env ? attack * env + (1 - attack) * det : release * env + (1 - release) * det;
    if (env > thrLin) {
      const overDb = linearToDb(env) - linearToDb(thrLin);
      const ratioNorm = clamp(overDb / 10, 0, 1);
      const cut = ratioNorm * maxReduction;
      if (cut > peakCut) peakCut = cut;
      buf.left[i] -= bandL[i] * cut;
      buf.right[i] -= bandR[i] * cut;
    }
  }
  const maxAttenDb = peakCut > 0 ? Math.abs(linearToDb(1 - peakCut)) : 0;
  return { maxAttenuationDb: Number(maxAttenDb.toFixed(2)) };
}

export function applyTransientShaperDsp(
  buf: StereoBuffer,
  attackPct: number,
  sustainPct: number
): void {
  const atkAmt = clamp(attackPct / 100, -0.5, 0.5);
  const susAmt = clamp(sustainPct / 100, -0.5, 0.5);
  if (Math.abs(atkAmt) < 0.005 && Math.abs(susAmt) < 0.005) return;

  const fastAtk = Math.exp(-1 / (buf.sampleRate * 0.0018));
  const fastRel = Math.exp(-1 / (buf.sampleRate * 0.018));
  const slowAtk = Math.exp(-1 / (buf.sampleRate * 0.025));
  const slowRel = Math.exp(-1 / (buf.sampleRate * 0.16));

  let fastEnv = 0;
  let slowEnv = 0;

  for (let i = 0; i < buf.left.length; i++) {
    const det = Math.max(Math.abs(buf.left[i]), Math.abs(buf.right[i]));
    fastEnv = det > fastEnv ? fastAtk * fastEnv + (1 - fastAtk) * det : fastRel * fastEnv + (1 - fastRel) * det;
    slowEnv = det > slowEnv ? slowAtk * slowEnv + (1 - slowAtk) * det : slowRel * slowEnv + (1 - slowRel) * det;

    const denom = Math.max(1e-4, fastEnv + slowEnv);
    const diff = (fastEnv - slowEnv) / denom; // > 0 during transient attack, < 0 during sustain/tail

    let gainDb = 0;
    if (diff > 0) {
      gainDb = diff * atkAmt * 10.0;
    } else {
      gainDb = -diff * susAmt * 7.0;
    }
    const g = dbToLinear(clamp(gainDb, -6, 6));
    buf.left[i] *= g;
    buf.right[i] *= g;
  }
}

export function applyStereoAndMonoControlDsp(
  buf: StereoBuffer,
  widthPct: number,
  monoBassHz: number,
  monoCheckSafe = false
): void {
  const n = buf.left.length;
  if (monoBassHz >= 20) {
    monoMakerBelowHz(buf, clamp(monoBassHz, 20, 260));
  }

  let sideScale = clamp(widthPct / 100, 0, 1.8);
  if (Math.abs(sideScale - 1.0) >= 0.005) {
    // If monoCheckSafe is enabled and width > 100%, measure current M/S ratio so we never push phase negative
    if (monoCheckSafe && sideScale > 1.0) {
      let midSq = 0;
      let sideSq = 0;
      for (let i = 0; i < n; i++) {
        const m = 0.5 * (buf.left[i] + buf.right[i]);
        const s = 0.5 * (buf.left[i] - buf.right[i]);
        midSq += m * m;
        sideSq += s * s;
      }
      const maxSafeSideScale = sideSq > 1e-10 ? Math.sqrt((midSq * 0.72) / sideSq) : sideScale;
      sideScale = Math.min(sideScale, Math.max(1.0, maxSafeSideScale));
    }

    for (let i = 0; i < n; i++) {
      const m = 0.5 * (buf.left[i] + buf.right[i]);
      const s = 0.5 * (buf.left[i] - buf.right[i]) * sideScale;
      buf.left[i] = m + s;
      buf.right[i] = m - s;
    }
  }
}

/**
 * Applies all active user Mixing Rack controls strictly in studio signal order:
 * HPF/LPF → Parametric EQ → Multiband Comp → Saturation → Mid/Side → Stereo Width → Pan → Volume Fader.
 * Any bypassed or neutral stage performs ZERO sample modification.
 */
export function applyMixingUserControls(
  source: StereoBuffer,
  controls: MixingControlsState
): { buffer: StereoBuffer; modules: ModuleExecutionLog[]; appliedCount: number } {
  const draft = cloneBuffer(source);
  const modules: ModuleExecutionLog[] = [];

  if (controls.bypass) {
    modules.push({
      id: 'user-mix-rack-bypass',
      name: 'Mixing Rack — Master Bypass',
      stage: 'mixing',
      active: false,
      rolledBack: false,
      reason: 'Kullanıcı Mixing Rack Effect Bypass açık — tüm manuel miks kontrolleri devreden çıkarıldı',
      parameters: 'Effect Bypass (Aktif)',
      impactSummary: 'Sinyal işlenmeden geçirildi',
    });
    return { buffer: draft, modules, appliedCount: 0 };
  }

  let appliedCount = 0;
  const n = draft.left.length;

  // 1. High-Pass / Low-Pass Filter
  if (!controls.filters.bypass && (controls.filters.hpfEnabled || controls.filters.lpfEnabled)) {
    const parts: string[] = [];
    if (controls.filters.hpfEnabled) {
      applyStereoBiquad(draft, 'highpass', clamp(controls.filters.hpfHz, 20, 350), 0.7071, 0);
      parts.push(`HPF ${Math.round(controls.filters.hpfHz)} Hz`);
    }
    if (controls.filters.lpfEnabled) {
      applyStereoBiquad(draft, 'lowpass', clamp(controls.filters.lpfHz, 3000, 20000), 0.7071, 0);
      parts.push(`LPF ${Math.round(controls.filters.lpfHz)} Hz`);
    }
    appliedCount++;
    modules.push({
      id: 'user-mix-filters',
      name: 'User HPF / LPF Filters',
      stage: 'mixing',
      active: true,
      rolledBack: false,
      reason: 'Kullanıcı yüksek/alçak geçiren filtre kontrolü aktif',
      parameters: parts.join(' · '),
      impactSummary: 'Gereksiz alt/üst uç frekanslar filtrelendi',
    });
  }

  // 2. Parametric EQ (4 bands)
  const activeEqBands = controls.parametricEq.bypass
    ? []
    : controls.parametricEq.bands.filter((b) => b.enabled && Math.abs(b.gainDb) >= 0.05);
  if (activeEqBands.length > 0) {
    for (const band of activeEqBands) {
      applyStereoBiquad(draft, band.type, clamp(band.freqHz, 20, 18000), clamp(band.q, 0.35, 8.0), clamp(band.gainDb, -12, 12));
    }
    appliedCount++;
    modules.push({
      id: 'user-mix-eq',
      name: 'User Parametric EQ',
      stage: 'mixing',
      active: true,
      rolledBack: false,
      reason: `${activeEqBands.length} parametrik EQ bandı kullanıcı tarafından ayarlandı`,
      parameters: activeEqBands
        .map((b) => `${Math.round(b.freqHz)} Hz ${b.gainDb >= 0 ? '+' : ''}${b.gainDb.toFixed(1)} dB (Q=${b.q.toFixed(1)})`)
        .join(' · '),
      impactSummary: 'Frekans dengesi gerçek biquad filtrelerle şekillendirildi',
    });
  }

  // 3. Multiband Compression
  if (
    !controls.multibandComp.bypass &&
    (controls.multibandComp.ratio > 1.02 || controls.multibandComp.makeupDb >= 0.1)
  ) {
    const res = applyMultibandCompressorDsp(draft, {
      lowCrossoverHz: controls.multibandComp.lowCrossoverHz,
      highCrossoverHz: controls.multibandComp.highCrossoverHz,
      lowThresholdDb: controls.multibandComp.lowThresholdDb,
      midThresholdDb: controls.multibandComp.midThresholdDb,
      highThresholdDb: controls.multibandComp.highThresholdDb,
      ratio: controls.multibandComp.ratio,
      makeupDb: controls.multibandComp.makeupDb,
      mixPct: 100,
    });
    appliedCount++;
    modules.push({
      id: 'user-mix-mbcomp',
      name: 'User Multiband Compressor',
      stage: 'mixing',
      active: true,
      rolledBack: false,
      reason: 'Kullanıcı 3-bantlı dinamik kompresör aktif',
      parameters: `${controls.multibandComp.ratio.toFixed(1)}:1 · Thr ${controls.multibandComp.lowThresholdDb}/${controls.multibandComp.midThresholdDb}/${controls.multibandComp.highThresholdDb} dB · Maks GR -${res.maxGrDb.toFixed(1)} dB`,
      impactSummary: 'Bant bazlı dinamik kontrol uygulandı',
    });
  }

  // 4. Saturation
  if (!controls.saturation.bypass && controls.saturation.drivePct >= 1 && controls.saturation.mixPct >= 1) {
    applyHarmonicSaturationDsp(draft, controls.saturation.drivePct, controls.saturation.mixPct, 0.05);
    appliedCount++;
    modules.push({
      id: 'user-mix-saturation',
      name: 'User Analog Saturation',
      stage: 'mixing',
      active: true,
      rolledBack: false,
      reason: 'Kullanıcı analog doygunluk kontrolü aktif',
      parameters: `Drive %${Math.round(controls.saturation.drivePct)} · Mix %${Math.round(controls.saturation.mixPct)}`,
      impactSummary: 'Kazanç telafili harmonik sıcaklık eklendi',
    });
  }

  // 5. Mid/Side Processing
  if (
    !controls.midSide.bypass &&
    (Math.abs(controls.midSide.midGainDb) >= 0.05 ||
      Math.abs(controls.midSide.sideGainDb) >= 0.05 ||
      Math.abs(controls.midSide.midEqDb) >= 0.05 ||
      controls.midSide.sideHpfHz >= 20)
  ) {
    let mid: Float32Array = new Float32Array(n);
    let side: Float32Array = new Float32Array(n);
    const midGain = dbToLinear(clamp(controls.midSide.midGainDb, -6, 6));
    const sideGain = dbToLinear(clamp(controls.midSide.sideGainDb, -6, 6));
    for (let i = 0; i < n; i++) {
      mid[i] = 0.5 * (draft.left[i] + draft.right[i]) * midGain;
      side[i] = 0.5 * (draft.left[i] - draft.right[i]) * sideGain;
    }
    if (Math.abs(controls.midSide.midEqDb) >= 0.05) {
      const midEq = designBiquad(
        'peaking',
        draft.sampleRate,
        clamp(controls.midSide.midEqHz, 300, 6000),
        1.2,
        clamp(controls.midSide.midEqDb, -6, 6)
      );
      mid = applyBiquadCopy(mid, midEq);
    }
    if (controls.midSide.sideHpfHz >= 20) {
      const sHp = designBiquad('highpass', draft.sampleRate, clamp(controls.midSide.sideHpfHz, 20, 350), 0.7071, 0);
      side = applyBiquadCopy(side, sHp);
    }
    for (let i = 0; i < n; i++) {
      draft.left[i] = mid[i] + side[i];
      draft.right[i] = mid[i] - side[i];
    }
    appliedCount++;
    modules.push({
      id: 'user-mix-midside',
      name: 'User Mid/Side Processor',
      stage: 'mixing',
      active: true,
      rolledBack: false,
      reason: 'Kullanıcı Mid/Side matris işlemi aktif',
      parameters: `Mid ${controls.midSide.midGainDb >= 0 ? '+' : ''}${controls.midSide.midGainDb.toFixed(1)} dB · Side ${controls.midSide.sideGainDb >= 0 ? '+' : ''}${controls.midSide.sideGainDb.toFixed(1)} dB${controls.midSide.sideHpfHz >= 20 ? ` · Side HPF ${Math.round(controls.midSide.sideHpfHz)} Hz` : ''}`,
      impactSummary: 'Orta ve yan kanallar bağımsız işlendi',
    });
  }

  // 6. Stereo Width & Mono Bass
  if (
    !controls.stereoWidth.bypass &&
    (Math.abs(controls.stereoWidth.widthPct - 100) >= 1 || controls.stereoWidth.monoBassHz >= 20)
  ) {
    applyStereoAndMonoControlDsp(draft, controls.stereoWidth.widthPct, controls.stereoWidth.monoBassHz, false);
    appliedCount++;
    modules.push({
      id: 'user-mix-stereo',
      name: 'User Stereo Width & Mono Bass',
      stage: 'mixing',
      active: true,
      rolledBack: false,
      reason: 'Kullanıcı stereo genişlik ve mono bas kontrolü aktif',
      parameters: `Genişlik %${Math.round(controls.stereoWidth.widthPct)}${controls.stereoWidth.monoBassHz >= 20 ? ` · <${Math.round(controls.stereoWidth.monoBassHz)} Hz Mono` : ''}`,
      impactSummary: 'Stereo alan ve alt frekans fazı güncellendi',
    });
  }

  // 7. Equal-Power Stereo Balance / Pan (-1..+1, center = 1.0 / 1.0 unity)
  if (!controls.panBypass && Math.abs(controls.pan) >= 0.01) {
    const p = clamp(controls.pan, -1, 1);
    const angle = ((p + 1) * Math.PI) / 4; // 0 (L) .. pi/4 (C) .. pi/2 (R)
    const gainL = Math.cos(angle) * Math.SQRT2;
    const gainR = Math.sin(angle) * Math.SQRT2;
    // Clamp max channel boost to 1.0 so panning acts as clean constant-power stereo balance without clipping
    const norm = Math.max(gainL, gainR, 1);
    const lScale = gainL / norm;
    const rScale = gainR / norm;
    for (let i = 0; i < n; i++) {
      draft.left[i] *= lScale;
      draft.right[i] *= rScale;
    }
    appliedCount++;
    modules.push({
      id: 'user-mix-pan',
      name: 'User Stereo Pan',
      stage: 'mixing',
      active: true,
      rolledBack: false,
      reason: 'Kullanıcı L/R stereo pan kontrolü aktif',
      parameters: p < 0 ? `L ${Math.round(Math.abs(p) * 100)}%` : `R ${Math.round(p * 100)}%`,
      impactSummary: 'Sol/sağ kanal dengesi güncellendi',
    });
  }

  // 8. Volume Fader
  if (!controls.volumeBypass && Math.abs(controls.volumeDb) >= 0.05) {
    const g = dbToLinear(clamp(controls.volumeDb, -18, 6));
    for (let i = 0; i < n; i++) {
      draft.left[i] *= g;
      draft.right[i] *= g;
    }
    appliedCount++;
    modules.push({
      id: 'user-mix-volume',
      name: 'User Volume Fader',
      stage: 'mixing',
      active: true,
      rolledBack: false,
      reason: 'Kullanıcı çıkış seviye fader kontrolü aktif',
      parameters: `${controls.volumeDb >= 0 ? '+' : ''}${controls.volumeDb.toFixed(1)} dB`,
      impactSummary: 'Miks çıkış seviyesi ayarlandı',
    });
  }

  return { buffer: draft, modules, appliedCount };
}

/**
 * Applies all active user Mastering Rack controls strictly in mastering signal order:
 * Parametric EQ → Dynamic EQ → De-Esser → Multiband Comp → Transient Control → Harmonic Saturation → Stereo/Mono → Transparent Limiter & True Peak.
 * Any bypassed or neutral stage performs ZERO sample modification.
 */
export function applyMasteringUserControls(
  source: StereoBuffer,
  controls: MasteringControlsState
): {
  buffer: StereoBuffer;
  modules: ModuleExecutionLog[];
  appliedCount: number;
  limiterGainReductionDb: number;
  limiterBypassed: boolean;
} {
  const draft = cloneBuffer(source);
  const modules: ModuleExecutionLog[] = [];

  if (controls.bypass) {
    modules.push({
      id: 'user-mst-rack-bypass',
      name: 'Mastering Rack — Master Bypass',
      stage: 'mastering',
      active: false,
      rolledBack: false,
      reason: 'Kullanıcı Mastering Rack Effect Bypass açık — manuel mastering zinciri devreden çıkarıldı',
      parameters: 'Effect Bypass (Aktif)',
      impactSummary: 'Sinyal işlenmeden geçirildi',
    });
    return {
      buffer: draft,
      modules,
      appliedCount: 0,
      limiterGainReductionDb: 0,
      limiterBypassed: true,
    };
  }

  let appliedCount = 0;
  let limiterGainReductionDb = 0;

  // 1. Mastering Parametric EQ
  const activeEqBands = controls.parametricEq.bypass
    ? []
    : controls.parametricEq.bands.filter((b) => b.enabled && Math.abs(b.gainDb) >= 0.05);
  if (activeEqBands.length > 0) {
    for (const band of activeEqBands) {
      applyStereoBiquad(
        draft,
        band.type,
        clamp(band.freqHz, 20, 18000),
        clamp(band.q, 0.4, 8.0),
        clamp(band.gainDb, -6, 6)
      );
    }
    appliedCount++;
    modules.push({
      id: 'user-mst-eq',
      name: 'Mastering Parametric EQ',
      stage: 'mastering',
      active: true,
      rolledBack: false,
      reason: `${activeEqBands.length} hassas mastering EQ bandı uygulandı`,
      parameters: activeEqBands
        .map((b) => `${Math.round(b.freqHz)} Hz ${b.gainDb >= 0 ? '+' : ''}${b.gainDb.toFixed(1)} dB`)
        .join(' · '),
      impactSummary: 'Master tonal dengesi hassas olarak şekillendirildi',
    });
  }

  // 2. Dynamic EQ
  if (!controls.dynamicEq.bypass && controls.dynamicEq.maxCutDb >= 0.1) {
    const res = applyDynamicBandAttenuationDsp(
      draft,
      controls.dynamicEq.freqHz,
      controls.dynamicEq.q,
      controls.dynamicEq.thresholdDb,
      controls.dynamicEq.maxCutDb,
      6,
      65
    );
    appliedCount++;
    modules.push({
      id: 'user-mst-dyneq',
      name: 'Mastering Dynamic EQ',
      stage: 'mastering',
      active: true,
      rolledBack: false,
      reason: 'Eşik aşıldığında hedefli frekans bandında dinamik zayıflatma uygulandı',
      parameters: `${Math.round(controls.dynamicEq.freqHz)} Hz (Q=${controls.dynamicEq.q.toFixed(1)}) · Thr ${controls.dynamicEq.thresholdDb} dB · Maks -${res.maxAttenuationDb.toFixed(1)} dB`,
      impactSummary: 'Sertlik/rezonans yalnızca eşik üstünde dinamik bastırıldı',
    });
  }

  // 3. De-Esser
  if (!controls.deEsser.bypass && controls.deEsser.maxReductionDb >= 0.1) {
    const res = applyDynamicBandAttenuationDsp(
      draft,
      clamp(controls.deEsser.freqHz, 4500, 9800),
      2.4,
      controls.deEsser.thresholdDb,
      controls.deEsser.maxReductionDb,
      3,
      38
    );
    appliedCount++;
    modules.push({
      id: 'user-mst-deesser',
      name: 'Mastering De-Esser',
      stage: 'mastering',
      active: true,
      rolledBack: false,
      reason: 'Vokal sibilans (5–9 kHz) hedefli dinamik kontrol altında',
      parameters: `${Math.round(controls.deEsser.freqHz)} Hz · Thr ${controls.deEsser.thresholdDb} dB · Maks -${res.maxAttenuationDb.toFixed(1)} dB`,
      impactSummary: 'Vokal doğallığı korunarak sibilans yumuşatıldı',
    });
  }

  // 4. Mastering Multiband Compressor
  if (
    !controls.multibandComp.bypass &&
    controls.multibandComp.ratio > 1.02 &&
    controls.multibandComp.mixPct >= 1
  ) {
    const res = applyMultibandCompressorDsp(draft, {
      lowCrossoverHz: 180,
      highCrossoverHz: 3200,
      lowThresholdDb: controls.multibandComp.lowThresholdDb,
      midThresholdDb: controls.multibandComp.midThresholdDb,
      highThresholdDb: controls.multibandComp.highThresholdDb,
      ratio: controls.multibandComp.ratio,
      makeupDb: 0,
      mixPct: controls.multibandComp.mixPct,
    });
    appliedCount++;
    modules.push({
      id: 'user-mst-mbcomp',
      name: 'Mastering Multiband Compressor',
      stage: 'mastering',
      active: true,
      rolledBack: false,
      reason: 'Paralel karışımlı 3-bantlı mastering dinamik kontrolü aktif',
      parameters: `${controls.multibandComp.ratio.toFixed(1)}:1 · Mix %${Math.round(controls.multibandComp.mixPct)} · Maks GR -${res.maxGrDb.toFixed(1)} dB`,
      impactSummary: 'Bant tutarlılığı dinamik aralık korunarak sağlandı',
    });
  }

  // 5. Transient Control
  if (
    !controls.transientControl.bypass &&
    (Math.abs(controls.transientControl.attackPct) >= 1 || Math.abs(controls.transientControl.sustainPct) >= 1)
  ) {
    applyTransientShaperDsp(draft, controls.transientControl.attackPct, controls.transientControl.sustainPct);
    appliedCount++;
    modules.push({
      id: 'user-mst-transient',
      name: 'Mastering Transient Control',
      stage: 'mastering',
      active: true,
      rolledBack: false,
      reason: 'Atak ve sustain zarfları groove karakterine göre şekillendirildi',
      parameters: `Attack ${controls.transientControl.attackPct >= 0 ? '+' : ''}${Math.round(controls.transientControl.attackPct)}% · Sustain ${controls.transientControl.sustainPct >= 0 ? '+' : ''}${Math.round(controls.transientControl.sustainPct)}%`,
      impactSummary: 'Transient darbesi ve ritmik netlik ayarlandı',
    });
  }

  // 6. Harmonic Saturation
  if (
    !controls.harmonicSaturation.bypass &&
    controls.harmonicSaturation.drivePct >= 1 &&
    controls.harmonicSaturation.mixPct >= 1
  ) {
    applyHarmonicSaturationDsp(draft, controls.harmonicSaturation.drivePct, controls.harmonicSaturation.mixPct, 0.08);
    appliedCount++;
    modules.push({
      id: 'user-mst-saturation',
      name: 'Mastering Harmonic Saturation',
      stage: 'mastering',
      active: true,
      rolledBack: false,
      reason: 'Kazanç telafili mastering harmonik doygunluk aktif',
      parameters: `Drive %${Math.round(controls.harmonicSaturation.drivePct)} · Mix %${Math.round(controls.harmonicSaturation.mixPct)}`,
      impactSummary: 'Analog harmonik zenginlik eklendi',
    });
  }

  // 7. Stereo & Mono Compatibility
  if (
    !controls.stereoControl.bypass &&
    (Math.abs(controls.stereoControl.widthPct - 100) >= 1 || controls.stereoControl.monoBassHz >= 20)
  ) {
    applyStereoAndMonoControlDsp(
      draft,
      controls.stereoControl.widthPct,
      controls.stereoControl.monoBassHz,
      controls.stereoControl.monoCheckSafe
    );
    appliedCount++;
    modules.push({
      id: 'user-mst-stereo',
      name: 'Mastering Stereo & Mono Control',
      stage: 'mastering',
      active: true,
      rolledBack: false,
      reason: 'Stereo genişlik ve alt frekans mono faz uyumluluğu uygulandı',
      parameters: `Genişlik %${Math.round(controls.stereoControl.widthPct)}${controls.stereoControl.monoBassHz >= 20 ? ` · <${Math.round(controls.stereoControl.monoBassHz)} Hz Mono` : ''}${controls.stereoControl.monoCheckSafe ? ' · Faz Korumalı' : ''}`,
      impactSummary: 'Mono uyumluluk ve stereo denge kontrol edildi',
    });
  }

  // 8. Transparent Limiter & True Peak Control
  if (!controls.limiter.bypass) {
    const ceiling = clamp(controls.limiter.ceilingDbtp, -3.0, -0.3);
    const inputGainDb = clamp(controls.limiter.inputGainDb, -4, 8);
    const preTp = measureTruePeakDbtp(draft);
    const shouldRun =
      Math.abs(inputGainDb) >= 0.05 ||
      Math.abs(ceiling - -1.2) >= 0.05 ||
      preTp > ceiling - 0.05;

    if (shouldRun) {
      if (Math.abs(inputGainDb) >= 0.05) {
        const g = dbToLinear(inputGainDb);
        for (let i = 0; i < draft.left.length; i++) {
          draft.left[i] *= g;
          draft.right[i] *= g;
        }
      }
      const lim = applyTruePeakLimiter(draft, ceiling);
      limiterGainReductionDb = lim.maxGainReductionDb;
      const postTp = measureTruePeakDbtp(draft);
      const postLufs = measureLufsAndLra(draft).integratedLufs;
      appliedCount++;
      modules.push({
        id: 'user-mst-limiter',
        name: 'Transparent Limiter & 4x True Peak',
        stage: 'mastering',
        active: true,
        rolledBack: false,
        reason: 'Kullanıcı şeffaf limiter ve 4x oversampled True Peak tavanı aktif',
        parameters: `Drive ${inputGainDb >= 0 ? '+' : ''}${inputGainDb.toFixed(1)} dB · Tavan ${ceiling.toFixed(1)} dBTP · Maks GR -${lim.maxGainReductionDb.toFixed(1)} dB · Çıkış ${postLufs.toFixed(1)} LUFS / ${postTp.toFixed(2)} dBTP`,
        impactSummary: 'True Peak tavanı 4x oversampling ile garanti altına alındı',
      });
    }
  } else {
    modules.push({
      id: 'user-mst-limiter',
      name: 'Transparent Limiter & 4x True Peak',
      stage: 'mastering',
      active: false,
      rolledBack: false,
      reason: 'Kullanıcı tarafından Limiter Bypass edildi',
      parameters: 'Bypass',
      impactSummary: 'Limiter devreden çıkarıldı',
    });
  }

  return {
    buffer: draft,
    modules,
    appliedCount,
    limiterGainReductionDb,
    limiterBypassed: controls.limiter.bypass,
  };
}
