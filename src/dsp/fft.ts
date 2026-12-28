import type { StereoBuffer } from './types';

export const MIN_DB = -120;

export function linearToDb(value: number): number {
  const v = Math.abs(value);
  if (v <= 1e-6) return MIN_DB;
  return 20 * Math.log10(v);
}

export function dbToLinear(db: number): number {
  if (db <= MIN_DB) return 0;
  return Math.pow(10, db / 20);
}

export function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function cloneBuffer(buf: StereoBuffer): StereoBuffer {
  return {
    left: new Float32Array(buf.left),
    right: new Float32Array(buf.right),
    sampleRate: buf.sampleRate,
    duration: buf.duration,
  };
}

/**
 * In-place Radix-2 Cooley-Tukey FFT.
 * `real` and `imag` lengths must be a power of two.
 */
export function fft(real: Float64Array, imag: Float64Array): void {
  const n = real.length;
  if (n <= 1) return;

  // Bit-reversal permutation
  let j = 0;
  for (let i = 1; i < n; i++) {
    let bit = n >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    if (i < j) {
      const tr = real[i];
      real[i] = real[j];
      real[j] = tr;
      const ti = imag[i];
      imag[i] = imag[j];
      imag[j] = ti;
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const halfLen = len >> 1;
    const angle = (-2 * Math.PI) / len;
    const wStepR = Math.cos(angle);
    const wStepI = Math.sin(angle);

    for (let i = 0; i < n; i += len) {
      let wR = 1;
      let wI = 0;
      for (let k = 0; k < halfLen; k++) {
        const uR = real[i + k];
        const uI = imag[i + k];
        const vR = real[i + k + halfLen] * wR - imag[i + k + halfLen] * wI;
        const vI = real[i + k + halfLen] * wI + imag[i + k + halfLen] * wR;

        real[i + k] = uR + vR;
        imag[i + k] = uI + vI;
        real[i + k + halfLen] = uR - vR;
        imag[i + k + halfLen] = uI - vI;

        const nextWR = wR * wStepR - wI * wStepI;
        wI = wR * wStepI + wI * wStepR;
        wR = nextWR;
      }
    }
  }
}

export function createHannWindow(size: number): Float64Array {
  const win = new Float64Array(size);
  for (let i = 0; i < size; i++) {
    win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (size - 1)));
  }
  return win;
}

/**
 * Computes averaged power spectrum (linear magnitude squared) across multiple frames.
 */
export function computeAveragedSpectrum(
  signal: Float32Array,
  fftSize = 4096,
  maxFrames = 48
): Float64Array {
  const half = fftSize >> 1;
  const accum = new Float64Array(half);
  if (signal.length < fftSize) {
    const real = new Float64Array(fftSize);
    const imag = new Float64Array(fftSize);
    const win = createHannWindow(fftSize);
    for (let i = 0; i < signal.length; i++) real[i] = signal[i] * win[i];
    fft(real, imag);
    const scale = 2 / fftSize;
    for (let k = 0; k < half; k++) {
      const mag = Math.hypot(real[k], imag[k]) * scale;
      accum[k] = mag * mag;
    }
    return accum;
  }

  const win = createHannWindow(fftSize);
  const available = signal.length - fftSize;
  const frameCount = Math.min(maxFrames, Math.max(1, Math.floor(available / (fftSize >> 1)) + 1));
  const step = frameCount > 1 ? Math.floor(available / (frameCount - 1)) : 0;

  const real = new Float64Array(fftSize);
  const imag = new Float64Array(fftSize);
  const scale = 2 / fftSize;

  for (let f = 0; f < frameCount; f++) {
    const start = f * step;
    for (let i = 0; i < fftSize; i++) {
      real[i] = signal[start + i] * win[i];
      imag[i] = 0;
    }
    fft(real, imag);
    for (let k = 0; k < half; k++) {
      const mag = Math.hypot(real[k], imag[k]) * scale;
      accum[k] += mag * mag;
    }
  }

  for (let k = 0; k < half; k++) {
    accum[k] /= frameCount;
  }
  return accum;
}

/**
 * Stereo-direct averaged power spectrum (reads 0.5*(L+R) across sampled FFT frames without
 * allocating a full-length mono Float32Array). Mathematically identical to computeAveragedSpectrum(mono).
 */
export function computeAveragedSpectrumFromStereo(
  left: Float32Array,
  right: Float32Array,
  fftSize = 4096,
  maxFrames = 48
): Float64Array {
  const n = Math.min(left.length, right.length);
  const half = fftSize >> 1;
  const accum = new Float64Array(half);
  if (n < fftSize) {
    const real = new Float64Array(fftSize);
    const imag = new Float64Array(fftSize);
    const win = createHannWindow(fftSize);
    for (let i = 0; i < n; i++) real[i] = 0.5 * (left[i] + right[i]) * win[i];
    fft(real, imag);
    const scale = 2 / fftSize;
    for (let k = 0; k < half; k++) {
      const mag = Math.hypot(real[k], imag[k]) * scale;
      accum[k] = mag * mag;
    }
    return accum;
  }

  const win = createHannWindow(fftSize);
  const available = n - fftSize;
  const frameCount = Math.min(maxFrames, Math.max(1, Math.floor(available / (fftSize >> 1)) + 1));
  const step = frameCount > 1 ? Math.floor(available / (frameCount - 1)) : 0;

  const real = new Float64Array(fftSize);
  const imag = new Float64Array(fftSize);
  const scale = 2 / fftSize;

  for (let f = 0; f < frameCount; f++) {
    const start = f * step;
    for (let i = 0; i < fftSize; i++) {
      real[i] = 0.5 * (left[start + i] + right[start + i]) * win[i];
      imag[i] = 0;
    }
    fft(real, imag);
    for (let k = 0; k < half; k++) {
      const mag = Math.hypot(real[k], imag[k]) * scale;
      accum[k] += mag * mag;
    }
  }

  for (let k = 0; k < half; k++) {
    accum[k] /= frameCount;
  }
  return accum;
}

export type BiquadType =
  | 'lowpass'
  | 'highpass'
  | 'bandpass'
  | 'notch'
  | 'peaking'
  | 'lowshelf'
  | 'highshelf'
  | 'allpass';

export interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

/**
 * Robert Bristow-Johnson Audio EQ Cookbook biquad coefficient designer.
 */
export function designBiquad(
  type: BiquadType,
  sampleRate: number,
  freqHz: number,
  q = 0.7071,
  gainDb = 0
): BiquadCoeffs {
  const f = clamp(freqHz, 12, sampleRate * 0.48);
  const w0 = (2 * Math.PI * f) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * Math.max(0.1, q));
  const A = Math.pow(10, gainDb / 40);

  let b0 = 1, b1 = 0, b2 = 0, a0 = 1, a1 = 0, a2 = 0;

  switch (type) {
    case 'lowpass':
      b0 = (1 - cosW0) / 2;
      b1 = 1 - cosW0;
      b2 = (1 - cosW0) / 2;
      a0 = 1 + alpha;
      a1 = -2 * cosW0;
      a2 = 1 - alpha;
      break;
    case 'highpass':
      b0 = (1 + cosW0) / 2;
      b1 = -(1 + cosW0);
      b2 = (1 + cosW0) / 2;
      a0 = 1 + alpha;
      a1 = -2 * cosW0;
      a2 = 1 - alpha;
      break;
    case 'bandpass':
      b0 = alpha;
      b1 = 0;
      b2 = -alpha;
      a0 = 1 + alpha;
      a1 = -2 * cosW0;
      a2 = 1 - alpha;
      break;
    case 'notch':
      b0 = 1;
      b1 = -2 * cosW0;
      b2 = 1;
      a0 = 1 + alpha;
      a1 = -2 * cosW0;
      a2 = 1 - alpha;
      break;
    case 'peaking':
      b0 = 1 + alpha * A;
      b1 = -2 * cosW0;
      b2 = 1 - alpha * A;
      a0 = 1 + alpha / A;
      a1 = -2 * cosW0;
      a2 = 1 - alpha / A;
      break;
    case 'lowshelf': {
      const sq = 2 * Math.sqrt(A) * alpha;
      b0 = A * (A + 1 - (A - 1) * cosW0 + sq);
      b1 = 2 * A * (A - 1 - (A + 1) * cosW0);
      b2 = A * (A + 1 - (A - 1) * cosW0 - sq);
      a0 = A + 1 + (A - 1) * cosW0 + sq;
      a1 = -2 * (A - 1 + (A + 1) * cosW0);
      a2 = A + 1 + (A - 1) * cosW0 - sq;
      break;
    }
    case 'highshelf': {
      const sq = 2 * Math.sqrt(A) * alpha;
      b0 = A * (A + 1 + (A - 1) * cosW0 + sq);
      b1 = -2 * A * (A - 1 + (A + 1) * cosW0);
      b2 = A * (A + 1 + (A - 1) * cosW0 - sq);
      a0 = A + 1 - (A - 1) * cosW0 + sq;
      a1 = 2 * (A - 1 - (A + 1) * cosW0);
      a2 = A + 1 - (A - 1) * cosW0 - sq;
      break;
    }
    case 'allpass':
      b0 = 1 - alpha;
      b1 = -2 * cosW0;
      b2 = 1 + alpha;
      a0 = 1 + alpha;
      a1 = -2 * cosW0;
      a2 = 1 - alpha;
      break;
  }

  return {
    b0: b0 / a0,
    b1: b1 / a0,
    b2: b2 / a0,
    a1: a1 / a0,
    a2: a2 / a0,
  };
}

export function applyBiquadInPlace(channel: Float32Array, c: BiquadCoeffs): void {
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  const { b0, b1, b2, a1, a2 } = c;
  for (let i = 0; i < channel.length; i++) {
    const x0 = channel[i];
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
    channel[i] = y0;
  }
}

export function applyBiquadCopy(channel: Float32Array, c: BiquadCoeffs): Float32Array {
  const out = new Float32Array(channel.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  const { b0, b1, b2, a1, a2 } = c;
  for (let i = 0; i < channel.length; i++) {
    const x0 = channel[i];
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
    out[i] = y0;
  }
  return out;
}

export function applyStereoBiquad(
  buf: StereoBuffer,
  type: BiquadType,
  freqHz: number,
  q = 0.7071,
  gainDb = 0
): void {
  const coeffs = designBiquad(type, buf.sampleRate, freqHz, q, gainDb);
  applyBiquadInPlace(buf.left, coeffs);
  applyBiquadInPlace(buf.right, coeffs);
}

/**
 * ITU-R BS.1770-4 K-Weighting (Pre-filter high shelf +4 dB @ 1681 Hz + RLB high-pass @ 38 Hz).
 */
export function applyKWeighting(channel: Float32Array, sampleRate: number): Float32Array {
  const shelf = designBiquad('highshelf', sampleRate, 1681.97, 0.7071, 3.999);
  const rlb = designBiquad('highpass', sampleRate, 38.135, 0.5, 0);
  const stage1 = applyBiquadCopy(channel, shelf);
  applyBiquadInPlace(stage1, rlb);
  return stage1;
}

/**
 * Computes Integrated LUFS and Loudness Range (LRA) per ITU-R BS.1770-4 gated blocks.
 * Streams K-weighting biquad filters in O(1) memory (zero full-track Float32Array clones)
 * while producing identical gated block energies to full-buffer filtering.
 */
export function measureLufsAndLra(buf: StereoBuffer): { integratedLufs: number; lraLu: number } {
  const n = Math.min(buf.left.length, buf.right.length);
  const sampleRate = buf.sampleRate;
  const shelf = designBiquad('highshelf', sampleRate, 1681.97, 0.7071, 3.999);
  const rlb = designBiquad('highpass', sampleRate, 38.135, 0.5, 0);

  const blockSamples = Math.max(1, Math.round(sampleRate * 0.4));
  const hopSamples = Math.max(1, Math.round(sampleRate * 0.1));
  const blockEnergies: number[] = [];

  const { b0: sb0, b1: sb1, b2: sb2, a1: sa1, a2: sa2 } = shelf;
  const { b0: rb0, b1: rb1, b2: rb2, a1: ra1, a2: ra2 } = rlb;

  let sx1L = 0, sx2L = 0, sy1L = 0, sy2L = 0;
  let rx1L = 0, rx2L = 0, ry1L = 0, ry2L = 0;
  let sx1R = 0, sx2R = 0, sy1R = 0, sy2R = 0;
  let rx1R = 0, rx2R = 0, ry1R = 0, ry2R = 0;

  if (n < blockSamples) {
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const xL = buf.left[i];
      const sL = Math.fround(sb0 * xL + sb1 * sx1L + sb2 * sx2L - sa1 * sy1L - sa2 * sy2L);
      sx2L = sx1L; sx1L = xL; sy2L = sy1L; sy1L = sL;
      const kL = Math.fround(rb0 * sL + rb1 * rx1L + rb2 * rx2L - ra1 * ry1L - ra2 * ry2L);
      rx2L = rx1L; rx1L = sL; ry2L = ry1L; ry1L = kL;

      const xR = buf.right[i];
      const sR = Math.fround(sb0 * xR + sb1 * sx1R + sb2 * sx2R - sa1 * sy1R - sa2 * sy2R);
      sx2R = sx1R; sx1R = xR; sy2R = sy1R; sy1R = sR;
      const kR = Math.fround(rb0 * sR + rb1 * rx1R + rb2 * rx2R - ra1 * ry1R - ra2 * ry2R);
      rx2R = rx1R; rx1R = sR; ry2R = ry1R; ry1R = kR;

      sum += kL * kL + kR * kR;
    }
    const z = sum / Math.max(1, n);
    const lufs = z > 1e-12 ? -0.691 + 10 * Math.log10(z) : -70;
    return { integratedLufs: Number(lufs.toFixed(2)), lraLu: 0 };
  }

  if (blockSamples === 4 * hopSamples) {
    const subRing = [0, 0, 0, 0];
    let ringPos = 0;
    let hopsFilled = 0;
    let subSum = 0;
    let subCount = 0;

    const stRing = new Float64Array(30); // 30 x 100 ms = 3.0 s EBU R128 short-term window
    let stPos = 0;
    let stFilled = 0;
    const shortTermEnergies: number[] = [];

    for (let i = 0; i < n; i++) {
      const xL = buf.left[i];
      const sL = Math.fround(sb0 * xL + sb1 * sx1L + sb2 * sx2L - sa1 * sy1L - sa2 * sy2L);
      sx2L = sx1L; sx1L = xL; sy2L = sy1L; sy1L = sL;
      const kL = Math.fround(rb0 * sL + rb1 * rx1L + rb2 * rx2L - ra1 * ry1L - ra2 * ry2L);
      rx2L = rx1L; rx1L = sL; ry2L = ry1L; ry1L = kL;

      const xR = buf.right[i];
      const sR = Math.fround(sb0 * xR + sb1 * sx1R + sb2 * sx2R - sa1 * sy1R - sa2 * sy2R);
      sx2R = sx1R; sx1R = xR; sy2R = sy1R; sy1R = sR;
      const kR = Math.fround(rb0 * sR + rb1 * rx1R + rb2 * rx2R - ra1 * ry1R - ra2 * ry2R);
      rx2R = rx1R; rx1R = sR; ry2R = ry1R; ry1R = kR;

      subSum += kL * kL + kR * kR;
      subCount++;
      if (subCount === hopSamples) {
        subRing[ringPos] = subSum;
        ringPos = (ringPos + 1) & 3;
        hopsFilled++;

        stRing[stPos] = subSum;
        stPos = (stPos + 1) % 30;
        stFilled++;

        subSum = 0;
        subCount = 0;
        if (hopsFilled >= 4) {
          blockEnergies.push((subRing[0] + subRing[1] + subRing[2] + subRing[3]) / blockSamples);
        }
        if (stFilled >= 30) {
          let stSum = 0;
          for (let k = 0; k < 30; k++) stSum += stRing[k];
          shortTermEnergies.push(stSum / (hopSamples * 30));
        }
      }
    }

    // Store short-term energies for EBU R128 LRA computation below
    (blockEnergies as number[] & { _shortTerm?: number[] })._shortTerm = shortTermEnergies;
  } else {
    // General fallback for non-multiple block/hop sample rates (ring size = blockSamples, ~150 KB)
    const ring = new Float64Array(blockSamples);
    let writeIdx = 0;
    let nextEmit = blockSamples - 1;
    for (let i = 0; i < n; i++) {
      const xL = buf.left[i];
      const sL = Math.fround(sb0 * xL + sb1 * sx1L + sb2 * sx2L - sa1 * sy1L - sa2 * sy2L);
      sx2L = sx1L; sx1L = xL; sy2L = sy1L; sy1L = sL;
      const kL = Math.fround(rb0 * sL + rb1 * rx1L + rb2 * rx2L - ra1 * ry1L - ra2 * ry2L);
      rx2L = rx1L; rx1L = sL; ry2L = ry1L; ry1L = kL;

      const xR = buf.right[i];
      const sR = Math.fround(sb0 * xR + sb1 * sx1R + sb2 * sx2R - sa1 * sy1R - sa2 * sy2R);
      sx2R = sx1R; sx1R = xR; sy2R = sy1R; sy1R = sR;
      const kR = Math.fround(rb0 * sR + rb1 * rx1R + rb2 * rx2R - ra1 * ry1R - ra2 * ry2R);
      rx2R = rx1R; rx1R = sR; ry2R = ry1R; ry1R = kR;

      ring[writeIdx] = kL * kL + kR * kR;
      writeIdx++;
      if (writeIdx === blockSamples) writeIdx = 0;
      if (i === nextEmit) {
        let sum = 0;
        for (let k = 0; k < blockSamples; k++) sum += ring[k];
        blockEnergies.push(sum / blockSamples);
        nextEmit += hopSamples;
      }
    }
  }

  // Absolute gate (-70 LUFS)
  const absGate = Math.pow(10, (-70 + 0.691) / 10);
  const aboveAbs = blockEnergies.filter((z) => z > absGate);
  if (aboveAbs.length === 0) {
    return { integratedLufs: -70, lraLu: 0 };
  }

  const meanAbs = aboveAbs.reduce((a, b) => a + b, 0) / aboveAbs.length;
  const relGateLufs = -0.691 + 10 * Math.log10(meanAbs) - 10;
  const relGate = Math.pow(10, (relGateLufs + 0.691) / 10);
  const aboveRel = aboveAbs.filter((z) => z > relGate);
  const finalMean =
    aboveRel.length > 0
      ? aboveRel.reduce((a, b) => a + b, 0) / aboveRel.length
      : meanAbs;

  const integratedLufs = -0.691 + 10 * Math.log10(Math.max(1e-12, finalMean));

  // EBU R128 / Tech 3342 Loudness Range (LRA):
  // Uses 3-second short-term loudness blocks with -70 LUFS absolute gate and -20 LU relative gate,
  // then computes 95th minus 10th percentile. Falls back to 400 ms blocks on clips shorter than 3.0 s.
  const rawShortTerm = (blockEnergies as number[] & { _shortTerm?: number[] })._shortTerm;
  const lraSource = rawShortTerm && rawShortTerm.length >= 2 ? rawShortTerm : blockEnergies;
  const stAboveAbs = lraSource.filter((z) => z > absGate);
  let lraLu = 0;
  if (stAboveAbs.length >= 2) {
    const stMeanAbs = stAboveAbs.reduce((a, b) => a + b, 0) / stAboveAbs.length;
    const stRelGateLufs = -0.691 + 10 * Math.log10(Math.max(1e-12, stMeanAbs)) - 20;
    const stRelGate = Math.pow(10, (stRelGateLufs + 0.691) / 10);
    const stGated = stAboveAbs.filter((z) => z > stRelGate);
    const lraPool = (stGated.length >= 2 ? stGated : stAboveAbs)
      .map((z) => -0.691 + 10 * Math.log10(Math.max(1e-12, z)))
      .sort((a, b) => a - b);
    const p10Idx = Math.floor((lraPool.length - 1) * 0.1);
    const p95Idx = Math.min(lraPool.length - 1, Math.floor((lraPool.length - 1) * 0.95));
    lraLu = Math.max(0, (lraPool[p95Idx] ?? integratedLufs) - (lraPool[p10Idx] ?? integratedLufs));
  }

  return {
    integratedLufs: Number(integratedLufs.toFixed(2)),
    lraLu: Number(lraLu.toFixed(2)),
  };
}

// ITU-R BS.1770-4 Annex 2 48-tap 4x polyphase FIR interpolation kernels (3 inter-sample phases x 12 taps).
// Phase 0 is exact original sample; phases 1, 2, 3 evaluate +0.25, +0.50, +0.75 sample offsets.
const BS1770_TP_PHASES: readonly (readonly number[])[] = [
  // Phase 1 (+0.25)
  [
    0.001708984375, -0.0291748046875, 0.0189208984375, -0.00830078125,
    0.048583984375, -0.1573486328125, 0.9163818359375, 0.2896728515625,
    -0.114990234375, 0.056396484375, -0.0247802734375, 0.0029296875,
  ],
  // Phase 2 (+0.50, symmetric half-band)
  [
    -0.0037841796875, 0.0135498046875, -0.03271484375, 0.0684814453125,
    -0.1455078125, 0.60009765625, 0.60009765625, -0.1455078125,
    0.0684814453125, -0.03271484375, 0.0135498046875, -0.0037841796875,
  ],
  // Phase 3 (+0.75, mirror of Phase 1)
  [
    0.0029296875, -0.0247802734375, 0.056396484375, -0.114990234375,
    0.2896728515625, 0.9163818359375, -0.1573486328125, 0.048583984375,
    -0.00830078125, 0.0189208984375, -0.0291748046875, 0.001708984375,
  ],
];

// Normalize each polyphase kernel to exact unity DC gain once at module load
const BS1770_TP_KERNELS: readonly Float64Array[] = BS1770_TP_PHASES.map((phase) => {
  const sum = phase.reduce((a, b) => a + b, 0);
  const out = new Float64Array(phase.length);
  for (let k = 0; k < phase.length; k++) out[k] = phase[k] / sum;
  return out;
});

/**
 * Evaluates the 4x ITU-R BS.1770-4 polyphase FIR interpolated True Peak magnitude around index `i`.
 */
export function evaluateSampleTruePeak4x(ch: Float32Array, i: number): number {
  const n = ch.length;
  let localMax = Math.abs(ch[i]);
  if (i < 5 || i >= n - 6) return localMax;
  for (let p = 0; p < 3; p++) {
    const k = BS1770_TP_KERNELS[p];
    const v =
      ch[i - 5] * k[0] +
      ch[i - 4] * k[1] +
      ch[i - 3] * k[2] +
      ch[i - 2] * k[3] +
      ch[i - 1] * k[4] +
      ch[i] * k[5] +
      ch[i + 1] * k[6] +
      ch[i + 2] * k[7] +
      ch[i + 3] * k[8] +
      ch[i + 4] * k[9] +
      ch[i + 5] * k[10] +
      ch[i + 6] * k[11];
    const av = Math.abs(v);
    if (av > localMax) localMax = av;
  }
  return localMax;
}

/**
 * ITU-R BS.1770-4 48-tap 4x Polyphase FIR oversampled True Peak measurement in dBTP.
 */
export function measureTruePeakDbtp(buf: StereoBuffer): number {
  let maxPeak = 0;
  const k0 = BS1770_TP_KERNELS[0];
  const k1 = BS1770_TP_KERNELS[1];
  const k2 = BS1770_TP_KERNELS[2];

  const scanChannel = (ch: Float32Array) => {
    const n = ch.length;
    for (let i = 0; i < n; i++) {
      const v = Math.abs(ch[i]);
      if (v > maxPeak) maxPeak = v;
      // Fast pre-screen: only evaluate 3x12-tap FIR when neighborhood amplitude could plausibly exceed current maxPeak
      if (i >= 5 && i < n - 6) {
        const rough = Math.max(v, Math.abs(ch[i + 1]), Math.abs(ch[i - 1]));
        if (rough * 1.45 > maxPeak) {
          const s0 = ch[i - 5], s1 = ch[i - 4], s2 = ch[i - 3], s3 = ch[i - 2], s4 = ch[i - 1], s5 = ch[i];
          const s6 = ch[i + 1], s7 = ch[i + 2], s8 = ch[i + 3], s9 = ch[i + 4], s10 = ch[i + 5], s11 = ch[i + 6];
          const p1 = Math.abs(
            s0 * k0[0] + s1 * k0[1] + s2 * k0[2] + s3 * k0[3] + s4 * k0[4] + s5 * k0[5] +
            s6 * k0[6] + s7 * k0[7] + s8 * k0[8] + s9 * k0[9] + s10 * k0[10] + s11 * k0[11]
          );
          if (p1 > maxPeak) maxPeak = p1;
          const p2 = Math.abs(
            s0 * k1[0] + s1 * k1[1] + s2 * k1[2] + s3 * k1[3] + s4 * k1[4] + s5 * k1[5] +
            s6 * k1[6] + s7 * k1[7] + s8 * k1[8] + s9 * k1[9] + s10 * k1[10] + s11 * k1[11]
          );
          if (p2 > maxPeak) maxPeak = p2;
          const p3 = Math.abs(
            s0 * k2[0] + s1 * k2[1] + s2 * k2[2] + s3 * k2[3] + s4 * k2[4] + s5 * k2[5] +
            s6 * k2[6] + s7 * k2[7] + s8 * k2[8] + s9 * k2[9] + s10 * k2[10] + s11 * k2[11]
          );
          if (p3 > maxPeak) maxPeak = p3;
        }
      }
    }
  };

  scanChannel(buf.left);
  scanChannel(buf.right);
  return Number(linearToDb(maxPeak).toFixed(2));
}

/**
 * Resample StereoBuffer to target sample rate using anti-aliased cubic Hermite interpolation.
 * When downsampling (targetRate < buf.sampleRate), applies a 6th-order Butterworth low-pass
 * anti-aliasing filter (3 cascaded biquad sections at 0.42 * targetRate) prior to decimation
 * so above-Nyquist energy does not fold back into the audible band.
 */
export function resampleBuffer(buf: StereoBuffer, targetRate: number): StereoBuffer {
  if (buf.sampleRate === targetRate) return cloneBuffer(buf);

  let srcBuf = buf;
  if (targetRate < buf.sampleRate) {
    srcBuf = cloneBuffer(buf);
    const cutoffHz = Math.max(100, Math.min(buf.sampleRate * 0.46, targetRate * 0.42));
    // 6th-order Butterworth Q values: 0.5176, 0.7071, 1.9319 (-36 dB/oct rolloff, maximally flat passband)
    applyStereoBiquad(srcBuf, 'lowpass', cutoffHz, 0.51763809, 0);
    applyStereoBiquad(srcBuf, 'lowpass', cutoffHz, 0.70710678, 0);
    applyStereoBiquad(srcBuf, 'lowpass', cutoffHz, 1.93185165, 0);
  }

  const ratio = srcBuf.sampleRate / targetRate;
  const newLength = Math.max(1, Math.round(srcBuf.left.length / ratio));
  const outL = new Float32Array(newLength);
  const outR = new Float32Array(newLength);

  const resampleCh = (src: Float32Array, dst: Float32Array) => {
    const last = src.length - 1;
    for (let i = 0; i < newLength; i++) {
      const pos = i * ratio;
      const idx = Math.floor(pos);
      const t = pos - idx;
      const y0 = src[Math.max(0, idx - 1)];
      const y1 = src[Math.min(last, idx)];
      const y2 = src[Math.min(last, idx + 1)];
      const y3 = src[Math.min(last, idx + 2)];
      const t2 = t * t;
      const t3 = t2 * t;
      dst[i] =
        0.5 *
        (2 * y1 +
          (-y0 + y2) * t +
          (2 * y0 - 5 * y1 + 4 * y2 - y3) * t2 +
          (-y0 + 3 * y1 - 3 * y2 + y3) * t3);
    }
  };

  resampleCh(srcBuf.left, outL);
  resampleCh(srcBuf.right, outR);
  return {
    left: outL,
    right: outR,
    sampleRate: targetRate,
    duration: newLength / targetRate,
  };
}
