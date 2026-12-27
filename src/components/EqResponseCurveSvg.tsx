import React, { useMemo } from 'react';
import { computeCombinedEqCurveDb, type ParametricEqBand } from '../dsp/studioControls';

interface EqResponseCurveSvgProps {
  sampleRate: number;
  bands: ParametricEqBand[];
  eqBypass: boolean;
  filters?: {
    bypass: boolean;
    hpfEnabled: boolean;
    hpfHz: number;
    lpfEnabled: boolean;
    lpfHz: number;
  };
  title: string;
  rangeDb?: number;
}

const LOG_MIN = Math.log10(20);
const LOG_MAX = Math.log10(20000);
const GRID_FREQS = [30, 60, 120, 250, 500, 1000, 2000, 4000, 8000, 16000];

function freqToX(freqHz: number, width: number): number {
  const norm = (Math.log10(Math.max(20, Math.min(20000, freqHz))) - LOG_MIN) / (LOG_MAX - LOG_MIN);
  return norm * width;
}

function dbToY(db: number, height: number, rangeDb: number): number {
  const clamped = Math.max(-rangeDb, Math.min(rangeDb, db));
  return height * 0.5 - (clamped / rangeDb) * (height * 0.42);
}

export const EqResponseCurveSvg: React.FC<EqResponseCurveSvgProps> = ({
  sampleRate,
  bands,
  eqBypass,
  filters,
  title,
  rangeDb = 12,
}) => {
  const width = 640;
  const height = 132;

  const { pathD, areaD, isFlat } = useMemo(() => {
    const numPoints = 96;
    const freqs: number[] = [];
    for (let i = 0; i < numPoints; i++) {
      const u = i / (numPoints - 1);
      freqs.push(Math.pow(10, LOG_MIN + u * (LOG_MAX - LOG_MIN)));
    }
    const curveDb = computeCombinedEqCurveDb(sampleRate || 44100, freqs, bands, filters, eqBypass);
    const flat = curveDb.every((v) => Math.abs(v) < 0.05);

    const pts = freqs.map((f, idx) => ({
      x: Number(freqToX(f, width).toFixed(1)),
      y: Number(dbToY(curveDb[idx], height, rangeDb).toFixed(1)),
    }));
    const line = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x},${p.y}`).join(' ');
    const midY = (height * 0.5).toFixed(1);
    const area = `${line} L${width},${midY} L0,${midY} Z`;
    return { pathD: line, areaD: area, isFlat: flat };
  }, [sampleRate, bands, filters, eqBypass, rangeDb]);

  return (
    <div className="bg-[#0B0E14] border border-[#222938] rounded-md px-3.5 py-2.5">
      <div className="flex items-center justify-between gap-2 text-[11px] text-[#8B97AD] mb-1.5">
        <span className="font-medium text-[#CBD5E1]">{title}</span>
        <span className="font-mono-tabular">
          {eqBypass && (!filters || filters.bypass)
            ? 'Bypass (Düz 0 dB)'
            : isFlat
              ? 'Nötr Yanıt (0.0 dB)'
              : 'Canlı RBJ Biquad Transfer Eğrisi'}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-[116px] block"
        role="img"
        aria-label={title}
      >
        {/* Horizontal dB lines */}
        {[-6, 0, 6].map((db) => {
          const y = dbToY(db, height, rangeDb);
          return (
            <g key={db}>
              <line
                x1={0}
                x2={width}
                y1={y}
                y2={y}
                stroke={db === 0 ? '#334155' : '#1B2230'}
                strokeWidth={db === 0 ? 1 : 0.75}
                strokeDasharray={db === 0 ? undefined : '3 4'}
              />
              <text
                x={4}
                y={y - 3}
                fill="#64748B"
                fontSize={9}
                fontFamily="monospace"
              >
                {db > 0 ? `+${db}` : db} dB
              </text>
            </g>
          );
        })}

        {/* Vertical log frequency lines */}
        {GRID_FREQS.map((f) => {
          const x = freqToX(f, width);
          return (
            <g key={f}>
              <line x1={x} x2={x} y1={0} y2={height - 14} stroke="#171D29" strokeWidth={0.75} />
              <text
                x={x}
                y={height - 3}
                fill="#64748B"
                fontSize={9}
                textAnchor="middle"
                fontFamily="monospace"
              >
                {f >= 1000 ? `${f / 1000}k` : f}
              </text>
            </g>
          );
        })}

        {/* Fill under/over 0 dB */}
        <path d={areaD} fill="#F59E0B" fillOpacity={isFlat ? 0.03 : 0.14} />
        {/* Actual combined transfer curve */}
        <path
          d={pathD}
          fill="none"
          stroke={isFlat ? '#64748B' : '#F59E0B'}
          strokeWidth={2}
          strokeLinejoin="round"
        />

        {/* Active Band Markers */}
        {!eqBypass &&
          bands.map((b) => {
            if (!b.enabled) return null;
            const cx = freqToX(b.freqHz, width);
            const cy = dbToY(b.gainDb, height, rangeDb);
            const active = Math.abs(b.gainDb) >= 0.05;
            return (
              <circle
                key={b.id}
                cx={cx}
                cy={cy}
                r={active ? 4.5 : 3}
                fill={active ? '#F59E0B' : '#334155'}
                stroke="#0B0E14"
                strokeWidth={1.5}
              />
            );
          })}
      </svg>
    </div>
  );
};
