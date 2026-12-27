import React from 'react';
import { Ear, ShieldCheck, Sliders } from 'lucide-react';
import {
  assessResonanceCharacter,
  type ResonanceAuditionMode,
  type ResonanceAuditionState,
} from '../dsp/resonanceAudition';
import type { ResonancePeak } from '../dsp/types';

interface ResonanceAuditionPanelProps {
  resonances: ResonancePeak[];
  auditionState: ResonanceAuditionState;
  isPlaying: boolean;
  hasAudio: boolean;
  onChangeAudition: (next: ResonanceAuditionState) => void;
  onApproveDynamicEq: (frequencyHz: number, cutDb: number) => void;
}

export const ResonanceAuditionPanel: React.FC<ResonanceAuditionPanelProps> = ({
  resonances,
  auditionState,
  isPlaying,
  hasAudio,
  onChangeAudition,
  onApproveDynamicEq,
}) => {
  const isBypass = auditionState.mode === 'bypass' || auditionState.frequencyHz === null;

  const setModeForPeak = (
    hz: number,
    qFactor: number,
    previewCutDb: number,
    mode: ResonanceAuditionMode
  ) => {
    if (mode === 'bypass') {
      onChangeAudition({
        mode: 'bypass',
        frequencyHz: null,
        qFactor: 5.0,
        previewCutDb: -2.0,
      });
      return;
    }
    onChangeAudition({
      mode,
      frequencyHz: hz,
      qFactor,
      previewCutDb,
    });
  };

  return (
    <section className="bg-[#131720] border border-[#262D3D] rounded-lg p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-[#202736]">
        <div>
          <h2 className="text-sm font-semibold text-[#F8FAFC]">
            Dinleme Odaklı Rezonans İnceleme Yardımcısı (Otomatik Kesim Kapalı)
          </h2>
          <p className="text-xs text-[#8B97AD] mt-1 leading-relaxed max-w-3xl">
            Tespit edilen spektral tepeler otomatik olarak kesilmez ve kullanıcı onayı olmadan Dynamic EQ uygulanmaz. Önce müzikal karakter rolünü inceleyip yalnızca dinleme hattında (monitör) Solo veya -2.0 dB önizleme ile kulaktan karar verin.
          </p>
        </div>
        <div className="flex items-center gap-3 text-xs shrink-0">
          <span className="font-mono-tabular text-[#8B97AD]">
            Monitör:{' '}
            <strong className={isBypass ? 'text-[#16A34A]' : 'text-[#F59E0B]'}>
              {isBypass
                ? 'Bypass (Müdahalesiz)'
                : auditionState.mode === 'solo-band'
                  ? `Solo ${auditionState.frequencyHz} Hz`
                  : `Önizleme ${auditionState.frequencyHz} Hz (${auditionState.previewCutDb.toFixed(1)} dB)`}
            </strong>
          </span>
          {!isBypass && (
            <button
              type="button"
              onClick={() => setModeForPeak(1000, 5.0, -2.0, 'bypass')}
              className="px-3 py-1.5 rounded-md bg-[#1B2230] hover:bg-[#252E40] border border-[#F59E0B]/60 text-[#F8FAFC] text-xs font-medium cursor-pointer whitespace-nowrap"
            >
              Bypass&apos;a Dön
            </button>
          )}
        </div>
      </div>

      {resonances.length === 0 ? (
        <div className="flex items-center gap-2.5 text-xs text-[#CBD5E1] bg-[#0E1118] border border-[#222938] rounded-md px-4 py-3">
          <ShieldCheck className="w-4 h-4 text-[#16A34A] shrink-0" />
          <span>
            Final master üzerinde kritik dar-bant rezonans uyarısı tespit edilmedi; ek EQ müdahalesi gerekmiyor.
          </span>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="text-xs text-[#94A3B8] flex flex-wrap items-center gap-x-2 gap-y-1">
            <Ear className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />
            <span>
              {isPlaying
                ? 'Aktif dinleme sırasında aşağıdaki Solo / Önizleme kontrolleri anlık olarak yalnızca monitör çıkışına uygulanır (export dosyasına dokunulmaz).'
                : hasAudio
                  ? 'Karşılaştırma için alt Transport Dock üzerinden oynatmayı başlatın (Boşluk tuşu), ardından aşağıdan ilgili bandı monitörde dinleyin.'
                  : 'İnceleme için önce bir ses dosyası yükleyin.'}
            </span>
          </div>

          <div className="divide-y divide-[#1E2534] border border-[#222938] rounded-md bg-[#0E1118]">
            {resonances.map((peak) => {
              const assessment = assessResonanceCharacter(peak);
              const activeForPeak =
                !isBypass && auditionState.frequencyHz === assessment.frequencyHz;
              const isSolo = activeForPeak && auditionState.mode === 'solo-band';
              const isPreviewCut = activeForPeak && auditionState.mode === 'preview-attenuate';

              return (
                <div
                  key={`${assessment.frequencyHz}-${peak.excessDb}`}
                  className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                >
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1 text-xs">
                      <span className="font-mono-tabular font-semibold text-sm text-[#F8FAFC]">
                        {assessment.frequencyHz} Hz
                      </span>
                      <span className="font-mono-tabular text-[#D97706]">
                        +{assessment.excessDb.toFixed(1)} dB belirginlik
                      </span>
                      <span aria-hidden="true" className="text-[#475569]">·</span>
                      <span className="text-[#CBD5E1] font-medium">{assessment.musicalZone}</span>
                      <span aria-hidden="true" className="text-[#475569]">·</span>
                      <span className="text-[#16A34A]">Otomatik Kesim: Kapalı</span>
                    </div>
                    <p className="text-xs text-[#94A3B8] leading-relaxed">
                      <strong className="text-[#CBD5E1] font-medium">Müzikal rol:</strong> {assessment.characterRole}{' '}
                      <strong className="text-[#CBD5E1] font-medium">Kör kesim riski:</strong> {assessment.staticCutRisk}
                    </p>
                    <p className="text-[11px] text-[#8B97AD]">
                      {assessment.recommendedListeningCheck}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <div
                      className="inline-flex items-center p-0.5 rounded-md bg-[#131720] border border-[#262D3D]"
                      role="group"
                      aria-label={`${assessment.frequencyHz} Hz monitör inceleme modu`}
                    >
                      <button
                        type="button"
                        disabled={!hasAudio}
                        onClick={() =>
                          setModeForPeak(
                            assessment.frequencyHz,
                            assessment.conservativeQ,
                            assessment.conservativePreviewCutDb,
                            'bypass'
                          )
                        }
                        className={`px-2.5 py-1.5 rounded text-xs font-medium cursor-pointer whitespace-nowrap transition-colors ${
                          !activeForPeak
                            ? 'bg-[#20283A] text-[#F8FAFC]'
                            : 'text-[#8B97AD] hover:text-[#E6EAF2]'
                        }`}
                      >
                        Bypass
                      </button>
                      <button
                        type="button"
                        disabled={!hasAudio}
                        onClick={() =>
                          setModeForPeak(
                            assessment.frequencyHz,
                            assessment.conservativeQ,
                            assessment.conservativePreviewCutDb,
                            'solo-band'
                          )
                        }
                        className={`px-2.5 py-1.5 rounded text-xs font-medium cursor-pointer whitespace-nowrap transition-colors ${
                          isSolo
                            ? 'bg-[#F59E0B] text-[#0B0D11] font-semibold'
                            : 'text-[#8B97AD] hover:text-[#E6EAF2]'
                        }`}
                      >
                        Bandı Dinle
                      </button>
                      <button
                        type="button"
                        disabled={!hasAudio}
                        onClick={() =>
                          setModeForPeak(
                            assessment.frequencyHz,
                            assessment.conservativeQ,
                            assessment.conservativePreviewCutDb,
                            'preview-attenuate'
                          )
                        }
                        className={`px-2.5 py-1.5 rounded text-xs font-medium cursor-pointer whitespace-nowrap transition-colors ${
                          isPreviewCut
                            ? 'bg-[#38BDF8] text-[#0B0D11] font-semibold'
                            : 'text-[#8B97AD] hover:text-[#E6EAF2]'
                        }`}
                      >
                        Önizle ({assessment.conservativePreviewCutDb.toFixed(1)} dB)
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() =>
                        onApproveDynamicEq(
                          assessment.frequencyHz,
                          assessment.conservativePreviewCutDb
                        )
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#1B2230] hover:bg-[#252E40] border border-[#2D364A] text-xs font-medium text-[#E6EAF2] cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <Sliders className="w-3.5 h-3.5 text-[#F59E0B]" />
                      Onayla ve Dynamic EQ&apos;ya Aktar
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
};
