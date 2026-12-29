import {
  clamp,
  computeAveragedSpectrumFromStereo,
  designBiquad,
  linearToDb,
  measureLufsAndLra,
  measureTruePeakDbtp,
} from './fft';
import { computeAudioIntelligence } from './audioIntelligence';
import type {
  AnalysisReport,
  DetectedIssue,
  FrequencyBands8Db,
  FrequencyBandsDb,
  GenreFeatureBreakdown,
  GenreId,
  GenreScoreDetail,
  ProblemSegment,
  ResonancePeak,
  StereoBuffer,
} from './types';

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
// Krumhansl-Schmuckler tonal hierarchy profiles + Hijaz / Phrygian Dominant modal profile
const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
// Hijaz / Phrygian Dominant (1, b2, 3, 4, 5, b6, b7) — signature augmented-2nd interval of Arabic Deep House
const HIJAZ_PROFILE = [6.50, 5.40, 1.00, 1.15, 5.80, 4.30, 1.10, 5.20, 4.60, 1.15, 3.60, 1.20];

export const GENRE_LABELS: Record<GenreId, string> = {
  'deep-house': 'Deep House',
  'afro-house': 'Afro House',
  'arabic-deep-house': 'Arabic Deep House',
  'melodic-house': 'Melodic House',
  'organic-house': 'Organic House',
  'unknown-hybrid': 'Unknown / Hybrid',
};

function computeBandEnergyDb(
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
  const avg = count > 0 ? sum / count : 0;
  return Number((10 * Math.log10(Math.max(1e-12, avg))).toFixed(2));
}

interface RhythmAndPercussionMetrics {
  bpm: number;
  grooveScore: number;
  kickRegularity: number;
  percussionDensity: number;
  offbeatGrooveRatio: number;
  onsetVarianceRatio: number;
}

function detectRhythmAndPercussionFromHalfHops(
  halfFullSq: Float64Array,
  halfLowSq: Float64Array,
  halfHighSq: Float64Array,
  numFrames: number,
  sampleRate: number
): RhythmAndPercussionMetrics {
  const frameSize = 1024;
  const hop = 512;
  if (numFrames < 24) {
    return {
      bpm: 0,
      grooveScore: 0,
      kickRegularity: 0,
      percussionDensity: 0,
      offbeatGrooveRatio: 0,
      onsetVarianceRatio: 0,
    };
  }

  const fullEnergy = new Float64Array(numFrames);
  const lowEnergy = new Float64Array(numFrames);
  const highEnergy = new Float64Array(numFrames);
  let meanFullE = 0;
  let meanHighE = 0;

  for (let f = 0; f < numFrames; f++) {
    fullEnergy[f] = Math.sqrt((halfFullSq[f] + halfFullSq[f + 1]) / frameSize);
    lowEnergy[f] = Math.sqrt((halfLowSq[f] + halfLowSq[f + 1]) / frameSize);
    highEnergy[f] = Math.sqrt((halfHighSq[f] + halfHighSq[f + 1]) / frameSize);
    meanFullE += fullEnergy[f];
    meanHighE += highEnergy[f];
  }
  meanFullE /= numFrames;
  meanHighE /= numFrames;

  // Half-wave rectified onset flux for full, kick (low), and percussion (high)
  const fullOnset = new Float64Array(numFrames);
  const lowOnset = new Float64Array(numFrames);
  const highOnset = new Float64Array(numFrames);
  let meanFullOnset = 0;
  let meanLowOnset = 0;
  let meanHighOnset = 0;
  let highSpikeFrames = 0;

  for (let f = 1; f < numFrames; f++) {
    const df = Math.max(0, fullEnergy[f] - fullEnergy[f - 1]);
    const dl = Math.max(0, lowEnergy[f] - lowEnergy[f - 1]);
    const dh = Math.max(0, highEnergy[f] - highEnergy[f - 1]);
    fullOnset[f] = df;
    lowOnset[f] = dl;
    highOnset[f] = dh;
    meanFullOnset += df;
    meanLowOnset += dl;
    meanHighOnset += dh;
  }
  meanFullOnset /= numFrames;
  meanLowOnset /= numFrames;
  meanHighOnset /= numFrames;

  const onsetVarianceRatio = meanFullE > 1e-6 ? meanFullOnset / meanFullE : 0;

  // Steady non-rhythmic signals (e.g., continuous sine wave or drone) have near-zero onset flux
  if (onsetVarianceRatio < 0.015) {
    return {
      bpm: 0,
      grooveScore: 0,
      kickRegularity: 0,
      percussionDensity: 0,
      offbeatGrooveRatio: 0,
      onsetVarianceRatio,
    };
  }

  for (let f = 0; f < numFrames; f++) {
    fullOnset[f] = Math.max(0, fullOnset[f] - meanFullOnset * 0.65);
    lowOnset[f] = Math.max(0, lowOnset[f] - meanLowOnset * 0.65);
    if (highOnset[f] > Math.max(meanHighOnset * 1.45, meanFullE * 0.012)) {
      highSpikeFrames++;
    }
    highOnset[f] = Math.max(0, highOnset[f] - meanHighOnset * 0.55);
  }

  const fps = sampleRate / hop;
  const minLag = Math.max(2, Math.floor((60 / 160) * fps));
  const maxLag = Math.min(numFrames - 2, Math.ceil((60 / 78) * fps));

  let bestLag = Math.round((60 / 120) * fps);
  let bestCorr = 0;
  let zeroLagFull = 0;
  let zeroLagLow = 0;
  for (let i = 0; i < numFrames; i++) {
    zeroLagFull += fullOnset[i] * fullOnset[i];
    zeroLagLow += lowOnset[i] * lowOnset[i];
  }

  const corrCurve = new Float64Array(maxLag + 1);
  for (let lag = minLag; lag <= maxLag; lag++) {
    let corrFull = 0;
    let corrLow = 0;
    let eFullA = 0;
    let eFullB = 0;
    let eLowA = 0;
    let eLowB = 0;
    const limit = numFrames - lag;
    for (let i = 0; i < limit; i++) {
      const fa = fullOnset[i];
      const fb = fullOnset[i + lag];
      corrFull += fa * fb;
      eFullA += fa * fa;
      eFullB += fb * fb;

      const la = lowOnset[i];
      const lb = lowOnset[i + lag];
      corrLow += la * lb;
      eLowA += la * la;
      eLowB += lb * lb;
    }
    // Unbiased normalized correlation (prevents short-lag high-BPM bias)
    const normFull = eFullA > 1e-10 && eFullB > 1e-10 ? corrFull / Math.sqrt(eFullA * eFullB) : 0;
    const normLow = eLowA > 1e-10 && eLowB > 1e-10 ? corrLow / Math.sqrt(eLowA * eLowB) : 0;
    const combined = normFull * 0.5 + normLow * 0.5;
    corrCurve[lag] = combined;
    if (combined > bestCorr) {
      bestCorr = combined;
      bestLag = lag;
    }
  }

  // Parabolic peak interpolation around bestLag for sub-frame BPM accuracy
  let refinedLag = bestLag;
  if (bestLag > minLag && bestLag < maxLag) {
    const y0 = corrCurve[bestLag - 1];
    const y1 = corrCurve[bestLag];
    const y2 = corrCurve[bestLag + 1];
    const denom = y0 - 2 * y1 + y2;
    if (Math.abs(denom) > 1e-9) {
      const delta = clamp(0.5 * (y0 - y2) / denom, -0.5, 0.5);
      refinedLag = bestLag + delta;
    }
  }

  // Evaluate kick periodicity at bestLag (unbiased)
  let kickLagCorr = 0;
  let kickEA = 0;
  let kickEB = 0;
  for (let i = 0; i < numFrames - bestLag; i++) {
    const a = lowOnset[i];
    const b = lowOnset[i + bestLag];
    kickLagCorr += a * b;
    kickEA += a * a;
    kickEB += b * b;
  }
  const kickRegularity =
    kickEA > 1e-10 && kickEB > 1e-10
      ? Math.round(clamp((kickLagCorr / Math.sqrt(kickEA * kickEB)) * 125, 0, 100))
      : 0;

  // Evaluate offbeat / subdivision percussion groove (half-beat & quarter-beat high-band flux)
  const halfLag = Math.max(2, Math.round(bestLag / 2));
  const quarterLag = Math.max(1, Math.round(bestLag / 4));
  let zeroLagHigh = 0;
  let halfHighCorr = 0;
  let quarterHighCorr = 0;
  for (let i = 0; i < numFrames; i++) zeroLagHigh += highOnset[i] * highOnset[i];
  for (let i = 0; i < numFrames - halfLag; i++) halfHighCorr += highOnset[i] * highOnset[i + halfLag];
  for (let i = 0; i < numFrames - quarterLag; i++) {
    quarterHighCorr += highOnset[i] * highOnset[i + quarterLag];
  }
  const highSubdivRegularity =
    zeroLagHigh > 1e-10
      ? ((halfHighCorr / zeroLagHigh) * 0.55 + (quarterHighCorr / zeroLagHigh) * 0.45)
      : 0;

  const highToFullRatio = meanFullE > 1e-6 ? meanHighE / meanFullE : 0;
  const spikeRate = highSpikeFrames / Math.max(1, numFrames);
  const percussionDensity = Math.round(
    clamp(spikeRate * 240 + highToFullRatio * 140 + (meanHighOnset / Math.max(1e-6, meanFullE)) * 260, 0, 100)
  );
  const offbeatGrooveRatio = Math.round(
    clamp(highSubdivRegularity * 135 + spikeRate * 110, 0, 100)
  );

  let bpm = (60 * fps) / refinedLag;
  while (bpm < 78) bpm *= 2;
  while (bpm > 160) bpm /= 2;

  const grooveScore = Math.round(clamp(bestCorr * 125, 0, 99));
  return {
    bpm: Math.round(bpm),
    grooveScore,
    kickRegularity,
    percussionDensity,
    offbeatGrooveRatio,
    onsetVarianceRatio,
  };
}

interface TonalModalityResult {
  musicalKey: string;
  hijazModalIndex: number; // 0..100: affinity for Phrygian Dominant / Hijaz intervals
  tonalRichness: number; // count of significant active pitch classes (0..12)
  keyCorrelationPeak: number; // best Pearson correlation (-1..+1) for confidence scoring
}

function detectMusicalKeyAndModality(
  powerSpec: Float64Array,
  sampleRate: number,
  fftSize: number
): TonalModalityResult {
  const chroma = new Float64Array(12);
  const binHz = sampleRate / fftSize;

  for (let k = 1; k < powerSpec.length; k++) {
    const freq = k * binHz;
    if (freq < 55 || freq > 2600) continue;
    const midi = 69 + 12 * Math.log2(freq / 440);
    const pitchClass = ((Math.round(midi) % 12) + 12) % 12;
    chroma[pitchClass] += Math.sqrt(powerSpec[k]);
  }

  let chromaSum = 0;
  let chromaMax = 0;
  for (let i = 0; i < 12; i++) {
    chromaSum += chroma[i];
    if (chroma[i] > chromaMax) chromaMax = chroma[i];
  }
  const normChroma = new Float64Array(12);
  let tonalRichness = 0;
  for (let i = 0; i < 12; i++) {
    normChroma[i] = chromaSum > 1e-9 ? chroma[i] / chromaSum : 0;
    if (chromaMax > 1e-9 && chroma[i] >= chromaMax * 0.14) tonalRichness++;
  }

  // Cosine-like Pearson correlation against normalized profile templates
  const correlate = (profile: number[], shift: number) => {
    let meanP = 0;
    for (let i = 0; i < 12; i++) meanP += profile[i];
    meanP /= 12;
    const meanC = 1 / 12;
    let num = 0;
    let denP = 0;
    let denC = 0;
    for (let i = 0; i < 12; i++) {
      const dc = normChroma[(i + shift) % 12] - meanC;
      const dp = profile[i] - meanP;
      num += dc * dp;
      denC += dc * dc;
      denP += dp * dp;
    }
    return denC > 1e-12 && denP > 1e-12 ? num / Math.sqrt(denC * denP) : 0;
  };

  let bestDiatonic = -Infinity;
  let bestKey = 'A Minor';
  let bestHijaz = -Infinity;
  let bestHijazRoot = 0;

  for (let root = 0; root < 12; root++) {
    const maj = correlate(MAJOR_PROFILE, root);
    if (maj > bestDiatonic) {
      bestDiatonic = maj;
      bestKey = `${NOTE_NAMES[root]} Major`;
    }
    const min = correlate(MINOR_PROFILE, root);
    if (min > bestDiatonic) {
      bestDiatonic = min;
      bestKey = `${NOTE_NAMES[root]} Minor`;
    }
    const hijaz = correlate(HIJAZ_PROFILE, root);
    if (hijaz > bestHijaz) {
      bestHijaz = hijaz;
      bestHijazRoot = root;
    }
  }

  // Direct interval test for Hijaz augmented-2nd signature (b2 + major 3rd strong while maj 2nd + min 3rd weak)
  const b2 = normChroma[(bestHijazRoot + 1) % 12];
  const maj2 = normChroma[(bestHijazRoot + 2) % 12];
  const min3 = normChroma[(bestHijazRoot + 3) % 12];
  const maj3 = normChroma[(bestHijazRoot + 4) % 12];
  const rootE = normChroma[bestHijazRoot];
  const augSecondSignature =
    rootE > 0.08 && b2 > 0.07 && maj3 > 0.07
      ? clamp(((b2 + maj3) - (maj2 + min3)) * 220, -20, 45)
      : 0;

  const hijazAdvantage = (bestHijaz - bestDiatonic) * 140;
  const hijazModalIndex =
    tonalRichness >= 3
      ? Math.round(clamp(32 + bestHijaz * 38 + hijazAdvantage + augSecondSignature, 0, 100))
      : 0;

  if (hijazModalIndex >= 68 && bestHijaz > bestDiatonic + 0.04) {
    bestKey = `${NOTE_NAMES[bestHijazRoot]} Phrygian Dominant`;
  }

  return {
    musicalKey: bestKey,
    hijazModalIndex,
    tonalRichness,
    keyCorrelationPeak: Number(Math.max(bestDiatonic, bestHijaz).toFixed(3)),
  };
}

function detectResonances(powerSpec: Float64Array, sampleRate: number, fftSize: number): ResonancePeak[] {
  const binHz = sampleRate / fftSize;
  const dbSpec = new Float64Array(powerSpec.length);
  for (let k = 0; k < powerSpec.length; k++) {
    dbSpec[k] = 10 * Math.log10(Math.max(1e-12, powerSpec[k]));
  }

  const candidates: ResonancePeak[] = [];
  const startBin = Math.max(8, Math.floor(180 / binHz));
  const endBin = Math.min(powerSpec.length - 10, Math.floor(9500 / binHz));

  for (let k = startBin; k < endBin; k++) {
    // Must be a local maximum
    if (dbSpec[k] <= dbSpec[k - 1] || dbSpec[k] < dbSpec[k + 1]) continue;

    // Compare against neighborhood median (radius 10 bins, excluding ±2 around peak)
    const neighbors: number[] = [];
    for (let offset = -12; offset <= 12; offset++) {
      if (Math.abs(offset) <= 2) continue;
      const idx = k + offset;
      if (idx >= 1 && idx < dbSpec.length) neighbors.push(dbSpec[idx]);
    }
    neighbors.sort((a, b) => a - b);
    const median = neighbors[Math.floor(neighbors.length / 2)] ?? -90;
    const excess = dbSpec[k] - median;

    // Only flag genuine tonal spikes well above noise floor
    if (excess >= 12 && dbSpec[k] > -46) {
      // 3-point parabolic log-magnitude interpolation for sub-bin frequency accuracy (~1 Hz vs ±6 Hz raw bin)
      const alpha = dbSpec[k - 1];
      const beta = dbSpec[k];
      const gamma = dbSpec[k + 1];
      const denom = alpha - 2 * beta + gamma;
      const delta = Math.abs(denom) > 1e-6 ? clamp(0.5 * (alpha - gamma) / denom, -0.5, 0.5) : 0;
      const freqHz = Math.round((k + delta) * binHz);
      // Avoid duplicate detections within 12% frequency bandwidth
      const existing = candidates.find((c) => Math.abs(c.frequencyHz - freqHz) / c.frequencyHz < 0.12);
      if (!existing) {
        candidates.push({
          frequencyHz: freqHz,
          excessDb: Number(excess.toFixed(1)),
          qFactor: Number(clamp(4.5 + excess * 0.25, 4.0, 10.0).toFixed(1)),
        });
      } else if (excess > existing.excessDb) {
        existing.frequencyHz = freqHz;
        existing.excessDb = Number(excess.toFixed(1));
      }
    }
  }

  return candidates.sort((a, b) => b.excessDb - a.excessDb).slice(0, 4);
}

const HOUSE_CANDIDATES: Exclude<GenreId, 'unknown-hybrid'>[] = [
  'deep-house',
  'afro-house',
  'arabic-deep-house',
  'melodic-house',
  'organic-house',
];

function gaussianAffinity(value: number, center: number, sigma: number): number {
  const z = (value - center) / Math.max(1e-6, sigma);
  return Math.exp(-0.5 * z * z);
}

function computeBandTotalPowerDb(
  powerSpec: Float64Array,
  sampleRate: number,
  fftSize: number,
  fLow: number,
  fHigh: number
): number {
  const binHz = sampleRate / fftSize;
  const i0 = Math.max(1, Math.floor(fLow / binHz));
  const i1 = Math.min(powerSpec.length - 1, Math.ceil(fHigh / binHz));
  let sum = 0;
  for (let k = i0; k <= i1; k++) sum += powerSpec[k];
  return 10 * Math.log10(Math.max(1e-12, sum));
}

function computePowerWeightedCentroidHz(
  powerSpec: Float64Array,
  sampleRate: number,
  fftSize: number
): number {
  const binHz = sampleRate / fftSize;
  let num = 0;
  let den = 0;
  for (let k = 1; k < powerSpec.length; k++) {
    const f = k * binHz;
    if (f < 20 || f > 18000) continue;
    const p = powerSpec[k];
    num += f * p;
    den += p;
  }
  return den > 1e-12 ? Math.round(num / den) : 0;
}

interface MultiFeatureGenreInput {
  bpm: number;
  grooveScore: number;
  kickRegularity: number;
  percussionDensity: number;
  offbeatGrooveRatio: number;
  powerSpec: Float64Array;
  sampleRate: number;
  fftSize: number;
  stereoWidth: number;
  phaseCorrelation: number;
  dynamicRangeDr: number;
  transientPunchScore: number;
  vocalPresence: number;
  vocalDetected: boolean;
  hijazModalIndex: number;
  tonalRichness: number;
  hint?: GenreId;
}

interface GenreClassificationOutput {
  genre: GenreId;
  confidence: number;
  genreScores: GenreScoreDetail[];
  genreEvidence: string;
  genreFeatures: GenreFeatureBreakdown;
}

/**
 * 6-Dimension Multi-Feature Genre Classifier (Never BPM-Only):
 * 1. BPM & Rhythmic Structure (max 18 pts)
 * 2. Kick & Bass Character (max 18 pts)
 * 3. Percussion & Groove Density (max 20 pts)
 * 4. Spectral & Tonal / Modal-Maqam Features (max 24 pts)
 * 5. Vocal & Instrument Features (max 12 pts)
 * 6. Stereo Character (max 8 pts)
 * Uses total band-sum power ratios & power-weighted centroid so acoustic traits remain
 * physically accurate across FFT bin widths. Returns `unknown-hybrid` when evidence is weak or ambiguous.
 */
function classifyGenreMultiFeature(input: MultiFeatureGenreInput): GenreClassificationOutput {
  const {
    bpm,
    grooveScore,
    kickRegularity,
    percussionDensity,
    offbeatGrooveRatio,
    powerSpec,
    sampleRate,
    fftSize,
    stereoWidth,
    dynamicRangeDr,
    transientPunchScore,
    vocalPresence,
    vocalDetected,
    hijazModalIndex,
    tonalRichness,
    hint,
  } = input;

  // Physically true band-sum power (dB) — independent of FFT bin count per octave!
  const subP = computeBandTotalPowerDb(powerSpec, sampleRate, fftSize, 20, 65);
  const kickP = computeBandTotalPowerDb(powerSpec, sampleRate, fftSize, 65, 130);
  const lowMidP = computeBandTotalPowerDb(powerSpec, sampleRate, fftSize, 220, 520);
  const midP = computeBandTotalPowerDb(powerSpec, sampleRate, fftSize, 520, 2000);
  const upperMidP = computeBandTotalPowerDb(powerSpec, sampleRate, fftSize, 2000, 6000);
  const highP = computeBandTotalPowerDb(powerSpec, sampleRate, fftSize, 6000, 16000);
  const powerCentroidHz = computePowerWeightedCentroidHz(powerSpec, sampleRate, fftSize);

  const subToMid = subP - midP;
  const kickToSub = kickP - subP;
  const lowMidToMid = lowMidP - midP;
  const upperMidToMid = upperMidP - midP;
  const highToLow = highP - subP;
  const midToLow = midP - Math.max(subP, kickP);

  const rawScores: Record<Exclude<GenreId, 'unknown-hybrid'>, number> = {
    'deep-house': 0,
    'afro-house': 0,
    'arabic-deep-house': 0,
    'melodic-house': 0,
    'organic-house': 0,
  };

  // --- 1. BPM & Rhythmic Structure (Max 18 pts — intentionally capped so BPM alone can never win) ---
  const rhythmGate = clamp((grooveScore * 0.55 + kickRegularity * 0.45) / 68, 0, 1);
  rawScores['deep-house'] += 18 * gaussianAffinity(bpm, 122, 4.2) * (0.35 + 0.65 * rhythmGate);
  rawScores['afro-house'] += 18 * gaussianAffinity(bpm, 120, 4.0) * (0.35 + 0.65 * rhythmGate);
  rawScores['arabic-deep-house'] += 18 * gaussianAffinity(bpm, 118, 4.2) * (0.35 + 0.65 * rhythmGate);
  rawScores['melodic-house'] += 18 * gaussianAffinity(bpm, 124, 4.2) * (0.35 + 0.65 * rhythmGate);
  rawScores['organic-house'] += 18 * gaussianAffinity(bpm, 114, 4.5) * (0.35 + 0.65 * rhythmGate);

  // --- 2. Kick & Bass Character (Max 18 pts) ---
  // Deep House: dominant warm sub-bass relative to mid & low-end weight
  rawScores['deep-house'] +=
    11 * gaussianAffinity(subToMid, 24.0, 12.0) +
    7 * gaussianAffinity(kickToSub, -2.0, 5.5);
  // Afro House: punchier kick/low-bass (65-130 Hz) vs sub + strong transient punch
  rawScores['afro-house'] +=
    9 * gaussianAffinity(kickToSub, 2.5, 4.8) +
    9 * gaussianAffinity(transientPunchScore, 84, 18);
  // Arabic Deep House: deep sub foundation supporting expressive modal mid
  rawScores['arabic-deep-house'] +=
    10 * gaussianAffinity(subToMid, 12.0, 9.0) +
    8 * gaussianAffinity(kickToSub, -6.5, 6.0);
  // Melodic House: balanced clean sub + crisp punchy kick without sub-heavy mud
  rawScores['melodic-house'] +=
    10 * gaussianAffinity(subToMid, 6.5, 7.5) +
    8 * gaussianAffinity(kickToSub, 0.0, 5.0);
  // Organic House: gentler sub/kick weight & open natural DR
  rawScores['organic-house'] +=
    9 * gaussianAffinity(subToMid, 9.0, 9.0) +
    9 * gaussianAffinity(dynamicRangeDr, 13.0, 3.2);

  // --- 3. Percussion & Groove (Max 20 pts) ---
  // Afro House stands out sharply on dense percussion & high-frequency offbeat groove
  rawScores['afro-house'] +=
    12 * gaussianAffinity(percussionDensity, 82, 22) +
    8 * gaussianAffinity(offbeatGrooveRatio, 88, 22);
  // Deep House: steady 4/4 groove with restrained crisp hats (low-to-moderate percussion density)
  rawScores['deep-house'] +=
    12 * gaussianAffinity(percussionDensity, 22, 18) +
    8 * gaussianAffinity(offbeatGrooveRatio, 24, 20);
  // Arabic Deep House: moderate darbuka/shaker texture (above Deep/Organic, below Afro)
  rawScores['arabic-deep-house'] +=
    11 * gaussianAffinity(percussionDensity, 44, 20) +
    9 * gaussianAffinity(offbeatGrooveRatio, 75, 25);
  // Melodic House: energetic driving 16th hats + rhythmic clarity
  rawScores['melodic-house'] +=
    11 * gaussianAffinity(percussionDensity, 58, 20) +
    9 * gaussianAffinity(offbeatGrooveRatio, 82, 24);
  // Organic House: sparse, soft percussion & low offbeat density
  rawScores['organic-house'] +=
    12 * gaussianAffinity(percussionDensity, 14, 16) +
    8 * gaussianAffinity(offbeatGrooveRatio, 16, 18);

  // --- 4. Spectral & Tonal / Modal-Maqam Features (Max 24 pts) ---
  // Arabic Deep House: Hijaz / Phrygian Dominant modal scale is the strongest acoustic separator vs Deep & Afro House!
  const hijazFactor = clamp((hijazModalIndex - 38) / 36, 0, 1);
  const nonHijazFactor = 1 - hijazFactor * 0.92;
  rawScores['arabic-deep-house'] +=
    18 * hijazFactor +
    6 * gaussianAffinity(powerCentroidHz, 450, 380);
  // Deep House: warm low-mid chords, non-Hijaz, warm low centroid
  rawScores['deep-house'] +=
    9 * nonHijazFactor +
    8 * gaussianAffinity(lowMidToMid, 12.0, 8.5) +
    7 * gaussianAffinity(powerCentroidHz, 260, 260);
  // Afro House: brighter percussive high spectrum & high centroid, non-Hijaz
  rawScores['afro-house'] +=
    8 * nonHijazFactor +
    9 * gaussianAffinity(highToLow, -10.0, 9.0) +
    7 * gaussianAffinity(powerCentroidHz, 1250, 750);
  // Melodic House: prominent harmonic mid/upper-mid synth lead (low-mid lean, richer mid/upper-mid!), non-Hijaz
  rawScores['melodic-house'] +=
    8 * nonHijazFactor +
    9 * gaussianAffinity(lowMidToMid, -2.5, 6.5) +
    7 * gaussianAffinity(upperMidToMid, -3.5, 6.5);
  // Organic House: very warm acoustic low-mid body, dark gentle highs, non-Hijaz
  rawScores['organic-house'] +=
    8 * nonHijazFactor +
    9 * gaussianAffinity(lowMidToMid, 11.5, 6.5) +
    7 * gaussianAffinity(highToLow, -36.0, 12.0);

  // --- 5. Vocal & Instrument Features (Max 12 pts) ---
  // Arabic Deep House: expressive mid/oud/vocal melodic presence + Hijaz modality
  rawScores['arabic-deep-house'] +=
    6 * gaussianAffinity(midToLow, -12.0, 9.0) +
    6 * (hijazModalIndex >= 55 ? 1 : vocalDetected ? 0.65 : 0.2);
  // Melodic House: strongest melodic/vocal mid presence relative to low end
  rawScores['melodic-house'] +=
    7 * gaussianAffinity(midToLow, -6.5, 6.5) +
    5 * (vocalDetected || midToLow > -11 ? 1 : 0.4);
  // Deep House: warm chordal foundation with smooth low-mid support & lower transient harshness
  rawScores['deep-house'] +=
    6 * gaussianAffinity(transientPunchScore, 50, 16) +
    6 * gaussianAffinity(highToLow, -24.0, 10.0);
  // Afro House: percussive upper-mid energy & strong rhythm attacks
  rawScores['afro-house'] +=
    6 * gaussianAffinity(upperMidToMid, 1.5, 6.0) +
    6 * gaussianAffinity(percussionDensity, 78, 22);
  // Organic House: warm acoustic midrange instruments & smooth upper-mid roll-off
  rawScores['organic-house'] +=
    6 * gaussianAffinity(upperMidToMid, -24.0, 11.0) +
    6 * gaussianAffinity(powerCentroidHz, 320, 260);

  // --- 6. Stereo Character (Max 8 pts) ---
  rawScores['deep-house'] += 8 * gaussianAffinity(stereoWidth, 18, 16);
  rawScores['afro-house'] += 8 * gaussianAffinity(stereoWidth, 22, 16);
  rawScores['arabic-deep-house'] += 8 * gaussianAffinity(stereoWidth, 34, 16);
  rawScores['melodic-house'] += 8 * gaussianAffinity(stereoWidth, 32, 16);
  rawScores['organic-house'] += 8 * gaussianAffinity(stereoWidth, 34, 16);

  // Softmax calibration (temperature = 6.5) so probabilities strictly reflect relative feature scores
  const temp = 6.5;
  const maxRaw = Math.max(...HOUSE_CANDIDATES.map((g) => rawScores[g]));
  const expVals = HOUSE_CANDIDATES.map((g) => Math.exp((rawScores[g] - maxRaw) / temp));
  const expSum = expVals.reduce((acc, v) => acc + v, 0);

  const genreScores: GenreScoreDetail[] = HOUSE_CANDIDATES.map((g, idx) => ({
    genre: g,
    label: GENRE_LABELS[g],
    score: Number(clamp(rawScores[g], 0, 100).toFixed(1)),
    probabilityPct: Math.round((expVals[idx] / Math.max(1e-9, expSum)) * 100),
  })).sort((a, b) => b.score - a.score);

  const top1 = genreScores[0];
  const top2 = genreScores[1];
  const margin = Number((top1.score - top2.score).toFixed(1));

  // Build readable 6-dimension feature breakdown
  const kickBassCharacter =
    subToMid > 15 && kickToSub < 0.5
      ? `Derin Sub Ağırlıklı (Sub/Mid +${subToMid.toFixed(1)} dB)`
      : kickToSub >= 0.5
        ? `Sıkı Kick-Bas Vuruşu (Kick/Sub +${kickToSub.toFixed(1)} dB)`
        : `Dengeli Alt Frekans (Sub/Mid ${subToMid >= 0 ? '+' : ''}${subToMid.toFixed(1)} dB)`;
  const vocalInstrumentCue =
    hijazModalIndex >= 58
      ? `Makamsal / Etnik Orta Bant (Hijaz İndeksi ${hijazModalIndex}/100 · Vokal %${vocalPresence})`
      : vocalDetected || midToLow > -11
        ? `Melodik / Vokal Orta Bant Belirgin (Mid/Low ${midToLow.toFixed(1)} dB)`
        : `Enstrümantal / Ritim Odaklı (Vokal %${vocalPresence})`;
  const stereoCharacter =
    stereoWidth >= 34
      ? `Geniş Atmosferik Stereo (%${stereoWidth.toFixed(0)})`
      : stereoWidth >= 16
        ? `Dengeli Kulüp Stereo (%${stereoWidth.toFixed(0)})`
        : `Dar / Mono Merkezli (%${stereoWidth.toFixed(0)})`;

  const genreFeatures: GenreFeatureBreakdown = {
    bpmRhythmScore: Math.round(rhythmGate * 100),
    kickBassCharacter,
    percussionDensity,
    offbeatGrooveRatio,
    hijazModalIndex,
    vocalInstrumentCue,
    stereoCharacter,
  };

  // Manual override if explicitly supplied (still preserves real multi-feature scores & grounded confidence!)
  if (hint && hint !== 'unknown-hybrid') {
    const hintedRow = genreScores.find((s) => s.genre === hint);
    return {
      genre: hint,
      confidence: hintedRow ? Math.round(clamp(hintedRow.score, 20, 95)) : 50,
      genreScores,
      genreEvidence: `Manuel tür profili seçildi (${GENRE_LABELS[hint]}) · Akustik eşleşme puanı: ${hintedRow?.score.toFixed(1) ?? '—'}/100`,
      genreFeatures,
    };
  }

  // Strict evidence & ambiguity gates -> return Unknown / Hybrid rather than guessing!
  const nonRhythmicOrSingleTone =
    (grooveScore < 22 && kickRegularity < 20) || tonalRichness < 2;
  const tempoOutOfHouseRange = bpm < 102 || bpm > 135;
  const weakEvidence = top1.score < 54;
  const ambiguousHybrid = margin < 4.5 && top1.score < 76;

  if (nonRhythmicOrSingleTone || tempoOutOfHouseRange || weakEvidence || ambiguousHybrid) {
    const reasonParts: string[] = [];
    if (nonRhythmicOrSingleTone) reasonParts.push('belirgin house ritim/harmonik yapı tespit edilmedi');
    else if (tempoOutOfHouseRange) reasonParts.push(`${bpm} BPM standart house aralığı (102–135 BPM) dışında`);
    else if (weakEvidence) reasonParts.push(`en yüksek akustik skor (${top1.score.toFixed(1)}/100) kesin eşik altında`);
    else if (ambiguousHybrid) {
      reasonParts.push(
        `${top1.label} (${top1.score.toFixed(1)}) ile ${top2.label} (${top2.score.toFixed(1)}) arası fark yetersiz (${margin.toFixed(1)} puan)`
      );
    }

    const uncertainConfidence = nonRhythmicOrSingleTone
      ? Math.round(clamp(top1.score * 0.3, 8, 28))
      : Math.round(clamp(top1.score * 0.55 - (ambiguousHybrid ? 8 : 0), 18, 48));

    return {
      genre: 'unknown-hybrid',
      confidence: uncertainConfidence,
      genreScores,
      genreEvidence: `Unknown / Hybrid: ${reasonParts.join('; ')}`,
      genreFeatures,
    };
  }

  // Grounded confidence directly computed from feature score, calibrated probability, and top-2 margin
  const groundedConfidence = Math.round(
    clamp(top1.score * 0.54 + top1.probabilityPct * 0.32 + clamp(margin * 1.4, 0, 18), 42, 95)
  );

  const evidenceSummary = [
    `${bpm} BPM (Groove ${grooveScore}/100)`,
    kickBassCharacter,
    `Perküsyon ${percussionDensity}/100`,
    hijazModalIndex >= 55 ? `Hijaz/Makamsal ${hijazModalIndex}/100` : `Güç Centroid ${powerCentroidHz} Hz`,
    `Skor ${top1.score.toFixed(1)} vs ${top2.label} ${top2.score.toFixed(1)} (+${margin.toFixed(1)})`,
  ].join(' · ');

  return {
    genre: top1.genre,
    confidence: groundedConfidence,
    genreScores,
    genreEvidence: evidenceSummary,
    genreFeatures,
  };
}

/**
 * Full 24-Point Professional Audio Analysis Engine with Fast Pre-Scan
 * and Targeted Deep Analysis on problem segments.
 */
export function analyzeAudioBuffer(
  buf: StereoBuffer,
  options?: { fastMode?: boolean; genreHint?: GenreId }
): AnalysisReport {
  const preStart = performance.now();
  const n = buf.left.length;

  // Stream low-end (<140 Hz) phase correlation, high-band (>1800 Hz) percussion energy,
  // and 512-sample rhythm hop energies in a single pass (zero full-track Float32Array clones).
  const lp140 = designBiquad('lowpass', buf.sampleRate, 140, 0.7071, 0);
  const hpPerc = designBiquad('highpass', buf.sampleRate, 1800, 0.7071, 0);
  const { b0: lb0, b1: lb1, b2: lb2, a1: la1, a2: la2 } = lp140;
  const { b0: hb0, b1: hb1, b2: hb2, a1: ha1, a2: ha2 } = hpPerc;

  const rhythmFrameSize = 1024;
  const rhythmHop = 512;
  const rhythmNumFrames = Math.max(0, Math.floor((n - rhythmFrameSize) / rhythmHop));
  const numHalfHops = rhythmNumFrames > 0 ? rhythmNumFrames + 1 : 0;
  const halfFullSq = new Float64Array(numHalfHops);
  const halfLowSq = new Float64Array(numHalfHops);
  const halfHighSq = new Float64Array(numHalfHops);

  let sumSqL = 0;
  let sumSqR = 0;
  let sumLR = 0;
  let sumMidSq = 0;
  let sumSideSq = 0;
  let clippedSamples = 0;
  let consecutiveClip = 0;
  let peakAbs = 0;

  let lowSqL = 0;
  let lowSqR = 0;
  let lowLR = 0;

  let lx1L = 0, lx2L = 0, ly1L = 0, ly2L = 0;
  let lx1R = 0, lx2R = 0, ly1R = 0, ly2R = 0;
  let hx1 = 0, hx2 = 0, hy1 = 0, hy2 = 0;

  for (let i = 0; i < n; i++) {
    const l = buf.left[i];
    const r = buf.right[i];
    const m = Math.fround(0.5 * (l + r));
    const s = 0.5 * (l - r);

    sumSqL += l * l;
    sumSqR += r * r;
    sumLR += l * r;
    sumMidSq += m * m;
    sumSideSq += s * s;

    const al = Math.abs(l);
    const ar = Math.abs(r);
    if (al > peakAbs) peakAbs = al;
    if (ar > peakAbs) peakAbs = ar;

    if (al >= 0.996 || ar >= 0.996) {
      consecutiveClip++;
      if (consecutiveClip >= 2) clippedSamples++;
    } else {
      consecutiveClip = 0;
    }

    // Inline lp140 for L & R (exact match to applyBiquadCopy Float32 output)
    const lowLVal = Math.fround(lb0 * l + lb1 * lx1L + lb2 * lx2L - la1 * ly1L - la2 * ly2L);
    lx2L = lx1L; lx1L = l; ly2L = ly1L; ly1L = lowLVal;

    const lowRVal = Math.fround(lb0 * r + lb1 * lx1R + lb2 * lx2R - la1 * ly1R - la2 * ly2R);
    lx2R = lx1R; lx1R = r; ly2R = ly1R; ly1R = lowRVal;

    lowSqL += lowLVal * lowLVal;
    lowSqR += lowRVal * lowRVal;
    lowLR += lowLVal * lowRVal;

    // Inline hp1800 on mono for percussion flux
    const highM = Math.fround(hb0 * m + hb1 * hx1 + hb2 * hx2 - ha1 * hy1 - ha2 * hy2);
    hx2 = hx1; hx1 = m; hy2 = hy1; hy1 = highM;

    const hopIdx = i >> 9; // i / 512
    if (hopIdx < numHalfHops) {
      const lowM = Math.fround(0.5 * (lowLVal + lowRVal));
      halfFullSq[hopIdx] += m * m;
      halfLowSq[hopIdx] += lowM * lowM;
      halfHighSq[hopIdx] += highM * highM;
    }
  }

  const rmsL = Math.sqrt(sumSqL / Math.max(1, n));
  const rmsR = Math.sqrt(sumSqR / Math.max(1, n));
  const rmsTotal = Math.sqrt((sumSqL + sumSqR) / Math.max(1, 2 * n));
  const rmsDb = Number(linearToDb(rmsTotal).toFixed(2));
  const lrBalanceDb = Number((linearToDb(rmsL) - linearToDb(rmsR)).toFixed(2));

  // Phase correlation (-1..+1) & Mono sum loss (dB)
  const denom = Math.sqrt(sumSqL * sumSqR);
  const phaseCorrelation = denom > 1e-12 ? Number(clamp(sumLR / denom, -1, 1).toFixed(3)) : 1;

  const lowDenom = Math.sqrt(lowSqL * lowSqR);
  const lowEndPhaseCorrelation =
    lowDenom > 1e-12 ? Number(clamp(lowLR / lowDenom, -1, 1).toFixed(3)) : 1;

  // Stereo width % (Side / (Mid + Side) scaled to intuitive 0..150%)
  const midRms = Math.sqrt(sumMidSq / Math.max(1, n));
  const sideRms = Math.sqrt(sumSideSq / Math.max(1, n));
  const stereoWidth = Number(
    clamp((sideRms / Math.max(1e-6, midRms + sideRms)) * 200, 0, 150).toFixed(1)
  );
  // How many dB disappear when stereo is collapsed to mono (0 dB = perfect mono sum, -3 dB = uncorrelated)
  const monoCompatibilityLossDb = Number(
    clamp(linearToDb(midRms) - linearToDb(rmsTotal), -18, 0).toFixed(2)
  );

  const monoCompatibility: AnalysisReport['monoCompatibility'] =
    phaseCorrelation >= 0.55 && lowEndPhaseCorrelation >= 0.85 && monoCompatibilityLossDb >= -1.8
      ? 'Uygun'
      : phaseCorrelation >= 0.25 && lowEndPhaseCorrelation >= 0.6
        ? 'Dikkat'
        : 'Riskli';

  // Loudness & True Peak
  const { integratedLufs, lraLu } = measureLufsAndLra(buf);
  const truePeakDbtp = measureTruePeakDbtp(buf);
  const crestFactorDb = Number(Math.max(0, linearToDb(peakAbs) - rmsDb).toFixed(2));

  // Frame-level scan for Noise Floor, Dynamic Range (DR), Transient Punch, and Problem Segments
  const frameLen = Math.max(512, Math.round(buf.sampleRate * 0.25)); // 250ms windows
  const frameCount = Math.max(1, Math.floor(n / frameLen));
  const frameRmsList: number[] = [];
  const problemSegments: ProblemSegment[] = [];

  let transientSum = 0;
  let prevShortRms = 0;

  for (let f = 0; f < frameCount; f++) {
    const start = f * frameLen;
    const end = Math.min(n, start + frameLen);
    let fSqL = 0;
    let fSqR = 0;
    let fLR = 0;
    let fClips = 0;

    for (let i = start; i < end; i++) {
      const l = buf.left[i];
      const r = buf.right[i];
      fSqL += l * l;
      fSqR += r * r;
      fLR += l * r;
      if (Math.abs(l) >= 0.996 || Math.abs(r) >= 0.996) fClips++;
    }

    const len = end - start;
    const fRms = Math.sqrt((fSqL + fSqR) / Math.max(1, 2 * len));
    frameRmsList.push(linearToDb(fRms));

    if (f > 0 && fRms > prevShortRms) {
      transientSum += (fRms - prevShortRms) / Math.max(0.01, rmsTotal);
    }
    prevShortRms = fRms;

    const fPhase = Math.sqrt(fSqL * fSqR) > 1e-12 ? fLR / Math.sqrt(fSqL * fSqR) : 1;
    const startSec = Number((start / buf.sampleRate).toFixed(2));
    const endSec = Number((end / buf.sampleRate).toFixed(2));

    if (fClips >= 8) {
      problemSegments.push({
        startSec,
        endSec,
        issueType: 'clipping',
        severity: fClips > 40 ? 'high' : 'medium',
        detail: `${fClips} clipped sample tespit edildi`,
      });
    } else if (fPhase < 0.2) {
      problemSegments.push({
        startSec,
        endSec,
        issueType: 'phase',
        severity: fPhase < 0 ? 'high' : 'medium',
        detail: `Düşük faz korelasyonu (${fPhase.toFixed(2)})`,
      });
    }
  }

  frameRmsList.sort((a, b) => a - b);
  const noiseFloorDb = Number(
    clamp(frameRmsList[Math.max(0, Math.floor(frameRmsList.length * 0.05))] ?? -72, -96, -18).toFixed(1)
  );
  const top20Rms =
    frameRmsList
      .slice(Math.floor(frameRmsList.length * 0.8))
      .reduce((acc, v) => acc + v, 0) /
    Math.max(1, frameRmsList.length - Math.floor(frameRmsList.length * 0.8));
  const dynamicRangeDr = Number(clamp(linearToDb(peakAbs) - top20Rms, 2, 22).toFixed(1));
  const transientPunchScore = Math.round(clamp(crestFactorDb * 4.5 + (transientSum / frameCount) * 40, 22, 98));

  const preScanDurationMs = Math.max(1, Math.round(performance.now() - preStart));

  // Deep targeted spectral analysis — always use the exact same deterministic 48-frame FFT grid
  // so Before vs After and moduleGuard spectral deltas never drift from frame-position mismatch
  const deepStart = performance.now();
  const fftSize = 4096;
  const maxFrames = 48;
  const powerSpec = computeAveragedSpectrumFromStereo(buf.left, buf.right, fftSize, maxFrames);

  // Build 64 log-spaced display bins (20 Hz -> 20 kHz)
  const spectrumDb: number[] = [];
  const spectrumFreqs: number[] = [];
  const binHz = buf.sampleRate / fftSize;
  const minLog = Math.log10(20);
  const maxLog = Math.log10(Math.min(20000, buf.sampleRate * 0.48));
  for (let b = 0; b < 64; b++) {
    const f0 = Math.pow(10, minLog + ((maxLog - minLog) * b) / 64);
    const f1 = Math.pow(10, minLog + ((maxLog - minLog) * (b + 1)) / 64);
    spectrumFreqs.push(Math.round(Math.sqrt(f0 * f1)));
    const i0 = Math.max(1, Math.floor(f0 / binHz));
    const i1 = Math.min(powerSpec.length - 1, Math.max(i0, Math.ceil(f1 / binHz)));
    let pSum = 0;
    for (let k = i0; k <= i1; k++) pSum += powerSpec[k];
    const pAvg = pSum / Math.max(1, i1 - i0 + 1);
    spectrumDb.push(Number(clamp(10 * Math.log10(Math.max(1e-11, pAvg)), -90, 0).toFixed(1)));
  }

  const bands8: FrequencyBands8Db = {
    sub20_60: computeBandEnergyDb(powerSpec, buf.sampleRate, fftSize, 20, 60),
    bass60_120: computeBandEnergyDb(powerSpec, buf.sampleRate, fftSize, 60, 120),
    upperBass120_250: computeBandEnergyDb(powerSpec, buf.sampleRate, fftSize, 120, 250),
    lowMid250_500: computeBandEnergyDb(powerSpec, buf.sampleRate, fftSize, 250, 500),
    mid500_2k: computeBandEnergyDb(powerSpec, buf.sampleRate, fftSize, 500, 2000),
    upperMid2k_6k: computeBandEnergyDb(powerSpec, buf.sampleRate, fftSize, 2000, 6000),
    presence6k_12k: computeBandEnergyDb(powerSpec, buf.sampleRate, fftSize, 6000, 12000),
    air12k_20k: computeBandEnergyDb(powerSpec, buf.sampleRate, fftSize, 12000, 20000),
  };

  const bands: FrequencyBandsDb = {
    sub: bands8.sub20_60,
    bass: computeBandEnergyDb(powerSpec, buf.sampleRate, fftSize, 60, 250),
    lowMid: bands8.lowMid250_500,
    mid: bands8.mid500_2k,
    upperMid: bands8.upperMid2k_6k,
    high: computeBandEnergyDb(powerSpec, buf.sampleRate, fftSize, 6000, 20000),
  };

  // Spectral centroid
  let numCent = 0;
  let denCent = 0;
  for (let k = 1; k < powerSpec.length; k++) {
    const mag = Math.sqrt(powerSpec[k]);
    numCent += k * binHz * mag;
    denCent += mag;
  }
  const spectralCentroidHz = Math.round(denCent > 1e-12 ? numCent / denCent : 1000);

  // Tonal balance metrics
  const kickBassRatioDb = Number((bands8.sub20_60 - bands8.bass60_120).toFixed(2));
  const midrangeClarityDb = Number((bands8.mid500_2k - bands8.lowMid250_500).toFixed(2));
  const highFreqBrightnessDb = Number((bands.high - bands8.mid500_2k).toFixed(2));
  const vocalHarshnessIndexDb = Number(
    (0.5 * (bands8.upperMid2k_6k + bands8.presence6k_12k) - bands8.mid500_2k).toFixed(2)
  );

  // Ideal pink-like dance spectral slope penalties
  const mudPenalty = Math.max(0, bands.lowMid - bands.mid - 4.5) * 3.5;
  const harshPenalty = Math.max(0, bands.upperMid - bands.mid - 1.5) * 4.5;
  const highPenalty = Math.max(0, bands.high - bands.mid + 3.5) * 3.0;
  const spectralBalanceScore = Math.round(clamp(96 - mudPenalty - harshPenalty - highPenalty, 30, 99));

  // Vocal & Instrument detection heuristics from real band ratios
  const vocalEnergyRatio = clamp((bands.mid + bands.upperMid * 0.5) - (bands.sub + bands.high * 0.5) + 32, 0, 100);
  const vocalPresence = Math.round(clamp(vocalEnergyRatio, 8, 94));
  const vocalDetected = vocalPresence >= 48;

  const instruments: string[] = [];
  if (bands.sub > -48) instruments.push('Sub Bass & 808/Kick');
  if (bands.bass > -46) instruments.push('Kick & Bassline');
  if (bands.lowMid > -52) instruments.push('Warm Chords / Pad');
  if (vocalDetected) instruments.push('Vocal / Lead Formant');
  if (bands.upperMid > -55) instruments.push('Synth Lead / Pluck');
  if (bands.high > -62) instruments.push('Hi-Hats & Percussion');
  if (instruments.length === 0) instruments.push('Full-Range Stereo Mix');

  const rhythm = detectRhythmAndPercussionFromHalfHops(
    halfFullSq,
    halfLowSq,
    halfHighSq,
    rhythmNumFrames,
    buf.sampleRate
  );
  const { bpm, grooveScore } = rhythm;
  const modality = detectMusicalKeyAndModality(powerSpec, buf.sampleRate, fftSize);
  const musicalKey = modality.musicalKey;
  const resonances = detectResonances(powerSpec, buf.sampleRate, fftSize);

  if (modality.hijazModalIndex >= 62 && !instruments.includes('Ethnic / Oud / Makam Lead')) {
    instruments.push('Ethnic / Oud / Makam Lead');
  }
  if (rhythm.percussionDensity >= 55 && !instruments.includes('Afro Percussion / Shakers')) {
    instruments.push('Afro Percussion / Shakers');
  }

  const clippingRatioPct = Number(((clippedSamples / Math.max(1, n)) * 100).toFixed(3));
  const distortionEstimatePct = Number(
    clamp(clippingRatioPct * 18 + (truePeakDbtp > -0.1 ? (truePeakDbtp + 0.1) * 4.5 : 0) + (crestFactorDb < 6 ? 2.8 : 0.4), 0.1, 24).toFixed(2)
  );

  const genreDecision = classifyGenreMultiFeature({
    bpm,
    grooveScore,
    kickRegularity: rhythm.kickRegularity,
    percussionDensity: rhythm.percussionDensity,
    offbeatGrooveRatio: rhythm.offbeatGrooveRatio,
    powerSpec,
    sampleRate: buf.sampleRate,
    fftSize,
    stereoWidth,
    phaseCorrelation,
    dynamicRangeDr,
    transientPunchScore,
    vocalPresence,
    vocalDetected,
    hijazModalIndex: modality.hijazModalIndex,
    tonalRichness: modality.tonalRichness,
    hint: options?.genreHint,
  });
  const genre = genreDecision.genre;
  const genreConfidence = genreDecision.confidence;

  // Generate actionable issues list
  const issues: DetectedIssue[] = [];
  if (clippedSamples > 12 || truePeakDbtp > -0.3) {
    issues.push({
      id: 'issue-clipping',
      category: 'repair',
      severity: 'critical',
      title: 'Dijital Clipping / True Peak Aşımı',
      measurement: `${clippedSamples} clipped sample · ${truePeakDbtp.toFixed(2)} dBTP`,
      recommendedAction: 'De-Clip onarımı ve -1.2 dBTP lookahead limiter uygula',
    });
  }
  if (phaseCorrelation < 0.45) {
    issues.push({
      id: 'issue-phase',
      category: 'repair',
      severity: phaseCorrelation < 0.15 ? 'critical' : 'warning',
      title: 'Faz Uyumsuzluğu / Mono Riski',
      measurement: `Korelasyon ${phaseCorrelation.toFixed(2)} (${monoCompatibility})`,
      recommendedAction: 'Faz düzeltme, 110 Hz altı mono sabitleme ve M/S kontrolü',
    });
  }
  if (Math.abs(lrBalanceDb) > 1.0) {
    issues.push({
      id: 'issue-lr',
      category: 'repair',
      severity: 'warning',
      title: 'Sol / Sağ Kanal Dengesizliği',
      measurement: `L/R farkı ${lrBalanceDb > 0 ? '+' : ''}${lrBalanceDb.toFixed(1)} dB`,
      recommendedAction: 'Stereo kanal dengeleme (Stereo Correction)',
    });
  }
  if (resonances.length > 0) {
    issues.push({
      id: 'issue-resonance',
      category: 'repair',
      severity: 'warning',
      title: 'Dar Bantlı Rezonans Tepe Noktaları',
      measurement: resonances.map((r) => `${r.frequencyHz} Hz (+${r.excessDb} dB)`).join(', '),
      recommendedAction: 'Cerrahi dinamik notch filtre ile rezonans temizliği',
    });
  }
  if (bands.lowMid - bands.mid > 5.0) {
    issues.push({
      id: 'issue-mud',
      category: 'mixing',
      severity: 'warning',
      title: 'Alt-Orta Frekans Çamurlaşması (200–450 Hz)',
      measurement: `Low-Mid/Mid farkı +${(bands.lowMid - bands.mid).toFixed(1)} dB`,
      recommendedAction: 'Low Frequency Cleanup ve dinamik alt-orta temizliği',
    });
  }
  if (bands.high - bands.mid > -3.5 || bands.upperMid - bands.mid > 1.0) {
    issues.push({
      id: 'issue-harsh',
      category: 'repair',
      severity: 'warning',
      title: 'Üst-Orta Sertlik / Sibilans (3–8 kHz)',
      measurement: `High/Mid oranı ${(bands.high - bands.mid).toFixed(1)} dB`,
      recommendedAction: 'De-Esser ve De-Harshing dinamik baskılama uygula',
    });
  }
  if (integratedLufs < -14.5) {
    issues.push({
      id: 'issue-quiet',
      category: 'mastering',
      severity: 'info',
      title: 'Yayın / Kulüp Standardının Altında Loudness',
      measurement: `${integratedLufs.toFixed(1)} LUFS`,
      recommendedAction: `${GENRE_LABELS[genre]} profili ile kontrollü mastering kazancı uygula`,
    });
  }
  if (stereoWidth < 18) {
    issues.push({
      id: 'issue-narrow',
      category: 'mixing',
      severity: 'info',
      title: 'Dar Stereo Alanı',
      measurement: `Stereo Genişlik %${stereoWidth.toFixed(0)}`,
      recommendedAction: '140 Hz üstünde faz-güvenli M/S stereo genişletme',
    });
  }

  const intelligence = computeAudioIntelligence({
    mono: new Float32Array(0),
    stereoLeft: buf.left,
    stereoRight: buf.right,
    sampleRate: buf.sampleRate,
    powerSpec,
    fftSize,
    genre,
    genreLabel: GENRE_LABELS[genre],
    genreConfidence,
    genreScores: genreDecision.genreScores,
    genreFeatures: genreDecision.genreFeatures,
    bpm,
    grooveScore,
    kickRegularity: rhythm.kickRegularity,
    percussionDensity: rhythm.percussionDensity,
    offbeatGrooveRatio: rhythm.offbeatGrooveRatio,
    onsetVarianceRatio: rhythm.onsetVarianceRatio,
    musicalKey,
    hijazModalIndex: modality.hijazModalIndex,
    tonalRichness: modality.tonalRichness,
    keyCorrelationPeak: modality.keyCorrelationPeak,
    bands8,
    spectralCentroidHz,
    spectralBalanceScore,
    kickBassRatioDb,
    midrangeClarityDb,
    vocalHarshnessIndexDb,
    vocalPresence,
    vocalDetected,
    stereoWidth,
    phaseCorrelation,
    lowEndPhaseCorrelation,
    monoCompatibilityLossDb,
    integratedLufs,
    truePeakDbtp,
    dynamicRangeDr,
    crestFactorDb,
    transientPunchScore,
    clippedSamples,
    distortionEstimatePct,
    fastMode: options?.fastMode,
  });

  const deepScanDurationMs = Math.max(1, Math.round(performance.now() - deepStart));

  return {
    genre,
    genreLabel: GENRE_LABELS[genre],
    genreConfidence,
    genreScores: genreDecision.genreScores,
    genreEvidence: genreDecision.genreEvidence,
    genreFeatures: genreDecision.genreFeatures,
    bpm,
    musicalKey,
    vocalPresence,
    vocalDetected,
    instruments,
    spectrumDb,
    spectrumFreqs,
    bands,
    bands8,
    spectralCentroidHz,
    spectralBalanceScore,
    kickBassRatioDb,
    midrangeClarityDb,
    highFreqBrightnessDb,
    vocalHarshnessIndexDb,
    stereoWidth,
    phaseCorrelation,
    lowEndPhaseCorrelation,
    monoCompatibilityLossDb,
    monoCompatibility,
    lrBalanceDb,
    lufsStandard: 'ITU-R BS.1770-4 / EBU R128 (3s LRA, -20 LU Gate)',
    truePeakMethod: 'ITU-R BS.1770-4 48-tap 4x Polyphase FIR',
    integratedLufs,
    truePeakDbtp,
    loudnessRangeLu: lraLu,
    crestFactorDb,
    dynamicRangeDr,
    rmsDb,
    clippedSamples,
    clippingRatioPct,
    distortionEstimatePct,
    resonances,
    noiseFloorDb,
    transientPunchScore,
    grooveStabilityScore: grooveScore,
    preScanDurationMs,
    deepScanDurationMs,
    problemSegments: problemSegments.slice(0, 8),
    issues,
    intelligence,
  };
}
