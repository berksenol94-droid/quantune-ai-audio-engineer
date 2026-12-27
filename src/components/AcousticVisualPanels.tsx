import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, AlertTriangle, XCircle, Clock, Upload, ShieldCheck, Copy, Check } from 'lucide-react';
import type { AnalysisReport, ProjectSession, StereoBuffer } from '../dsp/types';
import {
  buildEightBandComparison,
  buildSevenAxisFindings,
  evaluateRealMusicAcceptanceChecks,
  extractVectorscopePoints,
  formatRealMusicAcceptanceReportText,
} from '../dsp/visualizationData';

interface StereoVectorscopeProps {
  buffer: StereoBuffer | null;
  report: AnalysisReport;
  label: string;
}

export const StereoVectorscopePanel: React.FC<StereoVectorscopeProps> = ({
  buffer,
  report,
  label,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const summary = useMemo(
    () => (buffer ? extractVectorscopePoints(buffer, 1000) : null),
    [buffer]
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(180, Math.floor(rect.width));
    const h = Math.max(160, Math.floor(rect.height));
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.scale(dpr, dpr);
    ctx.fillStyle = '#0B0E14';
    ctx.fillRect(0, 0, w, h);

    const cx = w / 2;
    const cy = h / 2;
    const radius = Math.min(w, h) * 0.42;

    // Concentric guide circles & M / S / L / R diagonals
    ctx.strokeStyle = '#1E2638';
    ctx.lineWidth = 1;
    for (const frac of [0.5, 1.0]) {
      ctx.beginPath();
      ctx.arc(cx, cy, radius * frac, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Vertical Mid (M) & Horizontal Side (S) axes
    ctx.strokeStyle = '#263046';
    ctx.beginPath();
    ctx.moveTo(cx, cy - radius);
    ctx.lineTo(cx, cy + radius);
    ctx.moveTo(cx - radius, cy);
    ctx.lineTo(cx + radius, cy);
    ctx.stroke();

    // L & R 45° axes
    ctx.strokeStyle = '#1B2232';
    const d45 = radius * Math.SQRT1_2;
    ctx.beginPath();
    ctx.moveTo(cx - d45, cy - d45);
    ctx.lineTo(cx + d45, cy + d45);
    ctx.moveTo(cx + d45, cy - d45);
    ctx.lineTo(cx - d45, cy + d45);
    ctx.stroke();

    ctx.fillStyle = '#64748B';
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.fillText('M (+)', cx, cy - radius - 4);
    ctx.fillText('L', cx - d45 - 8, cy - d45 + 3);
    ctx.fillText('R', cx + d45 + 8, cy - d45 + 3);
    ctx.fillText('-S', cx - radius - 10, cy + 3);
    ctx.fillText('+S', cx + radius + 10, cy + 3);

    if (!summary || summary.points.length === 0) {
      ctx.fillStyle = '#64748B';
      ctx.font = '11px "Plus Jakarta Sans", sans-serif';
      ctx.fillText('PCM verisi bekleniyor', cx, cy + 4);
      return;
    }

    // Plot real Lissajous PCM points
    ctx.fillStyle = 'rgba(245, 158, 11, 0.55)';
    for (const pt of summary.points) {
      const px = cx + pt.x * radius;
      const py = cy - pt.y * radius;
      ctx.fillRect(px - 0.8, py - 0.8, 1.8, 1.8);
    }
  }, [summary]);

  const phasePct = Math.max(0, Math.min(100, ((report.phaseCorrelation + 1) / 2) * 100));
  const lowPhasePct = Math.max(0, Math.min(100, ((report.lowEndPhaseCorrelation + 1) / 2) * 100));

  return (
    <section className="bg-[#131720] border border-[#262D3D] rounded-lg p-5 space-y-4">
      <div className="flex items-baseline justify-between gap-2 pb-2.5 border-b border-[#202736]">
        <div>
          <h3 className="text-sm font-semibold text-[#F8FAFC]">Stereo Vectorscope &amp; Faz Korelasyonu</h3>
          <p className="text-[11px] text-[#8B97AD] mt-0.5">{label} · Gerçek L/R PCM örnekleri</p>
        </div>
        <span className="font-mono-tabular text-xs text-[#F59E0B]">
          Genişlik %{report.stereoWidth.toFixed(1)}
        </span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 items-center">
        <div className="sm:col-span-6">
          <canvas
            ref={canvasRef}
            data-testid="vectorscope-canvas"
            className="w-full h-44 rounded-md border border-[#222938] block"
            aria-label="Gerçek stereo M/S Lissajous vektörskop grafiği"
          />
        </div>

        <div className="sm:col-span-6 space-y-3 text-xs">
          {/* Global Phase Bar */}
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-[#94A3B8]">Genel Faz Korelasyonu</span>
              <span
                className={`font-mono-tabular font-semibold ${
                  report.phaseCorrelation < 0.2
                    ? 'text-[#EF4444]'
                    : report.phaseCorrelation < 0.5
                      ? 'text-[#F59E0B]'
                      : 'text-[#4ADE80]'
                }`}
              >
                {report.phaseCorrelation >= 0 ? '+' : ''}
                {report.phaseCorrelation.toFixed(3)}
              </span>
            </div>
            <div className="relative h-2 bg-[#0B0E14] border border-[#242D3F] rounded-sm overflow-hidden">
              <div className="absolute left-1/2 top-0 bottom-0 w-px bg-[#475569]" />
              <div
                className={`absolute top-0 bottom-0 w-2 -ml-1 rounded-sm ${
                  report.phaseCorrelation < 0.2
                    ? 'bg-[#EF4444]'
                    : report.phaseCorrelation < 0.5
                      ? 'bg-[#F59E0B]'
                      : 'bg-[#16A34A]'
                }`}
                style={{ left: `${phasePct}%` }}
              />
            </div>
            <div className="flex justify-between font-mono-tabular text-[10px] text-[#64748B]">
              <span>-1.0 Ters Faz</span>
              <span>0.0</span>
              <span>+1.0 Mono</span>
            </div>
          </div>

          {/* Low-End (<140 Hz) Phase Bar */}
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-[#94A3B8]">Alt Frekans Fazı (&lt;140 Hz)</span>
              <span
                className={`font-mono-tabular font-semibold ${
                  report.lowEndPhaseCorrelation < 0.45
                    ? 'text-[#EF4444]'
                    : report.lowEndPhaseCorrelation < 0.7
                      ? 'text-[#F59E0B]'
                      : 'text-[#4ADE80]'
                }`}
              >
                {report.lowEndPhaseCorrelation >= 0 ? '+' : ''}
                {report.lowEndPhaseCorrelation.toFixed(3)}
              </span>
            </div>
            <div className="relative h-2 bg-[#0B0E14] border border-[#242D3F] rounded-sm overflow-hidden">
              <div className="absolute left-1/2 top-0 bottom-0 w-px bg-[#475569]" />
              <div
                className={`absolute top-0 bottom-0 w-2 -ml-1 rounded-sm ${
                  report.lowEndPhaseCorrelation < 0.45 ? 'bg-[#EF4444]' : 'bg-[#38BDF8]'
                }`}
                style={{ left: `${lowPhasePct}%` }}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 pt-1 font-mono-tabular text-[11px]">
            <div className="bg-[#0E1118] border border-[#222938] rounded px-2.5 py-1.5">
              <div className="text-[#6B778D]">Mono Uyumluluk</div>
              <div className="text-[#F8FAFC] font-medium mt-0.5">
                {report.monoCompatibility} ({report.monoCompatibilityLossDb.toFixed(2)} dB)
              </div>
            </div>
            <div className="bg-[#0E1118] border border-[#222938] rounded px-2.5 py-1.5">
              <div className="text-[#6B778D]">L / R Denge</div>
              <div className="text-[#F8FAFC] font-medium mt-0.5">
                {summary
                  ? `${summary.balanceDb >= 0 ? '+' : ''}${summary.balanceDb.toFixed(2)} dB`
                  : `${report.lrBalanceDb >= 0 ? '+' : ''}${report.lrBalanceDb.toFixed(2)} dB`}
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};

interface EightBandSpectrumPanelProps {
  before: AnalysisReport;
  after: AnalysisReport | null;
}

export const EightBandSpectrumPanel: React.FC<EightBandSpectrumPanelProps> = ({
  before,
  after,
}) => {
  const bands = useMemo(() => buildEightBandComparison(before, after), [before, after]);

  const toHeightPct = (db: number) => Math.max(4, Math.min(100, ((db + 84) / 84) * 100));

  return (
    <section className="bg-[#131720] border border-[#262D3D] rounded-lg p-5 space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2 pb-2.5 border-b border-[#202736]">
        <div>
          <h3 className="text-sm font-semibold text-[#F8FAFC]">8 Bantlı Gerçek Frekans Dağılımı (dBFS)</h3>
          <p className="text-[11px] text-[#8B97AD] mt-0.5">
            Her bant doğrudan 4096-noktalı ortalama güç spektrumundan hesaplanır
          </p>
        </div>
        <div className="font-mono-tabular text-[11px] text-[#94A3B8]">
          <span className="text-[#94A3B8]">Gri: Önce</span>
          {after && (
            <>
              {' · '}
              <span className="text-[#F59E0B]">Amber: Sonra</span>
            </>
          )}
        </div>
      </div>

      <div className="grid grid-cols-4 sm:grid-cols-8 gap-2.5 items-end pt-1">
        {bands.map((b) => (
          <div key={b.key} className="flex flex-col items-center gap-1.5">
            <div className="font-mono-tabular text-[10px] text-[#CBD5E1] h-4 flex items-center">
              {(b.afterDb ?? b.beforeDb).toFixed(1)}
            </div>
            <div className="w-full h-28 bg-[#0B0E14] border border-[#202736] rounded-sm p-1 flex items-end justify-center gap-1">
              <div
                className="w-2.5 bg-[#64748B] rounded-t-[2px] transition-all"
                style={{ height: `${toHeightPct(b.beforeDb)}%` }}
                title={`${b.label} (${b.rangeHz}) Önce: ${b.beforeDb} dB`}
              />
              {b.afterDb !== null && (
                <div
                  className="w-2.5 bg-[#F59E0B] rounded-t-[2px] transition-all"
                  style={{ height: `${toHeightPct(b.afterDb)}%` }}
                  title={`${b.label} (${b.rangeHz}) Sonra: ${b.afterDb} dB`}
                />
              )}
            </div>
            <div className="text-center leading-tight">
              <div className="text-[11px] font-medium text-[#E6EAF2]">{b.label}</div>
              <div className="font-mono-tabular text-[9px] text-[#6B778D]">{b.rangeHz.replace(' Hz', '')}</div>
              {b.deltaDb !== null && (
                <div
                  className={`font-mono-tabular text-[10px] mt-0.5 ${
                    Math.abs(b.deltaDb) < 0.25
                      ? 'text-[#64748B]'
                      : b.deltaDb > 0
                        ? 'text-[#4ADE80]'
                        : 'text-[#F59E0B]'
                  }`}
                >
                  {b.deltaDb >= 0 ? '+' : ''}
                  {b.deltaDb.toFixed(1)}
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
};

interface SevenAxisFindingsPanelProps {
  before: AnalysisReport;
  after: AnalysisReport | null;
}

export const SevenAxisFindingsPanel: React.FC<SevenAxisFindingsPanelProps> = ({
  before,
  after,
}) => {
  const findings = useMemo(() => buildSevenAxisFindings(before, after), [before, after]);

  return (
    <section
      aria-label="7 Boyutlu Bağımsız Akustik Analiz Bulguları"
      className="bg-[#131720] border border-[#262D3D] rounded-lg p-6 space-y-4"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2 pb-3 border-b border-[#202736]">
        <div>
          <h2 className="text-sm font-semibold text-[#F8FAFC]">
            Bağımsız 7 Boyutlu Akustik Teşhis &amp; Müdahale Önerileri
          </h2>
          <p className="text-xs text-[#8B97AD] mt-0.5">
            Frekans dengesi, kick/bas çakışması, transient &amp; groove, dinamik aralık, stereo/faz, clipping/True Peak ve vokal/sibilans bulguları güven seviyeleriyle sunulur.
          </p>
        </div>
        <span className="font-mono-tabular text-xs text-[#94A3B8]">
          {findings.filter((f) => f.severity === 'critical' || f.severity === 'warning').length} dikkat / müdahale noktası
        </span>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
        {findings.map((item) => {
          const borderColor =
            item.severity === 'critical'
              ? 'border-[#DC2626]/55'
              : item.severity === 'warning'
                ? 'border-[#D97706]/50'
                : 'border-[#232B3C]';
          const statusColor =
            item.severity === 'critical'
              ? 'text-[#FCA5A5]'
              : item.severity === 'warning'
                ? 'text-[#FCD34D]'
                : item.severity === 'info'
                  ? 'text-[#7DD3FC]'
                  : 'text-[#4ADE80]';

          return (
            <article
              key={item.id}
              className={`bg-[#0E1118] border ${borderColor} rounded-md p-4 flex flex-col justify-between gap-2.5 text-xs`}
            >
              <div className="space-y-1.5">
                <div className="flex items-start justify-between gap-2">
                  <h3 className="font-semibold text-[#F8FAFC] leading-snug">{item.title}</h3>
                  <span className={`font-medium whitespace-nowrap shrink-0 ${statusColor}`}>
                    {item.statusLabel}
                  </span>
                </div>

                <div className="font-mono-tabular text-sm font-semibold text-[#F8FAFC]">
                  {item.measurement}
                </div>
                <div className="font-mono-tabular text-[11px] text-[#94A3B8]">
                  {item.secondaryMetrics}
                </div>
                {item.afterMeasurement && (
                  <div className="font-mono-tabular text-[11px] text-[#F59E0B]">
                    {item.afterMeasurement}
                  </div>
                )}

                <p className="text-[11px] text-[#8B97AD] leading-relaxed pt-1">
                  {item.evidence}
                </p>
              </div>

              <div className="pt-2.5 border-t border-[#1D2434] space-y-1.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-[#6B778D]">Güven Seviyesi</span>
                  <span
                    className={`font-mono-tabular font-medium ${
                      item.confidenceLevel === 'Yüksek'
                        ? 'text-[#4ADE80]'
                        : item.confidenceLevel === 'Orta'
                          ? 'text-[#F59E0B]'
                          : 'text-[#EF4444]'
                    }`}
                  >
                    %{item.confidencePct} · {item.confidenceLevel}
                  </span>
                </div>
                <div className="text-[11px] text-[#CBD5E1] leading-relaxed">
                  <span className="text-[#F59E0B] font-medium">Öneri: </span>
                  {item.recommendedAction}
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
};

interface RealMusicAcceptancePanelProps {
  sourceOrigin: 'user' | 'synthetic';
  fileName: string | null;
  sourceFileSha256: string | null;
  sourcePcmSha256: string | null;
  before: AnalysisReport | null;
  session: ProjectSession | null;
  isProcessing: boolean;
  onFileUpload: (file: File) => void;
  onRunPipeline: () => void;
}

export const RealMusicAcceptancePanel: React.FC<RealMusicAcceptancePanelProps> = ({
  sourceOrigin,
  fileName,
  sourceFileSha256,
  sourcePcmSha256,
  before,
  session,
  isProcessing,
  onFileUpload,
  onRunPipeline,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [copied, setCopied] = useState(false);

  const summary = useMemo(
    () => evaluateRealMusicAcceptanceChecks({ sourceOrigin, fileName, before, session }),
    [sourceOrigin, fileName, before, session]
  );

  const reportText = useMemo(
    () =>
      formatRealMusicAcceptanceReportText({
        sourceOrigin,
        fileName,
        sourceFileSha256,
        sourcePcmSha256,
        before,
        session,
      }),
    [sourceOrigin, fileName, sourceFileSha256, sourcePcmSha256, before, session]
  );

  const fileShaBefore = session?.sourceFileSha256Before ?? sourceFileSha256;
  const fileShaAfter = session?.sourceFileSha256After ?? null;
  const pcmShaBefore = session?.sourceSha256Before ?? sourcePcmSha256;
  const pcmShaAfter = session?.sourceSha256After ?? null;
  const shaMatchConfirmed = Boolean(
    session &&
      session.sourceIntegrityVerified &&
      pcmShaBefore &&
      pcmShaBefore === pcmShaAfter &&
      (!fileShaBefore || fileShaBefore === fileShaAfter)
  );

  const handleCopyReport = async () => {
    try {
      await navigator.clipboard.writeText(reportText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback ignored if clipboard blocked in iframe
    }
  };

  const badgeClass =
    summary.overallStatus === 'PASS'
      ? 'bg-[#16A34A]/15 border-[#16A34A]/45 text-[#4ADE80]'
      : summary.overallStatus === 'FAIL'
        ? 'bg-[#DC2626]/15 border-[#DC2626]/45 text-[#FCA5A5]'
        : 'bg-[#D97706]/15 border-[#D97706]/45 text-[#FDE68A]';

  return (
    <section
      aria-label="Gerçek Müzik Kabul Testi"
      className="bg-[#131720] border border-[#262D3D] rounded-lg p-6 space-y-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-[#202736]">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#F59E0B]" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-[#F8FAFC]">
              Gerçek Müzik Kabul Testi (8 Aşamalı Bağımsız Doğrulama)
            </h2>
            <span className={`px-2 py-0.5 rounded border text-[11px] font-mono-tabular font-semibold ${badgeClass}`}>
              {summary.overallStatus}
            </span>
          </div>
          <p className="text-xs text-[#8B97AD] mt-1">
            Kaynak: <span className="text-[#E6EAF2] font-medium">{summary.sourceTypeLabel}</span>
            {summary.fileName ? ` · ${summary.fileName}` : ''} — Yalnızca yerel tarayıcı belleğinde işlenir; sunucuya aktarılmaz.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={inputRef}
            type="file"
            accept=".wav,.mp3,.flac,audio/*"
            aria-label="Gerçek müzik kabul testi için ses dosyası seç"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onFileUpload(f);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            disabled={isProcessing}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#1B2230] hover:bg-[#252E40] border border-[#2F3A52] text-xs font-medium text-[#E6EAF2] cursor-pointer whitespace-nowrap"
          >
            <Upload className="w-3.5 h-3.5 text-[#F59E0B]" aria-hidden="true" />
            Gerçek WAV / MP3 / FLAC Yükle
          </button>
          {sourceOrigin === 'user' && before && !session && (
            <button
              type="button"
              onClick={onRunPipeline}
              disabled={isProcessing}
              className="px-3.5 py-1.5 rounded-md bg-[#F59E0B] hover:bg-[#D97706] text-[#0B0D11] text-xs font-semibold cursor-pointer whitespace-nowrap"
            >
              Kabul Testini Çalıştır
            </button>
          )}
          {before && (
            <button
              type="button"
              onClick={() => void handleCopyReport()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#0E1118] hover:bg-[#19202F] border border-[#2B354B] text-xs font-medium text-[#CBD5E1] cursor-pointer whitespace-nowrap"
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5 text-[#4ADE80]" aria-hidden="true" />
                  Rapor Kopyalandı
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5 text-[#94A3B8]" aria-hidden="true" />
                  Kabul Raporunu Kopyala
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {/* Explicit Original File & PCM SHA-256 Before/After Verification */}
      {(fileShaBefore || pcmShaBefore) && (
        <div className="bg-[#0E1118] border border-[#222938] rounded-md p-3.5 space-y-2 text-[11px] font-mono-tabular">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-sans text-xs font-semibold text-[#F8FAFC]">
              Orijinal Dosya SHA-256 Bütünlük Doğrulaması (Önce / Sonra)
            </span>
            <span
              className={`font-semibold ${
                session
                  ? shaMatchConfirmed
                    ? 'text-[#4ADE80]'
                    : 'text-[#EF4444]'
                  : 'text-[#F59E0B]'
              }`}
            >
              {session
                ? shaMatchConfirmed
                  ? 'DOĞRULANDI · BİREBİR AYNI'
                  : 'UYUŞMAZLIK TESPİT EDİLDİ'
                : 'ÖN HASH HAZIR · İŞLEM BEKLENİYOR'}
            </span>
          </div>
          {fileShaBefore && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-2 text-[#94A3B8]">
              <div className="break-all">
                <span className="text-[#64748B]">Ham Dosya Önce: </span>
                <span className="text-[#E6EAF2]">{fileShaBefore}</span>
              </div>
              <div className="break-all">
                <span className="text-[#64748B]">Ham Dosya Sonra: </span>
                <span className={fileShaAfter === fileShaBefore ? 'text-[#4ADE80]' : 'text-[#CBD5E1]'}>
                  {fileShaAfter ?? 'İşlem tamamlandığında doğrulanır'}
                </span>
              </div>
            </div>
          )}
          {pcmShaBefore && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-2 text-[#94A3B8] pt-1 border-t border-[#1A2130]">
              <div className="break-all">
                <span className="text-[#64748B]">PCM Önce: </span>
                <span className="text-[#E6EAF2]">{pcmShaBefore}</span>
              </div>
              <div className="break-all">
                <span className="text-[#64748B]">PCM Sonra: </span>
                <span className={pcmShaAfter === pcmShaBefore ? 'text-[#4ADE80]' : 'text-[#CBD5E1]'}>
                  {pcmShaAfter ?? 'İşlem tamamlandığında doğrulanır'}
                </span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Explicit PASS / FAIL / SKIPPED Tally */}
      <div className="grid grid-cols-3 gap-3 text-xs font-mono-tabular">
        <div className="bg-[#0E1118] border border-[#222938] rounded-md px-3.5 py-2.5 flex items-center justify-between">
          <span className="text-[#94A3B8]">PASS</span>
          <span className="text-[#4ADE80] font-semibold text-sm">{summary.passCount} / 8</span>
        </div>
        <div className="bg-[#0E1118] border border-[#222938] rounded-md px-3.5 py-2.5 flex items-center justify-between">
          <span className="text-[#94A3B8]">FAIL</span>
          <span className="text-[#FCA5A5] font-semibold text-sm">{summary.failCount} / 8</span>
        </div>
        <div className="bg-[#0E1118] border border-[#222938] rounded-md px-3.5 py-2.5 flex items-center justify-between">
          <span className="text-[#94A3B8]">SKIPPED</span>
          <span className="text-[#FDE68A] font-semibold text-sm">{summary.skippedCount} / 8</span>
        </div>
      </div>

      {summary.blockerNote && (
        <div className="bg-[#D97706]/10 border border-[#D97706]/35 rounded-md px-4 py-2.5 text-xs text-[#FDE68A] flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#F59E0B]" aria-hidden="true" />
          <span>{summary.blockerNote}</span>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-xs">
        {summary.gates.map((g) => (
          <div
            key={g.step}
            className="bg-[#0E1118] border border-[#222938] rounded-md px-3.5 py-2.5 flex items-start justify-between gap-3"
          >
            <div className="min-w-0">
              <div className="font-medium text-[#F8FAFC]">
                {g.step}. {g.title}
              </div>
              <div className="font-mono-tabular text-[11px] text-[#94A3B8] mt-0.5 break-words">
                {g.detail}
              </div>
            </div>
            <span
              className={`inline-flex items-center gap-1 font-mono-tabular text-[11px] font-semibold whitespace-nowrap shrink-0 ${
                g.status === 'PASS'
                  ? 'text-[#4ADE80]'
                  : g.status === 'FAIL'
                    ? 'text-[#EF4444]'
                    : 'text-[#F59E0B]'
              }`}
            >
              {g.status === 'PASS' && <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />}
              {g.status === 'FAIL' && <XCircle className="w-3.5 h-3.5" aria-hidden="true" />}
              {g.status === 'SKIPPED' && <Clock className="w-3.5 h-3.5" aria-hidden="true" />}
              {g.status}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
};
