import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { ABMode } from '../dsp/audioPlayer';
import type { AnalysisReport, ProblemSegment, StereoBuffer } from '../dsp/types';
import {
  computeTimeRulerTicks,
  extractWaveformEnvelope,
  formatPreciseTimestamp,
  sampleSpectrumAtFrequency,
} from '../dsp/visualizationData';

interface WaveformCanvasProps {
  original: StereoBuffer | null;
  processed: StereoBuffer | null;
  activeMode: ABMode;
  currentTime: number;
  duration: number;
  onSeek: (timeSec: number) => void;
  problemSegments?: ProblemSegment[];
  heightClass?: string;
}

interface WaveformHoverInfo {
  timeSec: number;
  peakDb: number;
  rmsDb: number;
  clipped: boolean;
  xRatio: number;
}

const WAVE_PAD_LEFT = 40;
const WAVE_PAD_RIGHT = 10;
const WAVE_PAD_TOP = 10;
const WAVE_PAD_BOTTOM = 22;

export const WaveformCanvas: React.FC<WaveformCanvasProps> = ({
  original,
  processed,
  activeMode,
  currentTime,
  duration,
  onSeek,
  problemSegments = [],
  heightClass = 'h-40',
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [canvasWidth, setCanvasWidth] = useState(720);
  const [hover, setHover] = useState<WaveformHoverInfo | null>(null);

  const activeBuf = activeMode === 'processed' && processed ? processed : original;
  const plotCols = Math.max(120, Math.min(900, Math.floor(canvasWidth - WAVE_PAD_LEFT - WAVE_PAD_RIGHT)));

  const activeEnvelope = useMemo(
    () => (activeBuf ? extractWaveformEnvelope(activeBuf, plotCols) : []),
    [activeBuf, plotCols]
  );

  const ghostEnvelope = useMemo(
    () =>
      original && processed && activeMode === 'processed'
        ? extractWaveformEnvelope(original, plotCols)
        : [],
    [original, processed, activeMode, plotCols]
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const updateSize = () => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width >= 200) {
        setCanvasWidth(Math.floor(rect.width));
      }
    };
    updateSize();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateSize) : null;
    ro?.observe(canvas);
    return () => ro?.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(300, Math.floor(rect.width));
    const h = Math.max(128, Math.floor(rect.height));
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const plotW = Math.max(40, w - WAVE_PAD_LEFT - WAVE_PAD_RIGHT);
    const plotH = Math.max(40, h - WAVE_PAD_TOP - WAVE_PAD_BOTTOM);
    const midY = WAVE_PAD_TOP + plotH / 2;
    const ampScale = plotH * 0.47;

    ctx.scale(dpr, dpr);
    ctx.fillStyle = '#0E1118';
    ctx.fillRect(0, 0, w, h);

    // Calibrated dBFS horizontal grid lines (0 dB, -6 dB [0.5], -12 dB [0.25], -∞ center)
    const dbGuides: Array<{ linear: number; label: string }> = [
      { linear: 1.0, label: '0 dB' },
      { linear: 0.5, label: '-6' },
      { linear: 0.25, label: '-12' },
    ];

    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.lineWidth = 1;

    // Center -∞ zero-crossing axis
    ctx.strokeStyle = '#252E40';
    ctx.beginPath();
    ctx.moveTo(WAVE_PAD_LEFT, Math.round(midY) + 0.5);
    ctx.lineTo(WAVE_PAD_LEFT + plotW, Math.round(midY) + 0.5);
    ctx.stroke();
    ctx.fillStyle = '#6B778D';
    ctx.textAlign = 'right';
    ctx.fillText('-∞', WAVE_PAD_LEFT - 6, midY + 3);

    for (const g of dbGuides) {
      const dy = g.linear * ampScale;
      const yPos = Math.round(midY - dy) + 0.5;
      const yNeg = Math.round(midY + dy) + 0.5;
      ctx.strokeStyle = g.linear === 1 ? '#232B3B' : '#181F2D';
      ctx.beginPath();
      ctx.moveTo(WAVE_PAD_LEFT, yPos);
      ctx.lineTo(WAVE_PAD_LEFT + plotW, yPos);
      ctx.moveTo(WAVE_PAD_LEFT, yNeg);
      ctx.lineTo(WAVE_PAD_LEFT + plotW, yNeg);
      ctx.stroke();

      ctx.fillStyle = '#6B778D';
      ctx.textAlign = 'right';
      ctx.fillText(g.label, WAVE_PAD_LEFT - 6, yPos + 3);
    }

    // Left vertical axis rule
    ctx.strokeStyle = '#242D3F';
    ctx.beginPath();
    ctx.moveTo(WAVE_PAD_LEFT + 0.5, WAVE_PAD_TOP);
    ctx.lineTo(WAVE_PAD_LEFT + 0.5, WAVE_PAD_TOP + plotH);
    ctx.stroke();

    if (!activeBuf || activeEnvelope.length === 0) {
      ctx.fillStyle = '#6B778D';
      ctx.font = '12px "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(
        'Gerçek dalga formu ve dBFS/zaman ölçümü için ses dosyası yükleyin',
        WAVE_PAD_LEFT + plotW / 2,
        midY + 4
      );
      return;
    }

    // Calibrated Time X-axis grid & ticks
    const effectiveDur = duration > 0 ? duration : activeBuf.duration;
    const ticks = computeTimeRulerTicks(effectiveDur, Math.min(8, Math.max(4, Math.floor(plotW / 85))));
    for (const tick of ticks) {
      const frac = effectiveDur > 0 ? tick.sec / effectiveDur : 0;
      const x = WAVE_PAD_LEFT + frac * plotW;
      ctx.strokeStyle = '#181F2D';
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, WAVE_PAD_TOP);
      ctx.lineTo(Math.round(x) + 0.5, WAVE_PAD_TOP + plotH);
      ctx.stroke();

      ctx.fillStyle = '#7D8AA3';
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.textAlign = frac > 0.92 ? 'right' : frac < 0.04 ? 'left' : 'center';
      ctx.fillText(tick.label, x, h - 6);
    }

    // Shaded Problem Segments (real detected clipping / phase drop regions)
    if (effectiveDur > 0 && problemSegments.length > 0) {
      for (const seg of problemSegments) {
        const x1 = WAVE_PAD_LEFT + Math.max(0, Math.min(1, seg.startSec / effectiveDur)) * plotW;
        const x2 = WAVE_PAD_LEFT + Math.max(0, Math.min(1, seg.endSec / effectiveDur)) * plotW;
        const segW = Math.max(3, x2 - x1);
        ctx.fillStyle = seg.issueType === 'clipping' ? 'rgba(220, 38, 38, 0.16)' : 'rgba(245, 158, 11, 0.14)';
        ctx.fillRect(x1, WAVE_PAD_TOP, segW, plotH);
      }
    }

    const drawEnvelope = (
      env: typeof activeEnvelope,
      peakColor: string,
      rmsColor: string,
      alpha: number,
      highlightClip: boolean
    ) => {
      if (!env.length) return;
      ctx.save();
      ctx.globalAlpha = alpha;
      const colW = plotW / env.length;
      const barW = Math.max(1, Math.ceil(colW));

      for (let i = 0; i < env.length; i++) {
        const col = env[i];
        const x = WAVE_PAD_LEFT + i * colW;
        const yTop = midY - col.max * ampScale;
        const yBot = midY - col.min * ampScale;
        const peakH = Math.max(1, yBot - yTop);

        ctx.fillStyle = highlightClip && col.clipped ? '#EF4444' : peakColor;
        ctx.fillRect(x, yTop, barW, peakH);

        // Real RMS inner body
        const rmsHalf = col.rms * ampScale;
        if (rmsHalf >= 0.75) {
          ctx.fillStyle = highlightClip && col.clipped ? '#FCA5A5' : rmsColor;
          ctx.fillRect(x, midY - rmsHalf, barW, Math.max(1, rmsHalf * 2));
        }
      }
      ctx.restore();
    };

    // Original ghost reference behind processed master
    if (ghostEnvelope.length > 0) {
      drawEnvelope(ghostEnvelope, '#334155', '#475569', 0.34, false);
    }

    const isProcessed = activeMode === 'processed' && Boolean(processed);
    drawEnvelope(
      activeEnvelope,
      isProcessed ? '#D97706' : '#64748B',
      isProcessed ? '#FBBF24' : '#CBD5E1',
      0.95,
      !isProcessed
    );

    // Hover cursor vertical line
    if (hover) {
      const hx = Math.round(WAVE_PAD_LEFT + hover.xRatio * plotW) + 0.5;
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.65)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hx, WAVE_PAD_TOP);
      ctx.lineTo(hx, WAVE_PAD_TOP + plotH);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Live Playhead indicator
    if (effectiveDur > 0) {
      const px = Math.round(WAVE_PAD_LEFT + Math.max(0, Math.min(1, currentTime / effectiveDur)) * plotW) + 0.5;
      ctx.strokeStyle = '#F8FAFC';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(px, WAVE_PAD_TOP);
      ctx.lineTo(px, WAVE_PAD_TOP + plotH);
      ctx.stroke();
    }
  }, [activeBuf, activeEnvelope, ghostEnvelope, processed, activeMode, currentTime, duration, problemSegments, hover]);

  const computeFractionFromEvent = (e: React.MouseEvent<HTMLCanvasElement>): number | null => {
    if (!canvasRef.current) return null;
    const rect = canvasRef.current.getBoundingClientRect();
    const plotW = Math.max(1, rect.width - WAVE_PAD_LEFT - WAVE_PAD_RIGHT);
    const localX = e.clientX - rect.left - WAVE_PAD_LEFT;
    return Math.max(0, Math.min(1, localX / plotW));
  };

  const handleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const effectiveDur = duration > 0 ? duration : activeBuf?.duration ?? 0;
    if (!effectiveDur) return;
    const frac = computeFractionFromEvent(e);
    if (frac === null) return;
    onSeek(frac * effectiveDur);
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!activeBuf || activeEnvelope.length === 0) return;
    const frac = computeFractionFromEvent(e);
    if (frac === null) return;
    const idx = Math.min(activeEnvelope.length - 1, Math.max(0, Math.floor(frac * activeEnvelope.length)));
    const col = activeEnvelope[idx];
    const effectiveDur = duration > 0 ? duration : activeBuf.duration;
    setHover({
      timeSec: frac * effectiveDur,
      peakDb: col.peakDb,
      rmsDb: col.rmsDb,
      clipped: col.clipped,
      xRatio: frac,
    });
  };

  return (
    <div className="relative">
      <canvas
        ref={canvasRef}
        data-testid="waveform-canvas"
        onClick={handleClick}
        onMouseMove={handleMouseMove}
        onMouseLeave={() => setHover(null)}
        className={`w-full ${heightClass} rounded-md border border-[#262D3D] cursor-pointer block`}
        aria-label="Ses dalga formu zaman ve dBFS çizelgesi"
      />
      {hover && (
        <div
          className="pointer-events-none absolute top-2 right-2 bg-[#0B0E14]/95 border border-[#313B52] rounded px-2.5 py-1 text-[11px] font-mono-tabular text-[#E6EAF2] flex flex-wrap items-center gap-2.5"
          aria-live="off"
        >
          <span className="text-[#F59E0B]">{formatPreciseTimestamp(hover.timeSec)}</span>
          <span>Peak {hover.peakDb <= -119 ? '-∞' : `${hover.peakDb.toFixed(1)}`} dBFS</span>
          <span className="text-[#94A3B8]">RMS {hover.rmsDb <= -119 ? '-∞' : `${hover.rmsDb.toFixed(1)}`} dBFS</span>
          {hover.clipped && <span className="text-[#EF4444] font-semibold">CLIP</span>}
        </div>
      )}
    </div>
  );
};

interface SpectrumCanvasProps {
  before: AnalysisReport | null;
  after: AnalysisReport | null;
  reference?: AnalysisReport | null;
  heightClass?: string;
}

interface SpectrumHoverInfo {
  hz: number;
  beforeDb: number | null;
  afterDb: number | null;
  xRatio: number;
}

const SPEC_PAD_LEFT = 46;
const SPEC_PAD_RIGHT = 14;
const SPEC_PAD_TOP = 20;
const SPEC_PAD_BOTTOM = 24;
const SPEC_MIN_DB = -84;
const SPEC_MAX_DB = 0;

export const SpectrumCanvas: React.FC<SpectrumCanvasProps> = ({
  before,
  after,
  reference,
  heightClass = 'h-48',
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [hover, setHover] = useState<SpectrumHoverInfo | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(300, Math.floor(rect.width));
    const h = Math.max(148, Math.floor(rect.height));
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.scale(dpr, dpr);
    ctx.fillStyle = '#0E1118';
    ctx.fillRect(0, 0, w, h);

    const plotW = Math.max(60, w - SPEC_PAD_LEFT - SPEC_PAD_RIGHT);
    const plotH = Math.max(60, h - SPEC_PAD_TOP - SPEC_PAD_BOTTOM);

    const minLog = Math.log10(20);
    const maxLog = Math.log10(20000);
    const hzToX = (hz: number) =>
      SPEC_PAD_LEFT + ((Math.log10(Math.max(20, Math.min(20000, hz))) - minLog) / (maxLog - minLog)) * plotW;
    const dbToY = (db: number) => {
      const clamped = Math.max(SPEC_MIN_DB, Math.min(SPEC_MAX_DB, db));
      return SPEC_PAD_TOP + ((SPEC_MAX_DB - clamped) / (SPEC_MAX_DB - SPEC_MIN_DB)) * plotH;
    };

    // Subtle acoustic band labels along the top edge
    const bandRegions = [
      { label: 'Sub', lo: 20, hi: 60 },
      { label: 'Bass', lo: 60, hi: 120 },
      { label: 'Low', lo: 120, hi: 250 },
      { label: 'L-Mid', lo: 250, hi: 500 },
      { label: 'Mid', lo: 500, hi: 2000 },
      { label: 'U-Mid', lo: 2000, hi: 6000 },
      { label: 'Pres', lo: 6000, hi: 12000 },
      { label: 'Air', lo: 12000, hi: 20000 },
    ];
    ctx.font = '9px "JetBrains Mono", monospace';
    ctx.fillStyle = '#536078';
    ctx.textAlign = 'center';
    for (const br of bandRegions) {
      const cx = (hzToX(br.lo) + hzToX(br.hi)) / 2;
      if (hzToX(br.hi) - hzToX(br.lo) >= 28) {
        ctx.fillText(br.label, cx, 12);
      }
    }

    // Frequency vertical grid lines
    const freqLabels = [
      { hz: 30, label: '30' },
      { hz: 60, label: '60' },
      { hz: 120, label: '120' },
      { hz: 250, label: '250' },
      { hz: 500, label: '500' },
      { hz: 1000, label: '1k' },
      { hz: 2000, label: '2k' },
      { hz: 4000, label: '4k' },
      { hz: 8000, label: '8k' },
      { hz: 16000, label: '16k' },
    ];

    ctx.strokeStyle = '#19202F';
    ctx.fillStyle = '#7D8AA3';
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.lineWidth = 1;

    for (const fl of freqLabels) {
      const x = hzToX(fl.hz);
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, SPEC_PAD_TOP);
      ctx.lineTo(Math.round(x) + 0.5, SPEC_PAD_TOP + plotH);
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.fillText(fl.label, x, h - 7);
    }

    // Horizontal calibrated dBFS lines (0 dB down to -72 dB in 12 dB steps)
    for (const db of [0, -12, -24, -36, -48, -60, -72]) {
      const y = dbToY(db);
      ctx.strokeStyle = db === 0 ? '#2A3347' : '#19202F';
      ctx.beginPath();
      ctx.moveTo(SPEC_PAD_LEFT, Math.round(y) + 0.5);
      ctx.lineTo(SPEC_PAD_LEFT + plotW, Math.round(y) + 0.5);
      ctx.stroke();
      ctx.fillStyle = '#7D8AA3';
      ctx.textAlign = 'right';
      ctx.fillText(`${db} dB`, SPEC_PAD_LEFT - 6, y + 3);
    }

    const drawCurve = (report: AnalysisReport, color: string, fillAlpha: number, dashed = false) => {
      const bins = report.spectrumDb;
      const freqs = report.spectrumFreqs;
      if (!bins.length) return;

      ctx.save();
      ctx.beginPath();
      if (dashed) ctx.setLineDash([4, 3]);
      for (let i = 0; i < bins.length; i++) {
        const x = hzToX(freqs[i]);
        const y = dbToY(bins[i]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.stroke();

      if (fillAlpha > 0) {
        ctx.lineTo(hzToX(freqs[freqs.length - 1]), SPEC_PAD_TOP + plotH);
        ctx.lineTo(hzToX(freqs[0]), SPEC_PAD_TOP + plotH);
        ctx.closePath();
        ctx.fillStyle = color;
        ctx.globalAlpha = fillAlpha;
        ctx.fill();
      }
      ctx.restore();
    };

    if (!before && !after) {
      ctx.fillStyle = '#6B778D';
      ctx.font = '12px "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Gerçek FFT frekans spektrumu analiz sonrası burada çizilir', SPEC_PAD_LEFT + plotW / 2, SPEC_PAD_TOP + plotH / 2);
      return;
    }

    if (before) drawCurve(before, '#64748B', 0.14, false);
    if (reference) drawCurve(reference, '#38BDF8', 0.08, true);
    if (after) drawCurve(after, '#F59E0B', 0.17, false);

    // Real detected narrow-band resonance peak markers
    const resSource = before;
    if (resSource && resSource.resonances.length > 0) {
      for (const res of resSource.resonances.slice(0, 4)) {
        const rx = hzToX(res.frequencyHz);
        const mag = sampleSpectrumAtFrequency(resSource, res.frequencyHz);
        if (mag === null) continue;
        const ry = dbToY(mag);
        ctx.save();
        ctx.fillStyle = '#EF4444';
        ctx.beginPath();
        ctx.arc(rx, ry, 3, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    // Hover crosshair & real interpolated point markers
    if (hover) {
      const hx = Math.round(SPEC_PAD_LEFT + hover.xRatio * plotW) + 0.5;
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.55)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hx, SPEC_PAD_TOP);
      ctx.lineTo(hx, SPEC_PAD_TOP + plotH);
      ctx.stroke();
      ctx.setLineDash([]);

      if (hover.beforeDb !== null) {
        ctx.fillStyle = '#94A3B8';
        ctx.beginPath();
        ctx.arc(hx, dbToY(hover.beforeDb), 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
      if (hover.afterDb !== null) {
        ctx.fillStyle = '#F59E0B';
        ctx.beginPath();
        ctx.arc(hx, dbToY(hover.afterDb), 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }, [before, after, reference, hover]);

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!before && !after) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const plotW = Math.max(1, rect.width - SPEC_PAD_LEFT - SPEC_PAD_RIGHT);
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left - SPEC_PAD_LEFT) / plotW));
    const hz = Math.pow(10, Math.log10(20) + ratio * (Math.log10(20000) - Math.log10(20)));
    setHover({
      hz,
      beforeDb: sampleSpectrumAtFrequency(before, hz),
      afterDb: sampleSpectrumAtFrequency(after, hz),
      xRatio: ratio,
    });
  };

  const formatHz = (hz: number) => (hz >= 1000 ? `${(hz / 1000).toFixed(2)} kHz` : `${Math.round(hz)} Hz`);

  return (
    <div className="relative">
      <canvas
        ref={canvasRef}
        data-testid="spectrum-canvas"
        onMouseMove={handleMouseMove}
        onMouseLeave={() => setHover(null)}
        className={`w-full ${heightClass} rounded-md border border-[#262D3D] block cursor-crosshair`}
        aria-label="Logaritmik frekans spektrumu grafiği (Hz ve dBFS)"
      />
      {hover && (
        <div
          className="pointer-events-none absolute top-2 right-2 bg-[#0B0E14]/95 border border-[#313B52] rounded px-2.5 py-1 text-[11px] font-mono-tabular text-[#E6EAF2] flex flex-wrap items-center gap-2.5"
          aria-live="off"
        >
          <span className="text-[#F8FAFC] font-semibold">{formatHz(hover.hz)}</span>
          {hover.beforeDb !== null && (
            <span className="text-[#94A3B8]">Önce {hover.beforeDb.toFixed(1)} dB</span>
          )}
          {hover.afterDb !== null && (
            <span className="text-[#F59E0B]">Sonra {hover.afterDb.toFixed(1)} dB</span>
          )}
          {hover.beforeDb !== null && hover.afterDb !== null && (
            <span className="text-[#38BDF8]">
              Δ {hover.afterDb - hover.beforeDb >= 0 ? '+' : ''}
              {(hover.afterDb - hover.beforeDb).toFixed(1)} dB
            </span>
          )}
        </div>
      )}
    </div>
  );
};
