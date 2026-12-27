import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Keyboard,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  Square,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { ABMode } from '../dsp/audioPlayer';
import { LiveMeterFrame, METER_FLOOR_DB } from '../dsp/liveMetering';

export interface StudioTransportDockProps {
  hasSource: boolean;
  hasProcessed: boolean;
  hasReference: boolean;
  fileName: string | null;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  abMode: ABMode;
  loudnessMatched: boolean;
  lufsCompensationDb: number | null;
  monoSum: boolean;
  dimEnabled: boolean;
  monitorVolumePct: number;
  loopEnabled: boolean;
  loopStartSec: number;
  loopEndSec: number;
  getLiveMeterFrame: () => LiveMeterFrame;
  onResetPeakHold: () => void;
  onTogglePlay: () => void;
  onStop: () => void;
  onSeek: (sec: number) => void;
  onSetAbMode: (mode: ABMode) => void;
  onToggleLoudnessMatched: () => void;
  onToggleMono: () => void;
  onToggleDim: () => void;
  onChangeMonitorVolume: (pct: number) => void;
  onToggleLoop: () => void;
  onSetLoopStart: () => void;
  onSetLoopEnd: () => void;
  onResetLoop: () => void;
}

function formatTimecode(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00.0';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const tenths = Math.floor((sec % 1) * 10);
  return `${m}:${String(s).padStart(2, '0')}.${tenths}`;
}

function dbToMeterFraction(db: number): number {
  const minDb = -60;
  const maxDb = 0;
  if (!Number.isFinite(db) || db <= minDb) return 0;
  if (db >= maxDb) return 1;
  return (db - minDb) / (maxDb - minDb);
}

function drawMeterBar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  rmsDb: number,
  peakDb: number,
  holdDb: number,
  clipped: boolean
) {
  // Recessed meter trough
  ctx.fillStyle = '#090C11';
  ctx.fillRect(x, y, w, h);

  const rmsFrac = dbToMeterFraction(rmsDb);
  const peakFrac = dbToMeterFraction(peakDb);
  const holdFrac = dbToMeterFraction(holdDb);

  // Draw segmented-style studio gradient for RMS body
  const drawRange = (frac: number, alpha: number) => {
    if (frac <= 0) return;
    const fillW = Math.max(1, Math.round(w * frac));
    const grad = ctx.createLinearGradient(x, 0, x + w, 0);
    grad.addColorStop(0.0, '#16A34A'); // -60..-12 dBFS
    grad.addColorStop(0.78, '#22C55E');
    grad.addColorStop(0.84, '#F59E0B'); // -10..-3 dBFS
    grad.addColorStop(0.95, '#EF4444'); // -3..0 dBFS
    grad.addColorStop(1.0, '#DC2626');
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = grad;
    ctx.fillRect(x, y, fillW, h);
    ctx.restore();
  };

  // Peak translucent bar behind solid RMS bar
  drawRange(peakFrac, 0.48);
  drawRange(rmsFrac, 0.96);

  // Peak-hold crisp tick
  if (holdFrac > 0.01) {
    const holdX = Math.min(x + w - 2, x + Math.round(w * holdFrac));
    ctx.fillStyle = clipped ? '#FCA5A5' : holdDb >= -3 ? '#F59E0B' : '#F8FAFC';
    ctx.fillRect(holdX, y, 2, h);
  }
}

export const StudioTransportDock: React.FC<StudioTransportDockProps> = ({
  hasSource,
  hasProcessed,
  hasReference,
  fileName,
  isPlaying,
  currentTime,
  duration,
  abMode,
  loudnessMatched,
  lufsCompensationDb,
  monoSum,
  dimEnabled,
  monitorVolumePct,
  loopEnabled,
  loopStartSec,
  loopEndSec,
  getLiveMeterFrame,
  onResetPeakHold,
  onTogglePlay,
  onStop,
  onSeek,
  onSetAbMode,
  onToggleLoudnessMatched,
  onToggleMono,
  onToggleDim,
  onChangeMonitorVolume,
  onToggleLoop,
  onSetLoopStart,
  onSetLoopEnd,
  onResetLoop,
}) => {
  const meterCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const peakTextRef = useRef<HTMLSpanElement | null>(null);
  const corrTextRef = useRef<HTMLDivElement | null>(null);
  const clipBadgeRef = useRef<HTMLSpanElement | null>(null);
  const getFrameRef = useRef(getLiveMeterFrame);
  getFrameRef.current = getLiveMeterFrame;

  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [mobileExpanded, setMobileExpanded] = useState(false);

  // Real-time 60fps canvas meter loop driven strictly by AnalyserNode data;
  // automatically stops RAF once paused and peak-hold settles at floor.
  useEffect(() => {
    let rafId = 0;
    let lastTextUpdate = 0;
    let cancelled = false;

    const render = (ts: number) => {
      if (cancelled) return;
      const frame = getFrameRef.current();
      const canvas = meterCanvasRef.current;

      if (canvas) {
        const dpr = window.devicePixelRatio || 1;
        const rect = canvas.getBoundingClientRect();
        const w = Math.max(180, Math.floor(rect.width));
        const h = Math.max(44, Math.floor(rect.height));
        if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
          canvas.width = w * dpr;
          canvas.height = h * dpr;
        }
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, w, h);

          const labelW = 14;
          const barX = labelW;
          const barW = w - labelW - 2;

          // Channel labels
          ctx.fillStyle = '#6B778D';
          ctx.font = '10px "JetBrains Mono", monospace';
          ctx.textAlign = 'left';
          ctx.fillText('L', 1, 10);
          ctx.fillText('R', 1, 22);
          ctx.fillText('Φ', 1, 38);

          drawMeterBar(ctx, barX, 2, barW, 8, frame.rmsLeftDb, frame.peakLeftDb, frame.peakHoldLeftDb, frame.clippedLeft);
          drawMeterBar(ctx, barX, 14, barW, 8, frame.rmsRightDb, frame.peakRightDb, frame.peakHoldRightDb, frame.clippedRight);

          // Scale ticks (-48, -24, -12, -6, 0 dBFS)
          ctx.fillStyle = '#334155';
          for (const tickDb of [-48, -24, -12, -6]) {
            const tx = barX + Math.round(barW * dbToMeterFraction(tickDb));
            ctx.fillRect(tx, 23, 1, 3);
          }

          // Phase Correlation Bar (-1 .. 0 .. +1)
          const corrY = 30;
          const corrH = 9;
          ctx.fillStyle = '#090C11';
          ctx.fillRect(barX, corrY, barW, corrH);

          const midX = barX + barW * 0.5;
          // Anti-phase & in-phase subtle backing zones
          ctx.fillStyle = 'rgba(220, 38, 38, 0.16)';
          ctx.fillRect(barX, corrY, barW * 0.5, corrH);
          ctx.fillStyle = 'rgba(22, 163, 74, 0.14)';
          ctx.fillRect(midX, corrY, barW * 0.5, corrH);

          // Center 0 tick
          ctx.fillStyle = '#475569';
          ctx.fillRect(Math.round(midX), corrY, 1, corrH);

          if (!frame.isSilent) {
            const corrFrac = (frame.correlation + 1) * 0.5; // 0..1
            const needleX = barX + corrFrac * barW;
            const fillColor =
              frame.correlation < 0
                ? '#DC2626'
                : frame.correlation < 0.25
                  ? '#F59E0B'
                  : '#22C55E';

            const spanStart = Math.min(midX, needleX);
            const spanW = Math.max(2, Math.abs(needleX - midX));
            ctx.fillStyle = fillColor;
            ctx.globalAlpha = 0.72;
            ctx.fillRect(spanStart, corrY + 1, spanW, corrH - 2);
            ctx.globalAlpha = 1;

            ctx.fillStyle = '#F8FAFC';
            ctx.fillRect(Math.max(barX, Math.min(barX + barW - 2, Math.round(needleX) - 1)), corrY, 2, corrH);
          }
        }
      }

      // Throttled ~12 Hz numeric readout updates via direct DOM refs (zero React re-renders)
      if (ts - lastTextUpdate >= 80 || !isPlaying) {
        lastTextUpdate = ts;
        const maxPeak = Math.max(frame.peakLeftDb, frame.peakRightDb);
        const maxHold = Math.max(frame.peakHoldLeftDb, frame.peakHoldRightDb);
        if (peakTextRef.current) {
          peakTextRef.current.textContent =
            maxHold <= METER_FLOOR_DB + 0.5
              ? '-∞ dB'
              : `${maxPeak <= METER_FLOOR_DB + 0.5 ? maxHold.toFixed(1) : maxPeak.toFixed(1)} dB`;
        }
        if (corrTextRef.current) {
          corrTextRef.current.textContent = frame.isSilent
            ? 'Φ 0.00'
            : `Φ ${frame.correlation >= 0 ? '+' : ''}${frame.correlation.toFixed(2)}`;
          corrTextRef.current.style.color = frame.isSilent
            ? '#6B778D'
            : frame.correlation < 0
              ? '#FCA5A5'
              : frame.correlation < 0.25
                ? '#F59E0B'
                : '#4ADE80';
        }
        if (clipBadgeRef.current) {
          const isClip = frame.clippedLeft || frame.clippedRight;
          clipBadgeRef.current.style.opacity = isClip ? '1' : '0.25';
        }
      }

      const settled =
        !isPlaying &&
        frame.peakHoldLeftDb <= METER_FLOOR_DB + 0.5 &&
        frame.peakHoldRightDb <= METER_FLOOR_DB + 0.5;

      if (isPlaying || !settled) {
        rafId = window.requestAnimationFrame(render);
      }
    };

    rafId = window.requestAnimationFrame(render);
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
    };
  }, [isPlaying]);

  const handleScrubClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!duration) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    onSeek(frac * duration);
  };

  const progressPct = duration > 0 ? Math.max(0, Math.min(100, (currentTime / duration) * 100)) : 0;
  const loopStartPct = duration > 0 ? Math.max(0, Math.min(100, (loopStartSec / duration) * 100)) : 0;
  const loopEndPct = duration > 0 ? Math.max(0, Math.min(100, (loopEndSec / duration) * 100)) : 100;
  const hasCustomLoop = duration > 0 && (loopStartSec > 0.05 || loopEndSec < duration - 0.05);

  const cycleMobileSource = () => {
    const order: ABMode[] = ['original'];
    if (hasProcessed) order.push('processed');
    if (hasReference) order.push('reference');
    const idx = order.indexOf(abMode);
    onSetAbMode(order[(idx + 1) % order.length]);
  };

  return (
    <section
      aria-label="Stüdyo Transport ve Canlı Metering Konsolu"
      data-testid="studio-transport-dock"
      data-playing={String(isPlaying)}
      data-ab-mode={abMode}
      data-mono={String(monoSum)}
      data-dim={String(dimEnabled)}
      data-loop={String(loopEnabled)}
      data-volume={String(monitorVolumePct)}
      className="sticky bottom-0 z-30 bg-[#0D1017]/95 backdrop-blur-sm border-t border-[#262D3D] select-none"
    >
      {/* Interactive Full-Width Timeline Scrubber with Loop A-B Highlight */}
      <div
        role="slider"
        tabIndex={hasSource ? 0 : -1}
        aria-label="Oynatma zaman çizelgesi"
        aria-valuemin={0}
        aria-valuemax={Number(duration.toFixed(1))}
        aria-valuenow={Number(currentTime.toFixed(1))}
        aria-valuetext={`${formatTimecode(currentTime)} / ${formatTimecode(duration)}`}
        onClick={handleScrubClick}
        onKeyDown={(e) => {
          if (!duration) return;
          if (e.key === 'ArrowRight') {
            e.preventDefault();
            onSeek(Math.min(duration, currentTime + 1));
          } else if (e.key === 'ArrowLeft') {
            e.preventDefault();
            onSeek(Math.max(0, currentTime - 1));
          }
        }}
        className="relative h-2 bg-[#161B26] cursor-pointer group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F59E0B]"
      >
        {(loopEnabled || hasCustomLoop) && duration > 0 && (
          <div
            data-testid="transport-loop-region"
            className={`absolute top-0 bottom-0 pointer-events-none ${
              loopEnabled
                ? 'bg-[#F59E0B]/30 border-x-2 border-[#F59E0B]'
                : 'bg-[#38BDF8]/15 border-x border-[#38BDF8]/60'
            }`}
            style={{ left: `${loopStartPct}%`, width: `${Math.max(0.5, loopEndPct - loopStartPct)}%` }}
          />
        )}
        <div
          className="absolute top-0 bottom-0 left-0 bg-[#F59E0B]/70 pointer-events-none"
          style={{ width: `${progressPct}%` }}
        />
        <div
          className="absolute top-0 bottom-0 w-0.5 bg-[#F8FAFC] pointer-events-none"
          style={{ left: `${progressPct}%` }}
        />
      </div>

      {/* MOBILE COMPACT BAR (< lg): strictly <= 58px height to respect 15% mobile sticky cap */}
      <div className="lg:hidden px-3 py-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onTogglePlay}
            disabled={!hasSource}
            aria-label={isPlaying ? 'Oynatmayı Duraklat' : 'Oynat'}
            className="inline-flex items-center justify-center w-9 h-9 rounded-md bg-[#F59E0B] hover:bg-[#D97706] disabled:bg-[#232A39] disabled:text-[#64748B] text-[#0B0D11] transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F59E0B]"
          >
            {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
          </button>
          <button
            type="button"
            onClick={onStop}
            disabled={!hasSource}
            aria-label="Durdur ve Başa Sar"
            className="inline-flex items-center justify-center w-8 h-8 rounded-md bg-[#161C28] border border-[#283144] text-[#CBD5E1] disabled:opacity-40 cursor-pointer shrink-0"
          >
            <Square className="w-3 h-3" />
          </button>
          <span className="font-mono-tabular text-[11px] text-[#CBD5E1] whitespace-nowrap">
            {formatTimecode(currentTime)}
          </span>
        </div>

        <div className="flex items-center gap-1.5 min-w-0">
          <button
            type="button"
            onClick={cycleMobileSource}
            disabled={!hasSource}
            className="px-2.5 py-1.5 rounded bg-[#1A2232] border border-[#2E3950] text-[11px] font-semibold text-[#F8FAFC] whitespace-nowrap shrink-0 cursor-pointer"
          >
            {abMode === 'original' ? 'A · Orij.' : abMode === 'processed' ? 'B · Master' : 'C · Ref.'}
          </button>
          <button
            type="button"
            onClick={onToggleMono}
            aria-pressed={monoSum}
            className={`px-2 py-1.5 rounded border text-[11px] font-semibold whitespace-nowrap shrink-0 cursor-pointer ${
              monoSum
                ? 'bg-[#F59E0B]/20 border-[#F59E0B] text-[#FDE68A]'
                : 'bg-[#121722] border-[#262D3D] text-[#8B97AD]'
            }`}
          >
            M
          </button>
          <button
            type="button"
            onClick={onToggleDim}
            aria-pressed={dimEnabled}
            className={`px-2 py-1.5 rounded border text-[11px] font-semibold whitespace-nowrap shrink-0 cursor-pointer ${
              dimEnabled
                ? 'bg-[#38BDF8]/20 border-[#38BDF8] text-[#BAE6FD]'
                : 'bg-[#121722] border-[#262D3D] text-[#8B97AD]'
            }`}
          >
            DIM
          </button>
          <button
            type="button"
            onClick={() => setMobileExpanded((v) => !v)}
            aria-expanded={mobileExpanded}
            aria-label="Monitör ve Loop Kontrollerini Aç"
            className="inline-flex items-center justify-center w-8 h-8 rounded bg-[#161C28] border border-[#283144] text-[#CBD5E1] shrink-0 cursor-pointer"
          >
            {mobileExpanded ? <ChevronDown className="w-4 h-4" /> : <ChevronUp className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {/* Mobile Expandable Drawer (User-triggered only, keeps default sticky height compact) */}
      {mobileExpanded && (
        <div className="lg:hidden px-3 pb-3 pt-2 border-t border-[#1D2434] space-y-2.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <div className="inline-flex items-center p-0.5 bg-[#090C11] border border-[#262D3D] rounded-md">
              <button
                type="button"
                onClick={() => onSetAbMode('original')}
                disabled={!hasSource}
                className={`px-2.5 py-1 rounded text-[11px] font-medium whitespace-nowrap cursor-pointer ${
                  abMode === 'original' ? 'bg-[#263044] text-[#F8FAFC]' : 'text-[#8B97AD]'
                }`}
              >
                A · Orijinal
              </button>
              <button
                type="button"
                onClick={() => onSetAbMode('processed')}
                disabled={!hasProcessed}
                className={`px-2.5 py-1 rounded text-[11px] font-medium whitespace-nowrap cursor-pointer disabled:opacity-40 ${
                  abMode === 'processed' ? 'bg-[#F59E0B] text-[#0B0D11] font-semibold' : 'text-[#8B97AD]'
                }`}
              >
                B · Master
              </button>
              <button
                type="button"
                onClick={() => onSetAbMode('reference')}
                disabled={!hasReference}
                className={`px-2.5 py-1 rounded text-[11px] font-medium whitespace-nowrap cursor-pointer disabled:opacity-40 ${
                  abMode === 'reference' ? 'bg-[#38BDF8] text-[#0B0D11] font-semibold' : 'text-[#8B97AD]'
                }`}
              >
                C · Ref
              </button>
            </div>
            <button
              type="button"
              onClick={onToggleLoudnessMatched}
              disabled={!hasProcessed && !hasReference}
              className={`px-2 py-1 rounded border text-[11px] whitespace-nowrap cursor-pointer ${
                loudnessMatched
                  ? 'bg-[#1A2332] border-[#3B82F6]/60 text-[#93C5FD]'
                  : 'bg-[#0E1118] border-[#262D3D] text-[#8B97AD]'
              }`}
            >
              Eşit Seviye
            </button>
          </div>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={onToggleLoop}
                disabled={!hasSource}
                aria-pressed={loopEnabled}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] font-medium cursor-pointer ${
                  loopEnabled
                    ? 'bg-[#F59E0B]/20 border-[#F59E0B] text-[#FDE68A]'
                    : 'bg-[#121722] border-[#262D3D] text-[#8B97AD]'
                }`}
              >
                <Repeat className="w-3 h-3" />
                Loop
              </button>
              <button
                type="button"
                onClick={onSetLoopStart}
                disabled={!hasSource}
                className="px-2 py-1 rounded bg-[#161C28] border border-[#283144] text-[11px] font-mono-tabular text-[#CBD5E1] cursor-pointer"
              >
                A: {loopStartSec.toFixed(1)}s
              </button>
              <button
                type="button"
                onClick={onSetLoopEnd}
                disabled={!hasSource}
                className="px-2 py-1 rounded bg-[#161C28] border border-[#283144] text-[11px] font-mono-tabular text-[#CBD5E1] cursor-pointer"
              >
                B: {loopEndSec.toFixed(1)}s
              </button>
            </div>
            <label className="flex items-center gap-2 text-[#94A3B8]">
              <Volume2 className="w-3.5 h-3.5 shrink-0" />
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={monitorVolumePct}
                aria-label="Monitör ses seviyesi (mobil)"
                onChange={(e) => onChangeMonitorVolume(Number(e.target.value))}
                className="studio-slider w-20"
              />
              <span className="font-mono-tabular text-[11px] w-7 text-right">%{monitorVolumePct}</span>
            </label>
          </div>
        </div>
      )}

      {/* DESKTOP FULL STUDIO CONSOLE DOCK (lg+) — Zero-overlap 2-row DAW Control Room layout */}
      <div className="hidden lg:block px-5 py-2 max-w-[1440px] mx-auto space-y-1.5">
        {/* Row 1: Primary Transport + A/B/C Source Switch + Real-Time L/R Peak-RMS & Phase Meter */}
        <div className="flex items-center justify-between gap-4">
          {/* Transport + Timecode */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onTogglePlay}
              disabled={!hasSource}
              title="Oynat / Duraklat (Space)"
              aria-label={isPlaying ? 'Oynatmayı Duraklat' : 'Oynat'}
              className="inline-flex items-center justify-center w-9 h-9 rounded-md bg-[#F59E0B] hover:bg-[#D97706] disabled:bg-[#232A39] disabled:text-[#64748B] text-[#0B0D11] transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F59E0B] focus-visible:ring-offset-1 focus-visible:ring-offset-[#0D1017]"
            >
              {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
            </button>

            <button
              type="button"
              onClick={onStop}
              disabled={!hasSource}
              title="Durdur ve Başa Sar (0)"
              aria-label="Durdur ve Başa Sar"
              className="inline-flex items-center justify-center w-8 h-8 rounded-md bg-[#161C28] hover:bg-[#222B3D] disabled:opacity-40 border border-[#2A3347] text-[#CBD5E1] transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F59E0B]"
            >
              <Square className="w-3 h-3" />
            </button>

            <div className="px-2.5 py-1.5 rounded bg-[#090C11] border border-[#202736] font-mono-tabular text-xs leading-none whitespace-nowrap">
              <span className="text-[#F8FAFC] font-semibold">{formatTimecode(currentTime)}</span>
              <span className="text-[#475569] mx-1">/</span>
              <span className="text-[#8B97AD]">{formatTimecode(duration)}</span>
            </div>
          </div>

          {/* A / B / C Source Switcher + Loudness Match */}
          <div className="flex items-center gap-2 shrink-0">
            <div
              role="group"
              aria-label="Dinleme kaynağı seçimi A B C"
              className="inline-flex items-center p-0.5 bg-[#090C11] border border-[#262D3D] rounded-md shrink-0"
            >
              <button
                type="button"
                onClick={() => onSetAbMode('original')}
                disabled={!hasSource}
                title="A · Orijinal Sinyal (1)"
                className={`px-2.5 py-1.5 text-[11px] font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F59E0B] ${
                  abMode === 'original'
                    ? 'bg-[#263044] text-[#F8FAFC]'
                    : 'text-[#8B97AD] hover:text-[#E6EAF2]'
                }`}
              >
                A · Orijinal
              </button>
              <button
                type="button"
                onClick={() => onSetAbMode('processed')}
                disabled={!hasProcessed}
                title="B · İşlenmiş Master (2)"
                className={`px-2.5 py-1.5 text-[11px] font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F59E0B] ${
                  abMode === 'processed' && hasProcessed
                    ? 'bg-[#F59E0B] text-[#0B0D11] font-semibold'
                    : 'text-[#8B97AD] hover:text-[#E6EAF2]'
                }`}
              >
                B · Master
              </button>
              <button
                type="button"
                onClick={() => onSetAbMode('reference')}
                disabled={!hasReference}
                title="C · Referans Parça (3)"
                className={`px-2.5 py-1.5 text-[11px] font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F59E0B] ${
                  abMode === 'reference' && hasReference
                    ? 'bg-[#38BDF8] text-[#0B0D11] font-semibold'
                    : 'text-[#8B97AD] hover:text-[#E6EAF2]'
                }`}
              >
                C · Referans
              </button>
            </div>

            <button
              type="button"
              onClick={onToggleLoudnessMatched}
              disabled={!hasProcessed && !hasReference}
              aria-pressed={loudnessMatched}
              title="Eşit Seviye A/B/C Dinleme (L)"
              className={`px-2.5 py-1.5 rounded border text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F59E0B] ${
                loudnessMatched
                  ? 'bg-[#1A2332] border-[#3B82F6]/60 text-[#93C5FD]'
                  : 'bg-[#121722] border-[#262D3D] text-[#8B97AD] hover:text-[#E6EAF2]'
              }`}
            >
              Eşit Seviye
              {loudnessMatched && lufsCompensationDb !== null && (
                <span className="font-mono-tabular ml-1 text-[#CBD5E1]">
                  ({lufsCompensationDb <= 0 ? '' : '+'}{lufsCompensationDb.toFixed(1)} dB)
                </span>
              )}
            </button>
          </div>

          {/* Live Hardware Metering Panel + Keyboard Shortcuts */}
          <div className="flex items-center gap-2 shrink-0 pl-3 border-l border-[#202736] relative">
            <button
              type="button"
              onClick={onResetPeakHold}
              title="Canlı L/R Peak-RMS ve Faz Korelasyon Ölçeri (Tepe tutucuyu sıfırlamak için tıklayın)"
              className="flex items-center gap-2.5 text-left rounded px-1.5 py-0.5 hover:bg-[#141A26] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F59E0B]"
            >
              <canvas
                ref={meterCanvasRef}
                data-testid="live-meter-canvas"
                className="w-[180px] h-[42px] block shrink-0"
                aria-label="Canlı sol sağ Peak RMS ve faz korelasyon göstergesi"
              />
              <div className="font-mono-tabular text-[11px] leading-tight w-[92px] text-right shrink-0">
                <div className="flex items-center justify-end gap-1.5 whitespace-nowrap">
                  <span
                    ref={clipBadgeRef}
                    className="text-[9px] font-bold text-[#EF4444] tracking-wider opacity-25"
                  >
                    CLIP
                  </span>
                  <span ref={peakTextRef} data-testid="peak-meter-readout" className="text-[#E6EAF2] whitespace-nowrap">
                    -∞ dB
                  </span>
                </div>
                <div
                  ref={corrTextRef}
                  data-testid="phase-meter-readout"
                  className="text-[#6B778D] mt-1 whitespace-nowrap"
                >
                  Φ 0.00
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setShortcutsOpen((v) => !v)}
              aria-expanded={shortcutsOpen}
              aria-label="Klavye kısayollarını göster"
              title="Klavye Kısayolları"
              className={`p-1.5 rounded border transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F59E0B] ${
                shortcutsOpen
                  ? 'bg-[#1D2434] border-[#F59E0B] text-[#F8FAFC]'
                  : 'bg-[#121722] border-[#262D3D] text-[#8B97AD] hover:text-[#F8FAFC]'
              }`}
            >
              <Keyboard className="w-3.5 h-3.5" />
            </button>

            {shortcutsOpen && (
              <div
                role="dialog"
                aria-label="Transport Klavye Kısayolları"
                className="absolute right-0 bottom-14 w-72 rounded-lg bg-[#131720] border border-[#2E384E] p-3.5 shadow-xl text-xs z-40"
              >
                <div className="flex items-center justify-between pb-2 mb-2 border-b border-[#202736]">
                  <span className="font-semibold text-[#F8FAFC]">Transport Klavye Kısayolları</span>
                  <button
                    type="button"
                    onClick={() => setShortcutsOpen(false)}
                    className="text-[11px] text-[#8B97AD] hover:text-[#F8FAFC] cursor-pointer"
                  >
                    Kapat
                  </button>
                </div>
                <dl className="space-y-1.5 text-[11px]">
                  {[
                    ['Space', 'Oynat / Duraklat'],
                    ['0', 'Durdur ve Başa Sar'],
                    ['1 / 2 / 3', 'A Orijinal / B Master / C Referans'],
                    ['L', 'Eşit Seviye A/B/C'],
                    ['M', 'Mono Sum (L+R)*0.5'],
                    ['D', 'Dim -12 dB'],
                    ['K', 'Loop A–B Aç / Kapat'],
                    ['[  /  ]', 'Loop A / Loop B Noktası Ata'],
                  ].map(([key, desc]) => (
                    <div key={key} className="flex items-center justify-between gap-2">
                      <dt className="font-mono-tabular text-[#F59E0B]">{key}</dt>
                      <dd className="text-[#CBD5E1] text-right">{desc}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            )}
          </div>
        </div>

        {/* Row 2: Loop A-B Region + Active Track + Control Room Monitoring (MONO, DIM -12 dB, Monitor Volume) */}
        <div className="flex items-center justify-between gap-4 pt-1.5 border-t border-[#1A202E]">
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              onClick={onToggleLoop}
              disabled={!hasSource}
              aria-pressed={loopEnabled}
              title="Loop A–B Aç / Kapat (K)"
              className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F59E0B] ${
                loopEnabled
                  ? 'bg-[#F59E0B]/20 border-[#F59E0B] text-[#FDE68A]'
                  : 'bg-[#121722] border-[#262D3D] text-[#8B97AD] hover:text-[#E6EAF2]'
              }`}
            >
              <Repeat className="w-3 h-3" />
              Loop A–B
            </button>
            <button
              type="button"
              onClick={onSetLoopStart}
              disabled={!hasSource}
              title="Mevcut zamanı Loop A başlangıcı yap ([)"
              className="px-2 py-1 rounded bg-[#121722] hover:bg-[#1C2333] border border-[#262D3D] text-[11px] font-mono-tabular text-[#CBD5E1] whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F59E0B]"
            >
              A {loopStartSec.toFixed(1)}s
            </button>
            <button
              type="button"
              onClick={onSetLoopEnd}
              disabled={!hasSource}
              title="Mevcut zamanı Loop B bitişi yap (])"
              className="px-2 py-1 rounded bg-[#121722] hover:bg-[#1C2333] border border-[#262D3D] text-[11px] font-mono-tabular text-[#CBD5E1] whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F59E0B]"
            >
              B {loopEndSec.toFixed(1)}s
            </button>
            {hasCustomLoop && (
              <button
                type="button"
                onClick={onResetLoop}
                title="Loop A–B sınırlarını sıfırla"
                aria-label="Loop sınırlarını sıfırla"
                className="p-1 rounded bg-[#121722] hover:bg-[#1C2333] border border-[#262D3D] text-[#8B97AD] hover:text-[#F8FAFC] shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F59E0B]"
              >
                <RotateCcw className="w-3 h-3" />
              </button>
            )}
            {fileName && (
              <span className="text-[11px] text-[#6B778D] truncate pl-2 border-l border-[#202736]">
                {fileName}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onToggleMono}
              aria-pressed={monoSum}
              title="Gerçek (L+R)*0.5 Mono Toplam Dinleme (M)"
              className={`px-2.5 py-1 rounded border text-[11px] font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F59E0B] ${
                monoSum
                  ? 'bg-[#F59E0B]/20 border-[#F59E0B] text-[#FDE68A]'
                  : 'bg-[#121722] border-[#262D3D] text-[#8B97AD] hover:text-[#E6EAF2]'
              }`}
            >
              MONO
            </button>

            <button
              type="button"
              onClick={onToggleDim}
              aria-pressed={dimEnabled}
              title="Monitör Çıkışını Tam -12 dB Kıs (D)"
              className={`px-2.5 py-1 rounded border text-[11px] font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F59E0B] ${
                dimEnabled
                  ? 'bg-[#38BDF8]/20 border-[#38BDF8] text-[#BAE6FD]'
                  : 'bg-[#121722] border-[#262D3D] text-[#8B97AD] hover:text-[#E6EAF2]'
              }`}
            >
              DIM -12dB
            </button>

            <div className="flex items-center gap-1.5 pl-2 border-l border-[#202736] shrink-0">
              <button
                type="button"
                onClick={() => onChangeMonitorVolume(monitorVolumePct > 0 ? 0 : 85)}
                aria-label={monitorVolumePct > 0 ? 'Monitör sesini kapat' : 'Monitör sesini aç'}
                className="p-1 text-[#94A3B8] hover:text-[#F8FAFC] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F59E0B] rounded"
              >
                {monitorVolumePct === 0 ? (
                  <VolumeX className="w-3.5 h-3.5 text-[#DC2626]" />
                ) : (
                  <Volume2 className="w-3.5 h-3.5" />
                )}
              </button>
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={monitorVolumePct}
                aria-label="Monitör çıkış ses seviyesi"
                onChange={(e) => onChangeMonitorVolume(Number(e.target.value))}
                className="studio-slider w-24"
              />
              <span className="font-mono-tabular text-[11px] text-[#CBD5E1] w-8 text-right whitespace-nowrap">
                %{monitorVolumePct}
              </span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
