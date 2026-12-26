import React, { useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  Download,
  FlaskConical,
  HardDrive,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import { GENRE_LABELS } from '../dsp/analysisEngine';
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
import { SpectrumCanvas } from './WaveformSpectrumCanvas';

/* ==================== QUALITY CONTROL VIEW ==================== */
interface QualityControlViewProps {
  session: ProjectSession | null;
  sourceOrigin: 'user' | 'synthetic';
  verificationItems: VerificationSuiteItem[];
  onRunVerificationSuite: () => void;
}

export const QualityControlView: React.FC<QualityControlViewProps> = ({
  session,
  sourceOrigin,
  verificationItems,
  onRunVerificationSuite,
}) => {
  return (
    <div className="space-y-6">
      <section className="bg-[#131720] border border-[#262D3D] rounded-lg p-6">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-[#202736]">
          <div>
            <h1 className="text-xl font-semibold text-[#F8FAFC]">
              Independent Quality Control Engine ({sourceOrigin === 'user' ? 'Kullanıcı Ses Dosyası' : 'Sentetik Test Sinyali'})
            </h1>
            <p className="text-xs text-[#8B97AD] mt-1">
              Diğer DSP modüllerinden bağımsız denetim uygular; yalnızca ses yükseltmesini kalite artışı saymaz, bozulma tespit ederse işlemi geri alır ve başarısız QC durumunda dışa aktarımı engeller.
            </p>
          </div>
          {session && (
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
          )}
        </div>

        {!session ? (
          <p className="text-sm text-[#8B97AD] pt-5">
            Bağımsız kalite kontrol tablosu ANALYZE &amp; IMPROVE tamamlandığında burada oluşturulur.
          </p>
        ) : (
          <div className="mt-4 space-y-5">
            <p className="text-xs text-[#CBD5E1] bg-[#0E1118] border border-[#222938] rounded-md px-4 py-3">
              {session.qcReport.loudnessMatchedNote}
            </p>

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
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 font-mono-tabular">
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

            <div className="border-t border-[#202736] pt-4 space-y-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-sm font-semibold text-[#F8FAFC]">
                  8-Bant Spektral Denge Değişimi (Ham Δ ve Loudness-Normalize Tonal Δ)
                </h2>
                <span className="text-[11px] text-[#8B97AD] font-mono-tabular">
                  {session.afterAnalysis.lufsStandard} · {session.afterAnalysis.truePeakMethod}
                </span>
              </div>
              <div className="overflow-x-auto">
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
            </div>

            <div className="border-t border-[#202736] pt-4 space-y-3">
              <h2 className="text-sm font-semibold text-[#F8FAFC]">
                Otomatik Rollback (Geri Alma) Teşhisi &amp; Kayıtları ({session.qcReport.rollbacks.length})
              </h2>
              <p className="text-xs text-[#CBD5E1] bg-[#0E1118] border border-[#222938] rounded-md px-4 py-3">
                {session.qcReport.rollbackDiagnosis}
              </p>
              {session.qcReport.rollbacks.length > 0 && (
                <div className="divide-y divide-[#1F2636]">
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
            </div>
          </div>
        )}
      </section>

      {/* Live Automated DSP Verification Matrix (VAR / ÇALIŞIYOR / DOĞRULANDI) */}
      <section className="bg-[#131720] border border-[#262D3D] rounded-lg p-6">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-[#202736]">
          <div>
            <h2 className="text-sm font-semibold text-[#F8FAFC]">
              Dahili DSP Doğrulama Matrisi (Sentetik Referans Sinyalleri · VAR / ÇALIŞIYOR / DOĞRULANDI)
            </h2>
            <p className="text-xs text-[#8B97AD] mt-1">
              Bu matris dahili sentetik test sinyalleriyle DSP modüllerini doğrular; kullanıcı ses dosyanızla yapılan gerçek testin yerine geçmez. Gerçek dosyanızın sonucu yukarıdaki 9-Noktalı Bağımsız QC tablosunda yer alır.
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
            Henüz canlı doğrulama çalıştırılmadı. FFT doğruluğu, De-Clip, Faz düzeltme, True Peak Limiter ve QC Rollback tetikleyicisini gerçek PCM sinyalleriyle test etmek için yukarıdaki butona basın.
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
  onUploadReference,
  onLoadGenreReference,
  onClearReference,
  onUpdateSettings,
  onApplyAndRerun,
}) => {
  const refInput = useRef<HTMLInputElement | null>(null);

  return (
    <div className="space-y-6">
      <section className="bg-[#131720] border border-[#262D3D] rounded-lg p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-[#202736]">
          <div>
            <h1 className="text-xl font-semibold text-[#F8FAFC]">Reference Matching Engine</h1>
            <p className="text-xs text-[#8B97AD] mt-1">
              Referans parça yükleyin veya tür referansı seçin. Sistem referansı kopyalamaz; ±3.5 dB kontrollü sınır içinde hedef müziğin karakterini koruyarak iyileştirir.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={refInput}
              type="file"
              accept=".wav,.mp3,.flac,audio/*"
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
        </div>

        {/* Synthetic Genre References — strictly for testing */}
        <div>
          <div className="text-xs text-[#8B97AD] mb-2">
            Sentetik Test Referansları (Yalnızca Test Amaçlı — Otomatik Etkinleştirilmez)
          </div>
          <div className="flex flex-wrap gap-2">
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
            Mastering zincirinde Referans Eşlemeyi aktif et
          </label>

          <div className="flex items-center gap-3">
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
          </div>
        )}
      </section>
    </div>
  );
};

/* ==================== EXPORT CENTER VIEW ==================== */
interface ExportCenterViewProps {
  session: ProjectSession | null;
  processedBuffer: StereoBuffer | null;
  exportBusy: string | null;
  exportMessage: string | null;
  onExportWav: () => void;
  onExportMp3: () => void;
  onExportFlac: () => void;
  onDownloadWindowsPackage: () => void;
}

export const ExportCenterView: React.FC<ExportCenterViewProps> = ({
  session,
  processedBuffer,
  exportBusy,
  exportMessage,
  onExportWav,
  onExportMp3,
  onExportFlac,
  onDownloadWindowsPackage,
}) => {
  const canExport = Boolean(
    session &&
      processedBuffer &&
      session.qcReport.approved &&
      session.sourceIntegrityVerified &&
      session.finalMasterVerification?.postExportAnalysisVerified
  );

  return (
    <div className="space-y-6">
      <section className="bg-[#131720] border border-[#262D3D] rounded-lg p-6 space-y-5">
        <div className="pb-4 border-b border-[#202736]">
          <h1 className="text-xl font-semibold text-[#F8FAFC]">Export Center</h1>
          <p className="text-xs text-[#8B97AD] mt-1">
            Final dosyalar yalnızca export sonrası yeniden açılan WAV bağımsız kalite kontrol onayından geçtikten sonra dışa aktarılır. Kaynak kalitesi gereksiz yere düşürülmez.
          </p>
        </div>

        {!session ? (
          <p className="text-sm text-[#8B97AD]">
            Dışa aktarım seçeneklerini açmak için önce Dashboard üzerinden bir parçayı işleyin.
          </p>
        ) : (
          <div className="space-y-4">
            {canExport ? (
              <div className="flex flex-wrap items-center justify-between gap-2 bg-[#0E1118] border border-[#222938] rounded-md px-4 py-3 text-xs">
                <div className="flex items-center gap-2 text-[#E6EAF2]">
                  <CheckCircle2 className="w-4 h-4 text-[#16A34A] shrink-0" />
                  <span>
                    Export Sonrası Doğrulanmış Master: <strong>{session.fileName}</strong> · {session.afterAnalysis.integratedLufs.toFixed(1)} LUFS ·{' '}
                    {session.afterAnalysis.truePeakDbtp.toFixed(2)} dBTP · DR {session.afterAnalysis.dynamicRangeDr.toFixed(1)}
                    {session.postExportComparison && (
                      <>
                        {' '}· ({session.postExportComparison.decodedFormat} · ΔLUFS {session.postExportComparison.lufsDeltaLu >= 0 ? '+' : ''}
                        {session.postExportComparison.lufsDeltaLu.toFixed(2)} · ΔTP {session.postExportComparison.truePeakDeltaDb >= 0 ? '+' : ''}
                        {session.postExportComparison.truePeakDeltaDb.toFixed(2)})
                      </>
                    )}
                  </span>
                </div>
                <span className="font-mono-tabular text-[#8B97AD]">Kaynak SHA-256: {session.sha256.slice(0, 12)}</span>
              </div>
            ) : (
              <div className="bg-[#DC2626]/10 border border-[#DC2626]/35 rounded-md p-4 space-y-2.5 text-xs">
                <div className="flex items-center gap-2 font-semibold text-[#FECACA]">
                  <ShieldAlert className="w-4 h-4 text-[#DC2626] shrink-0" />
                  Dışa Aktarım Engellendi — {session.qcReport.failedChecks.length} Zorunlu QC Kontrolü Başarısız
                </div>
                <p className="text-[#FCA5A5]">
                  Kalite kontrolü başarısız olan bir işlem WAV, MP3 veya FLAC onaylı çıktısı olarak indirilemez. Orijinal kaynak dosyanız korunmuştur.
                </p>
                <div className="divide-y divide-[#DC2626]/20 pt-1">
                  {session.qcReport.failedChecks.map((fc) => (
                    <div key={fc.id} className="py-1.5 text-[#E6EAF2]">
                      <strong className="text-[#FCA5A5]">{fc.metric}</strong> · Ölçüm: <span className="font-mono-tabular">{fc.afterValue}</span> · Kabul Eşiği: <span className="font-mono-tabular text-[#F59E0B]">{fc.threshold}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="bg-[#0E1118] border border-[#222938] rounded-md p-5 flex flex-col justify-between gap-4">
                <div>
                  <h2 className="text-sm font-semibold text-[#F8FAFC]">Master WAV (24-bit / 48 kHz)</h2>
                  <p className="text-xs text-[#8B97AD] mt-1">
                    Stüdyo dağıtımı ve arşivleme için sıkıştırılmamış 24-bit PCM master. Her dışa aktarımda yeni dosya oluşturulur.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={!canExport || Boolean(exportBusy)}
                  onClick={onExportWav}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-md bg-[#F59E0B] hover:bg-[#D97706] disabled:bg-[#222938] disabled:text-[#64748B] disabled:cursor-not-allowed text-[#0B0D11] text-xs font-semibold cursor-pointer"
                >
                  <Download className="w-4 h-4" />
                  {!session.qcReport.approved
                    ? 'QC Onayı Gerekli (Kilitli)'
                    : exportBusy === 'wav'
                      ? 'Kodlanıyor…'
                      : 'WAV İndir'}
                </button>
              </div>

              <div className="bg-[#0E1118] border border-[#222938] rounded-md p-5 flex flex-col justify-between gap-4">
                <div>
                  <h2 className="text-sm font-semibold text-[#F8FAFC]">MP3 (320 kbps CBR)</h2>
                  <p className="text-xs text-[#8B97AD] mt-1">
                    Yerel FFmpeg LAME motoru ile üretilen 320 kbps paylaşım ve önizleme çıktısı (-1.2 dBTP güvenli paylı).
                  </p>
                </div>
                <button
                  type="button"
                  disabled={!canExport || Boolean(exportBusy)}
                  onClick={onExportMp3}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-md bg-[#1B2230] hover:bg-[#252E40] disabled:bg-[#161B26] disabled:text-[#64748B] disabled:cursor-not-allowed border border-[#303A4F] text-[#E6EAF2] text-xs font-semibold cursor-pointer"
                >
                  <Download className="w-4 h-4" />
                  {!session.qcReport.approved
                    ? 'QC Onayı Gerekli (Kilitli)'
                    : exportBusy === 'mp3'
                      ? 'FFmpeg Dönüştürüyor…'
                      : 'MP3 320 kbps İndir'}
                </button>
              </div>

              <div className="bg-[#0E1118] border border-[#222938] rounded-md p-5 flex flex-col justify-between gap-4">
                <div>
                  <h2 className="text-sm font-semibold text-[#F8FAFC]">FLAC Lossless (24-bit / 48 kHz)</h2>
                  <p className="text-xs text-[#8B97AD] mt-1">
                    Kayıpsız sıkıştırma ile düşük dosya boyutunda tam 24-bit master kalitesi.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={!canExport || Boolean(exportBusy)}
                  onClick={onExportFlac}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-md bg-[#1B2230] hover:bg-[#252E40] disabled:bg-[#161B26] disabled:text-[#64748B] disabled:cursor-not-allowed border border-[#303A4F] text-[#E6EAF2] text-xs font-semibold cursor-pointer"
                >
                  <Download className="w-4 h-4" />
                  {!session.qcReport.approved
                    ? 'QC Onayı Gerekli (Kilitli)'
                    : exportBusy === 'flac'
                      ? 'FFmpeg Dönüştürüyor…'
                      : 'FLAC Lossless İndir'}
                </button>
              </div>
            </div>

            {exportMessage && (
              <p className="text-xs text-[#93C5FD] font-mono-tabular">{exportMessage}</p>
            )}
          </div>
        )}
      </section>

      {/* Windows 11 Desktop Source Package Download (Explicitly source-only, no prebuilt EXE) */}
      <section className="bg-[#131720] border border-[#262D3D] rounded-lg p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="max-w-2xl">
            <h2 className="text-base font-semibold text-[#F8FAFC]">
              Windows 11 Masaüstü Kaynak Paketi (Python / PySide6 — Derlenmiş .EXE İçermez)
            </h2>
            <p className="text-xs text-[#8B97AD] mt-1 leading-relaxed">
              Bu paket hazır derlenmiş Windows .EXE dosyası içermez; yerel Windows 11 makinenizde derleyebileceğiniz Python/PySide6 kaynak kodlarını, ana motorla birebir eşitlenmiş ortak mastering_profiles.json dosyasını (-14.0 LUFS / -1.2 dBTP) ve PyInstaller derleme betiğini (build_windows_exe.ps1) sağlar.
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
}

export const ProjectHistoryView: React.FC<ProjectHistoryViewProps> = ({
  history,
  onDeleteRecord,
  onClearHistory,
}) => {
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return history;
    return history.filter(
      (h) =>
        h.fileName.toLowerCase().includes(q) ||
        h.genreLabel.toLowerCase().includes(q) ||
        h.sha256Short.toLowerCase().includes(q)
    );
  }, [history, query]);

  return (
    <section className="bg-[#131720] border border-[#262D3D] rounded-lg p-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-[#202736]">
        <div>
          <h1 className="text-xl font-semibold text-[#F8FAFC]">Project History</h1>
          <p className="text-xs text-[#8B97AD] mt-1">
            İşlenen projelerin SHA-256 parmak izi, loudness değişimi ve kalite kontrol kayıtları yerel olarak saklanır.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Parça veya tür ara..."
              aria-label="Proje geçmişinde ara"
              className="pl-8 pr-3 py-1.5 rounded-md bg-[#0E1118] border border-[#262D3D] text-xs text-[#E6EAF2] placeholder:text-[#64748B] focus:outline-none focus:border-[#F59E0B]"
            />
          </div>
          {history.length > 0 && (
            <button
              type="button"
              onClick={onClearHistory}
              className="px-3 py-1.5 rounded-md bg-[#0E1118] border border-[#2C3549] text-xs text-[#94A3B8] hover:text-[#DC2626] cursor-pointer whitespace-nowrap"
            >
              Geçmişi Temizle
            </button>
          )}
        </div>
      </div>

      {filtered.length === 0 ? (
        <p className="text-sm text-[#8B97AD]">
          {history.length === 0
            ? 'Henüz tamamlanmış proje kaydı yok. Dashboard üzerinden bir parçayı işlediğinizde otomatik kaydedilir.'
            : 'Arama kriterine uyan proje kaydı bulunamadı.'}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-[#202736] bg-[#0E1118] text-[#8B97AD]">
                <th className="py-2.5 px-4 font-medium">Dosya Adı</th>
                <th className="py-2.5 px-4 font-medium">Tür</th>
                <th className="py-2.5 px-4 font-medium text-right">LUFS (Önce → Sonra)</th>
                <th className="py-2.5 px-4 font-medium text-right">True Peak</th>
                <th className="py-2.5 px-4 font-medium">QC Kararı</th>
                <th className="py-2.5 px-4 font-medium text-right">SHA-256</th>
                <th className="py-2.5 px-4 font-medium text-right">İşlem</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1B2230]">
              {filtered.map((rec) => (
                <tr key={rec.id} className="hover:bg-[#171C28]">
                  <td className="py-3 px-4 font-medium text-[#F8FAFC]">{rec.fileName}</td>
                  <td className="py-3 px-4 text-[#CBD5E1]">{rec.genreLabel}</td>
                  <td className="py-3 px-4 text-right font-mono-tabular text-[#CBD5E1]">
                    {rec.beforeLufs.toFixed(1)} → {rec.afterLufs.toFixed(1)}
                  </td>
                  <td className="py-3 px-4 text-right font-mono-tabular text-[#CBD5E1]">
                    {rec.afterPeak.toFixed(2)} dBTP
                  </td>
                  <td className="py-3 px-4 text-[#16A34A] font-medium whitespace-nowrap">{rec.qcStatus}</td>
                  <td className="py-3 px-4 text-right font-mono-tabular text-[#8B97AD]">{rec.sha256Short}</td>
                  <td className="py-3 px-4 text-right">
                    <button
                      type="button"
                      onClick={() => onDeleteRecord(rec.id)}
                      aria-label={`${rec.fileName} kaydını sil`}
                      className="p-1 text-[#8B97AD] hover:text-[#DC2626] cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};

/* ==================== SETTINGS VIEW ==================== */
interface SettingsViewProps {
  settings: EngineSettings;
  onUpdateSettings: (patch: Partial<EngineSettings>) => void;
  onResetSettings: () => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  onUpdateSettings,
  onResetSettings,
}) => {
  return (
    <div className="space-y-6">
      <section className="bg-[#131720] border border-[#262D3D] rounded-lg p-6 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-[#202736]">
          <div>
            <h1 className="text-xl font-semibold text-[#F8FAFC]">Settings &amp; Donanım Optimizasyonu</h1>
            <p className="text-xs text-[#8B97AD] mt-1">
              Hedef profil: Windows 11 · 8 GB RAM · Intel CPU · NVIDIA RTX 3050 Laptop. Bellek kontrollü chunk tabanlı DSP işleme.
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
      </section>
    </div>
  );
};
