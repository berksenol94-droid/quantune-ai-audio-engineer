import React, { useRef } from 'react';
import { FileAudio, Layers, Trash2, Upload } from 'lucide-react';
import type { ABMode } from '../dsp/audioPlayer';
import type { AnalysisReport, ProjectSession, StemRole, StemTrack, StereoBuffer } from '../dsp/types';
import {
  StudioEmptyState,
  StudioPageHeader,
  StudioTechnicalDetails,
} from './StudioPrimitives';
import { SpectrumCanvas, WaveformCanvas } from './WaveformSpectrumCanvas';
import {
  EightBandSpectrumPanel,
  RealMusicAcceptancePanel,
  SevenAxisFindingsPanel,
  StereoVectorscopePanel,
} from './AcousticVisualPanels';

interface AudioImportViewProps {
  fileName: string | null;
  sourceFormat: string;
  sourceOrigin: 'user' | 'synthetic';
  sourceSha256: string | null;
  sourceBuffer: StereoBuffer | null;
  stems: StemTrack[];
  onFileUpload: (file: File) => void;
  onAddStem: (file: File, role: StemRole) => void;
  onUpdateStem: (id: string, patch: Partial<StemTrack>) => void;
  onRemoveStem: (id: string) => void;
}

export const AudioImportView: React.FC<AudioImportViewProps> = ({
  fileName,
  sourceFormat,
  sourceOrigin,
  sourceSha256,
  sourceBuffer,
  stems,
  onFileUpload,
  onAddStem,
  onUpdateStem,
  onRemoveStem,
}) => {
  const masterInputRef = useRef<HTMLInputElement | null>(null);
  const stemInputRef = useRef<HTMLInputElement | null>(null);
  const pendingRoleRef = useRef<StemRole>('drums');

  const triggerStemUpload = (role: StemRole) => {
    pendingRoleRef.current = role;
    stemInputRef.current?.click();
  };

  return (
    <div className="space-y-6">
      <section className="bg-[#131720] border border-[#262D3D] rounded-lg p-6">
        <StudioPageHeader
          title="Audio Import & Kaynak Güvenliği"
          description="Stereo master veya multitrack kanallarınızı yükleyin. Orijinal dosyanız asla değiştirilmez; yerel SHA-256 doğrulamalı izole tamponda işlenir."
          meta={
            <>
              <span>Desteklenen Formatlar: WAV · MP3 · FLAC</span>
              <span aria-hidden="true">·</span>
              <span>Non-Destructive Yerel İşleme</span>
            </>
          }
          actions={
            <button
              type="button"
              onClick={() => masterInputRef.current?.click()}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-md bg-[#F59E0B] hover:bg-[#D97706] text-[#0B0D11] text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0"
            >
              <Upload className="w-4 h-4" />
              Stereo Dosya Seç
            </button>
          }
        />

        <input
          ref={masterInputRef}
          type="file"
          accept=".wav,.mp3,.flac,audio/*"
          aria-label="Ana stereo ses dosyası seç (WAV, MP3 veya FLAC)"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) onFileUpload(file);
            e.target.value = '';
          }}
        />

        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const file = e.dataTransfer.files?.[0];
            if (file) onFileUpload(file);
          }}
          className="mt-5 border border-dashed border-[#344058] rounded-lg p-8 text-center bg-[#0E1118]"
        >
          <FileAudio className="w-8 h-8 text-[#F59E0B] mx-auto mb-3" />
          <p className="text-sm font-medium text-[#E6EAF2]">
            {fileName
              ? `Aktif Kaynak (${sourceOrigin === 'user' ? 'Kullanıcı Dosyası' : 'Sentetik Test Sinyali'}): ${fileName}`
              : 'Ses dosyanızı buraya sürükleyin (WAV / MP3 / FLAC)'}
          </p>
          {sourceBuffer ? (
            <div className="mt-2 text-xs text-[#8B97AD] font-mono-tabular space-y-1">
              <div>
                Format: {sourceFormat.toUpperCase()} · {(sourceBuffer.sampleRate / 1000).toFixed(1)} kHz Stereo ·{' '}
                {sourceBuffer.duration.toFixed(2)} sn · {(sourceBuffer.left.length).toLocaleString('tr-TR')} frame
              </div>
              {sourceSha256 && <div>SHA-256: {sourceSha256}</div>}
            </div>
          ) : (
            <p className="text-xs text-[#6B778D] mt-1">
              Tüm DSP işlemleri yerel olarak tarayıcınızda çalışır; harici sunucuya veya ücretli API&apos;ye yüklenmez.
            </p>
          )}
        </div>
      </section>

      {/* Multitrack Stem Loader */}
      <section className="bg-[#131720] border border-[#262D3D] rounded-lg p-6">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-[#202736]">
          <div className="flex items-center gap-2.5">
            <Layers className="w-4 h-4 text-[#F59E0B]" />
            <div>
              <h2 className="text-sm font-semibold text-[#F8FAFC]">Multitrack Stem Yükleyici (Opsiyonel)</h2>
              <p className="text-xs text-[#8B97AD]">
                Birden fazla kanal yüklendiğinde Mixing Engine her kanalı rolüne göre ayrı EQ, pan ve seviye ile işler.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {(['drums', 'bass', 'vocals', 'synths'] as StemRole[]).map((role) => (
              <button
                key={role}
                type="button"
                onClick={() => triggerStemUpload(role)}
                className="px-3 py-1.5 rounded-md bg-[#1B2230] hover:bg-[#252E40] border border-[#2D364A] text-xs font-medium text-[#E6EAF2] capitalize cursor-pointer whitespace-nowrap shrink-0"
              >
                + {role}
              </button>
            ))}
          </div>
        </div>

        <input
          ref={stemInputRef}
          type="file"
          accept=".wav,.mp3,.flac,audio/*"
          aria-label="Multitrack stem ses dosyası seç"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) onAddStem(file, pendingRoleRef.current);
            e.target.value = '';
          }}
        />

        {stems.length === 0 ? (
          <p className="text-xs text-[#6B778D] pt-4">
            Şu anda tek stereo dosya modundasınız. Kanal bazlı multitrack mikslemek için yukarıdan Drums, Bass, Vocals veya Synths stem dosyaları ekleyebilirsiniz.
          </p>
        ) : (
          <div className="divide-y divide-[#1E2534] mt-3">
            {stems.map((stem) => (
              <div key={stem.id} className="py-3 flex flex-wrap items-center justify-between gap-4 text-xs">
                <div className="min-w-[160px]">
                  <div className="font-semibold text-[#F8FAFC]">{stem.name}</div>
                  <div className="text-[#8B97AD] capitalize">Rol: {stem.role}</div>
                </div>
                <div className="flex items-center gap-4">
                  <label className="flex items-center gap-2 text-[#94A3B8]">
                    Gain
                    <input
                      type="range"
                      min={-12}
                      max={6}
                      step={0.5}
                      value={stem.gainDb}
                      onChange={(e) => onUpdateStem(stem.id, { gainDb: Number(e.target.value) })}
                      className="studio-slider w-24"
                    />
                    <span className="font-mono-tabular w-12 text-right text-[#E6EAF2]">
                      {stem.gainDb > 0 ? '+' : ''}{stem.gainDb.toFixed(1)} dB
                    </span>
                  </label>
                  <label className="flex items-center gap-2 text-[#94A3B8]">
                    Pan
                    <input
                      type="range"
                      min={-1}
                      max={1}
                      step={0.05}
                      value={stem.pan}
                      onChange={(e) => onUpdateStem(stem.id, { pan: Number(e.target.value) })}
                      className="studio-slider w-20"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => onUpdateStem(stem.id, { muted: !stem.muted })}
                    className={`px-2.5 py-1 rounded border text-[11px] font-medium cursor-pointer ${
                      stem.muted
                        ? 'bg-[#DC2626]/20 border-[#DC2626] text-[#FCA5A5]'
                        : 'bg-[#1B2230] border-[#2D364A] text-[#94A3B8]'
                    }`}
                  >
                    Mute
                  </button>
                  <button
                    type="button"
                    onClick={() => onRemoveStem(stem.id)}
                    aria-label={`${stem.name} kanalını kaldır`}
                    className="p-1.5 text-[#8B97AD] hover:text-[#DC2626] cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};

interface AnalysisViewProps {
  before: AnalysisReport | null;
  after: AnalysisReport | null;
  session: ProjectSession | null;
  sourceBuffer: StereoBuffer | null;
  processedBuffer: StereoBuffer | null;
  sourceOrigin: 'user' | 'synthetic';
  fileName: string | null;
  sourceFileSha256: string | null;
  sourcePcmSha256: string | null;
  abMode: ABMode;
  currentTime: number;
  isProcessing: boolean;
  onSeek: (timeSec: number) => void;
  onFileUpload: (file: File) => void;
  onRunPipeline: () => void;
  onOpenDashboard: () => void;
}

export const AnalysisView: React.FC<AnalysisViewProps> = ({
  before,
  after,
  session,
  sourceBuffer,
  processedBuffer,
  sourceOrigin,
  fileName,
  sourceFileSha256,
  sourcePcmSha256,
  abMode,
  currentTime,
  isProcessing,
  onSeek,
  onFileUpload,
  onRunPipeline,
  onOpenDashboard,
}) => {
  if (!before) {
    return (
      <div className="space-y-6">
        <section className="bg-[#131720] border border-[#262D3D] rounded-lg p-6">
          <StudioPageHeader
            title="Profesyonel Audio Analysis Engine"
            description="24 noktalı akustik analiz, gerçek dalga formu & FFT spektrum görselleştirmesi, stereo faz analizi ve 7 boyutlu teşhis."
          />
          <StudioEmptyState
            title="Henüz analiz edilecek ses dosyası yüklenmedi"
            description="Dashboard üzerinden veya aşağıdaki Gerçek Müzik Kabul Testi alanından bir WAV, MP3 veya FLAC dosyası yüklediğinizde dalga formu, spektrum ve 7 boyutlu analiz otomatik hesaplanır."
            actionLabel="Dashboard'a Git ve Ses Yükle"
            onAction={onOpenDashboard}
          />
        </section>

        <RealMusicAcceptancePanel
          sourceOrigin={sourceOrigin}
          fileName={fileName}
          sourceFileSha256={sourceFileSha256}
          sourcePcmSha256={sourcePcmSha256}
          before={null}
          session={null}
          isProcessing={isProcessing}
          onFileUpload={onFileUpload}
          onRunPipeline={onRunPipeline}
        />
      </div>
    );
  }

  const rows: { label: string; beforeVal: string; afterVal: string }[] = [
    { label: 'Müzik Türü (Genre Recognition)', beforeVal: `${before.genreLabel} (%${before.genreConfidence})`, afterVal: after ? `${after.genreLabel}` : '—' },
    { label: 'Tempo (BPM Detection)', beforeVal: `${before.bpm} BPM`, afterVal: after ? `${after.bpm} BPM` : '—' },
    { label: 'Müzikal Ton (Key Detection)', beforeVal: before.musicalKey, afterVal: after ? after.musicalKey : '—' },
    { label: 'Vokal Tespiti (Vocal Detection)', beforeVal: `${before.vocalDetected ? 'Algılandı' : 'Enstrümantal'} (%${before.vocalPresence})`, afterVal: after ? `%${after.vocalPresence}` : '—' },
    { label: 'Enstrüman Profili', beforeVal: before.instruments.join(', '), afterVal: after ? after.instruments.join(', ') : '—' },
    { label: 'Spektral Denge Puanı', beforeVal: `${before.spectralBalanceScore} / 100`, afterVal: after ? `${after.spectralBalanceScore} / 100` : '—' },
    { label: 'Spektral Ağırlık Merkezi (Centroid)', beforeVal: `${before.spectralCentroidHz} Hz`, afterVal: after ? `${after.spectralCentroidHz} Hz` : '—' },
    { label: 'Kick & Bass Oranı (Sub vs Bass)', beforeVal: `${before.kickBassRatioDb > 0 ? '+' : ''}${before.kickBassRatioDb} dB`, afterVal: after ? `${after.kickBassRatioDb > 0 ? '+' : ''}${after.kickBassRatioDb} dB` : '—' },
    { label: 'Orta Bant Netliği (Mid vs Low-Mid)', beforeVal: `${before.midrangeClarityDb > 0 ? '+' : ''}${before.midrangeClarityDb} dB`, afterVal: after ? `${after.midrangeClarityDb > 0 ? '+' : ''}${after.midrangeClarityDb} dB` : '—' },
    { label: 'Üst Frekans Parlaklığı (High vs Mid)', beforeVal: `${before.highFreqBrightnessDb > 0 ? '+' : ''}${before.highFreqBrightnessDb} dB`, afterVal: after ? `${after.highFreqBrightnessDb > 0 ? '+' : ''}${after.highFreqBrightnessDb} dB` : '—' },
    { label: 'Vokal Sertlik İndeksi (6–12 kHz vs 1–4 kHz)', beforeVal: `${before.vocalHarshnessIndexDb > 0 ? '+' : ''}${before.vocalHarshnessIndexDb.toFixed(2)} dB`, afterVal: after ? `${after.vocalHarshnessIndexDb > 0 ? '+' : ''}${after.vocalHarshnessIndexDb.toFixed(2)} dB` : '—' },
    { label: 'Stereo Genişlik (Stereo Width)', beforeVal: `%${before.stereoWidth.toFixed(1)}`, afterVal: after ? `%${after.stereoWidth.toFixed(1)}` : '—' },
    { label: 'Faz Korelasyonu (Genel)', beforeVal: before.phaseCorrelation.toFixed(3), afterVal: after ? after.phaseCorrelation.toFixed(3) : '—' },
    { label: 'Düşük Frekans Faz Korelasyonu (<140 Hz)', beforeVal: before.lowEndPhaseCorrelation.toFixed(3), afterVal: after ? after.lowEndPhaseCorrelation.toFixed(3) : '—' },
    { label: 'Mono Uyumluluk & Toplama Kaybı', beforeVal: `${before.monoCompatibility} (${before.monoCompatibilityLossDb.toFixed(2)} dB)`, afterVal: after ? `${after.monoCompatibility} (${after.monoCompatibilityLossDb.toFixed(2)} dB)` : '—' },
    { label: `Integrated LUFS (${before.lufsStandard})`, beforeVal: `${before.integratedLufs.toFixed(2)} LUFS`, afterVal: after ? `${after.integratedLufs.toFixed(2)} LUFS` : '—' },
    { label: `True Peak (${before.truePeakMethod})`, beforeVal: `${before.truePeakDbtp.toFixed(2)} dBTP`, afterVal: after ? `${after.truePeakDbtp.toFixed(2)} dBTP` : '—' },
    { label: 'Loudness Range (LRA)', beforeVal: `${before.loudnessRangeLu.toFixed(2)} LU`, afterVal: after ? `${after.loudnessRangeLu.toFixed(2)} LU` : '—' },
    { label: 'Crest Factor', beforeVal: `${before.crestFactorDb.toFixed(2)} dB`, afterVal: after ? `${after.crestFactorDb.toFixed(2)} dB` : '—' },
    { label: 'Dinamik Aralık (Dynamic Range)', beforeVal: `DR ${before.dynamicRangeDr.toFixed(1)}`, afterVal: after ? `DR ${after.dynamicRangeDr.toFixed(1)}` : '—' },
    { label: 'Clipping Tespiti', beforeVal: `${before.clippedSamples} sample (%${before.clippingRatioPct})`, afterVal: after ? `${after.clippedSamples} sample (%${after.clippingRatioPct})` : '—' },
    { label: 'Distorsiyon Tahmini', beforeVal: `%${before.distortionEstimatePct.toFixed(2)}`, afterVal: after ? `%${after.distortionEstimatePct.toFixed(2)}` : '—' },
    { label: 'Dar Bant Rezonanslar', beforeVal: before.resonances.length ? before.resonances.map((r) => `${r.frequencyHz} Hz`).join(', ') : 'Yok', afterVal: after ? (after.resonances.length ? after.resonances.map((r) => `${r.frequencyHz} Hz`).join(', ') : 'Temiz') : '—' },
    { label: 'Dip Gürültü Seviyesi (Noise Floor)', beforeVal: `${before.noiseFloorDb.toFixed(1)} dB`, afterVal: after ? `${after.noiseFloorDb.toFixed(1)} dB` : '—' },
    { label: 'Transient Vuruş Gücü', beforeVal: `${before.transientPunchScore} / 100`, afterVal: after ? `${after.transientPunchScore} / 100` : '—' },
    { label: 'Ritim & Groove Tutarlılığı', beforeVal: `${before.grooveStabilityScore} / 100`, afterVal: after ? `${after.grooveStabilityScore} / 100` : '—' },
  ];

  return (
    <div className="space-y-6">
      {/* Primary Spectrum & High-Level Musical Overview */}
      <section className="bg-[#131720] border border-[#262D3D] rounded-lg p-6 space-y-5">
        <StudioPageHeader
          title="Profesyonel Audio Analysis Engine"
          description="Parçanın müzikal karakteri, spektral dengesi ve hedefli akustik sorun taraması tek bakışta özetlenir. Ham 24 noktalı ölçüm tablosu ve boyut kanıtları aşağıdaki gelişmiş teknik alanlarda yer alır."
          meta={
            <>
              <span className="text-[#F59E0B] font-semibold">
                {before.genreLabel}
                {before.intelligence ? ` · ${before.intelligence.subgenre}` : ''} (%{before.genreConfidence})
              </span>
              <span aria-hidden="true">·</span>
              <span>{before.bpm} BPM</span>
              <span aria-hidden="true">·</span>
              <span>{before.musicalKey}</span>
              <span aria-hidden="true">·</span>
              <span>
                Tarama: {before.preScanDurationMs + before.deepScanDurationMs} ms
              </span>
            </>
          }
        />

        {/* 6 Core Studio Readouts */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4 text-xs pb-2 border-b border-[#202736]">
          {[
            {
              label: 'Integrated LUFS',
              val: `${(after ?? before).integratedLufs.toFixed(1)} LUFS`,
              sub: after ? `Önce: ${before.integratedLufs.toFixed(1)}` : 'Giriş ölçümü',
            },
            {
              label: 'True Peak',
              val: `${(after ?? before).truePeakDbtp.toFixed(2)} dBTP`,
              sub: after ? `Önce: ${before.truePeakDbtp.toFixed(2)}` : '4x Oversampling',
            },
            {
              label: 'Dinamik Aralık',
              val: `DR ${(after ?? before).dynamicRangeDr.toFixed(1)}`,
              sub: after ? `Önce: DR ${before.dynamicRangeDr.toFixed(1)}` : `Crest ${before.crestFactorDb.toFixed(1)} dB`,
            },
            {
              label: 'Faz Korelasyonu',
              val: (after ?? before).phaseCorrelation.toFixed(3),
              sub: `Mono: ${(after ?? before).monoCompatibility}`,
            },
            {
              label: 'Stereo Genişlik',
              val: `%${(after ?? before).stereoWidth.toFixed(0)}`,
              sub: `Düşük Faz: ${(after ?? before).lowEndPhaseCorrelation.toFixed(2)}`,
            },
            {
              label: 'Spektral Denge',
              val: `${(after ?? before).spectralBalanceScore} / 100`,
              sub: `${before.issues.length} teknik bulgu`,
            },
          ].map((kpi) => (
            <div key={kpi.label} className="space-y-0.5">
              <div className="text-[#8B97AD]">{kpi.label}</div>
              <div className="font-mono-tabular text-sm font-semibold text-[#F8FAFC]">{kpi.val}</div>
              <div className="font-mono-tabular text-[11px] text-[#6B778D]">{kpi.sub}</div>
            </div>
          ))}
        </div>

        {/* Real Waveform & Logarithmic FFT Spectrum (Both Calibrated in dBFS / Hz / Time) */}
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-stretch">
          <div className="xl:col-span-6 flex flex-col justify-between gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#8B97AD]">
              <span>
                Gerçek Dalga Formu (Peak + RMS · dBFS / Zaman)
              </span>
              <span className="font-mono-tabular text-[11px]">
                {abMode === 'processed' && processedBuffer
                  ? 'Amber: İşlenmiş · Gri: Orijinal'
                  : 'Kırmızı: Clipping · Tıklayarak sar'}
              </span>
            </div>
            <WaveformCanvas
              original={sourceBuffer}
              processed={processedBuffer}
              activeMode={abMode}
              currentTime={currentTime}
              duration={sourceBuffer?.duration ?? 0}
              onSeek={onSeek}
              problemSegments={before.problemSegments}
              heightClass="h-52"
            />
          </div>

          <div className="xl:col-span-6 flex flex-col justify-between gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#8B97AD]">
              <span>Logaritmik FFT Spektrum (20 Hz – 20 kHz · dBFS)</span>
              <span className="font-mono-tabular text-[11px]">
                <span className="text-[#94A3B8]">Gri: Önce</span>
                {after && (
                  <>
                    {' · '}
                    <span className="text-[#F59E0B]">Amber: Sonra</span>
                  </>
                )}
                {before.resonances.length > 0 && (
                  <>
                    {' · '}
                    <span className="text-[#EF4444]">Kırmızı: Rezonans</span>
                  </>
                )}
              </span>
            </div>
            <SpectrumCanvas before={before} after={after} heightClass="h-52" />
          </div>
        </div>
      </section>

      {/* 8-Band Real Spectral Balance + Real Stereo Vectorscope & Phase */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        <div className="xl:col-span-7">
          <EightBandSpectrumPanel before={before} after={after} />
        </div>
        <div className="xl:col-span-5">
          <StereoVectorscopePanel
            buffer={abMode === 'processed' && processedBuffer ? processedBuffer : sourceBuffer}
            report={abMode === 'processed' && after ? after : before}
            label={abMode === 'processed' && after ? 'İşlenmiş Master' : 'Orijinal Sinyal'}
          />
        </div>
      </div>

      {/* 7-Axis Plain-Language Independent Diagnostic Findings & Confidence Board */}
      <SevenAxisFindingsPanel before={before} after={after} />

      {/* Detected Issues & Clickable Problem Segments */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-[#131720] border border-[#262D3D] rounded-lg p-6">
          <h2 className="text-sm font-semibold text-[#F8FAFC] mb-3">
            Tespit Edilen Teknik Sorunlar ({before.issues.length})
          </h2>
          {before.issues.length === 0 ? (
            <p className="text-xs text-[#16A34A]">Kritik akustik sorun tespit edilmedi; ince mastering cilası yeterli.</p>
          ) : (
            <div className="divide-y divide-[#1F2635]">
              {before.issues.map((issue) => (
                <div key={issue.id} className="py-3 first:pt-0 last:pb-0">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-sm font-medium text-[#F8FAFC]">{issue.title}</span>
                    <span
                      className={`text-xs font-medium whitespace-nowrap shrink-0 ${
                        issue.severity === 'critical'
                          ? 'text-[#DC2626]'
                          : issue.severity === 'warning'
                            ? 'text-[#D97706]'
                            : 'text-[#38BDF8]'
                      }`}
                    >
                      {issue.severity === 'critical' ? 'Kritik' : issue.severity === 'warning' ? 'Uyarı' : 'Bilgi'}
                    </span>
                  </div>
                  <div className="font-mono-tabular text-xs text-[#94A3B8] mt-1">{issue.measurement}</div>
                  <div className="text-xs text-[#CBD5E1] mt-1">Öneri: {issue.recommendedAction}</div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="bg-[#131720] border border-[#262D3D] rounded-lg p-6">
          <h2 className="text-sm font-semibold text-[#F8FAFC] mb-3">
            Hedefli Derin Analiz — Sorunlu Zaman Kesitleri ({before.problemSegments.length})
          </h2>
          {before.problemSegments.length === 0 ? (
            <p className="text-xs text-[#8B97AD]">
              Ön taramada ani clipping veya faz çökmesi gösteren dar zaman kesiti bulunmadı.
            </p>
          ) : (
            <div className="divide-y divide-[#1F2635]">
              {before.problemSegments.map((seg, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => onSeek(seg.startSec)}
                  className="w-full text-left py-2.5 flex items-center justify-between gap-3 text-xs hover:bg-[#171C28] px-2 -mx-2 rounded transition-colors cursor-pointer"
                >
                  <div>
                    <span className="font-mono-tabular text-[#F59E0B] mr-2">
                      {seg.startSec.toFixed(2)}s – {seg.endSec.toFixed(2)}s
                    </span>
                    <span className="text-[#E6EAF2]">{seg.detail}</span>
                  </div>
                  <span className="text-[#94A3B8] uppercase font-mono-tabular text-[11px] shrink-0">{seg.issueType}</span>
                </button>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Honest 8-Stage Real Music Acceptance Gate */}
      <RealMusicAcceptancePanel
        sourceOrigin={sourceOrigin}
        fileName={fileName}
        sourceFileSha256={sourceFileSha256}
        sourcePcmSha256={sourcePcmSha256}
        before={before}
        session={session}
        isProcessing={isProcessing}
        onFileUpload={onFileUpload}
        onRunPipeline={onRunPipeline}
      />

      {/* Advanced Technical Details (Collapsed by Default to Keep Workspace Clean) */}
      <StudioTechnicalDetails
        title="Gelişmiş Teknik Ayrıntılar — 24 Noktalı Tam Ölçüm Tablosu"
        summaryHint={`${rows.length} parametre · 8 Bant`}
      >
        <div className="text-xs font-mono-tabular text-[#8B97AD] py-2 mb-2 border-b border-[#202736]">
          8 Bant · 20–60: {before.bands8.sub20_60} · 60–120: {before.bands8.bass60_120} · 250–500: {before.bands8.lowMid250_500} · 6–12k: {before.bands8.presence6k_12k} dB
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-[#202736] bg-[#0E1118] text-[#8B97AD]">
                <th className="py-2.5 px-4 font-medium">Ölçüm Parametresi</th>
                <th className="py-2.5 px-4 font-medium text-right">Orijinal (Önce)</th>
                <th className="py-2.5 px-4 font-medium text-right">İşlenmiş (Sonra)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1B2230]">
              {rows.map((row) => (
                <tr key={row.label} className="hover:bg-[#171C28]">
                  <td className="py-2.5 px-4 text-[#CBD5E1]">{row.label}</td>
                  <td className="py-2.5 px-4 text-right font-mono-tabular text-[#94A3B8]">{row.beforeVal}</td>
                  <td className="py-2.5 px-4 text-right font-mono-tabular font-medium text-[#F8FAFC]">
                    {row.afterVal}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </StudioTechnicalDetails>

      <StudioTechnicalDetails
        title="Gelişmiş Analiz — 6 Boyutlu Tür Sınıflandırma Kanıtları"
        summaryHint={`${before.genreLabel} · Güven %${before.genreConfidence}`}
      >
        <p className="text-xs text-[#8B97AD] py-2 mb-3">{before.genreEvidence}</p>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 text-xs mb-4">
          <div className="bg-[#0E1118] border border-[#222938] rounded-md p-3">
            <div className="text-[#8B97AD]">1. BPM &amp; Ritmik Yapı</div>
            <div className="font-mono-tabular text-[#F8FAFC] mt-1">
              {before.bpm} BPM · Ritim Skoru {before.genreFeatures.bpmRhythmScore}/100
            </div>
          </div>
          <div className="bg-[#0E1118] border border-[#222938] rounded-md p-3">
            <div className="text-[#8B97AD]">2. Kick &amp; Bass Karakteri</div>
            <div className="text-[#F8FAFC] mt-1">{before.genreFeatures.kickBassCharacter}</div>
          </div>
          <div className="bg-[#0E1118] border border-[#222938] rounded-md p-3">
            <div className="text-[#8B97AD]">3. Perküsyon &amp; Groove</div>
            <div className="font-mono-tabular text-[#F8FAFC] mt-1">
              Yoğunluk {before.genreFeatures.percussionDensity}/100 · Offbeat {before.genreFeatures.offbeatGrooveRatio}/100
            </div>
          </div>
          <div className="bg-[#0E1118] border border-[#222938] rounded-md p-3">
            <div className="text-[#8B97AD]">4. Spektral &amp; Makamsal (Hijaz)</div>
            <div className="font-mono-tabular text-[#F8FAFC] mt-1">
              Hijaz İndeksi {before.genreFeatures.hijazModalIndex}/100 · Centroid {before.spectralCentroidHz} Hz
            </div>
          </div>
          <div className="bg-[#0E1118] border border-[#222938] rounded-md p-3">
            <div className="text-[#8B97AD]">5. Vokal &amp; Enstrüman</div>
            <div className="text-[#F8FAFC] mt-1">{before.genreFeatures.vocalInstrumentCue}</div>
          </div>
          <div className="bg-[#0E1118] border border-[#222938] rounded-md p-3">
            <div className="text-[#8B97AD]">6. Stereo Karakteri</div>
            <div className="text-[#F8FAFC] mt-1">{before.genreFeatures.stereoCharacter}</div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-5 gap-2">
          {before.genreScores.map((item) => {
            const isWinner = before.genre === item.genre;
            return (
              <div
                key={item.genre}
                className={`rounded-md border px-3 py-2 text-xs ${
                  isWinner
                    ? 'bg-[#1A2130] border-[#F59E0B]'
                    : 'bg-[#0E1118] border-[#222938]'
                }`}
              >
                <div className="font-medium text-[#F8FAFC] truncate">{item.label}</div>
                <div className="font-mono-tabular text-[11px] text-[#94A3B8] mt-1 flex items-center justify-between">
                  <span>{item.score.toFixed(1)} / 100</span>
                  <span className={isWinner ? 'text-[#F59E0B] font-semibold' : 'text-[#8B97AD]'}>
                    %{item.probabilityPct}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </StudioTechnicalDetails>

      {before.intelligence && (
        <StudioTechnicalDetails
          title="Gelişmiş Analiz — Boyut Bazlı Güven & Akustik Kanıt Tablosu"
          summaryHint={`${before.intelligence.dimensionConfidences.length} boyut`}
        >
          <div className="overflow-x-auto pt-2">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#202736] bg-[#0E1118] text-[#8B97AD]">
                  <th className="py-2 px-4 font-medium">Analiz Boyutu</th>
                  <th className="py-2 px-4 font-medium">Ölçüm Özeti</th>
                  <th className="py-2 px-4 font-medium text-right">Güven</th>
                  <th className="py-2 px-4 font-medium">Belirlilik</th>
                  <th className="py-2 px-4 font-medium">Ölçülebilir Kanıt</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1B2230]">
                {before.intelligence.dimensionConfidences.map((dim) => (
                  <tr key={dim.dimension} className="hover:bg-[#171C28]">
                    <td className="py-2.5 px-4 font-medium text-[#F8FAFC] whitespace-nowrap">{dim.dimension}</td>
                    <td className="py-2.5 px-4 font-mono-tabular text-[#E6EAF2]">{dim.valueSummary}</td>
                    <td className="py-2.5 px-4 text-right font-mono-tabular text-[#F8FAFC]">%{dim.confidencePct}</td>
                    <td className="py-2.5 px-4 whitespace-nowrap font-medium">
                      <span
                        className={
                          dim.level === 'Yüksek'
                            ? 'text-[#16A34A]'
                            : dim.level === 'Orta'
                              ? 'text-[#F59E0B]'
                              : 'text-[#DC2626]'
                        }
                      >
                        {dim.level}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-[#94A3B8]">
                      {dim.evidence}
                      {dim.uncertainWarning && (
                        <span className="block text-[11px] text-[#F59E0B] mt-0.5">{dim.uncertainWarning}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </StudioTechnicalDetails>
      )}
    </div>
  );
};
