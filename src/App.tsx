import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BarChart3,
  Download,
  FileAudio,
  GitCompare,
  History,
  LayoutDashboard,
  Menu,
  Settings,
  ShieldCheck,
  Sliders,
  Sparkles,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import { DashboardView } from './components/DashboardView';
import { AnalysisView, AudioImportView } from './components/ImportAndAnalysisViews';
import { MasteringView, MixingView, RepairView } from './components/ProcessingViews';
import {
  ExportCenterView,
  ProjectHistoryView,
  QualityControlView,
  ReferenceMatchingView,
  SettingsView,
} from './components/QualityReferenceExportViews';
import { analyzeAudioBuffer, GENRE_LABELS } from './dsp/analysisEngine';
import { ABMode, decodeAudioFile, DualABAudioPlayer } from './dsp/audioPlayer';
import {
  buildWindowsDesktopPackageZip,
  transcodeViaLocalFfmpeg,
  triggerBlobDownload,
} from './dsp/exportEngine';
import {
  computeBufferSha256,
  createInitialPipelineSteps,
  generateRunId,
  runOneClickPipeline,
} from './dsp/orchestrator';
import { compareWithReference } from './dsp/referenceEngine';
import { computeBlobSha256 } from './dsp/sha256';
import {
  DEMO_TRACK_PRESETS,
  synthesizeDemoTrack,
  synthesizeGenreReference,
} from './dsp/synthesizer';
import type {
  AnalysisReport,
  EngineSettings,
  GenreId,
  PipelineStep,
  ProjectHistoryRecord,
  ProjectSession,
  StemRole,
  StemTrack,
  StereoBuffer,
  VerificationSuiteItem,
} from './dsp/types';
import { runLiveVerificationSuite } from './dsp/verificationSuite';

type NavSection =
  | 'dashboard'
  | 'import'
  | 'analysis'
  | 'repair'
  | 'mixing'
  | 'mastering'
  | 'qc'
  | 'reference'
  | 'export'
  | 'history'
  | 'settings';

const NAV_ITEMS: { id: NavSection; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'import', label: 'Audio Import', icon: FileAudio },
  { id: 'analysis', label: 'Analysis', icon: BarChart3 },
  { id: 'repair', label: 'Repair', icon: Wrench },
  { id: 'mixing', label: 'Mixing', icon: Sliders },
  { id: 'mastering', label: 'Mastering', icon: Sparkles },
  { id: 'qc', label: 'Quality Control', icon: ShieldCheck },
  { id: 'reference', label: 'Reference Matching', icon: GitCompare },
  { id: 'export', label: 'Export Center', icon: Download },
  { id: 'history', label: 'Project History', icon: History },
  { id: 'settings', label: 'Settings', icon: Settings },
];

const DEFAULT_SETTINGS: EngineSettings = {
  chunkSizeFrames: 32768,
  fastPreScanMode: true,
  strictQcRollback: true,
  preserveCharacterWeight: 0.65,
  genreOverride: 'auto',
  referenceMatchEnabled: false,
  referenceStrengthPct: 55,
  loudnessMatchedAB: true,
  exportSampleRate: 48000,
  ramBudgetGb: 8,
};

const HISTORY_STORAGE_KEY = 'quantune_project_history_v1';
const SETTINGS_STORAGE_KEY = 'quantune_engine_settings_v1';

function loadSavedHistory(): ProjectHistoryRecord[] {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as ProjectHistoryRecord[]) : [];
  } catch {
    return [];
  }
}

function loadSavedSettings(): EngineSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    return raw ? { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<EngineSettings>) } : DEFAULT_SETTINGS;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export default function App() {
  const [activeSection, setActiveSection] = useState<NavSection>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [fileName, setFileName] = useState<string | null>(null);
  const [sourceFormat, setSourceFormat] = useState<string>('wav');
  const [sourceOrigin, setSourceOrigin] = useState<'user' | 'synthetic'>('synthetic');
  const [sourceBuffer, setSourceBuffer] = useState<StereoBuffer | null>(null);
  const [sourceFile, setSourceFile] = useState<File | null>(null);
  const [sourceSha256, setSourceSha256] = useState<string | null>(null);
  const [sourceFileSha256, setSourceFileSha256] = useState<string | null>(null);
  const [isLoadingSource, setIsLoadingSource] = useState(false);
  const [previewAnalysis, setPreviewAnalysis] = useState<AnalysisReport | null>(null);

  const [processedBuffer, setProcessedBuffer] = useState<StereoBuffer | null>(null);
  const [preparedWavBytes, setPreparedWavBytes] = useState<{ runId: string; bytes: Uint8Array } | null>(null);
  const [session, setSession] = useState<ProjectSession | null>(null);
  const [pipelineSteps, setPipelineSteps] = useState<PipelineStep[]>(() => createInitialPipelineSteps());
  const [isProcessing, setIsProcessing] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const activeRunIdRef = useRef<string | null>(null);
  const loadSeqRef = useRef<number>(0);

  const [disabledRepairModules, setDisabledRepairModules] = useState<Set<string>>(() => new Set());
  const [stems, setStems] = useState<StemTrack[]>([]);

  // Reference track state
  const [referenceAudio, setReferenceAudio] = useState<{
    name: string;
    origin: 'user' | 'synthetic';
    buffer: StereoBuffer;
    analysis: AnalysisReport;
  } | null>(null);

  // Settings & History persisted in localStorage
  const [settings, setSettings] = useState<EngineSettings>(loadSavedSettings);
  const [history, setHistory] = useState<ProjectHistoryRecord[]>(loadSavedHistory);
  const [verificationItems, setVerificationItems] = useState<VerificationSuiteItem[]>([]);

  // Audio player state
  const playerRef = useRef<DualABAudioPlayer | null>(null);
  const [abMode, setAbMode] = useState<ABMode>('original');
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [exportBusy, setExportBusy] = useState<string | null>(null);
  const [exportMessage, setExportMessage] = useState<string | null>(null);

  // Initialize player once
  useEffect(() => {
    playerRef.current = new DualABAudioPlayer();
    return () => {
      playerRef.current?.dispose();
    };
  }, []);

  // Poll playhead at smooth 20 fps only while actively playing
  useEffect(() => {
    if (!isPlaying) return;
    const id = window.setInterval(() => {
      if (playerRef.current) {
        setCurrentTime(playerRef.current.getCurrentTime());
      }
    }, 50);
    return () => window.clearInterval(id);
  }, [isPlaying]);

  // Persist settings & history
  useEffect(() => {
    try {
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    } catch {
      // ignore quota errors
    }
  }, [settings]);

  useEffect(() => {
    try {
      localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(history));
    } catch {
      // ignore quota errors
    }
  }, [history]);

  // Sync loudness matching setting into player
  useEffect(() => {
    playerRef.current?.setLoudnessMatched(settings.loudnessMatchedAB);
  }, [settings.loudnessMatchedAB]);

  const loadSourceAudio = useCallback(
    async (
      buf: StereoBuffer,
      name: string,
      format: string,
      origin: 'user' | 'synthetic',
      rawFile: File | null = null,
      rawFileSha256: string | null = null
    ) => {
      const seq = ++loadSeqRef.current;
      setIsLoadingSource(true);
      setErrorBanner(null);
      setExportMessage(null);
      playerRef.current?.stop();
      setIsPlaying(false);
      setCurrentTime(0);

      // Immediately invalidate prior track's hashes and run outputs so stale SHA-256 can NEVER leak across tracks
      activeRunIdRef.current = null;
      setSourceSha256(null);
      setSourceFileSha256(null);
      setSourceFile(null);
      setProcessedBuffer(null);
      setPreparedWavBytes(null);
      setSession(null);
      setPipelineSteps(createInitialPipelineSteps());
      setAbMode('original');

      // Compute full PCM SHA-256 and pre-scan BEFORE committing sourceBuffer so buffer + hash update atomically
      const [pcmSha, preAnalysis] = await Promise.all([
        computeBufferSha256(buf),
        Promise.resolve(analyzeAudioBuffer(buf, { fastMode: true })),
      ]);

      // Drop stale async completion if user loaded another file while hashing was in flight
      if (loadSeqRef.current !== seq) return;

      setFileName(name);
      setSourceFormat(format);
      setSourceOrigin(origin);
      setSourceBuffer(buf);
      setSourceFile(rawFile);
      setSourceSha256(pcmSha);
      setSourceFileSha256(rawFileSha256);
      setPreviewAnalysis(preAnalysis);
      playerRef.current?.loadBuffers(buf, null, 0);
      setIsLoadingSource(false);
    },
    []
  );

  // Load initial synthetic test track on first mount so DSP pipeline can be tested immediately
  useEffect(() => {
    const initial = DEMO_TRACK_PRESETS[0];
    const buf = synthesizeDemoTrack(initial.id, 6.0, 44100);
    void loadSourceAudio(buf, `${initial.title}.wav`, 'wav', 'synthetic');
  }, [loadSourceAudio]);

  const handleFileUpload = async (file: File) => {
    try {
      setIsLoadingSource(true);
      setErrorBanner(null);
      const ext = file.name.split('.').pop()?.toLowerCase() || 'wav';
      // Stream-hash 100% of raw uploaded file bytes (4 MB slices) alongside audio decoding
      const [rawSha, buf] = await Promise.all([computeBlobSha256(file), decodeAudioFile(file)]);
      // Do not carry synthetic test references onto a real user upload unless user re-enables explicitly
      if (referenceAudio?.origin === 'synthetic') {
        setSettings((s) => (s.referenceMatchEnabled ? { ...s, referenceMatchEnabled: false } : s));
      }
      await loadSourceAudio(buf, file.name, ext, 'user', file, rawSha);
    } catch (err) {
      setIsLoadingSource(false);
      setErrorBanner(
        err instanceof Error
          ? `Ses dosyası çözümlenemedi: ${err.message}`
          : 'Ses dosyası çözümlenemedi. WAV, MP3 veya FLAC dosyası deneyin.'
      );
    }
  };

  const handleSelectDemo = (presetId: string) => {
    const preset = DEMO_TRACK_PRESETS.find((p) => p.id === presetId) ?? DEMO_TRACK_PRESETS[0];
    const buf = synthesizeDemoTrack(preset.id, 6.0, 44100);
    void loadSourceAudio(buf, `${preset.title}.wav`, 'wav', 'synthetic');
  };

  const handleRunPipeline = async () => {
    if (!sourceBuffer || !fileName || isProcessing || isLoadingSource || !sourceSha256) return;
    const runId = generateRunId();
    activeRunIdRef.current = runId;

    // Strictly clear prior run outputs so stale PCM or QC results can never leak across runs
    setErrorBanner(null);
    setExportMessage(null);
    setSession(null);
    setProcessedBuffer(null);
    setPreparedWavBytes(null);
    setPipelineSteps(createInitialPipelineSteps(runId));
    setAbMode('original');
    setIsProcessing(true);
    playerRef.current?.stop();
    playerRef.current?.loadBuffers(sourceBuffer, null, 0);
    setIsPlaying(false);

    try {
      const result = await runOneClickPipeline({
        runId,
        fileName,
        sourceFormat,
        sourceBuffer,
        expectedSourceSha256: sourceSha256,
        sourceFile,
        sourceFileSha256: sourceFileSha256 ?? undefined,
        settings,
        disabledRepairModules,
        stems,
        referenceAudio,
        onStepUpdate: (steps, stepRunId) => {
          if (activeRunIdRef.current === stepRunId) {
            setPipelineSteps(steps);
          }
        },
      });

      // Drop stale completion if user switched tracks or triggered another run
      if (activeRunIdRef.current !== result.runId) return;

      setSession(result.session);
      setProcessedBuffer(result.processedBuffer);
      setPreparedWavBytes(
        result.finalWavBytes ? { runId: result.runId, bytes: result.finalWavBytes } : null
      );
      setSourceSha256(result.session.sourceSha256After);
      if (result.session.sourceFileSha256After) {
        setSourceFileSha256(result.session.sourceFileSha256After);
      }

      const lufsGainDiff =
        result.session.afterAnalysis.integratedLufs - result.session.beforeAnalysis.integratedLufs;
      playerRef.current?.loadBuffers(sourceBuffer, result.processedBuffer, lufsGainDiff);
      playerRef.current?.setLoudnessMatched(settings.loudnessMatchedAB);
      playerRef.current?.setMode('processed');
      setAbMode('processed');

      // Save to persistent Project History
      const rec: ProjectHistoryRecord = {
        id: result.session.id,
        fileName: result.session.fileName,
        sha256Short: result.session.sha256.slice(0, 12),
        genreLabel: result.session.masteringProfile.name,
        beforeLufs: result.session.beforeAnalysis.integratedLufs,
        afterLufs: result.session.afterAnalysis.integratedLufs,
        beforePeak: result.session.beforeAnalysis.truePeakDbtp,
        afterPeak: result.session.afterAnalysis.truePeakDbtp,
        qcStatus: result.session.qcReport.overallStatus,
        rollbacksCount: result.session.qcReport.rollbacks.length,
        createdAt: result.session.createdAt,
      };
      setHistory((prev) => [rec, ...prev].slice(0, 30));
    } catch (err) {
      if (activeRunIdRef.current === runId) {
        setErrorBanner(err instanceof Error ? err.message : 'İşleme sırasında beklenmeyen bir hata oluştu.');
      }
    } finally {
      if (activeRunIdRef.current === runId) {
        setIsProcessing(false);
      }
    }
  };

  const handleTogglePlay = async () => {
    if (!playerRef.current || !sourceBuffer) return;
    if (isPlaying) {
      playerRef.current.pause();
      setIsPlaying(false);
    } else {
      await playerRef.current.play();
      setIsPlaying(true);
    }
  };

  const handleSetAbMode = (mode: ABMode) => {
    if (mode === 'processed' && !processedBuffer) return;
    setAbMode(mode);
    playerRef.current?.setMode(mode);
  };

  const handleSeek = (sec: number) => {
    setCurrentTime(sec);
    playerRef.current?.seek(sec);
  };

  const baseExportName = useMemo(() => {
    const raw = (fileName || 'quantune_track').replace(/\.[^/.]+$/, '');
    return raw.replace(/[^a-zA-Z0-9_-]+/g, '_');
  }, [fileName]);

  const buildExportStamp = () => {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  };

  const handleExportWav = () => {
    if (
      !processedBuffer ||
      !session?.qcReport.approved ||
      !session.sourceIntegrityVerified ||
      !session.finalMasterVerification?.postExportAnalysisVerified ||
      !preparedWavBytes ||
      preparedWavBytes.runId !== session.runId
    ) {
      setErrorBanner(
        'Dışa aktarım engellendi: Export sonrası bağımsız WAV kalite kontrolü (QC) ve tam SHA-256 kaynak bütünlüğü onaylanmadan WAV indirilemez.'
      );
      return;
    }
    setExportBusy('wav');
    setExportMessage(null);
    try {
      const wavBytes = preparedWavBytes.bytes;
      const blob = new Blob([wavBytes.buffer as ArrayBuffer], { type: 'audio/wav' });
      const outName = `${baseExportName}_QUANTUNE_${buildExportStamp()}_${session.runId}_24bit_${settings.exportSampleRate / 1000}kHz.wav`;
      triggerBlobDownload(blob, outName);
      const shaHint = session.finalMasterVerification?.wavSha256
        ? ` · WAV SHA-256: ${session.finalMasterVerification.wavSha256.slice(0, 12)}…`
        : '';
      setExportMessage(
        `Yeni çıktı oluşturuldu: ${outName} (${(wavBytes.length / 1024).toFixed(0)} KB · 24-bit PCM · Export Sonrası QC Onaylı${shaHint} · Orijinal dosya korundu)`
      );
    } finally {
      setExportBusy(null);
    }
  };

  const handleExportTranscode = async (format: 'mp3' | 'flac') => {
    if (
      !processedBuffer ||
      !session?.qcReport.approved ||
      !session.sourceIntegrityVerified ||
      !session.finalMasterVerification?.postExportAnalysisVerified
    ) {
      setErrorBanner(
        'Dışa aktarım engellendi: Export sonrası bağımsız WAV kalite kontrolü (QC) ve tam SHA-256 kaynak bütünlüğü onaylanmadan çıktı indirilemez.'
      );
      return;
    }
    setExportBusy(format);
    setExportMessage(null);
    try {
      const blob = await transcodeViaLocalFfmpeg(processedBuffer, format, settings.exportSampleRate);
      const stamp = buildExportStamp();
      const outName =
        format === 'mp3'
          ? `${baseExportName}_QUANTUNE_${stamp}_320kbps.mp3`
          : `${baseExportName}_QUANTUNE_${stamp}_24bit.flac`;
      triggerBlobDownload(blob, outName);
      setExportMessage(
        `Yeni çıktı oluşturuldu: ${outName} (${(blob.size / 1024).toFixed(0)} KB · Orijinal dosya korundu)`
      );
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : `${format.toUpperCase()} dışa aktarımı başarısız.`);
    } finally {
      setExportBusy(null);
    }
  };

  const handleDownloadWindowsPackage = () => {
    const zipBytes = buildWindowsDesktopPackageZip();
    const blob = new Blob([zipBytes.buffer as ArrayBuffer], { type: 'application/zip' });
    triggerBlobDownload(blob, 'QUANTUNE_Windows11_PySide6_Desktop.zip');
    setExportMessage(
      `Windows 11 masaüstü kaynak paketi indirildi (${(zipBytes.length / 1024).toFixed(1)} KB · Python/PySide6/PyInstaller).`
    );
  };

  const handleAddStem = async (file: File, role: StemRole) => {
    try {
      const buf = await decodeAudioFile(file);
      setStems((prev) => [
        ...prev,
        {
          id: `stem_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          name: file.name,
          role,
          buffer: buf,
          gainDb: 0,
          pan: 0,
          muted: false,
          solo: false,
        },
      ]);
    } catch {
      setErrorBanner('Stem dosyası çözümlenemedi.');
    }
  };

  const handleUploadReference = async (file: File) => {
    try {
      const buf = await decodeAudioFile(file);
      const analysis = analyzeAudioBuffer(buf, { fastMode: true });
      setReferenceAudio({ name: file.name, origin: 'user', buffer: buf, analysis });
    } catch {
      setErrorBanner('Referans ses dosyası okunamadı.');
    }
  };

  const handleLoadGenreReference = (genre: GenreId) => {
    const buf = synthesizeGenreReference(genre, 4.0, 44100);
    const analysis = analyzeAudioBuffer(buf, { fastMode: true });
    setReferenceAudio({
      name: `${GENRE_LABELS[genre]} Sentetik Test Referansı`,
      origin: 'synthetic',
      buffer: buf,
      analysis,
    });
  };

  const liveReferenceComparison = useMemo(() => {
    const target = session?.beforeAnalysis ?? previewAnalysis;
    if (!target || !referenceAudio) return null;
    return compareWithReference(
      target,
      referenceAudio.analysis,
      referenceAudio.name,
      settings.referenceStrengthPct
    );
  }, [session, previewAnalysis, referenceAudio, settings.referenceStrengthPct]);

  const activeNavMeta = NAV_ITEMS.find((item) => item.id === activeSection) ?? NAV_ITEMS[0];

  const handleRunVerification = () => {
    setVerificationItems(runLiveVerificationSuite());
  };

  return (
    <div className="min-h-screen bg-[#0B0D11] text-[#E6EAF2] flex">
      {/* Desktop Left Navigation Rail (236px) */}
      <aside className="hidden lg:flex lg:flex-col w-[236px] shrink-0 bg-[#0F1219] border-r border-[#202736] sticky top-0 h-screen">
        <div className="h-14 px-5 flex items-center gap-2.5 border-b border-[#202736]">
          <Activity className="w-5 h-5 text-[#F59E0B] shrink-0" />
          <span className="font-display font-bold text-base tracking-tight text-[#F8FAFC] whitespace-nowrap">
            QUANTUNE
          </span>
        </div>

        <nav className="flex-1 overflow-y-auto py-4 px-3 space-y-1" aria-label="Ana çalışma alanları">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveSection(item.id)}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-[#1A2130] text-[#F8FAFC]'
                    : 'text-[#8B97AD] hover:text-[#E6EAF2] hover:bg-[#141924]'
                }`}
              >
                <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-[#F59E0B]' : 'text-[#6B778D]'}`} />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="px-5 py-3.5 border-t border-[#202736] text-[11px] text-[#6B778D]">
          Yerel DSP · 8 GB RAM Optimize
        </div>
      </aside>

      {/* Mobile Drawer Navigation */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="w-64 bg-[#0F1219] border-r border-[#202736] flex flex-col h-full">
            <div className="h-14 px-5 flex items-center justify-between border-b border-[#202736]">
              <span className="font-display font-bold text-base text-[#F8FAFC]">QUANTUNE</span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Menüyü Kapat"
                className="p-1.5 text-[#94A3B8] hover:text-[#F8FAFC]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 overflow-y-auto py-3 px-3 space-y-1">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = activeSection === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveSection(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-md text-sm font-medium ${
                      active ? 'bg-[#1A2130] text-[#F8FAFC]' : 'text-[#8B97AD]'
                    }`}
                  >
                    <Icon className={`w-4 h-4 ${active ? 'text-[#F59E0B]' : 'text-[#6B778D]'}`} />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </div>
          <button
            type="button"
            aria-label="Menü arkaplanını kapat"
            onClick={() => setMobileMenuOpen(false)}
            className="flex-1 bg-black/60"
          />
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Clean Single-Row Top Bar (3 Zones: Breadcrumb — Active Track Metadata — Single Primary Action) */}
        <header className="h-14 px-4 lg:px-8 border-b border-[#202736] bg-[#0F1219] sticky top-0 z-30 flex items-center justify-between gap-6">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Gezinme Menüsünü Aç"
              className="lg:hidden p-2 -ml-1 text-[#94A3B8] hover:text-[#F8FAFC]"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="text-sm font-medium text-[#F8FAFC] whitespace-nowrap truncate">
              <span className="text-[#6B778D]">QUANTUNE</span>
              <span className="text-[#475569] mx-2">/</span>
              <span>{activeNavMeta.label}</span>
            </div>
          </div>

          <div className="hidden md:flex items-center gap-2 text-xs text-[#8B97AD] truncate font-mono-tabular">
            {fileName ? (
              <>
                <span className="text-[#CBD5E1] truncate max-w-[220px] font-sans">{fileName}</span>
                <span aria-hidden="true">·</span>
                <span>{((sourceBuffer?.sampleRate ?? 44100) / 1000).toFixed(1)} kHz</span>
                <span aria-hidden="true">·</span>
                <span>{(sourceBuffer?.duration ?? 0).toFixed(1)} sn</span>
              </>
            ) : (
              <span>Ses dosyası seçilmedi</span>
            )}
          </div>

          {activeSection === 'dashboard' ? (
            <button
              type="button"
              onClick={() => setActiveSection('export')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-[#1B2230] hover:bg-[#252E40] border border-[#2D364A] text-[#E6EAF2] text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-[#94A3B8]" />
              Export
            </button>
          ) : (
            <button
              type="button"
              onClick={handleRunPipeline}
              disabled={!sourceBuffer || isProcessing || isLoadingSource || !sourceSha256}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#F59E0B] hover:bg-[#D97706] disabled:bg-[#262D3D] disabled:text-[#64748B] text-[#0B0D11] text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Zap className="w-3.5 h-3.5" />
              {isLoadingSource ? 'Doğrulanıyor…' : isProcessing ? 'İşleniyor…' : 'ANALYZE & IMPROVE'}
            </button>
          )}
        </header>

        <main className="flex-1 p-4 lg:p-8 max-w-[1360px] w-full mx-auto">
          {errorBanner && (
            <div
              role="alert"
              className="mb-6 px-4 py-3 rounded-md bg-[#DC2626]/15 border border-[#DC2626]/40 text-xs text-[#FCA5A5] flex items-center justify-between gap-4"
            >
              <span>{errorBanner}</span>
              <button
                type="button"
                onClick={() => setErrorBanner(null)}
                className="text-[#FCA5A5] hover:text-white whitespace-nowrap cursor-pointer"
              >
                Kapat
              </button>
            </div>
          )}

          {activeSection === 'dashboard' && (
            <DashboardView
              fileName={fileName}
              sourceFormat={sourceFormat}
              sourceOrigin={sourceOrigin}
              sourceBuffer={sourceBuffer}
              processedBuffer={processedBuffer}
              previewAnalysis={previewAnalysis}
              session={session}
              pipelineSteps={pipelineSteps}
              isProcessing={isProcessing || isLoadingSource}
              abMode={abMode}
              loudnessMatched={settings.loudnessMatchedAB}
              isPlaying={isPlaying}
              currentTime={currentTime}
              exportBusy={exportBusy}
              onFileUpload={handleFileUpload}
              onSelectDemo={handleSelectDemo}
              onRunPipeline={handleRunPipeline}
              onTogglePlay={handleTogglePlay}
              onSetAbMode={handleSetAbMode}
              onToggleLoudnessMatched={() =>
                setSettings((s) => ({ ...s, loudnessMatchedAB: !s.loudnessMatchedAB }))
              }
              onSeek={handleSeek}
              onExportWav={handleExportWav}
              onExportMp3={() => void handleExportTranscode('mp3')}
              onExportFlac={() => void handleExportTranscode('flac')}
              onOpenSection={(sec) => setActiveSection(sec as NavSection)}
            />
          )}

          {activeSection === 'import' && (
            <AudioImportView
              fileName={fileName}
              sourceFormat={sourceFormat}
              sourceOrigin={sourceOrigin}
              sourceSha256={sourceFileSha256 ?? sourceSha256}
              sourceBuffer={sourceBuffer}
              stems={stems}
              onFileUpload={handleFileUpload}
              onSelectDemo={handleSelectDemo}
              onAddStem={(f, role) => void handleAddStem(f, role)}
              onUpdateStem={(id, patch) =>
                setStems((prev) => prev.map((st) => (st.id === id ? { ...st, ...patch } : st)))
              }
              onRemoveStem={(id) => setStems((prev) => prev.filter((st) => st.id !== id))}
            />
          )}

          {activeSection === 'analysis' && (
            <AnalysisView
              before={session?.beforeAnalysis ?? previewAnalysis}
              after={session?.afterAnalysis ?? null}
            />
          )}

          {activeSection === 'repair' && (
            <RepairView
              session={session}
              disabledRepairModules={disabledRepairModules}
              isProcessing={isProcessing}
              onToggleRepairModule={(id) => {
                setDisabledRepairModules((prev) => {
                  const next = new Set(prev);
                  if (next.has(id)) next.delete(id);
                  else next.add(id);
                  return next;
                });
              }}
              onRerunPipeline={handleRunPipeline}
            />
          )}

          {activeSection === 'mixing' && (
            <MixingView
              session={session}
              stems={stems}
              onOpenImport={() => setActiveSection('import')}
            />
          )}

          {activeSection === 'mastering' && (
            <MasteringView
              session={session}
              settings={settings}
              isProcessing={isProcessing}
              onUpdateSettings={(patch) => setSettings((s) => ({ ...s, ...patch }))}
              onRerunPipeline={handleRunPipeline}
            />
          )}

          {activeSection === 'qc' && (
            <QualityControlView
              session={session}
              sourceOrigin={sourceOrigin}
              verificationItems={verificationItems}
              onRunVerificationSuite={handleRunVerification}
            />
          )}

          {activeSection === 'reference' && (
            <ReferenceMatchingView
              targetAnalysis={session?.beforeAnalysis ?? previewAnalysis}
              referenceName={referenceAudio?.name ?? null}
              referenceAnalysis={referenceAudio?.analysis ?? null}
              comparison={liveReferenceComparison}
              settings={settings}
              isProcessing={isProcessing}
              onUploadReference={(f) => void handleUploadReference(f)}
              onLoadGenreReference={handleLoadGenreReference}
              onClearReference={() => {
                setReferenceAudio(null);
                setSettings((s) => ({ ...s, referenceMatchEnabled: false }));
              }}
              onUpdateSettings={(patch) => setSettings((s) => ({ ...s, ...patch }))}
              onApplyAndRerun={handleRunPipeline}
            />
          )}

          {activeSection === 'export' && (
            <ExportCenterView
              session={session}
              processedBuffer={processedBuffer}
              exportBusy={exportBusy}
              exportMessage={exportMessage}
              onExportWav={handleExportWav}
              onExportMp3={() => void handleExportTranscode('mp3')}
              onExportFlac={() => void handleExportTranscode('flac')}
              onDownloadWindowsPackage={handleDownloadWindowsPackage}
            />
          )}

          {activeSection === 'history' && (
            <ProjectHistoryView
              history={history}
              onDeleteRecord={(id) => setHistory((prev) => prev.filter((r) => r.id !== id))}
              onClearHistory={() => setHistory([])}
            />
          )}

          {activeSection === 'settings' && (
            <SettingsView
              settings={settings}
              onUpdateSettings={(patch) => setSettings((s) => ({ ...s, ...patch }))}
              onResetSettings={() => setSettings(DEFAULT_SETTINGS)}
            />
          )}
        </main>
      </div>
    </div>
  );
}
