import { dbToLinear } from './fft';

export type MonitorSourceMode = 'original' | 'processed' | 'reference';

export interface LiveMeterFrame {
  peakLeftDb: number;
  peakRightDb: number;
  rmsLeftDb: number;
  rmsRightDb: number;
  peakHoldLeftDb: number;
  peakHoldRightDb: number;
  correlation: number; // -1..+1
  clippedLeft: boolean;
  clippedRight: boolean;
  isSilent: boolean;
}

export interface LoopRegion {
  enabled: boolean;
  startSec: number;
  endSec: number;
  valid: boolean;
}

export interface AbcGainMatrix {
  activeMode: MonitorSourceMode;
  originalGain: number;
  processedGain: number;
  referenceGain: number;
}

export const METER_FLOOR_DB = -72;
export const DIM_ATTENUATION_DB = -12;
export const DEFAULT_MIN_LOOP_SPAN_SEC = 0.25;

export function linearToMeterDb(linear: number): number {
  if (!Number.isFinite(linear) || linear <= 1e-6) return METER_FLOOR_DB;
  const db = 20 * Math.log10(linear);
  return Math.max(METER_FLOOR_DB, Math.min(6, db));
}

/**
 * Pure, deterministic stereo Peak/RMS/Phase-Correlation frame calculation
 * fed directly from real Web Audio AnalyserNode Float32 time-domain buffers.
 */
export function computeStereoMeterFrame(
  leftSamples: Float32Array,
  rightSamples: Float32Array,
  prevHold?: { leftDb: number; rightDb: number; decayStepDb?: number }
): LiveMeterFrame {
  const n = Math.min(leftSamples.length, rightSamples.length);
  const decay = prevHold?.decayStepDb ?? 0.45;
  const prevLeft = prevHold ? prevHold.leftDb - decay : METER_FLOOR_DB;
  const prevRight = prevHold ? prevHold.rightDb - decay : METER_FLOOR_DB;

  if (n === 0) {
    return {
      peakLeftDb: METER_FLOOR_DB,
      peakRightDb: METER_FLOOR_DB,
      rmsLeftDb: METER_FLOOR_DB,
      rmsRightDb: METER_FLOOR_DB,
      peakHoldLeftDb: Math.max(METER_FLOOR_DB, prevLeft),
      peakHoldRightDb: Math.max(METER_FLOOR_DB, prevRight),
      correlation: 0,
      clippedLeft: false,
      clippedRight: false,
      isSilent: true,
    };
  }

  let peakL = 0;
  let peakR = 0;
  let sumSqL = 0;
  let sumSqR = 0;
  let sumLR = 0;

  for (let i = 0; i < n; i++) {
    const l = leftSamples[i];
    const r = rightSamples[i];
    const absL = Math.abs(l);
    const absR = Math.abs(r);
    if (absL > peakL) peakL = absL;
    if (absR > peakR) peakR = absR;
    sumSqL += l * l;
    sumSqR += r * r;
    sumLR += l * r;
  }

  const rmsL = Math.sqrt(sumSqL / n);
  const rmsR = Math.sqrt(sumSqR / n);
  const peakLeftDb = linearToMeterDb(peakL);
  const peakRightDb = linearToMeterDb(peakR);
  const rmsLeftDb = linearToMeterDb(rmsL);
  const rmsRightDb = linearToMeterDb(rmsR);

  const isSilent = peakLeftDb <= METER_FLOOR_DB + 0.5 && peakRightDb <= METER_FLOOR_DB + 0.5;
  const denom = Math.sqrt(sumSqL * sumSqR);
  const correlation =
    isSilent || denom <= 1e-12
      ? 0
      : Math.max(-1, Math.min(1, sumLR / denom));

  return {
    peakLeftDb,
    peakRightDb,
    rmsLeftDb,
    rmsRightDb,
    peakHoldLeftDb: Math.max(METER_FLOOR_DB, peakLeftDb, prevLeft),
    peakHoldRightDb: Math.max(METER_FLOOR_DB, peakRightDb, prevRight),
    correlation,
    clippedLeft: peakL >= 0.999,
    clippedRight: peakR >= 0.999,
    isSilent,
  };
}

/**
 * Computes monitor output gain linear scalar from monitor volume percentage (0..100)
 * and exact -12.0 dB Dim switch.
 */
export function computeMonitorGainLinear(
  volumePct: number,
  dimEnabled: boolean,
  muted = false
): number {
  if (muted || !Number.isFinite(volumePct) || volumePct <= 0) return 0;
  const clamped = Math.max(0, Math.min(100, volumePct)) / 100;
  const dimScalar = dimEnabled ? dbToLinear(DIM_ATTENUATION_DB) : 1.0;
  return clamped * dimScalar;
}

/**
 * Normalizes and validates a Loop A-B region within [0, durationSec].
 */
export function normalizeLoopRegion(
  startSec: number,
  endSec: number,
  durationSec: number,
  enabled: boolean,
  minSpanSec = DEFAULT_MIN_LOOP_SPAN_SEC
): LoopRegion {
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    return { enabled: false, startSec: 0, endSec: 0, valid: false };
  }

  let a = Number.isFinite(startSec) ? Math.max(0, Math.min(durationSec, startSec)) : 0;
  let b = Number.isFinite(endSec) ? Math.max(0, Math.min(durationSec, endSec)) : durationSec;

  if (b < a) {
    const tmp = a;
    a = b;
    b = tmp;
  }

  const effectiveMinSpan = Math.min(minSpanSec, durationSec);
  if (b - a < effectiveMinSpan) {
    b = Math.min(durationSec, a + effectiveMinSpan);
    if (b - a < effectiveMinSpan) {
      a = Math.max(0, b - effectiveMinSpan);
    }
  }

  const valid = b - a >= Math.min(0.05, durationSec) && b > a;
  return {
    enabled: Boolean(enabled && valid),
    startSec: Number(a.toFixed(3)),
    endSec: Number(b.toFixed(3)),
    valid,
  };
}

/**
 * Computes exact wrapped playhead position for full-track or Loop A-B playback.
 */
export function computeLoopedPlaybackTime(
  startOffsetSec: number,
  elapsedSec: number,
  durationSec: number,
  loopEnabled: boolean,
  loopStartSec: number,
  loopEndSec: number
): number {
  if (!Number.isFinite(durationSec) || durationSec <= 0) return 0;
  const safeElapsed = Math.max(0, Number.isFinite(elapsedSec) ? elapsedSec : 0);
  const safeStart = Math.max(0, Math.min(durationSec, Number.isFinite(startOffsetSec) ? startOffsetSec : 0));

  if (loopEnabled && loopEndSec > loopStartSec && loopStartSec >= 0 && loopEndSec <= durationSec) {
    const span = loopEndSec - loopStartSec;
    const rawPos = safeStart + safeElapsed;
    if (rawPos < loopEndSec) {
      return rawPos;
    }
    const overflow = rawPos - loopStartSec;
    return loopStartSec + (overflow % span);
  }

  return (safeStart + safeElapsed) % durationSec;
}

export interface BidirectionalAbcCompensation {
  originalCompensationDb: number;
  processedCompensationDb: number;
  referenceCompensationDb: number;
  anchorLufs: number;
}

/**
 * Computes strictly non-positive (<= 0 dB) downward loudness-matching offsets across A/B/C
 * so neither original, processed, nor reference is ever boosted above 0 dBFS.
 * When original is louder than processed (e.g. -8 vs -14 LUFS), original is attenuated by -6 dB.
 * When processed is louder than original (e.g. -14 vs -18 LUFS), processed is attenuated by -4 dB.
 */
export function computeBidirectionalAbcCompensation(
  originalLufs: number,
  processedLufs?: number | null,
  referenceLufs?: number | null
): BidirectionalAbcCompensation {
  const safeOrig = Number.isFinite(originalLufs) ? originalLufs : -14;
  const hasProc = typeof processedLufs === 'number' && Number.isFinite(processedLufs);
  const hasRef = typeof referenceLufs === 'number' && Number.isFinite(referenceLufs);

  // Anchor A/B to the quieter of Original and Processed so A/B comparison is strictly Equal-LUFS in both directions
  const abAnchor = hasProc ? Math.min(safeOrig, processedLufs!) : safeOrig;
  // If reference is louder than abAnchor, attenuate reference down to abAnchor.
  // If reference is quieter than abAnchor, keep A/B aligned cleanly and clamp within [-24, 0].
  const clampDown = (db: number) => (Number.isFinite(db) ? Math.max(-24, Math.min(0, Number(db.toFixed(2)))) : 0);

  const originalCompensationDb = hasProc ? clampDown(abAnchor - safeOrig) : 0;
  const processedCompensationDb = hasProc ? clampDown(abAnchor - processedLufs!) : 0;
  const referenceCompensationDb = hasRef ? clampDown(abAnchor - referenceLufs!) : 0;

  return {
    originalCompensationDb,
    processedCompensationDb,
    referenceCompensationDb,
    anchorLufs: Number(abAnchor.toFixed(2)),
  };
}

/**
 * Computes mutually exclusive A/B/C playback gains with bidirectional loudness-matching compensation
 * (compensating louder sources downward so playback never clips digitally).
 */
export function computeAbcGainMatrix(
  requestedMode: MonitorSourceMode,
  hasProcessed: boolean,
  hasReference: boolean,
  loudnessMatched: boolean,
  processedCompensationDb: number,
  referenceCompensationDb: number,
  originalCompensationDb = 0
): AbcGainMatrix {
  let activeMode: MonitorSourceMode = requestedMode;
  if (activeMode === 'processed' && !hasProcessed) activeMode = 'original';
  if (activeMode === 'reference' && !hasReference) activeMode = hasProcessed ? 'processed' : 'original';

  const clampComp = (db: number) => (Number.isFinite(db) ? Math.max(-24, Math.min(0, db)) : 0);
  const origLinear = loudnessMatched ? dbToLinear(clampComp(originalCompensationDb)) : 1.0;
  const procLinear = loudnessMatched ? dbToLinear(clampComp(processedCompensationDb)) : 1.0;
  const refLinear = loudnessMatched ? dbToLinear(clampComp(referenceCompensationDb)) : 1.0;

  return {
    activeMode,
    originalGain: activeMode === 'original' ? origLinear : 0.0,
    processedGain: activeMode === 'processed' && hasProcessed ? procLinear : 0.0,
    referenceGain: activeMode === 'reference' && hasReference ? refLinear : 0.0,
  };
}

/**
 * Guards global transport keyboard shortcuts so form inputs and editable fields are never hijacked.
 */
export function shouldHandleTransportShortcut(
  target: { tagName?: string; isContentEditable?: boolean } | null
): boolean {
  if (!target) return true;
  if (target.isContentEditable) return false;
  const tag = (target.tagName ?? '').toUpperCase();
  return tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT';
}
