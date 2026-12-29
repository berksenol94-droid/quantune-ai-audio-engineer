import {
  computeAbcGainMatrix,
  computeLoopedPlaybackTime,
  computeMonitorGainLinear,
  computeStereoMeterFrame,
  LiveMeterFrame,
  METER_FLOOR_DB,
  MonitorSourceMode,
  normalizeLoopRegion,
} from './liveMetering';
import {
  createDefaultResonanceAuditionState,
  type ResonanceAuditionState,
} from './resonanceAudition';
import type { StereoBuffer } from './types';

export type ABMode = MonitorSourceMode;

export interface PlayerMonitorState {
  mode: ABMode;
  loudnessMatched: boolean;
  monoSum: boolean;
  dimEnabled: boolean;
  monitorVolumePct: number;
  loopEnabled: boolean;
  loopStartSec: number;
  loopEndSec: number;
  isPlaying: boolean;
  hasProcessed: boolean;
  hasReference: boolean;
}

/**
 * Seamless multi-source Web Audio A/B/C Player with:
 * - Instant zero-glitch A (Original) / B (Master) / C (Reference) switching
 * - Loudness-matched compensation
 * - True (L + R) * 0.5 Mono Sum matrix
 * - Exact -12.0 dB Dim switch & Monitor Output Volume
 * - Sample-accurate Loop A-B playback
 * - Real-time L/R AnalyserNode metering (Peak, RMS, Phase Correlation)
 */
export class DualABAudioPlayer {
  private ctx: AudioContext | null = null;
  private origAudioBuf: AudioBuffer | null = null;
  private procAudioBuf: AudioBuffer | null = null;
  private refAudioBuf: AudioBuffer | null = null;

  private origSource: AudioBufferSourceNode | null = null;
  private procSource: AudioBufferSourceNode | null = null;
  private refSource: AudioBufferSourceNode | null = null;

  private origGain: GainNode | null = null;
  private procGain: GainNode | null = null;
  private refGain: GainNode | null = null;

  // Monitoring & Metering bus nodes
  private sourceBus: GainNode | null = null;
  private resonanceAuditionFilter: BiquadFilterNode | null = null;
  private stereoPassGain: GainNode | null = null;
  private monoSplitter: ChannelSplitterNode | null = null;
  private monoSumNode: GainNode | null = null;
  private monoMerger: ChannelMergerNode | null = null;
  private monoPassGain: GainNode | null = null;
  private monitorGain: GainNode | null = null;
  private meterSplitter: ChannelSplitterNode | null = null;
  private analyserL: AnalyserNode | null = null;
  private analyserR: AnalyserNode | null = null;
  private timeDomainL: Float32Array<ArrayBuffer> = new Float32Array(new ArrayBuffer(1024 * 4));
  private timeDomainR: Float32Array<ArrayBuffer> = new Float32Array(new ArrayBuffer(1024 * 4));
  private peakHoldL = METER_FLOOR_DB;
  private peakHoldR = METER_FLOOR_DB;

  private mode: ABMode = 'original';
  private loudnessMatched = true;
  private lastAbLufsDiffDb = 0;
  private lastRefLufsDiffRelativeToOrigDb: number | null = null;
  private originalCompensationDb = 0;
  private processedCompensationDb = 0;
  private referenceCompensationDb = 0;
  private monoSum = false;
  private dimEnabled = false;
  private monitorVolumePct = 85;
  private loopEnabled = false;
  private loopStartSec = 0;
  private loopEndSec = 0;
  private resonanceAudition: ResonanceAuditionState = createDefaultResonanceAuditionState();

  private isPlaying = false;
  private startCtxTime = 0;
  private playStartOffset = 0;
  private pauseOffset = 0;
  private duration = 0;

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
    }
    return this.ctx;
  }

  private toAudioBuffer(ctx: AudioContext, buf: StereoBuffer): AudioBuffer {
    const ab = ctx.createBuffer(2, buf.left.length, buf.sampleRate);
    // Avoid cloning 60-150 MB Float32Arrays on 8 GB RAM laptops whenever backed by standard ArrayBuffer
    const leftView =
      buf.left.buffer instanceof ArrayBuffer
        ? (buf.left as Float32Array<ArrayBuffer>)
        : new Float32Array(buf.left);
    const rightView =
      buf.right.buffer instanceof ArrayBuffer
        ? (buf.right as Float32Array<ArrayBuffer>)
        : new Float32Array(buf.right);
    ab.copyToChannel(leftView, 0);
    ab.copyToChannel(rightView, 1);
    return ab;
  }

  private recomputeAbcCompensations(): void {
    // Compute relative LUFS levels with Original = 0 dB baseline
    const origRel = 0;
    const procRel = this.procAudioBuf ? this.lastAbLufsDiffDb : null;
    const refRel =
      this.refAudioBuf && this.lastRefLufsDiffRelativeToOrigDb !== null
        ? this.lastRefLufsDiffRelativeToOrigDb
        : null;

    // Anchor to the quietest loaded active source (strictly downward attenuation <= 0 dB — zero clipping!)
    let anchor = origRel;
    if (procRel !== null && procRel < anchor) anchor = procRel;
    if (refRel !== null && refRel < anchor) anchor = refRel;

    this.originalCompensationDb = Number((anchor - origRel).toFixed(3));
    this.processedCompensationDb = procRel !== null ? Number((anchor - procRel).toFixed(3)) : 0;
    this.referenceCompensationDb = refRel !== null ? Number((anchor - refRel).toFixed(3)) : 0;
  }

  loadBuffers(
    original: StereoBuffer,
    processed: StereoBuffer | null,
    lufsDifferenceDb = 0
  ): void {
    this.stop();
    const ctx = this.ensureContext();
    this.origAudioBuf = this.toAudioBuffer(ctx, original);
    this.procAudioBuf = processed ? this.toAudioBuffer(ctx, processed) : null;
    this.duration = original.duration;
    this.pauseOffset = 0;
    this.playStartOffset = 0;
    this.peakHoldL = METER_FLOOR_DB;
    this.peakHoldR = METER_FLOOR_DB;

    // Normalize existing loop bounds to the newly loaded track duration
    const norm = normalizeLoopRegion(
      this.loopStartSec,
      this.loopEndSec > 0 ? this.loopEndSec : original.duration,
      original.duration,
      this.loopEnabled
    );
    this.loopStartSec = norm.startSec;
    this.loopEndSec = norm.endSec;
    this.loopEnabled = norm.enabled;

    this.lastAbLufsDiffDb = Number.isFinite(lufsDifferenceDb) ? lufsDifferenceDb : 0;
    this.recomputeAbcCompensations();
    if (!processed && this.mode === 'processed') {
      this.mode = 'original';
    }
  }

  loadReferenceBuffer(reference: StereoBuffer | null, lufsDifferenceDb = 0): void {
    const wasPlaying = this.isPlaying;
    const resumeAt = wasPlaying ? this.getCurrentTime() : this.pauseOffset;
    if (!reference) {
      this.refAudioBuf = null;
      this.lastRefLufsDiffRelativeToOrigDb = null;
      this.recomputeAbcCompensations();
      if (this.mode === 'reference') {
        this.mode = this.procAudioBuf ? 'processed' : 'original';
      }
      this.updateSourceGains();
      return;
    }

    const ctx = this.ensureContext();
    this.refAudioBuf = this.toAudioBuffer(ctx, reference);
    this.lastRefLufsDiffRelativeToOrigDb = Number.isFinite(lufsDifferenceDb) ? lufsDifferenceDb : 0;
    this.recomputeAbcCompensations();
    this.updateSourceGains();
    if (wasPlaying) {
      void this.play(resumeAt);
    }
  }

  setMode(mode: ABMode): void {
    if (mode === 'processed' && !this.procAudioBuf) return;
    if (mode === 'reference' && !this.refAudioBuf) return;
    this.mode = mode;
    this.updateSourceGains();
  }

  setLoudnessMatched(enabled: boolean): void {
    this.loudnessMatched = enabled;
    this.updateSourceGains();
  }

  setMonoSum(enabled: boolean): void {
    this.monoSum = enabled;
    this.updateMonitoringBus();
  }

  setDimEnabled(enabled: boolean): void {
    this.dimEnabled = enabled;
    this.updateMonitoringBus();
  }

  setMonitorVolume(volumePct: number): void {
    this.monitorVolumePct = Math.max(0, Math.min(100, volumePct));
    this.updateMonitoringBus();
  }

  setLoopRegion(enabled: boolean, startSec: number, endSec: number): void {
    const norm = normalizeLoopRegion(startSec, endSec, this.duration, enabled);
    this.loopEnabled = norm.enabled;
    this.loopStartSec = norm.startSec;
    this.loopEndSec = norm.endSec;

    if (this.isPlaying) {
      const current = this.getCurrentTime();
      const targetPos =
        this.loopEnabled && (current < this.loopStartSec || current >= this.loopEndSec)
          ? this.loopStartSec
          : current;
      void this.play(targetPos);
    }
  }

  setResonanceAudition(state: ResonanceAuditionState): void {
    this.resonanceAudition = { ...state };
    this.applyResonanceAuditionFilter();
  }

  resetPeakHold(): void {
    this.peakHoldL = METER_FLOOR_DB;
    this.peakHoldR = METER_FLOOR_DB;
  }

  getMonitorState(): PlayerMonitorState {
    return {
      mode: this.mode,
      loudnessMatched: this.loudnessMatched,
      monoSum: this.monoSum,
      dimEnabled: this.dimEnabled,
      monitorVolumePct: this.monitorVolumePct,
      loopEnabled: this.loopEnabled,
      loopStartSec: this.loopStartSec,
      loopEndSec: this.loopEndSec,
      isPlaying: this.isPlaying,
      hasProcessed: Boolean(this.procAudioBuf),
      hasReference: Boolean(this.refAudioBuf),
    };
  }

  /**
   * Reads real-time L/R samples from the live Web Audio AnalyserNodes and computes
   * Peak dBFS, RMS dBFS, Peak-Hold, Clip flags, and stereo Phase Correlation.
   */
  getLiveMeterFrame(): LiveMeterFrame {
    if (!this.isPlaying || !this.analyserL || !this.analyserR) {
      const frame = computeStereoMeterFrame(new Float32Array(0), new Float32Array(0), {
        leftDb: this.peakHoldL,
        rightDb: this.peakHoldR,
        decayStepDb: 0.9,
      });
      this.peakHoldL = frame.peakHoldLeftDb;
      this.peakHoldR = frame.peakHoldRightDb;
      return frame;
    }

    this.analyserL.getFloatTimeDomainData(this.timeDomainL);
    this.analyserR.getFloatTimeDomainData(this.timeDomainR);
    const frame = computeStereoMeterFrame(this.timeDomainL, this.timeDomainR, {
      leftDb: this.peakHoldL,
      rightDb: this.peakHoldR,
      decayStepDb: 0.35,
    });
    this.peakHoldL = frame.peakHoldLeftDb;
    this.peakHoldR = frame.peakHoldRightDb;
    return frame;
  }

  private updateSourceGains(): void {
    if (!this.ctx || !this.origGain || !this.procGain || !this.refGain) return;
    const now = this.ctx.currentTime;
    const matrix = computeAbcGainMatrix(
      this.mode,
      Boolean(this.procAudioBuf),
      Boolean(this.refAudioBuf),
      this.loudnessMatched,
      this.processedCompensationDb,
      this.referenceCompensationDb,
      this.originalCompensationDb
    );
    this.mode = matrix.activeMode;

    this.origGain.gain.setTargetAtTime(matrix.originalGain, now, 0.012);
    this.procGain.gain.setTargetAtTime(matrix.processedGain, now, 0.012);
    this.refGain.gain.setTargetAtTime(matrix.referenceGain, now, 0.012);
  }

  private applyResonanceAuditionFilter(): void {
    if (!this.ctx || !this.resonanceAuditionFilter) return;
    const now = this.ctx.currentTime;
    const { mode, frequencyHz, qFactor, previewCutDb } = this.resonanceAudition;
    if (mode === 'bypass' || !frequencyHz || !Number.isFinite(frequencyHz)) {
      this.resonanceAuditionFilter.type = 'peaking';
      this.resonanceAuditionFilter.frequency.setTargetAtTime(1000, now, 0.012);
      this.resonanceAuditionFilter.Q.setTargetAtTime(1.0, now, 0.012);
      this.resonanceAuditionFilter.gain.setTargetAtTime(0.0, now, 0.012);
      return;
    }
    const clampedFreq = Math.max(80, Math.min(14000, frequencyHz));
    const clampedQ = Math.max(2.0, Math.min(10.0, qFactor || 5.0));
    if (mode === 'solo-band') {
      this.resonanceAuditionFilter.type = 'bandpass';
      this.resonanceAuditionFilter.frequency.setTargetAtTime(clampedFreq, now, 0.012);
      this.resonanceAuditionFilter.Q.setTargetAtTime(clampedQ, now, 0.012);
      this.resonanceAuditionFilter.gain.setTargetAtTime(0.0, now, 0.012);
    } else {
      const clampedCut = Math.max(-3.0, Math.min(0.0, previewCutDb));
      this.resonanceAuditionFilter.type = 'peaking';
      this.resonanceAuditionFilter.frequency.setTargetAtTime(clampedFreq, now, 0.012);
      this.resonanceAuditionFilter.Q.setTargetAtTime(clampedQ, now, 0.012);
      this.resonanceAuditionFilter.gain.setTargetAtTime(clampedCut, now, 0.012);
    }
  }

  private updateMonitoringBus(): void {
    if (!this.ctx || !this.stereoPassGain || !this.monoPassGain || !this.monitorGain) return;
    const now = this.ctx.currentTime;
    this.stereoPassGain.gain.setTargetAtTime(this.monoSum ? 0.0 : 1.0, now, 0.012);
    this.monoPassGain.gain.setTargetAtTime(this.monoSum ? 1.0 : 0.0, now, 0.012);
    const outGain = computeMonitorGainLinear(this.monitorVolumePct, this.dimEnabled);
    this.monitorGain.gain.setTargetAtTime(outGain, now, 0.015);
    this.applyResonanceAuditionFilter();
  }

  async play(fromSec?: number): Promise<void> {
    if (!this.origAudioBuf) return;
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    this.stopNodes();

    let offset =
      fromSec !== undefined
        ? Math.max(0, Math.min(Math.max(0, this.duration - 0.01), fromSec))
        : this.pauseOffset;
    if (offset >= this.duration - 0.05) offset = 0;

    if (this.loopEnabled && this.loopEndSec > this.loopStartSec) {
      if (offset < this.loopStartSec || offset >= this.loopEndSec - 0.02) {
        offset = this.loopStartSec;
      }
    }
    this.pauseOffset = offset;
    this.playStartOffset = offset;

    // Build real Web Audio monitoring + metering graph
    this.sourceBus = ctx.createGain();
    this.resonanceAuditionFilter = ctx.createBiquadFilter();
    this.resonanceAuditionFilter.type = 'peaking';
    this.resonanceAuditionFilter.frequency.setValueAtTime(1000, ctx.currentTime);
    this.resonanceAuditionFilter.Q.setValueAtTime(1.0, ctx.currentTime);
    this.resonanceAuditionFilter.gain.setValueAtTime(0.0, ctx.currentTime);

    this.origGain = ctx.createGain();
    this.procGain = ctx.createGain();
    this.refGain = ctx.createGain();

    this.origGain.connect(this.sourceBus);
    this.procGain.connect(this.sourceBus);
    this.refGain.connect(this.sourceBus);
    this.sourceBus.connect(this.resonanceAuditionFilter);

    // Parallel Stereo vs True (L + R) * 0.5 Mono Sum bus
    this.stereoPassGain = ctx.createGain();
    this.monoPassGain = ctx.createGain();
    this.monitorGain = ctx.createGain();

    this.resonanceAuditionFilter.connect(this.stereoPassGain);
    this.stereoPassGain.connect(this.monitorGain);

    this.monoSplitter = ctx.createChannelSplitter(2);
    this.monoSumNode = ctx.createGain();
    this.monoSumNode.gain.setValueAtTime(0.5, ctx.currentTime);
    this.monoMerger = ctx.createChannelMerger(2);

    this.resonanceAuditionFilter.connect(this.monoSplitter);
    this.monoSplitter.connect(this.monoSumNode, 0);
    this.monoSplitter.connect(this.monoSumNode, 1);
    this.monoSumNode.connect(this.monoMerger, 0, 0);
    this.monoSumNode.connect(this.monoMerger, 0, 1);
    this.monoMerger.connect(this.monoPassGain);
    this.monoPassGain.connect(this.monitorGain);

    // Post-monitor-gain L/R AnalyserNodes so live meters reflect real Volume, Dim & Mono Sum!
    this.meterSplitter = ctx.createChannelSplitter(2);
    this.analyserL = ctx.createAnalyser();
    this.analyserR = ctx.createAnalyser();
    this.analyserL.fftSize = 1024;
    this.analyserR.fftSize = 1024;
    this.analyserL.smoothingTimeConstant = 0.0;
    this.analyserR.smoothingTimeConstant = 0.0;

    this.monitorGain.connect(this.meterSplitter);
    this.meterSplitter.connect(this.analyserL, 0);
    this.meterSplitter.connect(this.analyserR, 1);
    this.monitorGain.connect(ctx.destination);

    // Configure sources with sample-accurate loop region
    const configureSource = (buf: AudioBuffer, targetGain: GainNode): AudioBufferSourceNode => {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      if (this.loopEnabled && this.loopEndSec > this.loopStartSec && buf.duration > this.loopStartSec + 0.05) {
        src.loopStart = this.loopStartSec;
        src.loopEnd = Math.min(buf.duration, this.loopEndSec);
      } else {
        src.loopStart = 0;
        src.loopEnd = buf.duration;
      }
      src.connect(targetGain);
      return src;
    };

    this.origSource = configureSource(this.origAudioBuf, this.origGain);
    if (this.procAudioBuf) {
      this.procSource = configureSource(this.procAudioBuf, this.procGain);
    }
    if (this.refAudioBuf) {
      this.refSource = configureSource(this.refAudioBuf, this.refGain);
    }

    const now = ctx.currentTime;
    const matrix = computeAbcGainMatrix(
      this.mode,
      Boolean(this.procAudioBuf),
      Boolean(this.refAudioBuf),
      this.loudnessMatched,
      this.processedCompensationDb,
      this.referenceCompensationDb,
      this.originalCompensationDb
    );
    this.mode = matrix.activeMode;

    this.origGain.gain.setValueAtTime(matrix.originalGain, now);
    this.procGain.gain.setValueAtTime(matrix.processedGain, now);
    this.refGain.gain.setValueAtTime(matrix.referenceGain, now);

    this.stereoPassGain.gain.setValueAtTime(this.monoSum ? 0.0 : 1.0, now);
    this.monoPassGain.gain.setValueAtTime(this.monoSum ? 1.0 : 0.0, now);
    this.monitorGain.gain.setValueAtTime(
      computeMonitorGainLinear(this.monitorVolumePct, this.dimEnabled),
      now
    );
    this.applyResonanceAuditionFilter();

    this.origSource.start(now, offset);
    this.procSource?.start(now, Math.min(offset, Math.max(0, (this.procAudioBuf?.duration ?? 0) - 0.01)));
    if (this.refSource && this.refAudioBuf) {
      const refOffset = this.refAudioBuf.duration > 0 ? offset % this.refAudioBuf.duration : 0;
      this.refSource.start(now, refOffset);
    }

    this.startCtxTime = now;
    this.isPlaying = true;
  }

  pause(): void {
    if (!this.isPlaying) return;
    this.pauseOffset = this.getCurrentTime();
    this.stopNodes();
    this.isPlaying = false;
  }

  stop(): void {
    this.stopNodes();
    this.isPlaying = false;
    this.pauseOffset = 0;
    this.playStartOffset = 0;
  }

  seek(timeSec: number): void {
    const clamped = Math.max(0, Math.min(this.duration, timeSec));
    this.pauseOffset = clamped;
    this.playStartOffset = clamped;
    if (this.isPlaying) {
      void this.play(clamped);
    }
  }

  getCurrentTime(): number {
    if (!this.isPlaying || !this.ctx || this.duration <= 0) return this.pauseOffset;
    const elapsed = Math.max(0, this.ctx.currentTime - this.startCtxTime);
    return computeLoopedPlaybackTime(
      this.playStartOffset,
      elapsed,
      this.duration,
      this.loopEnabled,
      this.loopStartSec,
      this.loopEndSec
    );
  }

  getPlaying(): boolean {
    return this.isPlaying;
  }

  private stopNodes(): void {
    for (const src of [this.origSource, this.procSource, this.refSource]) {
      if (!src) continue;
      try {
        src.stop();
      } catch {
        // already stopped
      }
      try {
        src.disconnect();
      } catch {
        // ignore
      }
    }
    for (const node of [
      this.origGain,
      this.procGain,
      this.refGain,
      this.sourceBus,
      this.resonanceAuditionFilter,
      this.stereoPassGain,
      this.monoSplitter,
      this.monoSumNode,
      this.monoMerger,
      this.monoPassGain,
      this.monitorGain,
      this.meterSplitter,
      this.analyserL,
      this.analyserR,
    ]) {
      try {
        node?.disconnect();
      } catch {
        // ignore
      }
    }
    this.origSource = null;
    this.procSource = null;
    this.refSource = null;
    this.origGain = null;
    this.procGain = null;
    this.refGain = null;
    this.sourceBus = null;
    this.resonanceAuditionFilter = null;
    this.stereoPassGain = null;
    this.monoSplitter = null;
    this.monoSumNode = null;
    this.monoMerger = null;
    this.monoPassGain = null;
    this.monitorGain = null;
    this.meterSplitter = null;
    this.analyserL = null;
    this.analyserR = null;
  }

  dispose(): void {
    this.stop();
    void this.ctx?.close();
    this.ctx = null;
  }
}

/**
 * Decodes any browser-supported audio file (WAV, MP3, FLAC) into a StereoBuffer.
 */
export async function decodeAudioFile(file: File): Promise<StereoBuffer> {
  const arrayBuf = await file.arrayBuffer();
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx();
  try {
    // Pass arrayBuf directly without .slice(0) to avoid doubling peak RAM (100-250 MB savings on 8 GB laptops)
    const decoded = await ctx.decodeAudioData(arrayBuf);
    const left = new Float32Array(decoded.getChannelData(0));
    const right =
      decoded.numberOfChannels > 1
        ? new Float32Array(decoded.getChannelData(1))
        : new Float32Array(left);
    return {
      left,
      right,
      sampleRate: decoded.sampleRate,
      duration: decoded.duration,
    };
  } finally {
    await ctx.close();
  }
}
