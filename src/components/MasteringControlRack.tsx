import React from 'react';
import { Play, Power, RotateCcw, Sparkles } from 'lucide-react';
import type { ABMode } from '../dsp/audioPlayer';
import {
  hasActiveMasteringUserControls,
  type MasteringControlsState,
  type ParametricEqBand,
} from '../dsp/studioControls';
import type { ProjectSession } from '../dsp/types';
import { EqResponseCurveSvg } from './EqResponseCurveSvg';

interface MasteringControlRackProps {
  controls: MasteringControlsState;
  session: ProjectSession | null;
  hasSource: boolean;
  isProcessing: boolean;
  hasPendingChanges: boolean;
  abMode: ABMode;
  loudnessMatched: boolean;
  onChange: (next: MasteringControlsState) => void;
  onApply: () => void;
  onReset: () => void;
  onLoadSuggested: () => void;
  onSetAbMode: (mode: ABMode) => void;
  onToggleLoudnessMatched: () => void;
}

function ModuleToggle({
  label,
  bypassed,
  onToggle,
}: {
  label: string;
  bypassed: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={!bypassed}
      aria-label={`${label} ${bypassed ? 'aktif et' : 'bypass et'}`}
      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded border text-[11px] font-medium cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
        bypassed
          ? 'bg-[#0B0E14] border-[#262D3D] text-[#64748B] hover:text-[#CBD5E1]'
          : 'bg-[#16A34A]/15 border-[#16A34A]/45 text-[#4ADE80]'
      }`}
    >
      <Power className="w-3 h-3" aria-hidden="true" />
      {bypassed ? 'Bypass' : 'Aktif'}
    </button>
  );
}

export const MasteringControlRack: React.FC<MasteringControlRackProps> = ({
  controls,
  session,
  hasSource,
  isProcessing,
  hasPendingChanges,
  abMode,
  loudnessMatched,
  onChange,
  onApply,
  onReset,
  onLoadSuggested,
  onSetAbMode,
  onToggleLoudnessMatched,
}) => {
  const hasAnyActive = hasActiveMasteringUserControls(controls);
  const sampleRate = session?.sampleRate ?? 44100;

  const updateBand = (index: number, patch: Partial<ParametricEqBand>) => {
    const nextBands = controls.parametricEq.bands.map((b, i) =>
      i === index ? { ...b, ...patch } : b
    );
    onChange({
      ...controls,
      parametricEq: { ...controls.parametricEq, bands: nextBands },
    });
  };

  return (
    <section
      aria-label="Mastering DSP Kontrol Konsolu"
      className="bg-[#131720] border border-[#262D3D] rounded-lg p-5 lg:p-6 space-y-5"
    >
      {/* Rack Header & Real A/B + Bypass + Apply Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#202736]">
        <div>
          <h2 className="text-sm font-semibold text-[#F8FAFC]">
            Profesyonel Mastering Kontrol Konsolu (Gerçek DSP)
          </h2>
          <p className="text-xs text-[#8B97AD] mt-0.5">
            Parametric EQ, Dynamic EQ, Multiband, De-Esser, Harmonic Saturation, Transient, Stereo/Mono ve 4x True Peak Limiter.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onChange({ ...controls, bypass: !controls.bypass })}
            aria-pressed={controls.bypass}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border text-xs font-medium cursor-pointer whitespace-nowrap ${
              controls.bypass
                ? 'bg-[#D97706]/15 border-[#D97706] text-[#FDE68A]'
                : 'bg-[#0E1118] border-[#2B3448] text-[#CBD5E1] hover:border-[#475569]'
            }`}
          >
            <Power className="w-3.5 h-3.5" aria-hidden="true" />
            {controls.bypass ? 'Master Bypass: AÇIK' : 'Master Bypass'}
          </button>

          {session && (
            <div className="inline-flex items-center bg-[#0B0E14] border border-[#262D3D] rounded-md p-0.5 text-xs">
              <button
                type="button"
                onClick={() => onSetAbMode('original')}
                aria-pressed={abMode === 'original'}
                className={`px-2.5 py-1 rounded text-[11px] font-medium cursor-pointer whitespace-nowrap ${
                  abMode === 'original' ? 'bg-[#262F42] text-[#F8FAFC]' : 'text-[#8B97AD] hover:text-[#E6EAF2]'
                }`}
              >
                A · Orijinal
              </button>
              <button
                type="button"
                onClick={() => onSetAbMode('processed')}
                aria-pressed={abMode === 'processed'}
                className={`px-2.5 py-1 rounded text-[11px] font-semibold cursor-pointer whitespace-nowrap ${
                  abMode === 'processed' ? 'bg-[#F59E0B] text-[#0B0D11]' : 'text-[#8B97AD] hover:text-[#E6EAF2]'
                }`}
              >
                B · Master
              </button>
              <button
                type="button"
                onClick={onToggleLoudnessMatched}
                aria-pressed={loudnessMatched}
                className={`px-2 py-1 rounded text-[11px] font-medium cursor-pointer whitespace-nowrap ml-0.5 ${
                  loudnessMatched ? 'text-[#38BDF8]' : 'text-[#64748B] hover:text-[#CBD5E1]'
                }`}
              >
                Eşit Seviye
              </button>
            </div>
          )}

          {session && (
            <button
              type="button"
              onClick={onLoadSuggested}
              disabled={isProcessing}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#171E2C] hover:bg-[#20293B] border border-[#2E384E] text-xs font-medium text-[#E6EAF2] cursor-pointer whitespace-nowrap"
            >
              <Sparkles className="w-3.5 h-3.5 text-[#F59E0B]" aria-hidden="true" />
              Analizden Öner
            </button>
          )}

          <button
            type="button"
            onClick={onReset}
            disabled={isProcessing}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[#0E1118] hover:bg-[#181E2B] border border-[#262D3D] text-xs text-[#94A3B8] hover:text-[#E6EAF2] cursor-pointer whitespace-nowrap"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
            Nötr
          </button>

          <button
            type="button"
            disabled={!hasSource || isProcessing}
            onClick={onApply}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors ${
              hasPendingChanges
                ? 'bg-[#F59E0B] hover:bg-[#D97706] text-[#0B0D11]'
                : 'bg-[#1D2535] hover:bg-[#273247] text-[#F8FAFC] border border-[#34425C]'
            } disabled:opacity-40 disabled:cursor-not-allowed`}
          >
            <Play className="w-3.5 h-3.5" aria-hidden="true" />
            {isProcessing
              ? 'İşleniyor…'
              : hasPendingChanges
                ? "Master'a Uygula"
                : 'Sese Uygula'}
          </button>
        </div>
      </div>

      {/* Live Before -> After Mastering Metrics */}
      {session && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs bg-[#0E1118] border border-[#202736] rounded-md px-4 py-3">
          <div>
            <div className="text-[11px] text-[#64748B]">Integrated LUFS</div>
            <div className="font-mono-tabular text-[#F8FAFC] font-medium mt-0.5">
              {session.beforeAnalysis.integratedLufs.toFixed(1)} → {session.afterAnalysis.integratedLufs.toFixed(1)}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[#64748B]">4x True Peak</div>
            <div className="font-mono-tabular text-[#F59E0B] font-medium mt-0.5">
              {session.afterAnalysis.truePeakDbtp.toFixed(2)} dBTP
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[#64748B]">Dinamik Aralık</div>
            <div className="font-mono-tabular text-[#F8FAFC] font-medium mt-0.5">
              DR {session.beforeAnalysis.dynamicRangeDr.toFixed(1)} → {session.afterAnalysis.dynamicRangeDr.toFixed(1)}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[#64748B]">Faz / Mono</div>
            <div className="font-mono-tabular text-[#F8FAFC] font-medium mt-0.5">
              {session.afterAnalysis.phaseCorrelation.toFixed(2)} · {session.afterAnalysis.monoCompatibility}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[#64748B]">Transient Punch</div>
            <div className="font-mono-tabular text-[#F8FAFC] font-medium mt-0.5">
              {session.beforeAnalysis.transientPunchScore} → {session.afterAnalysis.transientPunchScore}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[#64748B]">Mastering Modu</div>
            <div className={`font-medium mt-0.5 ${controls.bypass ? 'text-[#D97706]' : hasAnyActive ? 'text-[#16A34A]' : 'text-[#8B97AD]'}`}>
              {controls.bypass ? 'Master Bypass' : hasAnyActive ? 'Özel Ayar Aktif' : 'Otomatik / Nötr'}
            </div>
          </div>
        </div>
      )}

      {/* Live Mathematical Mastering EQ Curve */}
      <EqResponseCurveSvg
        sampleRate={sampleRate}
        bands={controls.parametricEq.bands}
        eqBypass={controls.bypass || controls.parametricEq.bypass}
        title="Mastering Parametric EQ Frekans Yanıtı"
        rangeDb={8}
      />

      {/* 2-Column Mastering Rack */}
      <div className={`grid grid-cols-1 lg:grid-cols-2 gap-4 transition-opacity ${controls.bypass ? 'opacity-55' : ''}`}>
        {/* 1. Mastering Parametric EQ */}
        <div className="bg-[#0E1118] border border-[#222938] rounded-md p-4 space-y-3">
          <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#1C2332]">
            <h3 className="text-xs font-semibold text-[#F8FAFC]">Mastering Parametric EQ (4 Bant)</h3>
            <ModuleToggle
              label="Mastering Parametric EQ"
              bypassed={controls.parametricEq.bypass}
              onToggle={() =>
                onChange({
                  ...controls,
                  parametricEq: { ...controls.parametricEq, bypass: !controls.parametricEq.bypass },
                })
              }
            />
          </div>

          <div className="space-y-2.5">
            {controls.parametricEq.bands.map((band, idx) => (
              <div key={band.id} className="grid grid-cols-12 gap-2 items-center text-xs">
                <label className="col-span-3 inline-flex items-center gap-1.5 text-[#CBD5E1] cursor-pointer truncate">
                  <input
                    type="checkbox"
                    checked={band.enabled}
                    onChange={(e) => updateBand(idx, { enabled: e.target.checked })}
                    className="accent-[#F59E0B]"
                  />
                  <span className="truncate">{band.label}</span>
                </label>
                <div className="col-span-3">
                  <input
                    type="range"
                    aria-label={`Mastering ${band.label} Frekans`}
                    min={idx === 0 ? 30 : idx === 1 ? 140 : idx === 2 ? 1200 : 6000}
                    max={idx === 0 ? 150 : idx === 1 ? 750 : idx === 2 ? 6500 : 16000}
                    step={idx === 3 ? 250 : idx === 2 ? 50 : 5}
                    value={band.freqHz}
                    onChange={(e) => updateBand(idx, { freqHz: Number(e.target.value) })}
                    className="studio-slider w-full"
                  />
                  <div className="font-mono-tabular text-[10px] text-[#64748B] text-center">
                    {band.freqHz >= 1000 ? `${(band.freqHz / 1000).toFixed(1)}k` : `${Math.round(band.freqHz)} Hz`}
                  </div>
                </div>
                <div className="col-span-4">
                  <input
                    type="range"
                    aria-label={`Mastering ${band.label} Kazanç`}
                    min={-6}
                    max={6}
                    step={0.2}
                    value={band.gainDb}
                    onChange={(e) =>
                      updateBand(idx, { enabled: true, gainDb: Number(e.target.value) })
                    }
                    className="studio-slider w-full"
                  />
                  <div className="font-mono-tabular text-[10px] text-[#F59E0B] text-center">
                    {band.gainDb >= 0 ? '+' : ''}
                    {band.gainDb.toFixed(1)} dB
                  </div>
                </div>
                <div className="col-span-2">
                  <input
                    type="range"
                    aria-label={`Mastering ${band.label} Q`}
                    min={0.5}
                    max={5.0}
                    step={0.1}
                    value={band.q}
                    onChange={(e) => updateBand(idx, { q: Number(e.target.value) })}
                    className="studio-slider w-full"
                  />
                  <div className="font-mono-tabular text-[10px] text-[#64748B] text-center">
                    Q {band.q.toFixed(1)}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* 2. Transparent Limiter & 4x True Peak Control */}
        <div className="bg-[#0E1118] border border-[#222938] rounded-md p-4 space-y-3">
          <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#1C2332]">
            <h3 className="text-xs font-semibold text-[#F8FAFC]">Transparent Limiter &amp; True Peak</h3>
            <ModuleToggle
              label="Transparent Limiter"
              bypassed={controls.limiter.bypass}
              onToggle={() =>
                onChange({
                  ...controls,
                  limiter: { ...controls.limiter, bypass: !controls.limiter.bypass },
                })
              }
            />
          </div>

          <div className="space-y-3 text-xs">
            <div className="space-y-1">
              <div className="flex justify-between">
                <span className="text-[#8B97AD]">Limiter Input Drive</span>
                <span className="font-mono-tabular text-[#E6EAF2]">
                  {controls.limiter.inputGainDb >= 0 ? '+' : ''}
                  {controls.limiter.inputGainDb.toFixed(1)} dB
                </span>
              </div>
              <input
                type="range"
                aria-label="Limiter Input Drive"
                min={-4}
                max={8}
                step={0.2}
                value={controls.limiter.inputGainDb}
                onChange={(e) =>
                  onChange({
                    ...controls,
                    limiter: { ...controls.limiter, bypass: false, inputGainDb: Number(e.target.value) },
                  })
                }
                className="studio-slider w-full"
              />
            </div>

            <div className="space-y-1">
              <div className="flex justify-between">
                <span className="text-[#8B97AD]">True Peak Tavanı (4x Oversampling)</span>
                <span className="font-mono-tabular text-[#F59E0B] font-semibold">
                  {controls.limiter.ceilingDbtp.toFixed(1)} dBTP
                </span>
              </div>
              <input
                type="range"
                aria-label="True Peak Ceiling dBTP"
                min={-3.0}
                max={-0.3}
                step={0.1}
                value={controls.limiter.ceilingDbtp}
                onChange={(e) =>
                  onChange({
                    ...controls,
                    limiter: { ...controls.limiter, bypass: false, ceilingDbtp: Number(e.target.value) },
                  })
                }
                className="studio-slider w-full"
              />
            </div>
            <p className="text-[11px] text-[#64748B]">
              3 ms lookahead şeffaf brickwall limiter + 4x Catmull-Rom True Peak doğrulaması. Varsayılan streaming tavanı -1.2 dBTP.
            </p>
          </div>
        </div>

        {/* 3. Dynamic EQ */}
        <div className="bg-[#0E1118] border border-[#222938] rounded-md p-4 space-y-3">
          <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#1C2332]">
            <h3 className="text-xs font-semibold text-[#F8FAFC]">Dynamic EQ</h3>
            <ModuleToggle
              label="Dynamic EQ"
              bypassed={controls.dynamicEq.bypass}
              onToggle={() =>
                onChange({
                  ...controls,
                  dynamicEq: { ...controls.dynamicEq, bypass: !controls.dynamicEq.bypass },
                })
              }
            />
          </div>

          <div className="grid grid-cols-2 gap-3 text-xs">
            <div className="space-y-1">
              <div className="flex justify-between">
                <span className="text-[#8B97AD]">Hedef Frekans</span>
                <span className="font-mono-tabular text-[#E6EAF2]">{Math.round(controls.dynamicEq.freqHz)} Hz</span>
              </div>
              <input
                type="range"
                aria-label="Dynamic EQ Frequency"
                min={100}
                max={10000}
                step={50}
                value={controls.dynamicEq.freqHz}
                onChange={(e) =>
                  onChange({
                    ...controls,
                    dynamicEq: { ...controls.dynamicEq, bypass: false, freqHz: Number(e.target.value) },
                  })
                }
                className="studio-slider w-full"
              />
            </div>

            <div className="space-y-1">
              <div className="flex justify-between">
                <span className="text-[#8B97AD]">Maks Dinamik Kesim</span>
                <span className="font-mono-tabular text-[#F59E0B]">-{controls.dynamicEq.maxCutDb.toFixed(1)} dB</span>
              </div>
              <input
                type="range"
                aria-label="Dynamic EQ Max Cut"
                min={0}
                max={6}
                step={0.2}
                value={controls.dynamicEq.maxCutDb}
                onChange={(e) =>
                  onChange({
                    ...controls,
                    dynamicEq: { ...controls.dynamicEq, bypass: false, maxCutDb: Number(e.target.value) },
                  })
                }
                className="studio-slider w-full"
              />
            </div>

            <div className="space-y-1">
              <div className="flex justify-between">
                <span className="text-[#8B97AD]">Eşik (Threshold)</span>
                <span className="font-mono-tabular text-[#CBD5E1]">{controls.dynamicEq.thresholdDb} dB</span>
              </div>
              <input
                type="range"
                aria-label="Dynamic EQ Threshold"
                min={-36}
                max={-6}
                step={1}
                value={controls.dynamicEq.thresholdDb}
                onChange={(e) =>
                  onChange({
                    ...controls,
                    dynamicEq: { ...controls.dynamicEq, bypass: false, thresholdDb: Number(e.target.value) },
                  })
                }
                className="studio-slider w-full"
              />
            </div>

            <div className="space-y-1">
              <div className="flex justify-between">
                <span className="text-[#8B97AD]">Bant Darlığı (Q)</span>
                <span className="font-mono-tabular text-[#CBD5E1]">{controls.dynamicEq.q.toFixed(1)}</span>
              </div>
              <input
                type="range"
                aria-label="Dynamic EQ Q"
                min={0.8}
                max={6.0}
                step={0.2}
                value={controls.dynamicEq.q}
                onChange={(e) =>
                  onChange({
                    ...controls,
                    dynamicEq: { ...controls.dynamicEq, bypass: false, q: Number(e.target.value) },
                  })
                }
                className="studio-slider w-full"
              />
            </div>
          </div>
        </div>

        {/* 4. De-Esser */}
        <div className="bg-[#0E1118] border border-[#222938] rounded-md p-4 space-y-3">
          <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#1C2332]">
            <h3 className="text-xs font-semibold text-[#F8FAFC]">De-Esser (Vokal Sibilans Kontrolü)</h3>
            <ModuleToggle
              label="Mastering De-Esser"
              bypassed={controls.deEsser.bypass}
              onToggle={() =>
                onChange({
                  ...controls,
                  deEsser: { ...controls.deEsser, bypass: !controls.deEsser.bypass },
                })
              }
            />
          </div>

          <div className="grid grid-cols-3 gap-3 text-xs">
            <div className="space-y-1">
              <div className="flex justify-between">
                <span className="text-[#8B97AD]">Frekans</span>
                <span className="font-mono-tabular text-[#E6EAF2]">{(controls.deEsser.freqHz / 1000).toFixed(1)}k</span>
              </div>
              <input
                type="range"
                aria-label="De-Esser Frequency"
                min={4500}
                max={9500}
                step={100}
                value={controls.deEsser.freqHz}
                onChange={(e) =>
                  onChange({
                    ...controls,
                    deEsser: { ...controls.deEsser, bypass: false, freqHz: Number(e.target.value) },
                  })
                }
                className="studio-slider w-full"
              />
            </div>

            <div className="space-y-1">
              <div className="flex justify-between">
                <span className="text-[#8B97AD]">Eşik</span>
                <span className="font-mono-tabular text-[#CBD5E1]">{controls.deEsser.thresholdDb} dB</span>
              </div>
              <input
                type="range"
                aria-label="De-Esser Threshold"
                min={-36}
                max={-8}
                step={1}
                value={controls.deEsser.thresholdDb}
                onChange={(e) =>
                  onChange({
                    ...controls,
                    deEsser: { ...controls.deEsser, bypass: false, thresholdDb: Number(e.target.value) },
                  })
                }
                className="studio-slider w-full"
              />
            </div>

            <div className="space-y-1">
              <div className="flex justify-between">
                <span className="text-[#8B97AD]">Maks Azaltma</span>
                <span className="font-mono-tabular text-[#F59E0B]">-{controls.deEsser.maxReductionDb.toFixed(1)} dB</span>
              </div>
              <input
                type="range"
                aria-label="De-Esser Max Reduction"
                min={0}
                max={8}
                step={0.2}
                value={controls.deEsser.maxReductionDb}
                onChange={(e) =>
                  onChange({
                    ...controls,
                    deEsser: { ...controls.deEsser, bypass: false, maxReductionDb: Number(e.target.value) },
                  })
                }
                className="studio-slider w-full"
              />
            </div>
          </div>
        </div>

        {/* 5. Multiband Compressor */}
        <div className="bg-[#0E1118] border border-[#222938] rounded-md p-4 space-y-3">
          <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#1C2332]">
            <h3 className="text-xs font-semibold text-[#F8FAFC]">Multiband Compressor (Paralel)</h3>
            <ModuleToggle
              label="Mastering Multiband Compressor"
              bypassed={controls.multibandComp.bypass}
              onToggle={() =>
                onChange({
                  ...controls,
                  multibandComp: { ...controls.multibandComp, bypass: !controls.multibandComp.bypass },
                })
              }
            />
          </div>

          <div className="grid grid-cols-2 gap-3 text-xs">
            <div className="space-y-1">
              <div className="flex justify-between">
                <span className="text-[#8B97AD]">Oran (Ratio)</span>
                <span className="font-mono-tabular text-[#E6EAF2]">{controls.multibandComp.ratio.toFixed(1)}:1</span>
              </div>
              <input
                type="range"
                aria-label="Mastering Multiband Ratio"
                min={1}
                max={4}
                step={0.1}
                value={controls.multibandComp.ratio}
                onChange={(e) =>
                  onChange({
                    ...controls,
                    multibandComp: { ...controls.multibandComp, bypass: false, ratio: Number(e.target.value) },
                  })
                }
                className="studio-slider w-full"
              />
            </div>

            <div className="space-y-1">
              <div className="flex justify-between">
                <span className="text-[#8B97AD]">Paralel Mix</span>
                <span className="font-mono-tabular text-[#F59E0B]">%{Math.round(controls.multibandComp.mixPct)}</span>
              </div>
              <input
                type="range"
                aria-label="Mastering Multiband Mix"
                min={0}
                max={100}
                step={5}
                value={controls.multibandComp.mixPct}
                onChange={(e) =>
                  onChange({
                    ...controls,
                    multibandComp: { ...controls.multibandComp, bypass: false, mixPct: Number(e.target.value) },
                  })
                }
                className="studio-slider w-full"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2.5 text-xs">
            {(
              [
                ['lowThresholdDb', 'Low Thr'],
                ['midThresholdDb', 'Mid Thr'],
                ['highThresholdDb', 'High Thr'],
              ] as const
            ).map(([field, label]) => (
              <div key={field} className="space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-[#8B97AD]">{label}</span>
                  <span className="font-mono-tabular text-[#CBD5E1]">{controls.multibandComp[field]} dB</span>
                </div>
                <input
                  type="range"
                  aria-label={`Mastering ${label}`}
                  min={-32}
                  max={-6}
                  step={1}
                  value={controls.multibandComp[field]}
                  onChange={(e) =>
                    onChange({
                      ...controls,
                      multibandComp: {
                        ...controls.multibandComp,
                        bypass: false,
                        [field]: Number(e.target.value),
                      },
                    })
                  }
                  className="studio-slider w-full"
                />
              </div>
            ))}
          </div>
        </div>

        {/* 6. Harmonic Saturation */}
        <div className="bg-[#0E1118] border border-[#222938] rounded-md p-4 space-y-3">
          <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#1C2332]">
            <h3 className="text-xs font-semibold text-[#F8FAFC]">Harmonic Saturation</h3>
            <ModuleToggle
              label="Mastering Harmonic Saturation"
              bypassed={controls.harmonicSaturation.bypass}
              onToggle={() =>
                onChange({
                  ...controls,
                  harmonicSaturation: {
                    ...controls.harmonicSaturation,
                    bypass: !controls.harmonicSaturation.bypass,
                  },
                })
              }
            />
          </div>

          <div className="grid grid-cols-2 gap-4 text-xs">
            <div className="space-y-1.5">
              <div className="flex justify-between">
                <span className="text-[#8B97AD]">Tape / Tube Drive</span>
                <span className="font-mono-tabular text-[#F59E0B]">%{Math.round(controls.harmonicSaturation.drivePct)}</span>
              </div>
              <input
                type="range"
                aria-label="Mastering Saturation Drive"
                min={0}
                max={100}
                step={2}
                value={controls.harmonicSaturation.drivePct}
                onChange={(e) =>
                  onChange({
                    ...controls,
                    harmonicSaturation: {
                      ...controls.harmonicSaturation,
                      bypass: false,
                      drivePct: Number(e.target.value),
                    },
                  })
                }
                className="studio-slider w-full"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex justify-between">
                <span className="text-[#8B97AD]">Dry / Wet Mix</span>
                <span className="font-mono-tabular text-[#E6EAF2]">%{Math.round(controls.harmonicSaturation.mixPct)}</span>
              </div>
              <input
                type="range"
                aria-label="Mastering Saturation Mix"
                min={0}
                max={100}
                step={5}
                value={controls.harmonicSaturation.mixPct}
                onChange={(e) =>
                  onChange({
                    ...controls,
                    harmonicSaturation: {
                      ...controls.harmonicSaturation,
                      bypass: false,
                      mixPct: Number(e.target.value),
                    },
                  })
                }
                className="studio-slider w-full"
              />
            </div>
          </div>
        </div>

        {/* 7. Transient Control */}
        <div className="bg-[#0E1118] border border-[#222938] rounded-md p-4 space-y-3">
          <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#1C2332]">
            <h3 className="text-xs font-semibold text-[#F8FAFC]">Transient Control (Groove &amp; Darbe)</h3>
            <ModuleToggle
              label="Transient Control"
              bypassed={controls.transientControl.bypass}
              onToggle={() =>
                onChange({
                  ...controls,
                  transientControl: {
                    ...controls.transientControl,
                    bypass: !controls.transientControl.bypass,
                  },
                })
              }
            />
          </div>

          <div className="grid grid-cols-2 gap-4 text-xs">
            <div className="space-y-1.5">
              <div className="flex justify-between">
                <span className="text-[#8B97AD]">Attack (Vuruş)</span>
                <span className="font-mono-tabular text-[#F59E0B]">
                  {controls.transientControl.attackPct >= 0 ? '+' : ''}
                  {Math.round(controls.transientControl.attackPct)}%
                </span>
              </div>
              <input
                type="range"
                aria-label="Transient Attack"
                min={-50}
                max={50}
                step={2}
                value={controls.transientControl.attackPct}
                onChange={(e) =>
                  onChange({
                    ...controls,
                    transientControl: {
                      ...controls.transientControl,
                      bypass: false,
                      attackPct: Number(e.target.value),
                    },
                  })
                }
                className="studio-slider w-full"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex justify-between">
                <span className="text-[#8B97AD]">Sustain (Uzama)</span>
                <span className="font-mono-tabular text-[#E6EAF2]">
                  {controls.transientControl.sustainPct >= 0 ? '+' : ''}
                  {Math.round(controls.transientControl.sustainPct)}%
                </span>
              </div>
              <input
                type="range"
                aria-label="Transient Sustain"
                min={-50}
                max={50}
                step={2}
                value={controls.transientControl.sustainPct}
                onChange={(e) =>
                  onChange({
                    ...controls,
                    transientControl: {
                      ...controls.transientControl,
                      bypass: false,
                      sustainPct: Number(e.target.value),
                    },
                  })
                }
                className="studio-slider w-full"
              />
            </div>
          </div>
        </div>

        {/* 8. Stereo & Mono Compatibility */}
        <div className="bg-[#0E1118] border border-[#222938] rounded-md p-4 space-y-3">
          <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#1C2332]">
            <h3 className="text-xs font-semibold text-[#F8FAFC]">Stereo &amp; Mono Uyumluluğu</h3>
            <ModuleToggle
              label="Mastering Stereo Control"
              bypassed={controls.stereoControl.bypass}
              onToggle={() =>
                onChange({
                  ...controls,
                  stereoControl: { ...controls.stereoControl, bypass: !controls.stereoControl.bypass },
                })
              }
            />
          </div>

          <div className="grid grid-cols-2 gap-4 text-xs">
            <div className="space-y-1.5">
              <div className="flex justify-between">
                <span className="text-[#8B97AD]">Stereo Genişlik</span>
                <span className="font-mono-tabular text-[#F59E0B]">%{Math.round(controls.stereoControl.widthPct)}</span>
              </div>
              <input
                type="range"
                aria-label="Mastering Stereo Width"
                min={50}
                max={140}
                step={2}
                value={controls.stereoControl.widthPct}
                onChange={(e) =>
                  onChange({
                    ...controls,
                    stereoControl: {
                      ...controls.stereoControl,
                      bypass: false,
                      widthPct: Number(e.target.value),
                    },
                  })
                }
                className="studio-slider w-full"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex justify-between">
                <span className="text-[#8B97AD]">Mono Bass Altı</span>
                <span className="font-mono-tabular text-[#E6EAF2]">
                  {controls.stereoControl.monoBassHz < 20 ? 'Kapalı' : `<${Math.round(controls.stereoControl.monoBassHz)} Hz`}
                </span>
              </div>
              <input
                type="range"
                aria-label="Mastering Mono Bass Hz"
                min={0}
                max={220}
                step={10}
                value={controls.stereoControl.monoBassHz}
                onChange={(e) =>
                  onChange({
                    ...controls,
                    stereoControl: {
                      ...controls.stereoControl,
                      bypass: false,
                      monoBassHz: Number(e.target.value),
                    },
                  })
                }
                className="studio-slider w-full"
              />
            </div>
          </div>

          <label className="inline-flex items-center gap-2 text-xs text-[#CBD5E1] cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={controls.stereoControl.monoCheckSafe}
              onChange={(e) =>
                onChange({
                  ...controls,
                  stereoControl: { ...controls.stereoControl, monoCheckSafe: e.target.checked },
                })
              }
              className="accent-[#F59E0B]"
            />
            Otomatik Mono Faz Koruması (genişletmede faz çöküşünü engeller)
          </label>
        </div>
      </div>
    </section>
  );
};
