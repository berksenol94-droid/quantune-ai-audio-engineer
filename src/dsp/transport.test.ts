import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeAbcGainMatrix,
  computeLoopedPlaybackTime,
  computeMonitorGainLinear,
  computeStereoMeterFrame,
  DIM_ATTENUATION_DB,
  METER_FLOOR_DB,
  normalizeLoopRegion,
  shouldHandleTransportShortcut,
} from './liveMetering';

function makeSine(length: number, amplitude: number, freqHz = 440, sampleRate = 48000): Float32Array {
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    out[i] = amplitude * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
  }
  return out;
}

test('1. Live metering on pure silence reports floor dBFS, silent flag, and zero correlation', () => {
  const zeros = new Float32Array(1024);
  const frame = computeStereoMeterFrame(zeros, zeros);
  assert.equal(frame.isSilent, true);
  assert.equal(frame.peakLeftDb, METER_FLOOR_DB);
  assert.equal(frame.peakRightDb, METER_FLOOR_DB);
  assert.equal(frame.rmsLeftDb, METER_FLOOR_DB);
  assert.equal(frame.rmsRightDb, METER_FLOOR_DB);
  assert.equal(frame.correlation, 0);
  assert.equal(frame.clippedLeft, false);
  assert.equal(frame.clippedRight, false);
});

test('2. Live metering on 0 dBFS mono sine computes exact Peak, RMS (-3.01 dB), +1.00 correlation, and clip flag', () => {
  // 480 samples at 48 kHz = exact integer cycles of 100 Hz
  const sine = makeSine(480, 1.0, 100, 48000);
  const frame = computeStereoMeterFrame(sine, sine);
  assert.equal(frame.isSilent, false);
  assert.ok(Math.abs(frame.peakLeftDb - 0.0) < 0.05, `Expected ~0 dBFS peak, got ${frame.peakLeftDb}`);
  assert.ok(Math.abs(frame.rmsLeftDb - -3.01) < 0.05, `Expected ~-3.01 dBFS RMS, got ${frame.rmsLeftDb}`);
  assert.ok(Math.abs(frame.correlation - 1.0) < 1e-5, `Expected +1.00 correlation, got ${frame.correlation}`);
  assert.equal(frame.clippedLeft, true);
  assert.equal(frame.clippedRight, true);
});

test('3. Live metering preserves L/R channel separation (-6 dBFS left, -12 dBFS right)', () => {
  const ampL = Math.pow(10, -6 / 20);
  const ampR = Math.pow(10, -12 / 20);
  const left = makeSine(960, ampL, 200, 48000);
  const right = makeSine(960, ampR, 200, 48000);
  const frame = computeStereoMeterFrame(left, right);
  assert.ok(Math.abs(frame.peakLeftDb - -6.0) < 0.05);
  assert.ok(Math.abs(frame.peakRightDb - -12.0) < 0.05);
  assert.equal(frame.clippedLeft, false);
  assert.equal(frame.clippedRight, false);
  assert.ok(Math.abs(frame.correlation - 1.0) < 1e-5);
});

test('4. Live metering detects anti-phase stereo (R = -L) with -1.00 phase correlation', () => {
  const left = makeSine(960, 0.5, 250, 48000);
  const right = new Float32Array(left.length);
  for (let i = 0; i < left.length; i++) right[i] = -left[i];
  const frame = computeStereoMeterFrame(left, right);
  assert.ok(Math.abs(frame.correlation - -1.0) < 1e-5, `Expected -1.00 correlation, got ${frame.correlation}`);
});

test('5. Live metering peak-hold retains prior peak and decays smoothly per frame', () => {
  const quiet = new Float32Array(512);
  const frame1 = computeStereoMeterFrame(quiet, quiet, { leftDb: -3.0, rightDb: -6.0, decayStepDb: 0.5 });
  assert.ok(Math.abs(frame1.peakHoldLeftDb - -3.5) < 1e-6);
  assert.ok(Math.abs(frame1.peakHoldRightDb - -6.5) < 1e-6);
});

test('6. Monitor gain computes exact -12.0 dB Dim attenuation and 0..100% Monitor Volume', () => {
  assert.equal(computeMonitorGainLinear(100, false), 1.0);
  assert.equal(computeMonitorGainLinear(0, false), 0.0);
  assert.equal(computeMonitorGainLinear(85, false, true), 0.0);

  const dimFull = computeMonitorGainLinear(100, true);
  const expectedDim = Math.pow(10, DIM_ATTENUATION_DB / 20);
  assert.ok(Math.abs(dimFull - expectedDim) < 1e-6);
  assert.ok(Math.abs(20 * Math.log10(dimFull) - -12.0) < 1e-5);

  const dimHalf = computeMonitorGainLinear(50, true);
  assert.ok(Math.abs(dimHalf - 0.5 * expectedDim) < 1e-6);
});

test('7. Loop A-B normalization clamps bounds, swaps inverted A/B, and enforces minimum span', () => {
  const swapped = normalizeLoopRegion(4.5, 1.5, 6.0, true);
  assert.equal(swapped.enabled, true);
  assert.equal(swapped.startSec, 1.5);
  assert.equal(swapped.endSec, 4.5);

  const tooShort = normalizeLoopRegion(3.0, 3.05, 6.0, true, 0.25);
  assert.equal(tooShort.enabled, true);
  assert.ok(tooShort.endSec - tooShort.startSec >= 0.25);

  const emptyTrack = normalizeLoopRegion(0, 2, 0, true);
  assert.equal(emptyTrack.enabled, false);
  assert.equal(emptyTrack.valid, false);
});

test('8. Looped playback time wraps accurately inside Loop A-B region and full track', () => {
  // Full track loop (duration 6.0s, start at 2.0s, elapsed 5.5s -> 1.5s)
  const fullPos = computeLoopedPlaybackTime(2.0, 5.5, 6.0, false, 0, 6.0);
  assert.ok(Math.abs(fullPos - 1.5) < 1e-6);

  // Loop A=1.0s, B=3.0s (span=2.0s), start at 1.0s, elapsed 2.5s -> 1.5s
  const loopPos = computeLoopedPlaybackTime(1.0, 2.5, 6.0, true, 1.0, 3.0);
  assert.ok(Math.abs(loopPos - 1.5) < 1e-6);

  // Loop A=1.0s, B=3.0s, start at 1.5s, elapsed 4.2s -> raw 5.7 -> overflow 4.7 % 2.0 = 0.7 -> 1.7s
  const loopPos2 = computeLoopedPlaybackTime(1.5, 4.2, 6.0, true, 1.0, 3.0);
  assert.ok(Math.abs(loopPos2 - 1.7) < 1e-6);
});

test('9. A/B/C gain matrix enforces mutual exclusivity, fallback, and loudness matching', () => {
  const modeA = computeAbcGainMatrix('original', true, true, true, -6, -4);
  assert.equal(modeA.activeMode, 'original');
  assert.equal(modeA.originalGain, 1.0);
  assert.equal(modeA.processedGain, 0.0);
  assert.equal(modeA.referenceGain, 0.0);

  const modeB = computeAbcGainMatrix('processed', true, true, true, -6, -4);
  assert.equal(modeB.activeMode, 'processed');
  assert.equal(modeB.originalGain, 0.0);
  assert.ok(Math.abs(20 * Math.log10(modeB.processedGain) - -6.0) < 1e-5);
  assert.equal(modeB.referenceGain, 0.0);

  const modeC = computeAbcGainMatrix('reference', true, true, true, -6, -4);
  assert.equal(modeC.activeMode, 'reference');
  assert.equal(modeC.originalGain, 0.0);
  assert.equal(modeC.processedGain, 0.0);
  assert.ok(Math.abs(20 * Math.log10(modeC.referenceGain) - -4.0) < 1e-5);

  // Fallback when reference is unavailable
  const fallback = computeAbcGainMatrix('reference', true, false, true, -6, -4);
  assert.equal(fallback.activeMode, 'processed');
  assert.equal(fallback.referenceGain, 0.0);
});

test('10. Keyboard shortcut guard ignores text inputs, textareas, selects, and contentEditable', () => {
  assert.equal(shouldHandleTransportShortcut({ tagName: 'INPUT' }), false);
  assert.equal(shouldHandleTransportShortcut({ tagName: 'TEXTAREA' }), false);
  assert.equal(shouldHandleTransportShortcut({ tagName: 'SELECT' }), false);
  assert.equal(shouldHandleTransportShortcut({ tagName: 'DIV', isContentEditable: true }), false);
  assert.equal(shouldHandleTransportShortcut({ tagName: 'BODY', isContentEditable: false }), true);
  assert.equal(shouldHandleTransportShortcut({ tagName: 'BUTTON', isContentEditable: false }), true);
  assert.equal(shouldHandleTransportShortcut(null), true);
});
