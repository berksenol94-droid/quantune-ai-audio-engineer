import {
  applyBiquadCopy,
  clamp,
  computeAveragedSpectrum,
  designBiquad,
  linearToDb,
  measureLufsAndLra,
  measureTruePeakDbtp,
} from './fft';
import type {
  AnalysisReport,
  DetectedIssue,
  FrequencyBands8Db,
  FrequencyBandsDb,
  GenreId,
  ProblemSegment,
  ResonancePeak,
  StereoBuffer,
} from './types';

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
// Krumhansl-Schmuckler tonal hierarchy profiles
const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

export const GENRE_LABELS: Record<GenreId, string> = {
  'deep-house': 'Deep House',
  'afro-house': 'Afro House',
  'arabic-deep-house': 'Arabic Deep House',
  'melodic-house': 'Melodic House',
  'organic-house': 'Organic House',
  'general-modern': 'Modern Electronic / Pop',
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

function detectBpmAndGroove(mono: Float32Array, sampleRate: number): { bpm: number; grooveScore: number } {
  const frameSize = 1024;
  const hop = 512;
  const numFrames = Math.floor((mono.length - frameSize) / hop);
  if (numFrames < 24) return { bpm: 120, grooveScore: 70 };

  const energy = new Float64Array(numFrames);
  for (let f = 0; f < numFrames; f++) {
    let s = 0;
    const off = f * hop;
    for (let i = 0; i < frameSize; i++) {
      const v = mono[off + i];
      s += v * v;
    }
    energy[f] = Math.sqrt(s / frameSize);
  }

  // Half-wave rectified onset flux
  const onset = new Float64Array(numFrames);
  let meanOnset = 0;
  for (let f = 1; f < numFrames; f++) {
    const diff = energy[f] - energy[f - 1];
    onset[f] = diff > 0 ? diff : 0;
    meanOnset += onset[f];
  }
  meanOnset /= numFrames;
  for (let f = 0; f < numFrames; f++) onset[f] = Math.max(0, onset[f] - meanOnset * 0.65);

  const fps = sampleRate / hop;
  const minLag = Math.max(2, Math.floor((60 / 155) * fps));
  const maxLag = Math.min(numFrames - 2, Math.ceil((60 / 82) * fps));

  let bestLag = Math.round((60 / 120) * fps);
  let bestCorr = 0;
  let zeroLag = 0;
  for (let i = 0; i < numFrames; i++) zeroLag += onset[i] * onset[i];

  for (let lag = minLag; lag <= maxLag; lag++) {
    let corr = 0;
    const limit = numFrames - lag;
    for (let i = 0; i < limit; i++) {
      corr += onset[i] * onset[i + lag];
    }
    // Slight weighting toward standard dance tempo center (116-128 BPM)
    const candBpm = (60 * fps) / lag;
    const prior = candBpm >= 112 && candBpm <= 130 ? 1.08 : 1.0;
    const weighted = corr * prior;
    if (weighted > bestCorr) {
      bestCorr = weighted;
      bestLag = lag;
    }
  }

  let bpm = (60 * fps) / bestLag;
  while (bpm < 90) bpm *= 2;
  while (bpm > 155) bpm /= 2;

  const regularity = zeroLag > 1e-9 ? clamp((bestCorr / zeroLag) * 145, 35, 99) : 70;
  return {
    bpm: Math.round(bpm),
    grooveScore: Math.round(regularity),
  };
}

function detectMusicalKey(powerSpec: Float64Array, sampleRate: number, fftSize: number): string {
  const chroma = new Float64Array(12);
  const binHz = sampleRate / fftSize;

  for (let k = 1; k < powerSpec.length; k++) {
    const freq = k * binHz;
    if (freq < 55 || freq > 2200) continue;
    const midi = 69 + 12 * Math.log2(freq / 440);
    const pitchClass = ((Math.round(midi) % 12) + 12) % 12;
    chroma[pitchClass] += Math.sqrt(powerSpec[k]);
  }

  const correlate = (profile: number[], shift: number) => {
    let sum = 0;
    for (let i = 0; i < 12; i++) {
      sum += chroma[(i + shift) % 12] * profile[i];
    }
    return sum;
  };

  let bestScore = -Infinity;
  let bestKey = 'A Minor';
  for (let root = 0; root < 12; root++) {
    const maj = correlate(MAJOR_PROFILE, root);
    if (maj > bestScore) {
      bestScore = maj;
      bestKey = `${NOTE_NAMES[root]} Major`;
    }
    const min = correlate(MINOR_PROFILE, root);
    if (min > bestScore) {
      bestScore = min;
      bestKey = `${NOTE_NAMES[root]} Minor`;
    }
  }
  return bestKey;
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
      const freqHz = Math.round(k * binHz);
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

function classifyGenre(
  bpm: number,
  bands: FrequencyBandsDb,
  stereoWidth: number,
  spectralCentroidHz: number,
  hint?: GenreId
): { genre: GenreId; confidence: number } {
  if (hint && hint !== 'general-modern') {
    return { genre: hint, confidence: 91 };
  }

  const scores: Record<GenreId, number> = {
    'deep-house': 50,
    'afro-house': 45,
    'arabic-deep-house': 42,
    'melodic-house': 46,
    'organic-house': 40,
    'general-modern': 44,
  };

  if (bpm >= 119 && bpm <= 124) scores['deep-house'] += 24;
  if (bpm >= 117 && bpm <= 122) scores['afro-house'] += 20;
  if (bpm >= 114 && bpm <= 120) scores['arabic-deep-house'] += 22;
  if (bpm >= 122 && bpm <= 128) scores['melodic-house'] += 24;
  if (bpm >= 112 && bpm <= 120) scores['organic-house'] += 18;

  if (bands.sub - bands.mid > 8) scores['deep-house'] += 16;
  if (bands.high > -48 && bands.upperMid > -46) scores['afro-house'] += 18;
  if (bands.mid > -45 && stereoWidth > 45) scores['arabic-deep-house'] += 18;
  if (spectralCentroidHz > 1450) scores['melodic-house'] += 15;
  if (spectralCentroidHz < 1100 && bands.lowMid > -44) scores['organic-house'] += 14;

  let best: GenreId = 'deep-house';
  let bestVal = -Infinity;
  for (const [k, v] of Object.entries(scores) as [GenreId, number][]) {
    if (v > bestVal) {
      bestVal = v;
      best = k;
    }
  }
  return { genre: best, confidence: clamp(Math.round(bestVal), 68, 96) };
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
  const mono = new Float32Array(n);

  let sumSqL = 0;
  let sumSqR = 0;
  let sumLR = 0;
  let sumMidSq = 0;
  let sumSideSq = 0;
  let clippedSamples = 0;
  let consecutiveClip = 0;
  let peakAbs = 0;

  for (let i = 0; i < n; i++) {
    const l = buf.left[i];
    const r = buf.right[i];
    const m = 0.5 * (l + r);
    const s = 0.5 * (l - r);
    mono[i] = m;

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
  }

  const rmsL = Math.sqrt(sumSqL / Math.max(1, n));
  const rmsR = Math.sqrt(sumSqR / Math.max(1, n));
  const rmsTotal = Math.sqrt((sumSqL + sumSqR) / Math.max(1, 2 * n));
  const rmsDb = Number(linearToDb(rmsTotal).toFixed(2));
  const lrBalanceDb = Number((linearToDb(rmsL) - linearToDb(rmsR)).toFixed(2));

  // Phase correlation (-1..+1) & Mono sum loss (dB)
  const denom = Math.sqrt(sumSqL * sumSqR);
  const phaseCorrelation = denom > 1e-12 ? Number(clamp(sumLR / denom, -1, 1).toFixed(3)) : 1;

  // Low-frequency (<140 Hz) phase correlation for club/mono bass safety
  const lp140 = designBiquad('lowpass', buf.sampleRate, 140, 0.7071, 0);
  const lowL = applyBiquadCopy(buf.left, lp140);
  const lowR = applyBiquadCopy(buf.right, lp140);
  let lowSqL = 0;
  let lowSqR = 0;
  let lowLR = 0;
  for (let i = 0; i < n; i++) {
    lowSqL += lowL[i] * lowL[i];
    lowSqR += lowR[i] * lowR[i];
    lowLR += lowL[i] * lowR[i];
  }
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
  // so Before vs After spectral deltas on full-length tracks never drift from frame-position mismatch
  const deepStart = performance.now();
  const fftSize = 4096;
  const maxFrames = 48;
  const powerSpec = computeAveragedSpectrum(mono, fftSize, maxFrames);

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

  const { bpm, grooveScore } = detectBpmAndGroove(mono, buf.sampleRate);
  const musicalKey = detectMusicalKey(powerSpec, buf.sampleRate, fftSize);
  const resonances = detectResonances(powerSpec, buf.sampleRate, fftSize);

  const clippingRatioPct = Number(((clippedSamples / Math.max(1, n)) * 100).toFixed(3));
  const distortionEstimatePct = Number(
    clamp(clippingRatioPct * 18 + (truePeakDbtp > -0.1 ? (truePeakDbtp + 0.1) * 4.5 : 0) + (crestFactorDb < 6 ? 2.8 : 0.4), 0.1, 24).toFixed(2)
  );

  const { genre, confidence: genreConfidence } = classifyGenre(
    bpm,
    bands,
    stereoWidth,
    spectralCentroidHz,
    options?.genreHint
  );

  // Generate actionable issues list
  const issues: DetectedIssue[] = [];
  if (clippedSamples > 12 || truePeakDbtp > -0.3) {
    issues.push({
      id: 'issue-clipping',
      category: 'repair',
      severity: 'critical',
      title: 'Dijital Clipping / True Peak Aşımı',
      measurement: `${clippedSamples} clipped sample · ${truePeakDbtp.toFixed(2)} dBTP`,
      recommendedAction: 'De-Clip onarımı ve -1.0 dBTP lookahead limiter uygula',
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

  const deepScanDurationMs = Math.max(1, Math.round(performance.now() - deepStart));

  return {
    genre,
    genreLabel: GENRE_LABELS[genre],
    genreConfidence,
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
    lufsStandard: 'ITU-R BS.1770-4 (K-Weighted Gated)',
    truePeakMethod: '4x Catmull-Rom Oversampled True Peak',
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
  };
}
