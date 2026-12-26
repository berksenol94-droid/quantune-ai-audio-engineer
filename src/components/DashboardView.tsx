import React, { useRef } from 'react';
import {
  CheckCircle2,
  Download,
  Pause,
  Play,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Upload,
  Volume2,
  Zap,
} from 'lucide-react';
import type { ABMode } from '../dsp/audioPlayer';
import { DEMO_TRACK_PRESETS } from '../dsp/synthesizer';
import type {
  AnalysisReport,
  PipelineStep,
  ProjectSession,
  StereoBuffer,
} from '../dsp/types';
import { SpectrumCanvas, WaveformCanvas } from './WaveformSpectrumCanvas';

interface DashboardViewProps {
  fileName: string | null;
  sourceFormat: string;
  sourceOrigin: 'user' | 'synthetic';
  sourceBuffer: StereoBuffer | null;
  processedBuffer: StereoBuffer | null;
  previewAnalysis: AnalysisReport | null;
  session: ProjectSession | null;
  pipelineSteps: PipelineStep[];
  isProcessing: boolean;
  abMode: ABMode;
  loudnessMatched: boolean;
  isPlaying: boolean;
  currentTime: number;
  exportBusy: string | null;
  onFileUpload: (file: File) => void;
  onSelectDemo: (presetId: string) => void;
  onRunPipeline: () => void;
  onTogglePlay: () => void;
  onSetAbMode: (mode: ABMode) => void;
  onToggleLoudnessMatched: () => void;
  onSeek: (sec: number) => void;
  onExportWav: () => void;
  onExportMp3: () => void;
  onExportFlac: () => void;
  onOpenSection: (section: string) => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  fileName,
  sourceFormat,
  sourceOrigin,
  sourceBuffer,
  processedBuffer,
  previewAnalysis,
  session,
  pipelineSteps,
  isProcessing,
  abMode,
  loudnessMatched,
  isPlaying,
  currentTime,
  exportBusy,
  onFileUpload,
  onSelectDemo,
  onRunPipeline,
  onTogglePlay,
  onSetAbMode,
  onToggleLoudnessMatched,
  onSeek,
  onExportWav,
  onExportMp3,
  onExportFlac,
  onOpenSection,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const doneSteps = pipelineSteps.filter((s) => s.status === 'done' || s.status === 'rolled_back').length;
  const progressPct = Math.round((doneSteps / Math.max(1, pipelineSteps.length)) * 100);
  const activeStep = pipelineSteps.find((s) => s.status === 'running');

  const before = session?.beforeAnalysis ?? previewAnalysis;
  const after = session?.afterAnalysis ?? null;

  const formatTime = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${s.toString().padStart(2, '0')}`;
  };

  return (
    <div className="space-y-6">
      {/* Hero Action Row: Audio Import + One-Click ANALYZE & IMPROVE */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <div className="lg:col-span-7 bg-[#131720] border border-[#262D3D] rounded-lg p-6 flex flex-col justify-between gap-5">
          <div>
            <p className="text-xs font-medium text-[#94A3B8] mb-1.5">
              Tek Tıkla Otomatik Ses Mühendisliği · Non-Destructive SHA-256 Çalışma Alanı
            </p>
            <h1 className="text-2xl lg:text-3xl font-semibold text-[#F8FAFC] tracking-tight">
              Müziğinizi yükleyin, profesyonel analiz ve mastering zincirini tek tuşla başlatın.
            </h1>
            <p className="text-sm text-[#94A3B8] mt-2 max-w-2xl leading-relaxed">
              Sistem parçanızı 24 teknik ölçütle tarar, yalnızca gereken onarımları uygular, türüne özel mixing ve mastering gerçekleştirir, bağımsız kalite kontrol onayından sonra nihai WAV / MP3 / FLAC çıktılarını üretir.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <input
              ref={fileInputRef}
              type="file"
              accept=".wav,.mp3,.flac,audio/*"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onFileUpload(file);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={onRunPipeline}
              disabled={!sourceBuffer || isProcessing}
              className="inline-flex items-center justify-center gap-2.5 px-6 py-3.5 rounded-md bg-[#F59E0B] hover:bg-[#D97706] disabled:bg-[#2A3142] disabled:text-[#64748B] text-[#0B0D11] font-display font-semibold text-sm tracking-wide transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Zap className="w-4 h-4" />
              {isProcessing ? 'İŞLENİYOR…' : 'ANALYZE & IMPROVE'}
            </button>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={isProcessing}
              className="inline-flex items-center gap-2 px-4 py-3.5 rounded-md bg-[#1B2230] hover:bg-[#242D3F] border border-[#303A4F] text-[#E6EAF2] text-sm font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Upload className="w-4 h-4 text-[#94A3B8]" />
              Ses Dosyası Yükle (WAV / MP3 / FLAC)
            </button>
          </div>

          {/* Quick synthetic test tracks — strictly for testing, user audio always runs directly */}
          <div className="border-t border-[#202736] pt-4">
            <div className="flex items-center justify-between mb-2.5">
              <span className="text-xs font-medium text-[#94A3B8]">
                Sentetik Test Parçaları (Yalnızca Test Amaçlı · Kendi Dosyanızı Yukarıdan Yükleyin)
              </span>
              <button
                type="button"
                onClick={() => onOpenSection('import')}
                className="text-xs text-[#F59E0B] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
              >
                Multitrack / Detaylı Yükleme
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {DEMO_TRACK_PRESETS.map((preset) => {
                const isSelected = fileName === `${preset.title}.wav`;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={isProcessing}
                    onClick={() => onSelectDemo(preset.id)}
                    className={`text-left px-3 py-2.5 rounded-md border transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-[#1D2434] border-[#F59E0B] text-[#F8FAFC]'
                        : 'bg-[#0E1118] border-[#222938] hover:border-[#364157] text-[#CBD5E1]'
                    }`}
                  >
                    <div className="text-xs font-semibold truncate">{preset.title}</div>
                    <div className="text-[11px] text-[#8B97AD] truncate mt-0.5">{preset.subtitle}</div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Right Panel: Live 12-Step Orchestrator Progress & Source Integrity */}
        <div className="lg:col-span-5 bg-[#131720] border border-[#262D3D] rounded-lg p-6 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2 mb-3">
              <h2 className="text-sm font-semibold text-[#F8FAFC]">Otomasyon Orkestratörü (12 Aşama)</h2>
              <span className="font-mono-tabular text-xs text-[#F59E0B]">{progressPct}%</span>
            </div>

            <div className="w-full h-1.5 bg-[#1E2432] rounded-full overflow-hidden mb-3">
              <div
                className="h-full bg-[#F59E0B] transition-all duration-200"
                style={{ width: `${progressPct}%` }}
              />
            </div>

            <p className="text-xs text-[#94A3B8] mb-4 min-h-[18px]">
              {activeStep
                ? `${activeStep.index}/12 · ${activeStep.detail}`
                : session
                  ? `Tamamlandı (${(session.totalProcessingMs / 1000).toFixed(2)} sn) · ${session.qcReport.overallStatus}`
                  : sourceBuffer
                    ? `Hazır (${sourceOrigin === 'user' ? 'Kullanıcı Dosyası' : 'Sentetik Test Sinyali'}): ${fileName} (${sourceFormat.toUpperCase()} · ${(sourceBuffer.sampleRate / 1000).toFixed(1)} kHz)`
                    : 'Başlamak için bir ses dosyası yükleyin veya test parçası seçin.'}
            </p>

            <ol className="space-y-0.5">
              {pipelineSteps.map((step) => {
                const stateLabel =
                  step.status === 'done'
                    ? 'Tamam'
                    : step.status === 'running'
                      ? 'Çalışıyor'
                      : step.status === 'rolled_back'
                        ? 'Geri Alındı'
                        : step.status === 'error'
                          ? 'Hata'
                          : 'Bekliyor';
                const stateColor =
                  step.status === 'done'
                    ? 'text-[#16A34A]'
                    : step.status === 'running'
                      ? 'text-[#F59E0B]'
                      : step.status === 'rolled_back'
                        ? 'text-[#D97706]'
                        : step.status === 'error'
                          ? 'text-[#DC2626]'
                          : 'text-[#64748B]';

                return (
                  <li
                    key={step.index}
                    className="py-1 border-b border-[#1B212E] last:border-b-0 text-xs"
                  >
                    <div className="flex items-baseline justify-between gap-3">
                      <div className="min-w-0 truncate">
                        <span className="font-mono-tabular text-[#64748B] mr-2">
                          {String(step.index).padStart(2, '0')}.
                        </span>
                        <span className={step.status === 'pending' ? 'text-[#7C889F]' : 'text-[#E6EAF2]'}>
                          {step.title}
                        </span>
                      </div>
                      <span className={`font-mono-tabular text-[11px] whitespace-nowrap shrink-0 ${stateColor}`}>
                        {stateLabel}
                      </span>
                    </div>
                    {step.status === 'error' && step.errorInfo && (
                      <div className="mt-1.5 p-2 rounded bg-[#DC2626]/10 border border-[#DC2626]/35 text-[11px] space-y-1">
                        <div className="text-[#FECACA] font-medium">
                          Fonksiyon: <span className="font-mono-tabular">{step.errorInfo.failedFunction}</span>
                        </div>
                        <div className="text-[#FCA5A5]">{step.errorInfo.errorMessage}</div>
                        <details className="text-[#94A3B8]">
                          <summary className="cursor-pointer hover:text-[#E6EAF2]">Stack Trace Görüntüle</summary>
                          <pre className="mt-1 p-1.5 rounded bg-[#0B0D11] text-[10px] overflow-x-auto whitespace-pre-wrap font-mono-tabular text-[#CBD5E1]">
                            {step.errorInfo.stackTrace}
                          </pre>
                        </details>
                      </div>
                    )}
                  </li>
                );
              })}
            </ol>
          </div>

          {session && (
            <div className="mt-4 pt-3 border-t border-[#202736] space-y-1.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#8B97AD] truncate">
                  Run: <span className="font-mono-tabular text-[#CBD5E1]">{session.runId}</span> · Kaynak SHA-256:{' '}
                  <span className="font-mono-tabular text-[#CBD5E1]">{session.sha256.slice(0, 12)}…</span>
                </span>
                <span
                  className={`inline-flex items-center gap-1.5 font-medium whitespace-nowrap shrink-0 ${
                    session.qcReport.approved ? 'text-[#16A34A]' : 'text-[#DC2626]'
                  }`}
                >
                  {session.qcReport.approved ? (
                    <ShieldCheck className="w-3.5 h-3.5" />
                  ) : (
                    <ShieldAlert className="w-3.5 h-3.5" />
                  )}
                  {session.qcReport.overallStatus}
                </span>
              </div>
              {session.finalMasterVerification && (
                <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[11px] text-[#8B97AD] font-mono-tabular">
                  <span>
                    WAV {session.finalMasterVerification.bitDepth}b/{session.finalMasterVerification.sampleRate / 1000}kHz
                    {session.finalMasterVerification.postExportComparison && (
                      <>
                        {' '}· ΔLUFS {session.finalMasterVerification.postExportComparison.lufsDeltaLu >= 0 ? '+' : ''}
                        {session.finalMasterVerification.postExportComparison.lufsDeltaLu.toFixed(2)}
                        {' '}· ΔTP {session.finalMasterVerification.postExportComparison.truePeakDeltaDb >= 0 ? '+' : ''}
                        {session.finalMasterVerification.postExportComparison.truePeakDeltaDb.toFixed(2)}
                      </>
                    )}{' '}
                    · SHA-256:{' '}
                    <span className="text-[#CBD5E1]">{session.finalMasterVerification.wavSha256.slice(0, 12)}…</span>
                  </span>
                  {session.finalMasterVerification.diskVerified && (
                    <span className="text-[#16A34A] font-sans font-medium whitespace-nowrap">
                      Disk Geri Okuma Doğrulandı
                    </span>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      {/* Before / After A/B Player & Waveform + Spectrum Visualizers */}
      <section className="bg-[#131720] border border-[#262D3D] rounded-lg p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onTogglePlay}
              disabled={!sourceBuffer}
              aria-label={isPlaying ? 'Oynatmayı Duraklat' : 'Oynat'}
              className="inline-flex items-center justify-center w-10 h-10 rounded-md bg-[#F59E0B] hover:bg-[#D97706] disabled:bg-[#232A39] disabled:text-[#64748B] text-[#0B0D11] transition-colors cursor-pointer shrink-0"
            >
              {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
            </button>

            <button
              type="button"
              onClick={() => onSeek(0)}
              disabled={!sourceBuffer}
              aria-label="Başa Sar"
              className="inline-flex items-center justify-center w-9 h-9 rounded-md bg-[#1B2230] hover:bg-[#252E40] disabled:opacity-40 border border-[#2D364A] text-[#CBD5E1] transition-colors cursor-pointer shrink-0"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>

            <div className="text-xs font-mono-tabular text-[#CBD5E1]">
              {formatTime(currentTime)} <span className="text-[#64748B]">/</span>{' '}
              {formatTime(sourceBuffer?.duration ?? 0)}
            </div>
          </div>

          {/* Interactive A/B Segmented Switch + Loudness Matching */}
          <div className="flex flex-wrap items-center gap-3">
            <div className="inline-flex items-center p-1 bg-[#0E1118] border border-[#262D3D] rounded-md">
              <button
                type="button"
                onClick={() => onSetAbMode('original')}
                disabled={!sourceBuffer}
                className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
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
                disabled={!processedBuffer}
                className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  abMode === 'processed' && processedBuffer
                    ? 'bg-[#F59E0B] text-[#0B0D11] font-semibold'
                    : 'text-[#8B97AD] hover:text-[#E6EAF2] disabled:opacity-40'
                }`}
              >
                B · İşlenmiş Master
              </button>
            </div>

            <button
              type="button"
              onClick={onToggleLoudnessMatched}
              disabled={!processedBuffer}
              aria-pressed={loudnessMatched}
              className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                loudnessMatched
                  ? 'bg-[#1A2332] border-[#3B82F6]/60 text-[#93C5FD]'
                  : 'bg-[#0E1118] border-[#262D3D] text-[#8B97AD]'
              } disabled:opacity-40`}
            >
              <Volume2 className="w-3.5 h-3.5" />
              Eşit Seviye A/B: {loudnessMatched ? 'Açık' : 'Kapalı'}
              {loudnessMatched && session && (
                <span className="font-mono-tabular text-[11px] text-[#CBD5E1] ml-1">
                  ({session.afterAnalysis.integratedLufs - session.beforeAnalysis.integratedLufs >= 0 ? '-' : '+'}
                  {Math.abs(session.afterAnalysis.integratedLufs - session.beforeAnalysis.integratedLufs).toFixed(1)} dB)
                </span>
              )}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
          <div className="xl:col-span-7 space-y-2">
            <div className="flex items-center justify-between text-xs text-[#8B97AD]">
              <span>Dalga Formu ({abMode === 'processed' && processedBuffer ? 'İşlenmiş Master' : 'Orijinal Sinyal'})</span>
              <span>
                {abMode === 'processed' && processedBuffer
                  ? 'Amber: Master · Gri: Orijinal referans'
                  : 'Kırmızı çizgiler = Dijital clipping'}
              </span>
            </div>
            <WaveformCanvas
              original={sourceBuffer}
              processed={processedBuffer}
              activeMode={abMode}
              currentTime={currentTime}
              duration={sourceBuffer?.duration ?? 0}
              onSeek={onSeek}
            />
          </div>

          <div className="xl:col-span-5 space-y-2">
            <div className="flex items-center justify-between text-xs text-[#8B97AD]">
              <span>Spektral Denge (20 Hz – 20 kHz)</span>
              <span className="font-mono-tabular">
                <span className="text-[#94A3B8]">Gri: Önce</span> · <span className="text-[#F59E0B]">Amber: Sonra</span>
              </span>
            </div>
            <SpectrumCanvas before={before} after={after} heightClass="h-36" />
          </div>
        </div>
      </section>

      {/* Key Before / After Engineering Metrics Strip */}
      <section className="bg-[#131720] border border-[#262D3D] rounded-lg p-6">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-[#202736]">
          <div>
            <h2 className="text-sm font-semibold text-[#F8FAFC]">
              Önce / Sonra Mühendislik Özeti
              {session?.finalMeasurementsSource === 'exported-wav' && (
                <span className="ml-2 text-[11px] font-normal text-[#16A34A]">
                  · Final ölçümler export edilen 24-bit WAV dosyasından yeniden ölçüldü
                </span>
              )}
            </h2>
            <p className="text-xs text-[#8B97AD] mt-0.5">
              {session
                ? `${session.beforeAnalysis.genreLabel} (%${session.beforeAnalysis.genreConfidence}) · Profil: ${session.masteringProfile.name} · ${session.beforeAnalysis.bpm} BPM · ${session.beforeAnalysis.musicalKey} · Karakter Koruma %${session.characterPreservationPct}`
                : before
                  ? `Ön Tarama (${sourceOrigin === 'user' ? 'Kullanıcı Dosyası' : 'Sentetik Test'}): ${before.genreLabel} (%${before.genreConfidence}) · ${before.bpm} BPM · ${before.musicalKey} · ${before.issues.length} sorun tespit edildi`
                  : 'Karşılaştırma verileri parça yüklendiğinde hesaplanır.'}
            </p>
          </div>
          {session && (
            <button
              type="button"
              onClick={() => onOpenSection('qc')}
              className="text-xs text-[#F59E0B] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
            >
              Bağımsız Kalite Kontrol Raporu →
            </button>
          )}
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-6 pt-4">
          {[
            {
              label: 'Integrated LUFS',
              beforeVal: before ? `${before.integratedLufs.toFixed(1)} LUFS` : '—',
              afterVal: after ? `${after.integratedLufs.toFixed(1)} LUFS` : '—',
            },
            {
              label: 'True Peak',
              beforeVal: before ? `${before.truePeakDbtp.toFixed(2)} dBTP` : '—',
              afterVal: after ? `${after.truePeakDbtp.toFixed(2)} dBTP` : '—',
            },
            {
              label: 'Clipping',
              beforeVal: before ? `${before.clippedSamples} smp` : '—',
              afterVal: after ? `${after.clippedSamples} smp` : '—',
            },
            {
              label: 'Faz Korelasyonu',
              beforeVal: before ? before.phaseCorrelation.toFixed(2) : '—',
              afterVal: after ? after.phaseCorrelation.toFixed(2) : '—',
            },
            {
              label: 'Dinamik Aralık',
              beforeVal: before ? `DR ${before.dynamicRangeDr.toFixed(1)}` : '—',
              afterVal: after ? `DR ${after.dynamicRangeDr.toFixed(1)}` : '—',
            },
            {
              label: 'Stereo Genişlik',
              beforeVal: before ? `%${before.stereoWidth.toFixed(0)}` : '—',
              afterVal: after ? `%${after.stereoWidth.toFixed(0)}` : '—',
            },
          ].map((m) => (
            <div key={m.label} className="space-y-1">
              <div className="text-xs text-[#8B97AD]">{m.label}</div>
              <div className="font-mono-tabular text-xs text-[#94A3B8]">Önce: {m.beforeVal}</div>
              <div className="font-mono-tabular text-base font-semibold text-[#F8FAFC]">
                {after ? m.afterVal : 'Bekliyor'}
              </div>
            </div>
          ))}
        </div>

        {/* Direct Export Bar — ONLY presents approved download options when post-export WAV QC & SHA-256 pass */}
        {session && processedBuffer && (
          session.qcReport.approved &&
          session.sourceIntegrityVerified &&
          session.finalMasterVerification?.postExportAnalysisVerified ? (
            <div className="mt-6 pt-5 border-t border-[#202736] flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-2 text-xs text-[#CBD5E1]">
                <CheckCircle2 className="w-4 h-4 text-[#16A34A] shrink-0" />
                <span>{session.qcReport.summary}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={Boolean(exportBusy)}
                  onClick={onExportWav}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-[#F59E0B] hover:bg-[#D97706] text-[#0B0D11] text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5" />
                  {exportBusy === 'wav' ? 'Hazırlanıyor…' : 'WAV 24-bit / 48 kHz'}
                </button>
                <button
                  type="button"
                  disabled={Boolean(exportBusy)}
                  onClick={onExportMp3}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-[#1B2230] hover:bg-[#252E40] border border-[#303A4F] text-[#E6EAF2] text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5" />
                  {exportBusy === 'mp3' ? 'FFmpeg…' : 'MP3 320 kbps'}
                </button>
                <button
                  type="button"
                  disabled={Boolean(exportBusy)}
                  onClick={onExportFlac}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-[#1B2230] hover:bg-[#252E40] border border-[#303A4F] text-[#E6EAF2] text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5" />
                  {exportBusy === 'flac' ? 'FFmpeg…' : 'FLAC Lossless'}
                </button>
              </div>
            </div>
          ) : (
            <div className="mt-6 pt-5 border-t border-[#202736] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3 bg-[#DC2626]/10 border border-[#DC2626]/35 rounded-md px-4 py-3 text-xs">
                <div className="flex items-start gap-2.5 text-[#FCA5A5]">
                  <ShieldAlert className="w-4 h-4 text-[#DC2626] shrink-0 mt-0.5" />
                  <div>
                    <div className="font-semibold text-[#FECACA]">
                      Dışa Aktarım Engellendi — {session.qcReport.failedChecks.length} Zorunlu Kalite Kontrolü Başarısız
                    </div>
                    <p className="text-[#FCA5A5] mt-0.5">
                      Başarısız QC varken WAV, MP3 ve FLAC çıktıları onaylanmış master olarak sunulmaz. Orijinal dosyanız korunmuştur.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onOpenSection('qc')}
                  className="px-3 py-1.5 rounded bg-[#1B2230] hover:bg-[#252E40] border border-[#3B4861] text-[#F8FAFC] text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Başarısız QC Nedenini İncele
                </button>
              </div>
              <div className="divide-y divide-[#251E24] bg-[#0E1118] border border-[#2C2026] rounded-md px-4">
                {session.qcReport.failedChecks.map((fc) => (
                  <div key={fc.id} className="py-2.5 text-xs space-y-0.5">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="font-semibold text-[#FCA5A5]">{fc.metric}</span>
                      <span className="font-mono-tabular text-[#94A3B8]">
                        Ölçüm: <strong className="text-[#F8FAFC]">{fc.afterValue}</strong> · Kabul Eşiği: <strong className="text-[#F59E0B]">{fc.threshold}</strong>
                      </span>
                    </div>
                    <div className="text-[#CBD5E1]">{fc.note}</div>
                  </div>
                ))}
              </div>
            </div>
          )
        )}
      </section>
    </div>
  );
};
