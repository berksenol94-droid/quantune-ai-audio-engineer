import { dbToLinear } from './fft';
import type { StereoBuffer } from './types';

export type ABMode = 'original' | 'processed';

/**
 * Seamless dual-buffer Web Audio A/B Player with instant zero-glitch switching
 * and optional loudness-matched compensation so users compare true quality, not raw volume.
 */
export class DualABAudioPlayer {
  private ctx: AudioContext | null = null;
  private origAudioBuf: AudioBuffer | null = null;
  private procAudioBuf: AudioBuffer | null = null;
  private origSource: AudioBufferSourceNode | null = null;
  private procSource: AudioBufferSourceNode | null = null;
  private origGain: GainNode | null = null;
  private procGain: GainNode | null = null;

  private mode: ABMode = 'processed';
  private loudnessMatched = true;
  private processedCompensationDb = 0;
  private isPlaying = false;
  private startCtxTime = 0;
  private pauseOffset = 0;
  private duration = 0;

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
    }
    return this.ctx;
  }

  private toAudioBuffer(ctx: AudioContext, buf: StereoBuffer): AudioBuffer {
    const ab = ctx.createBuffer(2, buf.left.length, buf.sampleRate);
    ab.copyToChannel(new Float32Array(buf.left), 0);
    ab.copyToChannel(new Float32Array(buf.right), 1);
    return ab;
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
    // Compensate processed playback gain downward when loudness-matched A/B is active
    this.processedCompensationDb = lufsDifferenceDb > 0 ? -lufsDifferenceDb : 0;
    if (!processed) this.mode = 'original';
  }

  setMode(mode: ABMode): void {
    if (mode === 'processed' && !this.procAudioBuf) return;
    this.mode = mode;
    this.updateGains();
  }

  setLoudnessMatched(enabled: boolean): void {
    this.loudnessMatched = enabled;
    this.updateGains();
  }

  private updateGains(): void {
    if (!this.ctx || !this.origGain || !this.procGain) return;
    const now = this.ctx.currentTime;
    const origTarget = this.mode === 'original' ? 1.0 : 0.0;
    const procGainVal = this.loudnessMatched ? dbToLinear(this.processedCompensationDb) : 1.0;
    const procTarget = this.mode === 'processed' && this.procAudioBuf ? procGainVal : 0.0;

    this.origGain.gain.setTargetAtTime(origTarget, now, 0.012);
    this.procGain.gain.setTargetAtTime(procTarget, now, 0.012);
  }

  async play(fromSec?: number): Promise<void> {
    if (!this.origAudioBuf) return;
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    this.stopNodes();

    const offset = fromSec !== undefined ? Math.max(0, Math.min(this.duration - 0.01, fromSec)) : this.pauseOffset;
    this.pauseOffset = offset >= this.duration - 0.05 ? 0 : offset;

    this.origGain = ctx.createGain();
    this.procGain = ctx.createGain();
    this.origGain.connect(ctx.destination);
    this.procGain.connect(ctx.destination);

    this.origSource = ctx.createBufferSource();
    this.origSource.buffer = this.origAudioBuf;
    this.origSource.loop = true;
    this.origSource.connect(this.origGain);

    if (this.procAudioBuf) {
      this.procSource = ctx.createBufferSource();
      this.procSource.buffer = this.procAudioBuf;
      this.procSource.loop = true;
      this.procSource.connect(this.procGain);
    }

    const now = ctx.currentTime;
    const origInitial = this.mode === 'original' ? 1.0 : 0.0;
    const procInitial =
      this.mode === 'processed' && this.procAudioBuf
        ? this.loudnessMatched
          ? dbToLinear(this.processedCompensationDb)
          : 1.0
        : 0.0;
    this.origGain.gain.setValueAtTime(origInitial, now);
    this.procGain.gain.setValueAtTime(procInitial, now);

    this.origSource.start(now, this.pauseOffset);
    this.procSource?.start(now, this.pauseOffset);
    this.startCtxTime = now - this.pauseOffset;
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
  }

  seek(timeSec: number): void {
    const clamped = Math.max(0, Math.min(this.duration, timeSec));
    this.pauseOffset = clamped;
    if (this.isPlaying) {
      void this.play(clamped);
    }
  }

  getCurrentTime(): number {
    if (!this.isPlaying || !this.ctx || this.duration <= 0) return this.pauseOffset;
    const elapsed = this.ctx.currentTime - this.startCtxTime;
    return elapsed % this.duration;
  }

  getPlaying(): boolean {
    return this.isPlaying;
  }

  private stopNodes(): void {
    try {
      this.origSource?.stop();
    } catch {
      // already stopped
    }
    try {
      this.procSource?.stop();
    } catch {
      // already stopped
    }
    this.origSource?.disconnect();
    this.procSource?.disconnect();
    this.origSource = null;
    this.procSource = null;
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
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx();
  try {
    const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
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
