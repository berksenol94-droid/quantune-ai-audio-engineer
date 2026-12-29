import React, { useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  Download,
  FileJson,
  FileText,
  FlaskConical,
  FolderOpen,
  GitCompare,
  HardDrive,
  RotateCcw,
  Save,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import { GENRE_LABELS } from '../dsp/analysisEngine';
import type { ABMode } from '../dsp/audioPlayer';
import {
  evaluateExportGate,
  EXPORT_FORMAT_SPECS,
  type ExportFormatId,
  type VerifiedFormatExportResult,
} from '../dsp/exportVerification';
import { PROCESSING_PROFILES, resolveProcessingProfile } from '../dsp/masteringProfiles';
import type { ResonanceAuditionState } from '../dsp/resonanceAudition';
import { compareHistoryRecords } from '../dsp/sessionHistory';
import { DEMO_TRACK_PRESETS } from '../dsp/synthesizer';
import type {
  AnalysisReport,
  EngineSettings,
  GenreId,
  ProjectHistoryRecord,
  ProjectSession,
  ReferenceComparison,
  StereoBuffer,
  VerificationSuiteItem,
} from '../dsp/types';
import { ResonanceAuditionPanel } from './ResonanceAuditionPanel';
import { SpectrumCanvas } from './WaveformSpectrumCanvas';
import {
  StudioEmptyState,
  StudioPageHeader,
  StudioTechnicalDetails,
} from './StudioPrimitives';

export interface ServerEncoderCapabilities {
  checked: boolean;
  ffmpeg: boolean;
  ffprobe: boolean;
  encoders: {
    pcm24: boolean;
    pcm16: boolean;
    mp3: boolean;
    flac: boolean;
    aac: boolean;
  };
  platform: string;
}

export interface DesktopRuntimeUiInfo {
  appVersion: string;
  electronVersion: string;
  nodeVersion: string;
  platform: string;
  arch: string;
  lowRamProfile: '8gb' | 'standard';
  safeGraphics: boolean;
  serverUrl: string;
  projectsDir: string;
  bundledFfmpeg: boolean;
}

export interface DesktopSavedProjectItem {
  fileName: string;
  sizeBytes: number;
  modifiedAt: string;
}

/* ==================== QUALITY CONTROL VIEW ==================== */
interface QualityControlViewProps {
  session: ProjectSession | null;
  hasSource: boolean;
  isProcessing: boolean;
  isPlaying: boolean;
  sourceOrigin: 'user' | 'synthetic';
  activeFileName: string | null;
  verificationItems: VerificationSuiteItem[];
  resonanceAudition: ResonanceAuditionState;
  onChangeResonanceAudition: (next: ResonanceAuditionState) => void;
  onApproveResonanceDynamicEq: (frequencyHz: number, cutDb: number) => void;
  onRunVerificationSuite: () => void;
  onSelectDiagnosticTrack: (presetId: string) => void;
  onRunPipeline: () => void;
  onOpenDashboard: () => void;
}

export const QualityControlView: React.FC<QualityControlViewProps> = ({
  session,
  hasSource,
  isProcessing,
  isPlaying,
  sourceOrigin,
  activeFileName,
  verificationItems,
  resonanceAudition,
  onChangeResonanceAudition,
  onApproveResonanceDynamicEq,
  onRunVerificationSuite,
  onSelectDiagnosticTrack,
  onRunPipeline,
  onOpenDashboard,
}) => {
  const passedCount = session
    ? session.qcReport.checks.length - session.qcReport.failedChecks.length
    : 0;

  return (
    <div className="space-y-6">
      <section className="bg-[#131720] border border-[#262D3D] rounded-lg p-6">
        <StudioPageHeader
          title="Independent Quality Control Engine"
          description="Diğer DSP modüllerinden bağımsız 10 noktalı denetim uygular; yalnızca ses yüksekliği artışını kalite kabul etmez, bozulma görürse geri alır ve başarısız QC durumunda dışa aktarımı engeller."
          meta={
            <>
              <span>Kaynak Türü: {sourceOrigin === 'user' ? 'Kullanıcı Ses Dosyası' : 'Diagnostic Test Sinyali'}</span>
              {session && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    Denetim: {passedCount}/{session.qcReport.checks.length} geçti
                  </span>
                </>
              )}
            </>
          }
          actions={
            session && (
              <div
                className={`inline-flex items-center gap-2 text-xs font-semibold ${
                  session.qcReport.approved ? 'text-[#16A34A]' : 'text-[#DC2626]'
                }`}
              >
                {session.qcReport.approved ? (
                  <ShieldCheck className="w-4 h-4" />
                ) : (
                  <ShieldAlert className="w-4 h-4" />
                )}
                {session.qcReport.overallStatus}
              </div>
            )
          }
        />

        {!session ? (
          <StudioEmptyState
            title={hasSource ? 'Kalite kontrol denetimi henüz çalıştırılmadı' : 'Önce bir ses dosyası yükleyin'}
            description={
              hasSource
                ? 'Export sonrası WAV doğrulaması ve 10 noktalı bağımsız QC raporunu oluşturmak için ANALYZE & IMPROVE zincirini başlatın.'
                : 'Bağımsız kalite kontrol tablosunu görmek için Dashboard üzerinden bir ses dosyası yükleyin.'
            }
            actionLabel={hasSource ? 'ANALYZE & IMPROVE Başlat' : "Dashboard'a Git ve Ses Yükle"}
            onAction={hasSource ? onRunPipeline : onOpenDashboard}
            actionDisabled={isProcessing}
          />
        ) : (
          <div className="mt-5 space-y-5">
            {/* Scannable 4-Metric QC Summary Strip */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 pb-4 border-b border-[#202736] text-xs">
              <div>
                <div className="text-[#8B97AD]">QC Kararı</div>
                <div
                  className={`font-semibold text-sm mt-0.5 ${
                    session.qcReport.approved ? 'text-[#16A34A]' : 'text-[#DC2626]'
                  }`}
                >
                  {session.qcReport.overallStatus}
                </div>
              </div>
              <div>
                <div className="text-[#8B97AD]">Zorunlu Kontroller</div>
                <div className="font-mono-tabular font-semibold text-sm text-[#F8FAFC] mt-0.5">
                  {passedCount} / {session.qcReport.checks.length} Geçti
                </div>
              </div>
              <div>
                <div className="text-[#8B97AD]">WAV Geri Okuma</div>
                <div
                  className={`font-semibold text-sm mt-0.5 ${
                    session.postExportComparison?.withinTolerance
                      ? 'text-[#16A34A]'
                      : 'text-[#DC2626]'
                  }`}
                >
                  {session.postExportComparison?.withinTolerance ? 'Tolerans İçinde' : 'Doğrulanmadı'}
                </div>
              </div>
              <div>
                <div className="text-[#8B97AD]">Otomatik Rollback</div>
                <div className="font-mono-tabular font-semibold text-sm text-[#F8FAFC] mt-0.5">
                  {session.qcReport.rollbacks.length} modül
                </div>
              </div>
            </div>

            <p className="text-xs text-[#CBD5E1] bg-[#0E1118] border border-[#222938] rounded-md px-4 py-3">
              {session.qcReport.loudnessMatchedNote}
            </p>

            {/* SHA-256 Source & Master Integrity Strip */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 bg-[#0E1118] border border-[#222938] rounded-md p-4 text-xs">
              <div className="min-w-0">
                <div className="text-[#8B97AD]">Orijinal Kaynak Bütünlüğü</div>
                <div
                  className={`font-semibold mt-0.5 ${
                    session.sourceIntegrityVerified ? 'text-[#16A34A]' : 'text-[#DC2626]'
                  }`}
                >
                  {session.sourceIntegrityVerified ? 'PASS · Önce/Sonra Birebir Eşit' : 'FAIL · Uyuşmazlık'}
                </div>
                {session.sourceFileSha256Before && (
                  <div className="font-mono-tabular text-[11px] text-[#94A3B8] truncate mt-0.5" title={session.sourceFileSha256Before}>
                    Dosya: {session.sourceFileSha256Before.slice(0, 24)}…
                  </div>
                )}
              </div>
              <div className="min-w-0">
                <div className="text-[#8B97AD]">PCM SHA-256 (Önce / Sonra)</div>
                <div className="font-mono-tabular text-[11px] text-[#E6EAF2] truncate mt-0.5" title={session.sourceSha256Before}>
                  {session.sourceSha256Before.slice(0, 24)}…
                </div>
                <div className="font-mono-tabular text-[11px] text-[#8B97AD] truncate" title={session.sourceSha256After}>
                  Sonra: {session.sourceSha256After.slice(0, 24)}…
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-[#8B97AD]">Export WAV SHA-256</div>
                <div className="font-mono-tabular text-[11px] text-[#E6EAF2] truncate mt-0.5" title={session.finalMasterVerification?.wavSha256 ?? ''}>
                  {session.finalMasterVerification?.wavSha256
                    ? `${session.finalMasterVerification.wavSha256.slice(0, 24)}…`
                    : 'QC onayı bekleniyor / engellendi'}
                </div>
                <div className="text-[11px] text-[#8B97AD]">
                  Run ID: <span className="font-mono-tabular text-[#CBD5E1]">{session.runId}</span>
                </div>
              </div>
            </div>

            {session.postExportComparison && (
              <div className="bg-[#0E1118] border border-[#222938] rounded-md p-4 space-y-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-[#F8FAFC]">
                    Export Sonrası Yeniden Açılan WAV Bağımsız Ölçüm Karşılaştırması ({session.postExportComparison.decodedFormat} · {session.postExportComparison.decodedSampleRate / 1000} kHz · {session.postExportComparison.decodedChannels} ch)
                  </span>
                  <span
                    className={`font-mono-tabular font-semibold ${
                      session.postExportComparison.withinTolerance ? 'text-[#16A34A]' : 'text-[#DC2626]'
                    }`}
                  >
                    {session.postExportComparison.withinTolerance ? 'Tolerans İçinde Doğrulandı' : 'Tolerans Dışı — İndirme Engellendi'}
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3 font-mono-tabular">
                  <div>
                    <div className="text-[#8B97AD] font-sans">Integrated LUFS</div>
                    <div className="text-[#94A3B8]">Önce: {session.postExportComparison.preExportLufs.toFixed(2)}</div>
                    <div className="text-[#F8FAFC] font-semibold">
                      WAV: {session.postExportComparison.exportedLufs.toFixed(2)} (Δ{session.postExportComparison.lufsDeltaLu >= 0 ? '+' : ''}{session.postExportComparison.lufsDeltaLu.toFixed(2)} LU)
                    </div>
                  </div>
                  <div>
                    <div className="text-[#8B97AD] font-sans">4x True Peak</div>
                    <div className="text-[#94A3B8]">Önce: {session.postExportComparison.preExportTruePeakDbtp.toFixed(2)} dBTP</div>
                    <div className="text-[#F8FAFC] font-semibold">
                      WAV: {session.postExportComparison.exportedTruePeakDbtp.toFixed(2)} dBTP (Δ{session.postExportComparison.truePeakDeltaDb >= 0 ? '+' : ''}{session.postExportComparison.truePeakDeltaDb.toFixed(2)} dB)
                    </div>
                  </div>
                  <div>
                    <div className="text-[#8B97AD] font-sans">RMS Seviyesi</div>
                    <div className="text-[#94A3B8]">
                      Önce: {typeof session.postExportComparison.preExportRmsDb === 'number' ? `${session.postExportComparison.preExportRmsDb.toFixed(2)} dB` : '—'}
                    </div>
                    <div className="text-[#F8FAFC] font-semibold">
                      WAV: {typeof session.postExportComparison.exportedRmsDb === 'number' ? `${session.postExportComparison.exportedRmsDb.toFixed(2)} dB` : '—'}
                      {typeof session.postExportComparison.rmsDeltaDb === 'number' && (
                        <> (Δ{session.postExportComparison.rmsDeltaDb >= 0 ? '+' : ''}{session.postExportComparison.rmsDeltaDb.toFixed(2)})</>
                      )}
                    </div>
                  </div>
                  <div>
                    <div className="text-[#8B97AD] font-sans">Clipping</div>
                    <div className="text-[#94A3B8]">Önce: {session.postExportComparison.preExportClippedSamples}</div>
                    <div className="text-[#F8FAFC] font-semibold">WAV: {session.postExportComparison.exportedClippedSamples} smp</div>
                  </div>
                  <div>
                    <div className="text-[#8B97AD] font-sans">Dinamik Aralık</div>
                    <div className="text-[#94A3B8]">Önce: DR {session.postExportComparison.preExportDynamicRangeDr.toFixed(1)}</div>
                    <div className="text-[#F8FAFC] font-semibold">WAV: DR {session.postExportComparison.exportedDynamicRangeDr.toFixed(1)}</div>
                  </div>
                  <div>
                    <div className="text-[#8B97AD] font-sans">Faz Korelasyonu</div>
                    <div className="text-[#94A3B8]">Önce: {session.postExportComparison.preExportPhaseCorrelation.toFixed(3)}</div>
                    <div className="text-[#F8FAFC] font-semibold">WAV: {session.postExportComparison.exportedPhaseCorrelation.toFixed(3)}</div>
                  </div>
                  <div>
                    <div className="text-[#8B97AD] font-sans">Stereo Genişlik</div>
                    <div className="text-[#94A3B8]">Önce: %{session.postExportComparison.preExportStereoWidth.toFixed(1)}</div>
                    <div className="text-[#F8FAFC] font-semibold">WAV: %{session.postExportComparison.exportedStereoWidth.toFixed(1)}</div>
                  </div>
                </div>
                {session.postExportComparison.exportedBandDeltas && session.postExportComparison.exportedBandDeltas.length > 0 && (
                  <div className="pt-2 border-t border-[#1D2434] text-[11px] font-mono-tabular text-[#8B97AD] flex flex-wrap gap-x-3 gap-y-1">
                    <span className="font-sans text-[#94A3B8]">WAV 8-Bant Farkı:</span>
                    {session.postExportComparison.exportedBandDeltas.map((b) => (
                      <span key={b.rangeHz}>
                        {b.rangeHz}: <span className="text-[#CBD5E1]">{b.rawDeltaDb >= 0 ? '+' : ''}{b.rawDeltaDb.toFixed(2)} dB</span>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}

            {session.qcReport.failedChecks.length > 0 && (
              <div className="bg-[#DC2626]/10 border border-[#DC2626]/35 rounded-md p-4 space-y-2.5 text-xs">
                <div className="flex items-center gap-2 font-semibold text-[#FECACA]">
                  <ShieldAlert className="w-4 h-4 text-[#DC2626] shrink-0" />
                  Başarısız Zorunlu QC Kontrolleri ({session.qcReport.failedChecks.length}) — Çıkış Onaylanmadı
                </div>
                <div className="divide-y divide-[#DC2626]/20">
                  {session.qcReport.failedChecks.map((fc) => (
                    <div key={fc.id} className="py-2 first:pt-0 last:pb-0 space-y-1">
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <span className="font-semibold text-[#FCA5A5]">{fc.metric}</span>
                        <span className="font-mono-tabular text-[#E6EAF2]">
                          Ölçüm: {fc.afterValue} · Kabul Eşiği: <span className="text-[#F59E0B]">{fc.threshold}</span>
                        </span>
                      </div>
                      <div className="text-[#CBD5E1]">{fc.note}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#202736] bg-[#0E1118] text-[#8B97AD]">
                    <th className="py-2.5 px-4 font-medium">Denetim Ölçütü</th>
                    <th className="py-2.5 px-4 font-medium text-right">Önce</th>
                    <th className="py-2.5 px-4 font-medium text-right">Sonra</th>
                    <th className="py-2.5 px-4 font-medium">Kabul Eşiği</th>
                    <th className="py-2.5 px-4 font-medium">Karar</th>
                    <th className="py-2.5 px-4 font-medium">Değerlendirme</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1B2230]">
                  {session.qcReport.checks.map((chk) => (
                    <tr
                      key={chk.id}
                      className={chk.verdict === 'failed' ? 'bg-[#DC2626]/10 hover:bg-[#DC2626]/15' : 'hover:bg-[#171C28]'}
                    >
                      <td className="py-3 px-4 font-medium text-[#F8FAFC]">{chk.metric}</td>
                      <td className="py-3 px-4 text-right font-mono-tabular text-[#94A3B8]">{chk.beforeValue}</td>
                      <td className="py-3 px-4 text-right font-mono-tabular font-medium text-[#F8FAFC]">{chk.afterValue}</td>
                      <td className="py-3 px-4 font-mono-tabular text-[#94A3B8]">{chk.threshold}</td>
                      <td className="py-3 px-4 whitespace-nowrap font-medium">
                        <span
                          className={
                            chk.verdict === 'passed'
                              ? 'text-[#16A34A]'
                              : chk.verdict === 'warning'
                                ? 'text-[#D97706]'
                                : 'text-[#DC2626]'
                          }
                        >
                          {chk.verdict === 'passed' ? 'Geçti' : chk.verdict === 'warning' ? 'Uyarı' : 'Başarısız'}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-[#CBD5E1]">{chk.note}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="space-y-3 pt-2">
              <StudioTechnicalDetails
                title="Gelişmiş Teknik Ayrıntılar — 8-Bant Spektral Denge Değişimi"
                summaryHint={`${session.afterAnalysis.lufsStandard} · ${session.afterAnalysis.truePeakMethod}`}
              >
                <div className="overflow-x-auto pt-2">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-[#202736] bg-[#0E1118] text-[#8B97AD]">
                        <th className="py-2 px-4 font-medium">Frekans Bandı</th>
                        <th className="py-2 px-4 font-medium text-right">Aralık</th>
                        <th className="py-2 px-4 font-medium text-right">Önce (dB)</th>
                        <th className="py-2 px-4 font-medium text-right">Sonra (dB)</th>
                        <th className="py-2 px-4 font-medium text-right">Ham Δ (dB)</th>
                        <th className="py-2 px-4 font-medium text-right">Tonal Δ (Normalize)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#1B2230]">
                      {session.qcReport.bandDeltas.map((row) => {
                        const tonalAlert = Math.abs(row.normalizedDeltaDb) > 1.2;
                        return (
                          <tr key={row.rangeHz} className="hover:bg-[#171C28]">
                            <td className="py-2 px-4 font-medium text-[#F8FAFC]">{row.band}</td>
                            <td className="py-2 px-4 text-right font-mono-tabular text-[#8B97AD]">{row.rangeHz}</td>
                            <td className="py-2 px-4 text-right font-mono-tabular text-[#94A3B8]">{row.beforeDb.toFixed(2)}</td>
                            <td className="py-2 px-4 text-right font-mono-tabular text-[#E6EAF2]">{row.afterDb.toFixed(2)}</td>
                            <td className="py-2 px-4 text-right font-mono-tabular text-[#94A3B8]">
                              {row.rawDeltaDb > 0 ? '+' : ''}{row.rawDeltaDb.toFixed(2)} dB
                            </td>
                            <td
                              className={`py-2 px-4 text-right font-mono-tabular font-medium ${
                                tonalAlert ? 'text-[#D97706]' : 'text-[#16A34A]'
                              }`}
                            >
                              {row.normalizedDeltaDb > 0 ? '+' : ''}{row.normalizedDeltaDb.toFixed(2)} dB
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </StudioTechnicalDetails>

              <StudioTechnicalDetails
                title="Otomatik Rollback (Geri Alma) Teşhisi & Kayıtları"
                summaryHint={`${session.qcReport.rollbacks.length} kayıt`}
                defaultOpen={session.qcReport.rollbacks.length > 0}
              >
                <p className="text-xs text-[#CBD5E1] bg-[#0E1118] border border-[#222938] rounded-md px-4 py-3 mt-2">
                  {session.qcReport.rollbackDiagnosis}
                </p>
                {session.qcReport.rollbacks.length > 0 && (
                  <div className="divide-y divide-[#1F2636] mt-2">
                    {session.qcReport.rollbacks.map((rb, i) => (
                      <div key={i} className="py-2.5 flex flex-wrap items-baseline justify-between gap-2 text-xs">
                        <div className="space-y-1">
                          <div>
                            <span className="font-mono-tabular text-[#D97706] uppercase mr-2">{rb.stage}</span>
                            {rb.moduleName && (
                              <span className="font-semibold text-[#F8FAFC] mr-2">[{rb.moduleName}]</span>
                            )}
                            <span className="text-[#E6EAF2]">{rb.reason}</span>
                          </div>
                          {(rb.beforeSummary || rb.rejectedSummary) && (
                            <div className="font-mono-tabular text-[11px] text-[#8B97AD]">
                              Korunan: {rb.beforeSummary ?? '—'} · Reddedilen: {rb.rejectedSummary ?? '—'}
                            </div>
                          )}
                        </div>
                        <span className="font-mono-tabular text-[#8B97AD]">{rb.timestamp}</span>
                      </div>
                    ))}
                  </div>
                )}
              </StudioTechnicalDetails>
            </div>
          </div>
        )}
      </section>

      {/* Stage 5: Listening-First Resonance Inspection Helper (No Automatic Cut) */}
      {session && (
        <ResonanceAuditionPanel
          resonances={session.afterAnalysis.resonances}
          auditionState={resonanceAudition}
          isPlaying={isPlaying}
          hasAudio={hasSource}
          onChangeAudition={onChangeResonanceAudition}
          onApproveDynamicEq={onApproveResonanceDynamicEq}
        />
      )}

      {/* Live Automated DSP Verification Matrix (Developer / Diagnostic Section) */}
      <section className="bg-[#131720] border border-[#262D3D] rounded-lg p-6">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-[#202736]">
          <div>
            <h2 className="text-sm font-semibold text-[#F8FAFC]">
              Dahili DSP Doğrulama Matrisi (Geliştirici / Diagnostic)
            </h2>
            <p className="text-xs text-[#8B97AD] mt-1">
              Bu matris dahili sentetik sinyallerle DSP motorlarını doğrular; gerçek müzik testinin yerine geçmez. Gerçek dosyanızın sonucu yukarıdaki 10-Noktalı Bağımsız QC tablosundadır.
            </p>
          </div>
          <button
            type="button"
            onClick={onRunVerificationSuite}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-[#F59E0B] hover:bg-[#D97706] text-[#0B0D11] text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0"
          >
            <FlaskConical className="w-3.5 h-3.5" />
            Canlı DSP Testlerini Çalıştır
          </button>
        </div>

        {verificationItems.length === 0 ? (
          <p className="text-xs text-[#8B97AD] pt-4">
            Henüz canlı doğrulama çalıştırılmadı. FFT doğruluğu, De-Clip, Faz düzeltme, True Peak Limiter ve QC Rollback tetikleyicisini test etmek için yukarıdaki butona basın.
          </p>
        ) : (
          <div className="overflow-x-auto mt-4">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#202736] bg-[#0E1118] text-[#8B97AD]">
                  <th className="py-2.5 px-4 font-medium">Motor</th>
                  <th className="py-2.5 px-4 font-medium">Test Edilen Yetenek</th>
                  <th className="py-2.5 px-4 font-medium">Ölçülen Kanıt</th>
                  <th className="py-2.5 px-4 font-medium text-right">Süre</th>
                  <th className="py-2.5 px-4 font-medium text-right">Durum</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1B2230]">
                {verificationItems.map((item) => (
                  <tr key={item.id} className="hover:bg-[#171C28]">
                    <td className="py-2.5 px-4 text-[#94A3B8] whitespace-nowrap">{item.module}</td>
                    <td className="py-2.5 px-4 font-medium text-[#F8FAFC]">{item.capability}</td>
                    <td className="py-2.5 px-4 font-mono-tabular text-[#CBD5E1]">{item.measuredProof}</td>
                    <td className="py-2.5 px-4 text-right font-mono-tabular text-[#8B97AD]">{item.durationMs} ms</td>
                    <td className="py-2.5 px-4 text-right font-mono-tabular font-semibold whitespace-nowrap">
                      <span
                        className={
                          item.status === 'DOĞRULANDI'
                            ? 'text-[#16A34A]'
                            : item.status === 'ÇALIŞIYOR'
                              ? 'text-[#D97706]'
                              : 'text-[#94A3B8]'
                        }
                      >
                        {item.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Developer / Diagnostic Synthetic Signal Loader (Collapsed by Default) */}
        <details className="mt-5 pt-4 border-t border-[#202736] text-xs">
          <summary className="cursor-pointer select-none font-medium text-[#94A3B8] hover:text-[#E6EAF2]">
            Geliştirici / Diagnostic Test Sinyalleri ({DEMO_TRACK_PRESETS.length} Sentetik Preset)
          </summary>
          <p className="text-[#8B97AD] mt-2 mb-3">
            Yalnızca DSP geliştirme ve tanı amaçlı dahili sentetik test sinyallerini oturuma yükler; ana çalışma akışındaki kullanıcı dosyalarının yerine geçmez.
          </p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {DEMO_TRACK_PRESETS.map((preset) => {
              const isSelected = activeFileName === `${preset.title}.wav`;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => onSelectDiagnosticTrack(preset.id)}
                  className={`text-left p-3 rounded-md border transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-[#1D2434] border-[#F59E0B] text-[#F8FAFC]'
                      : 'bg-[#0E1118] border-[#222938] hover:border-[#364157] text-[#CBD5E1]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#F8FAFC] truncate">{preset.title}</span>
                    <span className="font-mono-tabular text-[11px] text-[#F59E0B] shrink-0">{preset.bpm} BPM</span>
                  </div>
                  <div className="text-[11px] text-[#8B97AD] mt-0.5">{preset.subtitle}</div>
                </button>
              );
            })}
          </div>
        </details>
      </section>
    </div>
  );
};

/* ==================== REFERENCE MATCHING VIEW ==================== */
interface ReferenceMatchingViewProps {
  targetAnalysis: AnalysisReport | null;
  referenceName: string | null;
  referenceAnalysis: AnalysisReport | null;
  comparison: ReferenceComparison | null;
  settings: EngineSettings;
  isProcessing: boolean;
  hasSource: boolean;
  hasProcessed: boolean;
  abMode: ABMode;
  onSetAbMode: (mode: ABMode) => void;
  onUploadReference: (file: File) => void;
  onLoadGenreReference: (genre: GenreId) => void;
  onClearReference: () => void;
  onUpdateSettings: (patch: Partial<EngineSettings>) => void;
  onApplyAndRerun: () => void;
}

export const ReferenceMatchingView: React.FC<ReferenceMatchingViewProps> = ({
  targetAnalysis,
  referenceName,
  referenceAnalysis,
  comparison,
  settings,
  isProcessing,
  hasSource,
  hasProcessed,
  abMode,
  onSetAbMode,
  onUploadReference,
  onLoadGenreReference,
  onClearReference,
  onUpdateSettings,
  onApplyAndRerun,
}) => {
  const refInput = useRef<HTMLInputElement | null>(null);

  const bandRows = useMemo(() => {
    if (!targetAnalysis || !referenceAnalysis) return [];
    const defs: Array<{ label: string; range: string; key: keyof AnalysisReport['bands8'] }> = [
      { label: 'Sub Bass', range: '20–60 Hz', key: 'sub20_60' },
      { label: 'Kick / Low Bass', range: '60–120 Hz', key: 'bass60_120' },
      { label: 'Upper Bass', range: '120–250 Hz', key: 'upperBass120_250' },
      { label: 'Low-Mid / Body', range: '250–500 Hz', key: 'lowMid250_500' },
      { label: 'Midrange', range: '500 Hz–2 kHz', key: 'mid500_2k' },
      { label: 'Upper-Mid / Vocal', range: '2–6 kHz', key: 'upperMid2k_6k' },
      { label: 'Presence / Sibilance', range: '6–12 kHz', key: 'presence6k_12k' },
      { label: 'Air', range: '12–20 kHz', key: 'air12k_20k' },
    ];
    return defs.map((d) => {
      const targetVal = targetAnalysis.bands8[d.key];
      const refVal = referenceAnalysis.bands8[d.key];
      const delta = Number((refVal - targetVal).toFixed(2));
      const clampedGuide = Number(
        Math.max(-3.5, Math.min(3.5, delta * (settings.referenceStrengthPct / 100))).toFixed(2)
      );
      return { ...d, targetVal, refVal, delta, clampedGuide };
    });
  }, [targetAnalysis, referenceAnalysis, settings.referenceStrengthPct]);

  return (
    <div className="space-y-6">
      <section className="bg-[#131720] border border-[#262D3D] rounded-lg p-6 space-y-5">
        <StudioPageHeader
          title="Reference Matching Engine"
          description="Opsiyonel referans karşılaştırma aracı (varsayılan olarak kapalıdır). Referansı kopyalamaz; ±3.5 dB kontrollü sınır içinde müzikal karakteri koruyarak karşılaştırma ve rehberlik sunar."
          meta={
            <>
              <span className={settings.referenceMatchEnabled ? 'text-[#F59E0B] font-semibold' : 'text-[#94A3B8]'}>
                Durum: {settings.referenceMatchEnabled ? 'Aktif (Kullanıcı Onaylı)' : 'Varsayılan Kapalı'}
              </span>
              <span aria-hidden="true">·</span>
              <span>Eşit Sesli A/B/C: {settings.loudnessMatchedAB ? 'Açık' : 'Kapalı'}</span>
              {referenceName && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>Referans: {referenceName}</span>
                </>
              )}
            </>
          }
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={refInput}
                type="file"
                accept=".wav,.mp3,.flac,audio/*"
                aria-label="Referans ses dosyası seç (WAV, MP3 veya FLAC)"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) onUploadReference(file);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => refInput.current?.click()}
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md bg-[#1B2230] hover:bg-[#252E40] border border-[#2D364A] text-xs font-medium text-[#E6EAF2] cursor-pointer whitespace-nowrap shrink-0"
              >
                <Upload className="w-3.5 h-3.5" />
                Referans Dosya Yükle
              </button>
              {referenceName && (
                <button
                  type="button"
                  onClick={onClearReference}
                  className="px-3 py-2 rounded-md bg-[#0E1118] border border-[#2C3549] text-xs text-[#94A3B8] hover:text-[#DC2626] cursor-pointer whitespace-nowrap shrink-0"
                >
                  Referansı Kaldır
                </button>
              )}
            </div>
          }
        />

        {/* Quick Equal-Loudness A / B / C Monitoring Controls */}
        <div className="flex flex-wrap items-center justify-between gap-4 bg-[#0E1118] border border-[#222938] rounded-md px-4 py-3 text-xs">
          <div className="flex items-center gap-2 text-[#CBD5E1]">
            <GitCompare className="w-4 h-4 text-[#F59E0B] shrink-0" />
            <span>
              Eşit Sesli Dinleme Karşılaştırması ({settings.loudnessMatchedAB ? 'Otomatik LUFS telafili' : 'Ham seviye'})
            </span>
          </div>
          <div className="inline-flex items-center p-0.5 rounded-md bg-[#131720] border border-[#262D3D]">
            <button
              type="button"
              disabled={!hasSource}
              onClick={() => onSetAbMode('original')}
              className={`px-3 py-1.5 rounded text-xs font-medium cursor-pointer whitespace-nowrap disabled:opacity-40 ${
                abMode === 'original' ? 'bg-[#20283A] text-[#F8FAFC]' : 'text-[#8B97AD] hover:text-[#E6EAF2]'
              }`}
            >
              A · Orijinal
            </button>
            <button
              type="button"
              disabled={!hasProcessed}
              onClick={() => onSetAbMode('processed')}
              className={`px-3 py-1.5 rounded text-xs font-medium cursor-pointer whitespace-nowrap disabled:opacity-40 ${
                abMode === 'processed' ? 'bg-[#F59E0B] text-[#0B0D11] font-semibold' : 'text-[#8B97AD] hover:text-[#E6EAF2]'
              }`}
            >
              B · Master
            </button>
            <button
              type="button"
              disabled={!referenceAnalysis}
              onClick={() => onSetAbMode('reference')}
              className={`px-3 py-1.5 rounded text-xs font-medium cursor-pointer whitespace-nowrap disabled:opacity-40 ${
                abMode === 'reference' ? 'bg-[#38BDF8] text-[#0B0D11] font-semibold' : 'text-[#8B97AD] hover:text-[#E6EAF2]'
              }`}
            >
              C · Referans
            </button>
          </div>
        </div>

        {/* Controls */}
        <div className="flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-[#202736]">
          <label className="flex items-center gap-2.5 text-xs text-[#E6EAF2] cursor-pointer">
            <input
              type="checkbox"
              checked={settings.referenceMatchEnabled}
              onChange={(e) => onUpdateSettings({ referenceMatchEnabled: e.target.checked })}
              className="accent-[#F59E0B] w-4 h-4"
            />
            Mastering zincirinde Referans Eşlemeyi aktif et (varsayılan kapalı)
          </label>

          <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs text-[#8B97AD]">Eşleme Şiddeti:</span>
            <input
              type="range"
              aria-label="Referans eşleme şiddeti"
              min={20}
              max={80}
              step={5}
              value={settings.referenceStrengthPct}
              onChange={(e) => onUpdateSettings({ referenceStrengthPct: Number(e.target.value) })}
              className="studio-slider w-36"
            />
            <span className="font-mono-tabular text-xs text-[#F8FAFC] w-10 text-right">
              %{settings.referenceStrengthPct}
            </span>
            <button
              type="button"
              disabled={!targetAnalysis || !referenceAnalysis || !settings.referenceMatchEnabled || isProcessing}
              onClick={onApplyAndRerun}
              className="px-4 py-2 rounded-md bg-[#F59E0B] hover:bg-[#D97706] disabled:bg-[#262D3D] disabled:text-[#64748B] text-[#0B0D11] text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0"
            >
              {settings.referenceMatchEnabled ? 'Referans ile Masterla' : 'Önce Referans Eşlemeyi Etkinleştir'}
            </button>
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs text-[#8B97AD]">
            <span>Spektral Karşılaştırma ({referenceName ? `Referans: ${referenceName}` : 'Referans seçilmedi'})</span>
            <span className="font-mono-tabular">
              <span className="text-[#94A3B8]">Gri: Hedef</span> · <span className="text-[#38BDF8]">Kesikli Mavi: Referans</span>
            </span>
          </div>
          <SpectrumCanvas before={targetAnalysis} after={null} reference={referenceAnalysis} heightClass="h-48" />
        </div>

        {comparison && (
          <div className="pt-4 border-t border-[#202736] space-y-4">
            <p className="text-xs text-[#CBD5E1]">{comparison.summary}</p>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4 text-xs">
              {[
                { label: 'Loudness Farkı', val: `${comparison.lufsDelta > 0 ? '+' : ''}${comparison.lufsDelta} LU` },
                { label: 'Dinamik Farkı', val: `${comparison.dynamicRangeDelta > 0 ? '+' : ''}${comparison.dynamicRangeDelta} DR` },
                { label: 'Stereo Genişlik', val: `${comparison.stereoWidthDelta > 0 ? '+' : ''}${comparison.stereoWidthDelta}%` },
                { label: 'Bas Enerjisi', val: `${comparison.bassEnergyDelta > 0 ? '+' : ''}${comparison.bassEnergyDelta} dB` },
                { label: 'Orta Bant', val: `${comparison.midEnergyDelta > 0 ? '+' : ''}${comparison.midEnergyDelta} dB` },
                { label: 'Üst Frekans', val: `${comparison.highEnergyDelta > 0 ? '+' : ''}${comparison.highEnergyDelta} dB` },
              ].map((stat) => (
                <div key={stat.label} className="bg-[#0E1118] border border-[#222938] rounded-md p-3">
                  <div className="text-[#8B97AD]">{stat.label}</div>
                  <div className="font-mono-tabular text-sm font-semibold text-[#F8FAFC] mt-1">{stat.val}</div>
                </div>
              ))}
            </div>

            {bandRows.length > 0 && (
              <div className="overflow-x-auto border border-[#222938] rounded-md">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[#202736] bg-[#0E1118] text-[#8B97AD]">
                      <th className="py-2 px-4 font-medium">8-Bant Bölgesi</th>
                      <th className="py-2 px-4 font-medium text-right">Aralık</th>
                      <th className="py-2 px-4 font-medium text-right">Hedef (dB)</th>
                      <th className="py-2 px-4 font-medium text-right">Referans (dB)</th>
                      <th className="py-2 px-4 font-medium text-right">Fark (Ref - Hedef)</th>
                      <th className="py-2 px-4 font-medium text-right">Sınırlı Rehber (±3.5 dB)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1B2230]">
                    {bandRows.map((row) => (
                      <tr key={row.range} className="hover:bg-[#171C28]">
                        <td className="py-2 px-4 font-medium text-[#F8FAFC]">{row.label}</td>
                        <td className="py-2 px-4 text-right font-mono-tabular text-[#8B97AD]">{row.range}</td>
                        <td className="py-2 px-4 text-right font-mono-tabular text-[#94A3B8]">{row.targetVal.toFixed(2)}</td>
                        <td className="py-2 px-4 text-right font-mono-tabular text-[#38BDF8]">{row.refVal.toFixed(2)}</td>
                        <td className="py-2 px-4 text-right font-mono-tabular text-[#CBD5E1]">
                          {row.delta >= 0 ? '+' : ''}{row.delta.toFixed(2)} dB
                        </td>
                        <td className="py-2 px-4 text-right font-mono-tabular font-medium text-[#F59E0B]">
                          {row.clampedGuide >= 0 ? '+' : ''}{row.clampedGuide.toFixed(2)} dB
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* Synthetic Genre References — strictly inside collapsed disclosure for testing */}
        <StudioTechnicalDetails
          title="Sentetik Test Referansları (Yalnızca Test Amaçlı — Otomatik Etkinleştirilmez)"
          summaryHint="5 tür referansı"
        >
          <div className="flex flex-wrap gap-2 pt-2">
            {(['deep-house', 'afro-house', 'arabic-deep-house', 'melodic-house', 'organic-house'] as GenreId[]).map(
              (g) => (
                <button
                  key={g}
                  type="button"
                  onClick={() => onLoadGenreReference(g)}
                  className="px-3 py-1.5 rounded-md bg-[#0E1118] hover:border-[#F59E0B] border border-[#262D3D] text-xs text-[#CBD5E1] cursor-pointer whitespace-nowrap shrink-0"
                >
                  {GENRE_LABELS[g]} Test Referansı
                </button>
              )
            )}
          </div>
        </StudioTechnicalDetails>
      </section>
    </div>
  );
};

/* ==================== EXPORT CENTER VIEW ==================== */
interface ExportCenterViewProps {
  session: ProjectSession | null;
  hasSource: boolean;
  isProcessing: boolean;
  processedBuffer: StereoBuffer | null;
  exportSampleRate: 44100 | 48000;
  exportBusy: string | null;
  exportMessage: string | null;
  verifiedExports: VerifiedFormatExportResult[];
  serverCapabilities: ServerEncoderCapabilities;
  onChangeSampleRate: (sr: 44100 | 48000) => void;
  onExportFormat: (format: ExportFormatId) => void;
  onCancelExport?: () => void;
  onDownloadReportJson: () => void;
  onDownloadReportMarkdown: () => void;
  onDownloadWindowsPackage: () => void;
  onRunPipeline: () => void;
  onOpenDashboard: () => void;
}

export const ExportCenterView: React.FC<ExportCenterViewProps> = ({
  session,
  hasSource,
  isProcessing,
  processedBuffer,
  exportSampleRate,
  exportBusy,
  exportMessage,
  verifiedExports,
  serverCapabilities,
  onChangeSampleRate,
  onExportFormat,
  onCancelExport,
  onDownloadReportJson,
  onDownloadReportMarkdown,
  onDownloadWindowsPackage,
  onRunPipeline,
  onOpenDashboard,
}) => {
  const gate = useMemo(
    () => evaluateExportGate(session, processedBuffer),
    [session, processedBuffer]
  );
  const canExport = gate.allowed;

  const formatList: ExportFormatId[] = ['wav24', 'wav16', 'flac', 'mp3', 'aac'];

  const isFormatAvailable = (fmt: ExportFormatId): boolean => {
    if (!serverCapabilities.checked) return true;
    if (fmt === 'wav24') return true;
    if (!serverCapabilities.ffmpeg || !serverCapabilities.ffprobe) return false;
    if (fmt === 'wav16') return serverCapabilities.encoders.pcm16;
    if (fmt === 'flac') return serverCapabilities.encoders.flac;
    if (fmt === 'mp3') return serverCapabilities.encoders.mp3;
    if (fmt === 'aac') return serverCapabilities.encoders.aac;
    return false;
  };

  return (
    <div className="space-y-6">
      <section className="bg-[#131720] border border-[#262D3D] rounded-lg p-6 space-y-5">
        <StudioPageHeader
          title="Export Center"
          description="Her WAV (24-bit / 16-bit TPDF), FLAC, MP3 ve AAC/M4A çıktısı gerçek dosya olarak üretilir, diskten yeniden açılır, bağımsız LUFS / 4x True Peak / Clipping / Faz QC'den geçirilir ve yalnızca QC PASS verirse indirilebilir."
          meta={
            session ? (
              <>
                <span className={canExport ? 'text-[#16A34A] font-semibold' : 'text-[#DC2626] font-semibold'}>
                  {canExport ? 'Export Açık · QC Onaylı' : 'Export Kilitli · QC Engeli'}
                </span>
                <span aria-hidden="true">·</span>
                <span>{session.afterAnalysis.integratedLufs.toFixed(2)} LUFS</span>
                <span aria-hidden="true">·</span>
                <span>{session.afterAnalysis.truePeakDbtp.toFixed(2)} dBTP</span>
                <span aria-hidden="true">·</span>
                <span>
                  FFmpeg:{' '}
                  {serverCapabilities.checked
                    ? serverCapabilities.ffmpeg && serverCapabilities.ffprobe
                      ? 'Hazır (WAV / FLAC / MP3 / AAC)'
                      : 'Bulunamadı'
                    : 'Kontrol ediliyor…'}
                </span>
              </>
            ) : (
              <span>
                Yerel Kodlayıcılar:{' '}
                {serverCapabilities.checked
                  ? serverCapabilities.ffmpeg && serverCapabilities.ffprobe
                    ? 'WAV 24/16 TPDF · FLAC 24-bit · MP3 320k · AAC 256k'
                    : 'FFmpeg bulunamadı'
                  : 'Kontrol ediliyor…'}
              </span>
            )
          }
          actions={
            session && (
              <div className="flex items-center gap-2">
                <label htmlFor="export-sr-select" className="text-xs text-[#8B97AD] whitespace-nowrap">
                  Örnekleme:
                </label>
                <select
                  id="export-sr-select"
                  value={exportSampleRate}
                  onChange={(e) => onChangeSampleRate(Number(e.target.value) as 44100 | 48000)}
                  className="px-2.5 py-1.5 rounded-md bg-[#0E1118] border border-[#262D3D] text-xs text-[#E6EAF2] font-mono-tabular"
                >
                  <option value={48000}>48 kHz</option>
                  <option value={44100}>44.1 kHz</option>
                </select>
              </div>
            )
          }
        />

        {!session ? (
          <StudioEmptyState
            title={hasSource ? 'Master dışa aktarım için henüz hazır değil' : 'Dışa aktarım için önce ses dosyası yükleyin'}
            description={
              hasSource
                ? 'Onaylı WAV, FLAC ve MP3 çıktılarını açmak için ANALYZE & IMPROVE zincirini tamamlayın.'
                : 'Dashboard üzerinden ses dosyanızı yükleyip ANALYZE & IMPROVE işlemini tamamladığınızda doğrulamalı export seçenekleri burada açılır.'
            }
            actionLabel={hasSource ? 'ANALYZE & IMPROVE Başlat' : "Dashboard'a Git ve Ses Yükle"}
            onAction={hasSource ? onRunPipeline : onOpenDashboard}
            actionDisabled={isProcessing}
          />
        ) : (
          <div className="space-y-5">
            {canExport ? (
              <div className="flex flex-wrap items-center justify-between gap-2 bg-[#0E1118] border border-[#222938] rounded-md px-4 py-3 text-xs">
                <div className="flex items-center gap-2 text-[#E6EAF2]">
                  <CheckCircle2 className="w-4 h-4 text-[#16A34A] shrink-0" />
                  <span>
                    QC Onaylı Master: <strong>{session.fileName}</strong> · {session.afterAnalysis.integratedLufs.toFixed(2)} LUFS ·{' '}
                    {session.afterAnalysis.truePeakDbtp.toFixed(2)} dBTP · DR {session.afterAnalysis.dynamicRangeDr.toFixed(1)} · {session.afterAnalysis.clippedSamples} Clip
                  </span>
                </div>
                <span className="font-mono-tabular text-[#8B97AD]">
                  Kaynak SHA-256: {session.sha256.slice(0, 12)} · Run: {session.runId}
                </span>
              </div>
            ) : (
              <div className="bg-[#DC2626]/10 border border-[#DC2626]/35 rounded-md p-4 space-y-2.5 text-xs">
                <div className="flex items-center gap-2 font-semibold text-[#FECACA]">
                  <ShieldAlert className="w-4 h-4 text-[#DC2626] shrink-0" />
                  Dışa Aktarım Kesin Olarak Engellendi — QC Başarısız
                </div>
                <ul className="list-disc pl-5 text-[#FCA5A5] space-y-1">
                  {gate.reasons.map((r, i) => (
                    <li key={i}>{r}</li>
                  ))}
                </ul>
                {session.qcReport.failedChecks.length > 0 && (
                  <div className="divide-y divide-[#DC2626]/20 pt-1">
                    {session.qcReport.failedChecks.map((fc) => (
                      <div key={fc.id} className="py-1.5 text-[#E6EAF2]">
                        <strong className="text-[#FCA5A5]">{fc.metric}</strong> · Ölçüm:{' '}
                        <span className="font-mono-tabular">{fc.afterValue}</span> · Eşik:{' '}
                        <span className="font-mono-tabular text-[#F59E0B]">{fc.threshold}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* 4 Verified Real-File Format Cards */}
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
              {formatList.map((fmtId) => {
                const spec = EXPORT_FORMAT_SPECS[fmtId];
                const available = isFormatAvailable(fmtId);
                const latestForFormat = verifiedExports.find((v) => v.format === fmtId);
                const isPrimary = fmtId === 'wav24';
                const busyThis = exportBusy === fmtId;

                return (
                  <div
                    key={fmtId}
                    className="bg-[#0E1118] border border-[#222938] rounded-md p-5 flex flex-col justify-between gap-4"
                  >
                    <div className="space-y-2">
                      <div className="flex items-baseline justify-between gap-2">
                        <h2 className="text-sm font-semibold text-[#F8FAFC]">{spec.label}</h2>
                        <span className="font-mono-tabular text-[11px] text-[#8B97AD] shrink-0">
                          {exportSampleRate === 44100 ? '44.1 kHz' : '48 kHz'}
                        </span>
                      </div>
                      <p className="text-xs text-[#8B97AD] leading-relaxed">{spec.description}</p>
                      <div className="text-[11px] font-mono-tabular text-[#94A3B8] pt-1">
                        {latestForFormat ? (
                          <span className={latestForFormat.qcApproved ? 'text-[#16A34A]' : 'text-[#DC2626]'}>
                            Doğrulandı ({latestForFormat.qcVerdict}) · {latestForFormat.reopened.integratedLufs.toFixed(2)} LUFS ·{' '}
                            {latestForFormat.reopened.truePeakDbtp.toFixed(2)} dBTP
                          </span>
                        ) : !available ? (
                          <span className="text-[#D97706]">Yerel FFmpeg kodlayıcı bulunamadı</span>
                        ) : (
                          <span>Tavan ≤ {spec.maxTruePeakCeilingDbtp.toFixed(1)} dBTP · Yeniden Açma QC</span>
                        )}
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={!canExport || !available || Boolean(exportBusy)}
                      onClick={() => onExportFormat(fmtId)}
                      className={`inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-md text-xs font-semibold cursor-pointer disabled:cursor-not-allowed whitespace-nowrap ${
                        isPrimary
                          ? 'bg-[#F59E0B] hover:bg-[#D97706] disabled:bg-[#222938] disabled:text-[#64748B] text-[#0B0D11]'
                          : 'bg-[#1B2230] hover:bg-[#252E40] disabled:bg-[#161B26] disabled:text-[#64748B] border border-[#303A4F] text-[#E6EAF2]'
                      }`}
                    >
                      <Download className="w-4 h-4 shrink-0" />
                      {!canExport
                        ? 'QC Onayı Gerekli (Kilitli)'
                        : !available
                          ? 'Kodlayıcı Devre Dışı'
                          : busyThis
                            ? 'Üretiliyor & Ölçülüyor…'
                            : `${spec.shortLabel} Doğrula & İndir`}
                    </button>
                  </div>
                );
              })}
            </div>

            {exportBusy && onCancelExport && (
              <div className="flex flex-wrap items-center justify-between gap-3 bg-[#171C28] border border-[#F59E0B]/40 rounded-md px-4 py-2.5 text-xs">
                <span className="text-[#FDE68A] font-mono-tabular">
                  Gerçek dosya diskte üretiliyor ve bağımsız QC ile yeniden ölçülüyor ({exportBusy.toUpperCase()})…
                </span>
                <button
                  type="button"
                  onClick={onCancelExport}
                  className="px-3 py-1.5 rounded-md bg-[#DC2626]/15 hover:bg-[#DC2626]/25 border border-[#DC2626]/50 text-[#FECACA] text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F59E0B]"
                >
                  Dışa Aktarımı İptal Et
                </button>
              </div>
            )}

            {exportMessage && (
              <p className="text-xs text-[#93C5FD] font-mono-tabular bg-[#0E1118] border border-[#222938] rounded-md px-4 py-2.5">
                {exportMessage}
              </p>
            )}

            {/* Verified Export Readback Table (Real Re-Opened Measurements) */}
            {verifiedExports.length > 0 && (
              <div className="space-y-2.5 pt-2 border-t border-[#202736]">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <h3 className="font-semibold text-[#F8FAFC]">
                    Diskten Yeniden Açılan Bağımsız Export Doğrulama Kayıtları ({verifiedExports.length})
                  </h3>
                  <span className="text-[#8B97AD]">
                    Her satır gerçek dosyanın üretilip yeniden çözümlenerek ölçülen sonuçlarını gösterir
                  </span>
                </div>
                <div className="overflow-x-auto border border-[#222938] rounded-md">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-[#202736] bg-[#0E1118] text-[#8B97AD]">
                        <th className="py-2 px-3 font-medium">Format / Codec</th>
                        <th className="py-2 px-3 font-medium">Dosya</th>
                        <th className="py-2 px-3 font-medium text-right">Boyut</th>
                        <th className="py-2 px-3 font-medium text-right">LUFS (Δ)</th>
                        <th className="py-2 px-3 font-medium text-right">4x True Peak (Δ)</th>
                        <th className="py-2 px-3 font-medium text-right">Clip / Faz</th>
                        <th className="py-2 px-3 font-medium text-right">SHA-256</th>
                        <th className="py-2 px-3 font-medium text-right">QC</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#1B2230]">
                      {verifiedExports.map((exp, idx) => (
                        <tr key={`${exp.sha256}-${idx}`} className="hover:bg-[#171C28]">
                          <td className="py-2.5 px-3 font-medium text-[#F8FAFC] whitespace-nowrap">
                            {EXPORT_FORMAT_SPECS[exp.format].shortLabel}
                            <span className="text-[#8B97AD] font-normal ml-1.5">
                              ({exp.codecName} · {(exp.sampleRate / 1000).toFixed(1)} kHz)
                            </span>
                          </td>
                          <td className="py-2.5 px-3 font-mono-tabular text-[#CBD5E1] max-w-[240px] truncate" title={exp.fileName}>
                            {exp.fileName}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono-tabular text-[#94A3B8] whitespace-nowrap">
                            {(exp.byteLength / 1024).toFixed(1)} KB
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono-tabular text-[#E6EAF2] whitespace-nowrap">
                            {exp.reopened.integratedLufs.toFixed(2)} ({exp.lufsDeltaLu >= 0 ? '+' : ''}{exp.lufsDeltaLu.toFixed(2)})
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono-tabular text-[#E6EAF2] whitespace-nowrap">
                            {exp.reopened.truePeakDbtp.toFixed(2)} dBTP ({exp.truePeakDeltaDb >= 0 ? '+' : ''}{exp.truePeakDeltaDb.toFixed(2)})
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono-tabular text-[#CBD5E1] whitespace-nowrap">
                            {exp.reopened.clippedSamples} · {exp.reopened.phaseCorrelation.toFixed(3)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono-tabular text-[#8B97AD]" title={exp.sha256}>
                            {exp.sha256.slice(0, 12)}…
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono-tabular font-semibold whitespace-nowrap">
                            <span
                              className={
                                exp.qcVerdict === 'PASS'
                                  ? 'text-[#16A34A]'
                                  : exp.qcVerdict === 'WARN'
                                    ? 'text-[#D97706]'
                                    : 'text-[#DC2626]'
                              }
                            >
                              {exp.qcVerdict}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Engineering Report Downloads (JSON + Markdown) */}
            <div className="flex flex-wrap items-center justify-between gap-4 pt-4 border-t border-[#202736]">
              <div>
                <h3 className="text-sm font-semibold text-[#F8FAFC]">Mühendislik &amp; Bağımsız QC Raporu</h3>
                <p className="text-xs text-[#8B97AD] mt-0.5">
                  Tam SHA-256 kayıtları, 10 noktalı QC tablosu, rollback dökümü ve doğrulanmış çıktı ölçümlerini indirir (ses verisi içermez).
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={onDownloadReportJson}
                  className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md bg-[#1B2230] hover:bg-[#252E40] border border-[#2D364A] text-xs font-medium text-[#E6EAF2] cursor-pointer whitespace-nowrap"
                >
                  <FileJson className="w-3.5 h-3.5 text-[#F59E0B]" />
                  JSON Rapor İndir
                </button>
                <button
                  type="button"
                  onClick={onDownloadReportMarkdown}
                  className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md bg-[#1B2230] hover:bg-[#252E40] border border-[#2D364A] text-xs font-medium text-[#E6EAF2] cursor-pointer whitespace-nowrap"
                >
                  <FileText className="w-3.5 h-3.5 text-[#38BDF8]" />
                  Markdown (.md) İndir
                </button>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Windows 11 Desktop Source Package Download (Explicitly source-only, no prebuilt EXE) */}
      <section className="bg-[#131720] border border-[#262D3D] rounded-lg p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="max-w-2xl space-y-1.5">
            <h2 className="text-base font-semibold text-[#F8FAFC]">
              Windows 11 Masaüstü Kaynak Paketi (Python / PySide6 — Derlenmiş .EXE İçermez)
            </h2>
            <p className="text-xs text-[#8B97AD] leading-relaxed">
              Bu paket hazır derlenmiş Windows .EXE dosyası içermez; yerel Windows 11 makinenizde derleyebileceğiniz Python/PySide6 kaynak kodlarını, ana motorla birebir eşitlenmiş ortak mastering_profiles.json dosyasını (-14.0 LUFS / -1.2 dBTP) ve PyInstaller derleme betiğini (build_windows_exe.ps1) sağlar.
            </p>
            <p className="text-xs text-[#D97706] font-mono-tabular">
              Windows 11 .EXE Doğrulama Durumu: DOĞRULANMADI (Mevcut ortam: {serverCapabilities.platform || 'Linux/Web'} — yerel Windows 11 üzerinde ayrı test gerektirir)
            </p>
          </div>
          <button
            type="button"
            onClick={onDownloadWindowsPackage}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-md bg-[#1B2230] hover:bg-[#252E40] border border-[#F59E0B]/60 text-[#F8FAFC] text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0"
          >
            <Download className="w-4 h-4 text-[#F59E0B]" />
            Windows 11 Kaynak Paketi (.ZIP)
          </button>
        </div>
      </section>
    </div>
  );
};

/* ==================== PROJECT HISTORY VIEW ==================== */
interface ProjectHistoryViewProps {
  history: ProjectHistoryRecord[];
  onDeleteRecord: (id: string) => void;
  onClearHistory: () => void;
  onSaveProject?: () => void;
  onOpenProjectFile?: (file: File) => void;
  onRestoreHistoryRecord?: (record: ProjectHistoryRecord) => void;
  projectStatusMessage?: string | null;
  desktopProjects?: DesktopSavedProjectItem[];
  onLoadDesktopProject?: (fileName: string) => void;
  onOpenDesktopProjectsFolder?: () => void;
}

export const ProjectHistoryView: React.FC<ProjectHistoryViewProps> = ({
  history,
  onDeleteRecord,
  onClearHistory,
  onSaveProject,
  onOpenProjectFile,
  onRestoreHistoryRecord,
  projectStatusMessage,
  desktopProjects = [],
  onLoadDesktopProject,
  onOpenDesktopProjectsFolder,
}) => {
  const [query, setQuery] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const projectFileInputRef = useRef<HTMLInputElement | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return history;
    return history.filter(
      (h) =>
        h.fileName.toLowerCase().includes(q) ||
        h.genreLabel.toLowerCase().includes(q) ||
        h.sha256Short.toLowerCase().includes(q) ||
        (h.runId && h.runId.toLowerCase().includes(q))
    );
  }, [history, query]);

  const toggleCompare = (id: string) => {
    setCompareIds((prev) => {
      if (prev.includes(id)) return prev.filter((item) => item !== id);
      if (prev.length >= 2) return [prev[1], id];
      return [...prev, id];
    });
  };

  const activeComparison = useMemo(() => {
    if (compareIds.length !== 2) return null;
    const recA = history.find((h) => h.id === compareIds[0]);
    const recB = history.find((h) => h.id === compareIds[1]);
    if (!recA || !recB) return null;
    return compareHistoryRecords(recA, recB);
  }, [compareIds, history]);

  return (
    <div className="space-y-6">
      {/* Project Save / Open / Restore Bar (.quantune.json) */}
      <section className="bg-[#131720] border border-[#262D3D] rounded-lg p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-[#F8FAFC]">
              Proje Kaydetme, Açma &amp; Geri Yükleme (.quantune.json)
            </h2>
            <p className="text-xs text-[#8B97AD] mt-1">
              Mevcut işlem profilinizi, motor ayarlarınızı, Mixing/Mastering kontrol rafınızı, Repair modül tercihlerinizi ve kaynak SHA-256 bilgisini ses verisi kopyalamadan taşınabilir proje dosyası olarak kaydedin veya geri yükleyin.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            {onSaveProject && (
              <button
                type="button"
                onClick={onSaveProject}
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md bg-[#F59E0B] hover:bg-[#D97706] text-[#0B0D11] text-xs font-semibold cursor-pointer whitespace-nowrap"
              >
                <Save className="w-3.5 h-3.5" />
                Projeyi Kaydet (.quantune.json)
              </button>
            )}
            {onOpenProjectFile && (
              <>
                <input
                  ref={projectFileInputRef}
                  type="file"
                  accept=".quantune.json,.json,application/json"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) onOpenProjectFile(file);
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  onClick={() => projectFileInputRef.current?.click()}
                  className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md bg-[#1B2230] hover:bg-[#252E40] border border-[#2D364A] text-[#E6EAF2] text-xs font-medium cursor-pointer whitespace-nowrap"
                >
                  <FolderOpen className="w-3.5 h-3.5 text-[#F59E0B]" />
                  Proje Aç (.quantune.json)
                </button>
              </>
            )}
            {onOpenDesktopProjectsFolder && (
              <button
                type="button"
                onClick={onOpenDesktopProjectsFolder}
                className="inline-flex items-center gap-2 px-3 py-2 rounded-md bg-[#0E1118] hover:bg-[#1A2130] border border-[#262D3D] text-[#CBD5E1] text-xs font-medium cursor-pointer whitespace-nowrap"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                Proje Klasörünü Aç
              </button>
            )}
          </div>
        </div>

        {projectStatusMessage && (
          <div className="bg-[#0E1118] border border-[#262D3D] rounded-md px-3.5 py-2 text-xs text-[#E6EAF2]">
            {projectStatusMessage}
          </div>
        )}

        {desktopProjects.length > 0 && onLoadDesktopProject && (
          <div className="pt-3 border-t border-[#202736] space-y-2">
            <div className="text-xs font-medium text-[#CBD5E1]">
              Masaüstü Proje Klasöründeki Kayıtlar ({desktopProjects.length})
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {desktopProjects.slice(0, 9).map((item) => (
                <div
                  key={item.fileName}
                  className="flex items-center justify-between gap-2 bg-[#0E1118] border border-[#222938] rounded-md px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-mono-tabular text-[#F8FAFC] truncate" title={item.fileName}>
                      {item.fileName}
                    </div>
                    <div className="text-[11px] text-[#8B97AD]">
                      {(item.sizeBytes / 1024).toFixed(1)} KB · {new Date(item.modifiedAt).toLocaleString('tr-TR')}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onLoadDesktopProject(item.fileName)}
                    className="px-2.5 py-1 rounded bg-[#1B2230] hover:bg-[#252E40] border border-[#2D364A] text-[11px] font-medium text-[#F59E0B] cursor-pointer shrink-0"
                  >
                    Aç
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      <section className="bg-[#131720] border border-[#262D3D] rounded-lg p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-[#202736]">
          <div>
            <h1 className="text-xl font-semibold text-[#F8FAFC]">Project History</h1>
            <p className="text-xs text-[#8B97AD] mt-1">
              Oturum geçmişinde ses dosyası saklanmaz; yalnızca akustik ölçümler, ayarlar, QC raporları ve SHA-256 kayıtları yerel tarayıcıda tutulur. Herhangi bir oturumun ayarlarını tek tıkla geri yükleyebilir veya iki kaydı yan yana karşılaştırabilirsiniz.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Parça, tür, runId veya SHA-256..."
                aria-label="Proje geçmişinde ara"
                className="pl-8 pr-3 py-1.5 rounded-md bg-[#0E1118] border border-[#262D3D] text-xs text-[#E6EAF2] placeholder:text-[#64748B] focus:outline-none focus:border-[#F59E0B]"
              />
            </div>
            {compareIds.length > 0 && (
              <button
                type="button"
                onClick={() => setCompareIds([])}
                className="px-3 py-1.5 rounded-md bg-[#0E1118] border border-[#2C3549] text-xs text-[#CBD5E1] hover:text-[#F8FAFC] cursor-pointer whitespace-nowrap"
              >
                Karşılaştırmayı Temizle ({compareIds.length}/2)
              </button>
            )}
            {history.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setCompareIds([]);
                  setExpandedId(null);
                  onClearHistory();
                }}
                className="px-3 py-1.5 rounded-md bg-[#0E1118] border border-[#2C3549] text-xs text-[#94A3B8] hover:text-[#DC2626] cursor-pointer whitespace-nowrap"
              >
                Geçmişi Temizle
              </button>
            )}
          </div>
        </div>

        {/* Side-by-Side Comparison Panel when 2 history sessions are selected */}
        {activeComparison && (
          <div className="bg-[#0E1118] border border-[#F59E0B]/45 rounded-md p-4 space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-semibold text-[#F8FAFC]">
                <GitCompare className="w-4 h-4 text-[#F59E0B]" />
                İki Oturum Karşılaştırması (A → B)
              </div>
              <span className="font-mono-tabular text-[#94A3B8]">
                {activeComparison.sameSourceSha256
                  ? 'Aynı Kaynak SHA-256 Doğrulandı'
                  : 'Farklı Kaynak Dosyaları'}
              </span>
            </div>
            <p className="text-[#CBD5E1]">{activeComparison.summary}</p>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 font-mono-tabular">
              <div>
                <div className="text-[#8B97AD] font-sans">Oturum A / B</div>
                <div className="text-[#F8FAFC] truncate">{activeComparison.recordA.fileName}</div>
                <div className="text-[#F59E0B] truncate">{activeComparison.recordB.fileName}</div>
              </div>
              <div>
                <div className="text-[#8B97AD] font-sans">Final LUFS (Δ)</div>
                <div className="text-[#CBD5E1]">
                  {activeComparison.recordA.afterLufs.toFixed(2)} → {activeComparison.recordB.afterLufs.toFixed(2)}
                </div>
                <div className="text-[#F8FAFC] font-semibold">
                  {activeComparison.afterLufsDeltaLu >= 0 ? '+' : ''}{activeComparison.afterLufsDeltaLu.toFixed(2)} LU
                </div>
              </div>
              <div>
                <div className="text-[#8B97AD] font-sans">4x True Peak (Δ)</div>
                <div className="text-[#CBD5E1]">
                  {activeComparison.recordA.afterPeak.toFixed(2)} → {activeComparison.recordB.afterPeak.toFixed(2)} dBTP
                </div>
                <div className="text-[#F8FAFC] font-semibold">
                  {activeComparison.afterPeakDeltaDb >= 0 ? '+' : ''}{activeComparison.afterPeakDeltaDb.toFixed(2)} dB
                </div>
              </div>
              <div>
                <div className="text-[#8B97AD] font-sans">Dinamik Aralık (Δ)</div>
                <div className="text-[#CBD5E1]">
                  {typeof activeComparison.recordA.afterDr === 'number' && typeof activeComparison.recordB.afterDr === 'number'
                    ? `DR ${activeComparison.recordA.afterDr.toFixed(1)} → ${activeComparison.recordB.afterDr.toFixed(1)}`
                    : '—'}
                </div>
                <div className="text-[#F8FAFC] font-semibold">
                  {activeComparison.afterDrDelta !== null
                    ? `${activeComparison.afterDrDelta >= 0 ? '+' : ''}${activeComparison.afterDrDelta.toFixed(1)} DR`
                    : '—'}
                </div>
              </div>
              <div>
                <div className="text-[#8B97AD] font-sans">Faz / Rollback</div>
                <div className="text-[#CBD5E1]">
                  {typeof activeComparison.recordA.afterPhase === 'number' && typeof activeComparison.recordB.afterPhase === 'number'
                    ? `${activeComparison.recordA.afterPhase.toFixed(3)} → ${activeComparison.recordB.afterPhase.toFixed(3)}`
                    : '—'}
                </div>
                <div className="text-[#F8FAFC] font-semibold">
                  Rollback: {activeComparison.recordA.rollbacksCount} → {activeComparison.recordB.rollbacksCount}
                </div>
              </div>
            </div>
          </div>
        )}

        {filtered.length === 0 ? (
          <p className="text-sm text-[#8B97AD]">
            {history.length === 0
              ? 'Henüz tamamlanmış proje kaydı yok. Dashboard üzerinden bir parçayı işlediğinizde yalnızca ölçümler, ayarlar ve SHA-256 kayıtları otomatik kaydedilir.'
              : 'Arama kriterine uyan proje kaydı bulunamadı.'}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#202736] bg-[#0E1118] text-[#8B97AD]">
                  <th className="py-2.5 px-3 font-medium whitespace-nowrap">Kıyas</th>
                  <th className="py-2.5 px-3 font-medium whitespace-nowrap">Dosya / Oturum</th>
                  <th className="py-2.5 px-3 font-medium whitespace-nowrap">Tür</th>
                  <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">LUFS (Önce → Sonra)</th>
                  <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">True Peak / DR</th>
                  <th className="py-2.5 px-3 font-medium whitespace-nowrap">QC Kararı</th>
                  <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">Çıktılar</th>
                  <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">SHA-256</th>
                  <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">İşlem</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1B2230]">
                {filtered.map((rec) => {
                  const isExpanded = expandedId === rec.id;
                  const compareIdx = compareIds.indexOf(rec.id);
                  const exportCount = rec.exports?.length ?? 0;
                  const qcOk = rec.qcApproved ?? rec.qcStatus !== 'DİKKAT GEREKTİRİR';

                  return (
                    <React.Fragment key={rec.id}>
                      <tr className="hover:bg-[#171C28]">
                        <td className="py-3 px-3 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => toggleCompare(rec.id)}
                            aria-pressed={compareIdx >= 0}
                            className={`px-2 py-1 rounded text-[11px] font-mono-tabular font-semibold cursor-pointer border ${
                              compareIdx === 0
                                ? 'bg-[#F59E0B] border-[#F59E0B] text-[#0B0D11]'
                                : compareIdx === 1
                                  ? 'bg-[#38BDF8] border-[#38BDF8] text-[#0B0D11]'
                                  : 'bg-[#0E1118] border-[#262D3D] text-[#8B97AD] hover:text-[#E6EAF2]'
                            }`}
                          >
                            {compareIdx === 0 ? 'A' : compareIdx === 1 ? 'B' : 'Seç'}
                          </button>
                        </td>
                        <td className="py-3 px-3">
                          <div className="font-medium text-[#F8FAFC]">{rec.fileName}</div>
                          <div className="font-mono-tabular text-[11px] text-[#8B97AD]">
                            {rec.runId ? `${rec.runId} · ` : ''}
                            {new Date(rec.createdAt).toLocaleString('tr-TR')}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-[#CBD5E1]">{rec.genreLabel}</td>
                        <td className="py-3 px-3 text-right font-mono-tabular text-[#CBD5E1] whitespace-nowrap">
                          {rec.beforeLufs.toFixed(1)} → {rec.afterLufs.toFixed(1)}
                        </td>
                        <td className="py-3 px-3 text-right font-mono-tabular text-[#CBD5E1] whitespace-nowrap">
                          {rec.afterPeak.toFixed(2)} dBTP
                          {typeof rec.afterDr === 'number' && (
                            <span className="text-[#8B97AD]"> · DR {rec.afterDr.toFixed(1)}</span>
                          )}
                        </td>
                        <td className="py-3 px-3 font-medium whitespace-nowrap">
                          <span className={qcOk ? 'text-[#16A34A]' : 'text-[#DC2626]'}>
                            {rec.qcStatus}
                          </span>
                        </td>
                        <td className="py-3 px-3 text-right font-mono-tabular text-[#94A3B8] whitespace-nowrap">
                          {exportCount > 0 ? `${exportCount} format` : '—'}
                        </td>
                        <td className="py-3 px-3 text-right font-mono-tabular text-[#8B97AD]" title={rec.sha256 || rec.sha256Short}>
                          {rec.sha256Short}
                        </td>
                        <td className="py-3 px-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            {onRestoreHistoryRecord && rec.settingsSnapshot && (
                              <button
                                type="button"
                                onClick={() => onRestoreHistoryRecord(rec)}
                                title="Bu oturumun motor ayarlarını geri yükle"
                                aria-label={`${rec.fileName} ayarlarını geri yükle`}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#0E1118] hover:bg-[#1B2230] border border-[#262D3D] text-[11px] text-[#F59E0B] cursor-pointer"
                              >
                                <RotateCcw className="w-3 h-3" />
                                Geri Yükle
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setExpandedId(isExpanded ? null : rec.id)}
                              aria-expanded={isExpanded}
                              aria-label={`${rec.fileName} detaylarını ${isExpanded ? 'kapat' : 'aç'}`}
                              className="p-1 text-[#8B97AD] hover:text-[#F8FAFC] cursor-pointer"
                            >
                              {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setCompareIds((prev) => prev.filter((id) => id !== rec.id));
                                onDeleteRecord(rec.id);
                              }}
                              aria-label={`${rec.fileName} kaydını sil`}
                              className="p-1 text-[#8B97AD] hover:text-[#DC2626] cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                      {isExpanded && (
                        <tr className="bg-[#0E1118]">
                          <td colSpan={9} className="p-4 space-y-3 border-t border-[#1E2534]">
                            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
                              <div className="space-y-1">
                                <div className="text-[#8B97AD] font-medium">SHA-256 Kayıtları (Ses Dosyası Saklanmaz)</div>
                                <div className="font-mono-tabular text-[11px] text-[#CBD5E1] break-all">
                                  Kaynak: {rec.sha256 || rec.sha256Short}
                                </div>
                                {rec.pcmSha256 && (
                                  <div className="font-mono-tabular text-[11px] text-[#94A3B8] break-all">
                                    PCM: {rec.pcmSha256.slice(0, 32)}…
                                  </div>
                                )}
                                {rec.exportedWavSha256 && (
                                  <div className="font-mono-tabular text-[11px] text-[#94A3B8] break-all">
                                    WAV: {rec.exportedWavSha256.slice(0, 32)}…
                                  </div>
                                )}
                              </div>

                              <div className="space-y-1">
                                <div className="text-[#8B97AD] font-medium">Ölçüm &amp; Rezonans Özeti</div>
                                <div className="font-mono-tabular text-[#E6EAF2]">
                                  Faz: {typeof rec.beforePhase === 'number' ? rec.beforePhase.toFixed(3) : '—'} →{' '}
                                  {typeof rec.afterPhase === 'number' ? rec.afterPhase.toFixed(3) : '—'} · Clip:{' '}
                                  {typeof rec.afterClips === 'number' ? rec.afterClips : '—'}
                                </div>
                                <div className="text-[#94A3B8]">
                                  Rezonanslar: {rec.resonanceSummary || 'Kayıt yok'}
                                </div>
                                {rec.decisionPlanSummary && (
                                  <div className="text-[#8B97AD]">{rec.decisionPlanSummary}</div>
                                )}
                              </div>

                              <div className="space-y-1">
                                <div className="text-[#8B97AD] font-medium">Oturum Ayarları</div>
                                {rec.settingsSnapshot ? (
                                  <div className="font-mono-tabular text-[11px] text-[#CBD5E1] space-y-0.5">
                                    <div>
                                      Profil: {resolveProcessingProfile(rec.settingsSnapshot.processingProfile).name} · Karakter %
                                      {Math.round(rec.settingsSnapshot.preserveCharacterWeight * 100)}
                                    </div>
                                    <div>
                                      Örnekleme: {rec.settingsSnapshot.exportSampleRate} Hz · Katı QC:{' '}
                                      {rec.settingsSnapshot.strictQcRollback ? 'Açık' : 'Kapalı'}
                                    </div>
                                    <div>
                                      Referans: {rec.settingsSnapshot.referenceMatchEnabled ? 'Açık' : 'Kapalı'} · A/B Eşit Ses:{' '}
                                      {rec.settingsSnapshot.loudnessMatchedAB ? 'Açık' : 'Kapalı'}
                                    </div>
                                  </div>
                                ) : (
                                  <div className="text-[#8B97AD]">Eski sürüm kaydı</div>
                                )}
                              </div>
                            </div>

                            {rec.exports && rec.exports.length > 0 && (
                              <div className="pt-2 border-t border-[#1E2534] space-y-1.5">
                                <div className="text-[11px] font-medium text-[#8B97AD]">
                                  Doğrulanmış Export Çıktıları ({rec.exports.length})
                                </div>
                                <div className="divide-y divide-[#1A2130]">
                                  {rec.exports.map((ex, i) => (
                                    <div key={`${ex.sha256}-${i}`} className="py-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono-tabular">
                                      <span className="text-[#E6EAF2]">
                                        [{ex.format.toUpperCase()}] {ex.fileName}
                                      </span>
                                      <span className="text-[#94A3B8]">
                                        {ex.reopenedLufs.toFixed(2)} LUFS · {ex.reopenedTruePeakDbtp.toFixed(2)} dBTP · {ex.reopenedClippedSamples} clip ·{' '}
                                        <span className={ex.qcApproved ? 'text-[#16A34A]' : 'text-[#DC2626]'}>
                                          {ex.qcVerdict}
                                        </span>{' '}
                                        · SHA {ex.sha256.slice(0, 12)}
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};

/* ==================== SETTINGS VIEW ==================== */
interface SettingsViewProps {
  settings: EngineSettings;
  onUpdateSettings: (patch: Partial<EngineSettings>) => void;
  onResetSettings: () => void;
  desktopRuntime?: DesktopRuntimeUiInfo | null;
  onOpenDesktopProjectsFolder?: () => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  onUpdateSettings,
  onResetSettings,
  desktopRuntime,
  onOpenDesktopProjectsFolder,
}) => {
  const activeProfileSpec = resolveProcessingProfile(settings.processingProfile);

  return (
    <div className="space-y-6">
      <section className="bg-[#131720] border border-[#262D3D] rounded-lg p-6 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-[#202736]">
          <div>
            <h1 className="text-xl font-semibold text-[#F8FAFC]">Settings &amp; Donanım Optimizasyonu</h1>
            <p className="text-xs text-[#8B97AD] mt-1">
              Hedef profil: Windows 11 · 8 GB RAM · CPU-Only Deterministik DSP (RTX 3050 yalnızca arayüz hızlandırması içindir; tüm ses analizi ve mastering işlemleri CPU üzerinde çalışır).
            </p>
          </div>
          <button
            type="button"
            onClick={onResetSettings}
            className="px-3.5 py-2 rounded-md bg-[#1B2230] hover:bg-[#252E40] border border-[#2D364A] text-xs font-medium text-[#E6EAF2] cursor-pointer whitespace-nowrap"
          >
            Varsayılanlara Dön
          </button>
        </div>

        {/* Processing Character Profile (#1 Natural/Transparent, #2 Balanced/Studio) */}
        <div className="pb-5 border-b border-[#202736] space-y-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[#F8FAFC]">
                İşlem Karakter Profili (Mastering &amp; Mixing Yaklaşımı)
              </h2>
              <p className="text-xs text-[#8B97AD] mt-0.5">
                Varsayılan öncelik Natural / Transparent olarak ayarlıdır; her iki profil de aynı 10 noktalı bağımsız QC ve -1.2 dBTP tavan korumasını zorunlu kılar.
              </p>
            </div>
            <span className="font-mono-tabular text-xs text-[#F59E0B]">
              Aktif: {activeProfileSpec.name}
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {(['natural-transparent', 'balanced-studio'] as const).map((profileId) => {
              const spec = PROCESSING_PROFILES[profileId];
              const selected = activeProfileSpec.id === profileId;
              return (
                <button
                  key={profileId}
                  type="button"
                  onClick={() =>
                    onUpdateSettings({
                      processingProfile: profileId,
                      preserveCharacterWeight: spec.defaultPreserveCharacterWeight,
                    })
                  }
                  className={`text-left p-4 rounded-md border transition-colors cursor-pointer ${
                    selected
                      ? 'bg-[#1A2130] border-[#F59E0B]'
                      : 'bg-[#0E1118] border-[#222938] hover:border-[#37435B]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-[#F8FAFC]">{spec.name}</span>
                    <span className="font-mono-tabular text-[11px] text-[#F59E0B]">{spec.badge}</span>
                  </div>
                  <p className="text-xs text-[#94A3B8] mt-1.5 leading-relaxed">{spec.description}</p>
                  <div className="mt-2.5 pt-2 border-t border-[#1F2636] font-mono-tabular text-[11px] text-[#8B97AD] flex items-center justify-between">
                    <span>Karakter Koruma: %{Math.round(spec.defaultPreserveCharacterWeight * 100)}</span>
                    <span>Maks Limiter GR ≤ {spec.maxLimiterGrCapDb.toFixed(1)} dB</span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 text-xs">
          <div className="space-y-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#F8FAFC]">
              <Cpu className="w-4 h-4 text-[#F59E0B]" />
              Bellek &amp; CPU Yönetimi
            </div>

            <div className="space-y-1.5">
              <label htmlFor="chunk-select" className="block text-[#CBD5E1] font-medium">
                Chunk İşleme Tampon Boyutu (8 GB RAM Koruması)
              </label>
              <select
                id="chunk-select"
                value={settings.chunkSizeFrames}
                onChange={(e) =>
                  onUpdateSettings({ chunkSizeFrames: Number(e.target.value) as 16384 | 32768 | 65536 })
                }
                className="w-full px-3 py-2 rounded-md bg-[#0E1118] border border-[#262D3D] text-[#E6EAF2] font-mono-tabular"
              >
                <option value={16384}>16,384 frames (Ultra Düşük RAM)</option>
                <option value={32768}>32,768 frames (Önerilen · 8 GB RAM Dengeli)</option>
                <option value={65536}>65,536 frames (Yüksek CPU Verimi)</option>
              </select>
            </div>

            <label className="flex items-start gap-2.5 cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={settings.fastPreScanMode}
                onChange={(e) => onUpdateSettings({ fastPreScanMode: e.target.checked })}
                className="accent-[#F59E0B] mt-0.5 w-4 h-4"
              />
              <span>
                <strong className="block text-[#E6EAF2]">Fast Analysis Ön Tarama Modu</strong>
                <span className="text-[#8B97AD]">
                  Önce hızlı tarama yapar, yalnızca sorun tespit edilen kesitlerde yoğun FFT derinleştirme uygular.
                </span>
              </span>
            </label>

            <label className="flex items-start gap-2.5 cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={settings.strictQcRollback}
                onChange={(e) => onUpdateSettings({ strictQcRollback: e.target.checked })}
                className="accent-[#F59E0B] mt-0.5 w-4 h-4"
              />
              <span>
                <strong className="block text-[#E6EAF2]">Katı Bağımsız Kalite Kontrol &amp; Rollback</strong>
                <span className="text-[#8B97AD]">
                  Faz çökmesi, clipping artışı veya aşırı dinamik kaybında ilgili DSP aşamasını otomatik geri alır.
                </span>
              </span>
            </label>
          </div>

          <div className="space-y-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#F8FAFC]">
              <HardDrive className="w-4 h-4 text-[#F59E0B]" />
              Çıkış &amp; Dinleme Standartları
            </div>

            <div className="space-y-1.5">
              <label htmlFor="sr-select" className="block text-[#CBD5E1] font-medium">
                Master Export Örnekleme Hızı
              </label>
              <select
                id="sr-select"
                value={settings.exportSampleRate}
                onChange={(e) =>
                  onUpdateSettings({ exportSampleRate: Number(e.target.value) as 44100 | 48000 })
                }
                className="w-full px-3 py-2 rounded-md bg-[#0E1118] border border-[#262D3D] text-[#E6EAF2] font-mono-tabular"
              >
                <option value={48000}>48,000 Hz / 24-bit (Profesyonel Standart)</option>
                <option value={44100}>44,100 Hz / 24-bit (CD / Streaming)</option>
              </select>
            </div>

            <label className="flex items-start gap-2.5 cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={settings.loudnessMatchedAB}
                onChange={(e) => onUpdateSettings({ loudnessMatchedAB: e.target.checked })}
                className="accent-[#F59E0B] mt-0.5 w-4 h-4"
              />
              <span>
                <strong className="block text-[#E6EAF2]">Varsayılan Eşit Ses Seviyeli A/B Karşılaştırma</strong>
                <span className="text-[#8B97AD]">
                  Önce/Sonra dinlemede yalnızca ses artışının algıyı yanıltmasını önlemek için otomatik kazanç telafisi uygular.
                </span>
              </span>
            </label>
          </div>
        </div>

        {/* Electron Desktop Runtime Diagnostics (shown cleanly when running inside Electron) */}
        {desktopRuntime && (
          <div className="pt-5 border-t border-[#202736] flex flex-wrap items-center justify-between gap-4 text-xs">
            <div className="space-y-1">
              <div className="font-semibold text-[#F8FAFC]">
                Electron Masaüstü Çalışma Ortamı (v{desktopRuntime.appVersion})
              </div>
              <div className="font-mono-tabular text-[11px] text-[#94A3B8]">
                RAM Profili: {desktopRuntime.lowRamProfile === '8gb' ? '8 GB Düşük Bellek Koruması' : 'Standart'} ·
                Gömülü FFmpeg: {desktopRuntime.bundledFfmpeg ? 'Hazır' : 'Sistem PATH'} ·
                Grafik: {desktopRuntime.safeGraphics ? 'Güvenli Yazılım Modu' : 'Standart'}
              </div>
              <div className="font-mono-tabular text-[11px] text-[#8B97AD]">
                Proje Klasörü: {desktopRuntime.projectsDir}
              </div>
            </div>
            {onOpenDesktopProjectsFolder && (
              <button
                type="button"
                onClick={onOpenDesktopProjectsFolder}
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md bg-[#1B2230] hover:bg-[#252E40] border border-[#2D364A] text-[#E6EAF2] text-xs font-medium cursor-pointer whitespace-nowrap"
              >
                <FolderOpen className="w-3.5 h-3.5 text-[#F59E0B]" />
                Proje Klasörünü Aç
              </button>
            )}
          </div>
        )}
      </section>
    </div>
  );
};
