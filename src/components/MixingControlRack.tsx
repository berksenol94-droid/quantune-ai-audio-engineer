import React from 'react';
import { Power, RotateCcw, Sparkles, Play } from 'lucide-react';
import type { ABMode } from '../dsp/audioPlayer';
import {
  hasActiveMixingUserControls,
  type MixingControlsState,
  type ParametricEqBand,
} from '../dsp/studioControls';
import type { ProjectSession } from '../dsp/types';
import { EqResponseCurveSvg } from './EqResponseCurveSvg';

interface MixingControlRackProps {
  controls: MixingControlsState;
  session: ProjectSession | null;
  hasSource: boolean;
  isProcessing: boolean;
  hasPendingChanges: boolean;
  abMode: ABMode;
  loudnessMatched: boolean;
  onChange: (next: MixingControlsState) => void;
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

export const MixingControlRack: React.FC<MixingControlRackProps> = ({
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
  const hasAnyActive = hasActiveMixingUserControls(controls);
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

  const panLabel =
    Math.abs(controls.pan) < 0.01
      ? 'Merkez'
      : controls.pan < 0
        ? `L %${Math.round(Math.abs(controls.pan) * 100)}`
        : `R %${Math.round(controls.pan * 100)}`;

  return (
    <section
      aria-label="Mixing DSP Kontrol Konsolu"
      className="bg-[#131720] border border-[#262D3D] rounded-lg p-5 lg:p-6 space-y-5"
    >
      {/* Rack Header & Real A/B + Bypass + Apply Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#202736]">
        <div>
          <h2 className="text-sm font-semibold text-[#F8FAFC]">
            Profesyonel Mixing Kontrol Konsolu (Gerçek DSP)
          </h2>
          <p className="text-xs text-[#8B97AD] mt-0.5">
            Her kontrol gerçek biquad EQ, filtre, kompresör, doygunluk ve M/S matrisine bağlıdır. Orijinal dosyanız korunur.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Master Effect Bypass */}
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
            {controls.bypass ? 'Effect Bypass: AÇIK' : 'Effect Bypass'}
          </button>

          {/* Real A/B Loudness-Matched Switch */}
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
                B · İşlenmiş
              </button>
              <button
                type="button"
                onClick={onToggleLoudnessMatched}
                aria-pressed={loudnessMatched}
                title="A ve B karşılaştırmasını aynı algılanan ses seviyesinde (LUFS eşitlenmiş) yapar"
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
                ? 'Değişiklikleri Sese Uygula'
                : 'Sese Uygula'}
          </button>
        </div>
      </div>

      {/* Live Before -> After Acoustic Summary */}
      {session && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs bg-[#0E1118] border border-[#202736] rounded-md px-4 py-3">
          <div>
            <div className="text-[11px] text-[#64748B]">Integrated LUFS</div>
            <div className="font-mono-tabular text-[#F8FAFC] font-medium mt-0.5">
              {session.beforeAnalysis.integratedLufs.toFixed(1)} → {session.afterAnalysis.integratedLufs.toFixed(1)}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[#64748B]">L/R Denge</div>
            <div className="font-mono-tabular text-[#F8FAFC] font-medium mt-0.5">
              {session.afterAnalysis.lrBalanceDb >= 0 ? '+' : ''}
              {session.afterAnalysis.lrBalanceDb.toFixed(1)} dB
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[#64748B]">Kick / Bas Oranı</div>
            <div className="font-mono-tabular text-[#F8FAFC] font-medium mt-0.5">
              {session.beforeAnalysis.kickBassRatioDb.toFixed(1)} → {session.afterAnalysis.kickBassRatioDb.toFixed(1)} dB
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[#64748B]">Stereo Genişlik</div>
            <div className="font-mono-tabular text-[#F8FAFC] font-medium mt-0.5">
              %{Math.round(session.beforeAnalysis.stereoWidth)} → %{Math.round(session.afterAnalysis.stereoWidth)}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[#64748B]">Alt Faz (&lt;140 Hz)</div>
            <div className="font-mono-tabular text-[#F8FAFC] font-medium mt-0.5">
              {session.beforeAnalysis.lowEndPhaseCorrelation.toFixed(2)} → {session.afterAnalysis.lowEndPhaseCorrelation.toFixed(2)}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[#64748B]">Kontrol Durumu</div>
            <div className={`font-medium mt-0.5 ${controls.bypass ? 'text-[#D97706]' : hasAnyActive ? 'text-[#16A34A]' : 'text-[#8B97AD]'}`}>
              {controls.bypass ? 'Rack Bypass' : hasAnyActive ? 'Özel Ayar Aktif' : 'Otomatik / Nötr'}
            </div>
          </div>
        </div>
      )}

      {/* Live Mathematical EQ & Filter Curve */}
      <EqResponseCurveSvg
        sampleRate={sampleRate}
        bands={controls.parametricEq.bands}
        eqBypass={controls.bypass || controls.parametricEq.bypass}
        filters={{
          ...controls.filters,
          bypass: controls.bypass || controls.filters.bypass,
        }}
        title="Mixing Parametric EQ & HPF / LPF Frekans Yanıtı"
        rangeDb={12}
      />

      {/* 2-Column Interactive Studio Rack */}
      <div className={`grid grid-cols-1 lg:grid-cols-2 gap-4 transition-opacity ${controls.bypass ? 'opacity-55' : ''}`}>
        {/* 1. Output Stage: Volume Fader, Pan, HPF/LPF */}
        <div className="bg-[#0E1118] border border-[#222938] rounded-md p-4 space-y-4">
          <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#1C2332]">
            <h3 className="text-xs font-semibold text-[#F8FAFC]">Seviye, Pan &amp; HPF / LPF Filtreler</h3>
            <ModuleToggle
              label="HPF/LPF Filtreler"
              bypassed={controls.filters.bypass}
              onToggle={() =>
                onChange({ ...controls, filters: { ...controls.filters, bypass: !controls.filters.bypass } })
              }
            />
          </div>

          {/* Volume Fader */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <div className="flex items-center gap-2">
                <span className="text-[#CBD5E1] font-medium">Volume Fader</span>
                <button
                  type="button"
                  onClick={() => onChange({ ...controls, volumeBypass: !controls.volumeBypass })}
                  aria-pressed={!controls.volumeBypass}
                  className="text-[11px] text-[#8B97AD] hover:text-[#F8FAFC] underline cursor-pointer"
                >
                  {controls.volumeBypass ? 'Bypass' : 'Aktif'}
                </button>
              </div>
              <span className="font-mono-tabular text-[#F59E0B] font-medium">
                {controls.volumeDb >= 0 ? '+' : ''}
                {controls.volumeDb.toFixed(1)} dB
              </span>
            </div>
            <input
              type="range"
              aria-label="Mixing Volume Fader"
              min={-18}
              max={6}
              step={0.5}
              value={controls.volumeDb}
              onChange={(e) => onChange({ ...controls, volumeBypass: false, volumeDb: Number(e.target.value) })}
              className="studio-slider w-full"
            />
          </div>

          {/* Pan */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <div className="flex items-center gap-2">
                <span className="text-[#CBD5E1] font-medium">Stereo Pan (L / R)</span>
                <button
                  type="button"
                  onClick={() => onChange({ ...controls, panBypass: !controls.panBypass })}
                  aria-pressed={!controls.panBypass}
                  className="text-[11px] text-[#8B97AD] hover:text-[#F8FAFC] underline cursor-pointer"
                >
                  {controls.panBypass ? 'Bypass' : 'Aktif'}
                </button>
              </div>
              <span className="font-mono-tabular text-[#E6EAF2]">{panLabel}</span>
            </div>
            <input
              type="range"
              aria-label="Mixing Stereo Pan"
              min={-1}
              max={1}
              step={0.05}
              value={controls.pan}
              onChange={(e) => onChange({ ...controls, panBypass: false, pan: Number(e.target.value) })}
              className="studio-slider w-full"
            />
          </div>

          {/* HPF & LPF */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-[#1C2332]">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <label className="inline-flex items-center gap-1.5 text-[#CBD5E1] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={controls.filters.hpfEnabled}
                    onChange={(e) =>
                      onChange({
                        ...controls,
                        filters: {
                          ...controls.filters,
                          bypass: e.target.checked ? false : controls.filters.bypass,
                          hpfEnabled: e.target.checked,
                        },
                      })
                    }
                    className="accent-[#F59E0B]"
                  />
                  High-Pass (HPF)
                </label>
                <span className="font-mono-tabular text-[#E6EAF2]">{Math.round(controls.filters.hpfHz)} Hz</span>
              </div>
              <input
                type="range"
                aria-label="Mixing High-Pass Filter Hz"
                min={20}
                max={300}
                step={2}
                value={controls.filters.hpfHz}
                onChange={(e) =>
                  onChange({
                    ...controls,
                    filters: {
                      ...controls.filters,
                      bypass: false,
                      hpfEnabled: true,
                      hpfHz: Number(e.target.value),
                    },
                  })
                }
                className="studio-slider w-full"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <label className="inline-flex items-center gap-1.5 text-[#CBD5E1] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={controls.filters.lpfEnabled}
                    onChange={(e) =>
                      onChange({
                        ...controls,
                        filters: {
                          ...controls.filters,
                          bypass: e.target.checked ? false : controls.filters.bypass,
                          lpfEnabled: e.target.checked,
                        },
                      })
                    }
                    className="accent-[#F59E0B]"
                  />
                  Low-Pass (LPF)
                </label>
                <span className="font-mono-tabular text-[#E6EAF2]">
                  {(controls.filters.lpfHz / 1000).toFixed(1)} kHz
                </span>
              </div>
              <input
                type="range"
                aria-label="Mixing Low-Pass Filter Hz"
                min={4000}
                max={20000}
                step={250}
                value={controls.filters.lpfHz}
                onChange={(e) =>
                  onChange({
                    ...controls,
                    filters: {
                      ...controls.filters,
                      bypass: false,
                      lpfEnabled: true,
                      lpfHz: Number(e.target.value),
                    },
                  })
                }
                className="studio-slider w-full"
              />
            </div>
          </div>
        </div>

        {/* 2. 4-Band Parametric EQ */}
        <div className="bg-[#0E1118] border border-[#222938] rounded-md p-4 space-y-3">
          <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#1C2332]">
            <h3 className="text-xs font-semibold text-[#F8FAFC]">Parametric EQ (4 Bant)</h3>
            <ModuleToggle
              label="Mixing Parametric EQ"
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
                    aria-label={`${band.label} Frekans`}
                    min={idx === 0 ? 35 : idx === 1 ? 150 : idx === 2 ? 900 : 5000}
                    max={idx === 0 ? 180 : idx === 1 ? 800 : idx === 2 ? 6000 : 16000}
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
                    aria-label={`${band.label} Kazanç`}
                    min={-9}
                    max={9}
                    step={0.5}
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
                    aria-label={`${band.label} Q`}
                    min={0.4}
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

        {/* 3. Multiband Compression */}
        <div className="bg-[#0E1118] border border-[#222938] rounded-md p-4 space-y-3">
          <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#1C2332]">
            <h3 className="text-xs font-semibold text-[#F8FAFC]">Multiband Compression (3 Bant)</h3>
            <ModuleToggle
              label="Mixing Multiband Compression"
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
                aria-label="Mixing Multiband Ratio"
                min={1}
                max={6}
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
                <span className="text-[#8B97AD]">Makeup Gain</span>
                <span className="font-mono-tabular text-[#E6EAF2]">+{controls.multibandComp.makeupDb.toFixed(1)} dB</span>
              </div>
              <input
                type="range"
                aria-label="Mixing Multiband Makeup"
                min={0}
                max={6}
                step={0.5}
                value={controls.multibandComp.makeupDb}
                onChange={(e) =>
                  onChange({
                    ...controls,
                    multibandComp: { ...controls.multibandComp, bypass: false, makeupDb: Number(e.target.value) },
                  })
                }
                className="studio-slider w-full"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2.5 text-xs pt-1">
            {(
              [
                ['lowThresholdDb', 'Low Thr (<200 Hz)'],
                ['midThresholdDb', 'Mid Thr'],
                ['highThresholdDb', 'High Thr (>3.4k)'],
              ] as const
            ).map(([field, label]) => (
              <div key={field} className="space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-[#8B97AD] truncate">{label}</span>
                  <span className="font-mono-tabular text-[#CBD5E1]">{controls.multibandComp[field]} dB</span>
                </div>
                <input
                  type="range"
                  aria-label={`Mixing ${label}`}
                  min={-36}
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

        {/* 4. Saturation */}
        <div className="bg-[#0E1118] border border-[#222938] rounded-md p-4 space-y-3">
          <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#1C2332]">
            <h3 className="text-xs font-semibold text-[#F8FAFC]">Analog Saturation</h3>
            <ModuleToggle
              label="Mixing Saturation"
              bypassed={controls.saturation.bypass}
              onToggle={() =>
                onChange({
                  ...controls,
                  saturation: { ...controls.saturation, bypass: !controls.saturation.bypass },
                })
              }
            />
          </div>

          <div className="grid grid-cols-2 gap-4 text-xs">
            <div className="space-y-1.5">
              <div className="flex justify-between">
                <span className="text-[#8B97AD]">Harmonik Drive</span>
                <span className="font-mono-tabular text-[#F59E0B]">%{Math.round(controls.saturation.drivePct)}</span>
              </div>
              <input
                type="range"
                aria-label="Mixing Saturation Drive"
                min={0}
                max={100}
                step={2}
                value={controls.saturation.drivePct}
                onChange={(e) =>
                  onChange({
                    ...controls,
                    saturation: { ...controls.saturation, bypass: false, drivePct: Number(e.target.value) },
                  })
                }
                className="studio-slider w-full"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex justify-between">
                <span className="text-[#8B97AD]">Dry / Wet Mix</span>
                <span className="font-mono-tabular text-[#E6EAF2]">%{Math.round(controls.saturation.mixPct)}</span>
              </div>
              <input
                type="range"
                aria-label="Mixing Saturation Mix"
                min={0}
                max={100}
                step={5}
                value={controls.saturation.mixPct}
                onChange={(e) =>
                  onChange({
                    ...controls,
                    saturation: { ...controls.saturation, bypass: false, mixPct: Number(e.target.value) },
                  })
                }
                className="studio-slider w-full"
              />
            </div>
          </div>
          <p className="text-[11px] text-[#64748B]">
            Kazanç telafili yumuşak harmonik doygunluk — ses yüksekliğini yapay sıçratmadan analog sıcaklık ekler.
          </p>
        </div>

        {/* 5. Stereo Width */}
        <div className="bg-[#0E1118] border border-[#222938] rounded-md p-4 space-y-3">
          <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#1C2332]">
            <h3 className="text-xs font-semibold text-[#F8FAFC]">Stereo Width &amp; Mono Bass</h3>
            <ModuleToggle
              label="Mixing Stereo Width"
              bypassed={controls.stereoWidth.bypass}
              onToggle={() =>
                onChange({
                  ...controls,
                  stereoWidth: { ...controls.stereoWidth, bypass: !controls.stereoWidth.bypass },
                })
              }
            />
          </div>

          <div className="grid grid-cols-2 gap-4 text-xs">
            <div className="space-y-1.5">
              <div className="flex justify-between">
                <span className="text-[#8B97AD]">Stereo Genişlik</span>
                <span className="font-mono-tabular text-[#F59E0B]">%{Math.round(controls.stereoWidth.widthPct)}</span>
              </div>
              <input
                type="range"
                aria-label="Mixing Stereo Width"
                min={0}
                max={180}
                step={2}
                value={controls.stereoWidth.widthPct}
                onChange={(e) =>
                  onChange({
                    ...controls,
                    stereoWidth: { ...controls.stereoWidth, bypass: false, widthPct: Number(e.target.value) },
                  })
                }
                className="studio-slider w-full"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex justify-between">
                <span className="text-[#8B97AD]">Mono Bass Altı</span>
                <span className="font-mono-tabular text-[#E6EAF2]">
                  {controls.stereoWidth.monoBassHz < 20 ? 'Kapalı' : `<${Math.round(controls.stereoWidth.monoBassHz)} Hz`}
                </span>
              </div>
              <input
                type="range"
                aria-label="Mixing Mono Bass Hz"
                min={0}
                max={220}
                step={10}
                value={controls.stereoWidth.monoBassHz}
                onChange={(e) =>
                  onChange({
                    ...controls,
                    stereoWidth: { ...controls.stereoWidth, bypass: false, monoBassHz: Number(e.target.value) },
                  })
                }
                className="studio-slider w-full"
              />
            </div>
          </div>
        </div>

        {/* 6. Mid/Side Processing */}
        <div className="bg-[#0E1118] border border-[#222938] rounded-md p-4 space-y-3">
          <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#1C2332]">
            <h3 className="text-xs font-semibold text-[#F8FAFC]">Mid / Side Processing</h3>
            <ModuleToggle
              label="Mixing Mid/Side"
              bypassed={controls.midSide.bypass}
              onToggle={() =>
                onChange({
                  ...controls,
                  midSide: { ...controls.midSide, bypass: !controls.midSide.bypass },
                })
              }
            />
          </div>

          <div className="grid grid-cols-2 gap-3 text-xs">
            <div className="space-y-1">
              <div className="flex justify-between">
                <span className="text-[#8B97AD]">Mid Gain</span>
                <span className="font-mono-tabular text-[#E6EAF2]">
                  {controls.midSide.midGainDb >= 0 ? '+' : ''}
                  {controls.midSide.midGainDb.toFixed(1)} dB
                </span>
              </div>
              <input
                type="range"
                aria-label="Mid Channel Gain"
                min={-6}
                max={6}
                step={0.5}
                value={controls.midSide.midGainDb}
                onChange={(e) =>
                  onChange({
                    ...controls,
                    midSide: { ...controls.midSide, bypass: false, midGainDb: Number(e.target.value) },
                  })
                }
                className="studio-slider w-full"
              />
            </div>

            <div className="space-y-1">
              <div className="flex justify-between">
                <span className="text-[#8B97AD]">Side Gain</span>
                <span className="font-mono-tabular text-[#E6EAF2]">
                  {controls.midSide.sideGainDb >= 0 ? '+' : ''}
                  {controls.midSide.sideGainDb.toFixed(1)} dB
                </span>
              </div>
              <input
                type="range"
                aria-label="Side Channel Gain"
                min={-6}
                max={6}
                step={0.5}
                value={controls.midSide.sideGainDb}
                onChange={(e) =>
                  onChange({
                    ...controls,
                    midSide: { ...controls.midSide, bypass: false, sideGainDb: Number(e.target.value) },
                  })
                }
                className="studio-slider w-full"
              />
            </div>

            <div className="space-y-1">
              <div className="flex justify-between">
                <span className="text-[#8B97AD]">Mid Netlik ({Math.round(controls.midSide.midEqHz)} Hz)</span>
                <span className="font-mono-tabular text-[#F59E0B]">
                  {controls.midSide.midEqDb >= 0 ? '+' : ''}
                  {controls.midSide.midEqDb.toFixed(1)} dB
                </span>
              </div>
              <input
                type="range"
                aria-label="Mid Clarity EQ"
                min={-6}
                max={6}
                step={0.5}
                value={controls.midSide.midEqDb}
                onChange={(e) =>
                  onChange({
                    ...controls,
                    midSide: { ...controls.midSide, bypass: false, midEqDb: Number(e.target.value) },
                  })
                }
                className="studio-slider w-full"
              />
            </div>

            <div className="space-y-1">
              <div className="flex justify-between">
                <span className="text-[#8B97AD]">Side HPF</span>
                <span className="font-mono-tabular text-[#E6EAF2]">
                  {controls.midSide.sideHpfHz < 20 ? 'Kapalı' : `${Math.round(controls.midSide.sideHpfHz)} Hz`}
                </span>
              </div>
              <input
                type="range"
                aria-label="Side Channel HPF"
                min={0}
                max={300}
                step={10}
                value={controls.midSide.sideHpfHz}
                onChange={(e) =>
                  onChange({
                    ...controls,
                    midSide: { ...controls.midSide, bypass: false, sideHpfHz: Number(e.target.value) },
                  })
                }
                className="studio-slider w-full"
              />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
