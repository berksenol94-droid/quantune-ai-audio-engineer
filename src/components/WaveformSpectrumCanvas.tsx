import React, { useEffect, useRef } from 'react';
import type { ABMode } from '../dsp/audioPlayer';
import type { AnalysisReport, StereoBuffer } from '../dsp/types';

interface WaveformCanvasProps {
  original: StereoBuffer | null;
  processed: StereoBuffer | null;
  activeMode: ABMode;
  currentTime: number;
  duration: number;
  onSeek: (timeSec: number) => void;
}

export const WaveformCanvas: React.FC<WaveformCanvasProps> = ({
  original,
  processed,
  activeMode,
  currentTime,
  duration,
  onSeek,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(300, Math.floor(rect.width));
    const h = Math.max(120, Math.floor(rect.height));
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.scale(dpr, dpr);
    ctx.fillStyle = '#0E1118';
    ctx.fillRect(0, 0, w, h);

    // Subtle horizontal grid lines (-6 dB, 0 center, +6 dB)
    ctx.strokeStyle = '#1D2432';
    ctx.lineWidth = 1;
    for (const frac of [0.25, 0.5, 0.75]) {
      const y = Math.round(h * frac) + 0.5;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    const activeBuf = activeMode === 'processed' && processed ? processed : original;
    if (!activeBuf) {
      ctx.fillStyle = '#6B778D';
      ctx.font = '13px "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Dalga formu önizlemesi için ses dosyası yükleyin veya stüdyo test parçası seçin', w / 2, h / 2 + 4);
      return;
    }

    const drawWave = (buf: StereoBuffer, stroke: string, fill: string, alpha = 1) => {
      const left = buf.left;
      const right = buf.right;
      const samplesPerPx = Math.max(1, Math.floor(left.length / w));
      const midY = h / 2;
      const ampScale = h * 0.44;

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = fill;
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1;

      for (let x = 0; x < w; x++) {
        const start = x * samplesPerPx;
        const end = Math.min(left.length, start + samplesPerPx);
        let minVal = 0;
        let maxVal = 0;
        let clipped = false;
        const step = Math.max(1, Math.floor((end - start) / 24));
        for (let i = start; i < end; i += step) {
          const s = 0.5 * (left[i] + right[i]);
          if (s < minVal) minVal = s;
          if (s > maxVal) maxVal = s;
          if (Math.abs(left[i]) >= 0.996 || Math.abs(right[i]) >= 0.996) clipped = true;
        }
        const yTop = midY - maxVal * ampScale;
        const yBot = midY - minVal * ampScale;
        const barH = Math.max(1, yBot - yTop);
        ctx.fillStyle = clipped && activeMode === 'original' ? '#DC2626' : fill;
        ctx.fillRect(x, yTop, 1, barH);
      }
      ctx.restore();
    };

    // Draw background reference ghost when processed is active
    if (original && processed && activeMode === 'processed') {
      drawWave(original, '#475569', '#334155', 0.35);
    }

    drawWave(
      activeBuf,
      activeMode === 'processed' ? '#F59E0B' : '#94A3B8',
      activeMode === 'processed' ? '#F59E0B' : '#94A3B8',
      0.95
    );

    // Playhead indicator
    if (duration > 0) {
      const px = Math.round((currentTime / duration) * w) + 0.5;
      ctx.strokeStyle = '#F8FAFC';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, h);
      ctx.stroke();
    }
  }, [original, processed, activeMode, currentTime, duration]);

  const handleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!duration || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    onSeek(frac * duration);
  };

  return (
    <canvas
      ref={canvasRef}
      data-testid="waveform-canvas"
      onClick={handleClick}
      className="w-full h-36 rounded-md border border-[#262D3D] cursor-pointer block"
      aria-label="Ses dalga formu zaman çizelgesi"
    />
  );
};

interface SpectrumCanvasProps {
  before: AnalysisReport | null;
  after: AnalysisReport | null;
  reference?: AnalysisReport | null;
  heightClass?: string;
}

export const SpectrumCanvas: React.FC<SpectrumCanvasProps> = ({
  before,
  after,
  reference,
  heightClass = 'h-48',
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(300, Math.floor(rect.width));
    const h = Math.max(140, Math.floor(rect.height));
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.scale(dpr, dpr);
    ctx.fillStyle = '#0E1118';
    ctx.fillRect(0, 0, w, h);

    const padLeft = 36;
    const padRight = 14;
    const padTop = 14;
    const padBottom = 24;
    const plotW = w - padLeft - padRight;
    const plotH = h - padTop - padBottom;

    // Frequency vertical grid lines
    const minLog = Math.log10(20);
    const maxLog = Math.log10(20000);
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

    ctx.strokeStyle = '#1D2432';
    ctx.fillStyle = '#6B778D';
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.lineWidth = 1;

    for (const fl of freqLabels) {
      const x = padLeft + ((Math.log10(fl.hz) - minLog) / (maxLog - minLog)) * plotW;
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, padTop);
      ctx.lineTo(Math.round(x) + 0.5, padTop + plotH);
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.fillText(fl.label, x, h - 7);
    }

    // Horizontal dB lines (-80 dB to -10 dB)
    for (const db of [-70, -50, -30, -10]) {
      const y = padTop + ((db - -10) / (-85 - -10)) * plotH;
      ctx.beginPath();
      ctx.moveTo(padLeft, Math.round(y) + 0.5);
      ctx.lineTo(padLeft + plotW, Math.round(y) + 0.5);
      ctx.stroke();
      ctx.textAlign = 'right';
      ctx.fillText(`${db}`, padLeft - 6, y + 3);
    }

    const drawCurve = (report: AnalysisReport, color: string, fillAlpha: number, dashed = false) => {
      const bins = report.spectrumDb;
      const freqs = report.spectrumFreqs;
      if (!bins.length) return;

      ctx.save();
      ctx.beginPath();
      if (dashed) ctx.setLineDash([4, 3]);
      for (let i = 0; i < bins.length; i++) {
        const x = padLeft + ((Math.log10(Math.max(20, freqs[i])) - minLog) / (maxLog - minLog)) * plotW;
        const clampedDb = Math.max(-85, Math.min(-10, bins[i]));
        const y = padTop + ((clampedDb - -10) / (-85 - -10)) * plotH;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.stroke();

      if (fillAlpha > 0) {
        ctx.lineTo(padLeft + plotW, padTop + plotH);
        ctx.lineTo(padLeft, padTop + plotH);
        ctx.closePath();
        ctx.fillStyle = color;
        ctx.globalAlpha = fillAlpha;
        ctx.fill();
      }
      ctx.restore();
    };

    if (!before && !after) {
      ctx.fillStyle = '#6B778D';
      ctx.font = '13px "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Frekans spektrumu analiz tamamlandığında burada çizilir', w / 2, h / 2);
      return;
    }

    if (before) drawCurve(before, '#64748B', 0.12, false);
    if (reference) drawCurve(reference, '#38BDF8', 0.08, true);
    if (after) drawCurve(after, '#F59E0B', 0.16, false);
  }, [before, after, reference]);

  return (
    <canvas
      ref={canvasRef}
      data-testid="spectrum-canvas"
      className={`w-full ${heightClass} rounded-md border border-[#262D3D] block`}
      aria-label="Logaritmik frekans spektrumu grafiği"
    />
  );
};
