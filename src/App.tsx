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
  type DesktopRuntimeUiInfo,
  type DesktopSavedProjectItem,
  type ServerEncoderCapabilities,
} from './components/QualityReferenceExportViews';
import { SignalChainStrip } from './components/SignalChainStrip';
import {
  StudioNotificationBar,
  type StudioNotification,
} from './components/StudioNotificationBar';
import { StudioTransportDock } from './components/StudioTransportDock';
import { analyzeAudioBuffer, GENRE_LABELS } from './dsp/analysisEngine';
import { ABMode, decodeAudioFile, DualABAudioPlayer } from './dsp/audioPlayer';
import {
  computeStereoMeterFrame,
  LiveMeterFrame,
  normalizeLoopRegion,
  shouldHandleTransportShortcut,
} from './dsp/liveMetering';
import {
  buildWindowsDesktopPackageZip,
  encodeWav24Bit,
  triggerBlobDownload,
} from './dsp/exportEngine';
import {
  evaluateExportGate,
  exportAndVerifyFormatViaServer,
  EXPORT_FORMAT_SPECS,
  type ExportFormatId,
  type VerifiedFormatExportResult,
} from './dsp/exportVerification';
import {
  computeBufferSha256,
  createInitialPipelineSteps,
  generateRunId,
  runOneClickPipeline,
} from './dsp/orchestrator';
import {
  buildQuantuneProjectFile,
  buildSafeProjectFileName,
  extractRestorableSettingsFromHistory,
  loadWorkspaceRecoveryDraft,
  parseQuantuneProjectJson,
  saveWorkspaceRecoveryDraft,
  serializeQuantuneProjectFile,
} from './dsp/projectPersistence';
import { compareWithReference } from './dsp/referenceEngine';
import {
  evaluateMemoryBudgetGuard,
  isPipelineCancelledError,
  MemoryBudgetExceededError,
  validateStereoBufferSafety,
  validateUploadedAudioFile,
} from './dsp/runtimeSafety';
import {
  buildUserApprovedDynamicEqPatch,
  createDefaultResonanceAuditionState,
  type ResonanceAuditionState,
} from './dsp/resonanceAudition';
import {
  appendVerifiedExportToHistory,
  buildSessionReportJson,
  buildSessionReportMarkdown,
  createHistoryRecordFromSession,
  sanitizeHistoryRecordForStorage,
} from './dsp/sessionHistory';
import { computeBlobSha256 } from './dsp/sha256';
import {
  DEMO_TRACK_PRESETS,
  synthesizeDemoTrack,
  synthesizeGenreReference,
} from './dsp/synthesizer';
import {
  createDefaultMasteringControls,
  createDefaultMixingControls,
  deriveSuggestedControlsFromAnalysis,
  type MasteringControlsState,
  type MixingControlsState,
} from './dsp/studioControls';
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
import {
  deriveSignalChainStages,
  deriveWorkflowStage,
  formatDurationLabel,
  type SignalChainStageId,
  type SignalChainStatus,
} from './utils/signalChain';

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

type NavGroupId = 'workspace' | 'chain' | 'tools';

interface NavItem {
  id: NavSection;
  label: string;
  group: NavGroupId;
  icon: React.ComponentType<{ className?: string }>;
}

const NAV_GROUPS: { id: NavGroupId; label: string }[] = [
  { id: 'workspace', label: 'Çalışma Alanı' },
  { id: 'chain', label: 'Sinyal Zinciri' },
  { id: 'tools', label: 'Stüdyo Araçları' },
];

const NAV_ITEMS: NavItem[] = [
  { id: 'dashboard', label: 'Dashboard', group: 'workspace', icon: LayoutDashboard },
  { id: 'import', label: 'Audio Import', group: 'workspace', icon: FileAudio },
  { id: 'analysis', label: 'Analysis', group: 'chain', icon: BarChart3 },
  { id: 'repair', label: 'Repair', group: 'chain', icon: Wrench },
  { id: 'mixing', label: 'Mixing', group: 'chain', icon: Sliders },
  { id: 'mastering', label: 'Mastering', group: 'chain', icon: Sparkles },
  { id: 'qc', label: 'Quality Control', group: 'chain', icon: ShieldCheck },
  { id: 'export', label: 'Export Center', group: 'chain', icon: Download },
  { id: 'reference', label: 'Reference Matching', group: 'tools', icon: GitCompare },
  { id: 'history', label: 'Project History', group: 'tools', icon: History },
  { id: 'settings', label: 'Settings', group: 'tools', icon: Settings },
];

const SIGNAL_CHAIN_SECTIONS: Set<NavSection> = new Set([
  'dashboard',
  'analysis',
  'repair',
  'mixing',
  'mastering',
  'qc',
  'export',
]);

const DEFAULT_SETTINGS: EngineSettings = {
  chunkSizeFrames: 32768,
  fastPreScanMode: true,
  strictQcRollback: true,
  preserveCharacterWeight: 0.78,
  genreOverride: 'auto',
  processingProfile: 'natural-transparent',
  referenceMatchEnabled: false,
  referenceStrengthPct: 55,
  loudnessMatchedAB: true,
  exportSampleRate: 48000,
  ramBudgetGb: 8,
};

interface QuantuneWindowDesktopBridge {
  isDesktop: true;
  platform: string;
  getRuntimeInfo: () => Promise<DesktopRuntimeUiInfo>;
  openProjectsFolder: () => Promise<{ ok: boolean; path: string; error?: string }>;
  saveProjectFile?: (payload: {
    fileName: string;
    jsonContent: string;
  }) => Promise<{ ok: boolean; fileName?: string; fullPath?: string; byteLength?: number; error?: string }>;
  listProjectFiles?: () => Promise<{
    ok: boolean;
    projectsDir: string;
    files: DesktopSavedProjectItem[];
    error?: string;
  }>;
  loadProjectFile?: (
    fileName: string
  ) => Promise<{ ok: boolean; fileName?: string; jsonContent?: string; error?: string }>;
}

function getQuantuneDesktopBridge(): QuantuneWindowDesktopBridge | null {
  if (typeof window === 'undefined') return null;
  const candidate = (window as unknown as { quantuneDesktop?: QuantuneWindowDesktopBridge }).quantuneDesktop;
  return candidate && candidate.isDesktop ? candidate : null;
}

const HISTORY_STORAGE_KEY = 'quantune_project_history_v1';
const SETTINGS_STORAGE_KEY = 'quantune_engine_settings_v1';

function loadSavedHistory(): ProjectHistoryRecord[] {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as ProjectHistoryRecord[];
    return Array.isArray(parsed) ? parsed.map(sanitizeHistoryRecordForStorage) : [];
  } catch {
    return [];
  }
}

function loadSavedSettings(): EngineSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    const merged = raw
      ? { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<EngineSettings>) }
      : DEFAULT_SETTINGS;
    // Rule 8: Reference comparison is strictly OFF by default on session startup
    return { ...merged, referenceMatchEnabled: false };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export default function App() {
  const [activeSection, setActiveSection] = useState<NavSection>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [fileName, setFileName] = useState<string | null>(null);
  const [sourceFormat, setSourceFormat] = useState<string>('wav');
  const [sourceOrigin, setSourceOrigin] = useState<'user' | 'synthetic'>('user');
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
  const [processingElapsedMs, setProcessingElapsedMs] = useState<number | null>(null);
  const [notification, setNotification] = useState<StudioNotification | null>(null);
  const [lastExportFormat, setLastExportFormat] = useState<string | null>(null);
  const activeRunIdRef = useRef<string | null>(null);
  const loadSeqRef = useRef<number>(0);

  const pushNotification = useCallback(
    (type: StudioNotification['type'], title: string, detail?: string) => {
      setNotification({
        id: `ntf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        type,
        title,
        detail,
      });
    },
    []
  );

  // Track real elapsed processing time only while DSP pipeline is actively running
  useEffect(() => {
    if (!isProcessing) return;
    const startedAt = performance.now();
    setProcessingElapsedMs(0);
    const id = window.setInterval(() => {
      setProcessingElapsedMs(Math.round(performance.now() - startedAt));
    }, 100);
    return () => window.clearInterval(id);
  }, [isProcessing]);

  const [disabledRepairModules, setDisabledRepairModules] = useState<Set<string>>(() => {
    const draft = loadWorkspaceRecoveryDraft();
    return new Set(draft?.disabledRepairModules ?? ['resonance-removal']);
  });
  const [stems, setStems] = useState<StemTrack[]>([]);
  const [mixingControls, setMixingControls] = useState<MixingControlsState>(() => {
    const draft = loadWorkspaceRecoveryDraft();
    return draft?.mixingControls ?? createDefaultMixingControls();
  });
  const [masteringControls, setMasteringControls] = useState<MasteringControlsState>(() => {
    const draft = loadWorkspaceRecoveryDraft();
    return draft?.masteringControls ?? createDefaultMasteringControls();
  });
  const [appliedMixingSig, setAppliedMixingSig] = useState<string>(() =>
    JSON.stringify(loadWorkspaceRecoveryDraft()?.mixingControls ?? createDefaultMixingControls())
  );
  const [appliedMasteringSig, setAppliedMasteringSig] = useState<string>(() =>
    JSON.stringify(loadWorkspaceRecoveryDraft()?.masteringControls ?? createDefaultMasteringControls())
  );

  // Persist lightweight crash/reload workspace recovery draft (rack controls + repair toggles only, zero PCM)
  useEffect(() => {
    saveWorkspaceRecoveryDraft({
      disabledRepairModules: Array.from(disabledRepairModules),
      mixingControls,
      masteringControls,
      lastTrackName: fileName || undefined,
    });
  }, [disabledRepairModules, mixingControls, masteringControls, fileName]);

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

  // Audio player & Studio Transport Monitor state
  const playerRef = useRef<DualABAudioPlayer | null>(null);
  const pipelineAbortRef = useRef<AbortController | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);
  const mobileMenuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const mobileDrawerRef = useRef<HTMLDivElement | null>(null);
  const [abMode, setAbMode] = useState<ABMode>('original');
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [monoSum, setMonoSum] = useState(false);
  const [dimEnabled, setDimEnabled] = useState(false);
  const [monitorVolumePct, setMonitorVolumePct] = useState(85);
  const [loopEnabled, setLoopEnabled] = useState(false);
  const [loopStartSec, setLoopStartSec] = useState(0);
  const [loopEndSec, setLoopEndSec] = useState(0);
  const [exportBusy, setExportBusy] = useState<string | null>(null);
  const [exportMessage, setExportMessage] = useState<string | null>(null);
  const [verifiedExports, setVerifiedExports] = useState<VerifiedFormatExportResult[]>([]);
  const [resonanceAudition, setResonanceAudition] = useState<ResonanceAuditionState>(
    createDefaultResonanceAuditionState
  );
  const [serverCapabilities, setServerCapabilities] = useState<ServerEncoderCapabilities>({
    checked: false,
    ffmpeg: false,
    ffprobe: false,
    encoders: { pcm24: false, pcm16: false, mp3: false, flac: false, aac: false },
    platform: 'linux',
  });
  const [desktopRuntime, setDesktopRuntime] = useState<DesktopRuntimeUiInfo | null>(null);
  const [desktopProjects, setDesktopProjects] = useState<DesktopSavedProjectItem[]>([]);
  const [projectStatusMessage, setProjectStatusMessage] = useState<string | null>(null);

  const refreshDesktopProjects = useCallback(async () => {
    const bridge = getQuantuneDesktopBridge();
    if (!bridge?.listProjectFiles) return;
    try {
      const res = await bridge.listProjectFiles();
      if (res.ok && Array.isArray(res.files)) {
        setDesktopProjects(res.files);
      }
    } catch {
      // ignore desktop bridge listing failure
    }
  }, []);

  // Detect optional Electron desktop bridge (gracefully no-op in Web Browser)
  useEffect(() => {
    const bridge = getQuantuneDesktopBridge();
    if (!bridge) return;
    let active = true;
    bridge
      .getRuntimeInfo()
      .then((info) => {
        if (!active || !info) return;
        setDesktopRuntime(info);
      })
      .catch(() => {});
    void refreshDesktopProjects();
    return () => {
      active = false;
    };
  }, [refreshDesktopProjects]);

  // Query local backend FFmpeg/FFprobe encoder readiness on startup
  useEffect(() => {
    let active = true;
    fetch('/api/health')
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          data: {
            ffmpeg?: boolean;
            ffprobe?: boolean;
            encoders?: { pcm24?: boolean; pcm16?: boolean; mp3?: boolean; flac?: boolean; aac?: boolean };
            platform?: string;
          } | null
        ) => {
          if (!active || !data) return;
          setServerCapabilities({
            checked: true,
            ffmpeg: Boolean(data.ffmpeg),
            ffprobe: Boolean(data.ffprobe),
            encoders: {
              pcm24: Boolean(data.encoders?.pcm24),
              pcm16: Boolean(data.encoders?.pcm16),
              mp3: Boolean(data.encoders?.mp3),
              flac: Boolean(data.encoders?.flac),
              aac: Boolean(data.encoders?.aac),
            },
            platform: data.platform || 'linux',
          });
        }
      )
      .catch(() => {
        if (!active) return;
        setServerCapabilities((prev) => ({ ...prev, checked: true }));
      });
    return () => {
      active = false;
    };
  }, []);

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

  // Sync loudness matching, mono sum, dim, and monitor volume into player
  useEffect(() => {
    playerRef.current?.setLoudnessMatched(settings.loudnessMatchedAB);
  }, [settings.loudnessMatchedAB]);

  useEffect(() => {
    playerRef.current?.setMonoSum(monoSum);
  }, [monoSum]);

  useEffect(() => {
    playerRef.current?.setDimEnabled(dimEnabled);
  }, [dimEnabled]);

  useEffect(() => {
    playerRef.current?.setMonitorVolume(monitorVolumePct);
  }, [monitorVolumePct]);

  useEffect(() => {
    playerRef.current?.setResonanceAudition(resonanceAudition);
  }, [resonanceAudition]);

  // Sync Reference (C) audio buffer & loudness compensation into player
  useEffect(() => {
    const baseLufs = session?.beforeAnalysis.integratedLufs ?? previewAnalysis?.integratedLufs ?? -14;
    if (!referenceAudio) {
      playerRef.current?.loadReferenceBuffer(null, 0);
      setAbMode((prev) => (prev === 'reference' ? (processedBuffer ? 'processed' : 'original') : prev));
      return;
    }
    const refDiff = referenceAudio.analysis.integratedLufs - baseLufs;
    playerRef.current?.loadReferenceBuffer(referenceAudio.buffer, refDiff);
  }, [referenceAudio, session, previewAnalysis, processedBuffer]);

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
      setNotification(null);
      setExportMessage(null);
      setLastExportFormat(null);
      setProcessingElapsedMs(null);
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
      setVerifiedExports([]);
      setResonanceAudition(createDefaultResonanceAuditionState());
      setSession(null);
      setPipelineSteps(createInitialPipelineSteps());
      setAbMode('original');
      const freshMix = createDefaultMixingControls();
      const freshMst = createDefaultMasteringControls();
      setMixingControls(freshMix);
      setMasteringControls(freshMst);
      setAppliedMixingSig(JSON.stringify(freshMix));
      setAppliedMasteringSig(JSON.stringify(freshMst));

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
      setLoopEnabled(false);
      setLoopStartSec(0);
      setLoopEndSec(Number(buf.duration.toFixed(3)));
      playerRef.current?.loadBuffers(buf, null, 0);
      playerRef.current?.setLoopRegion(false, 0, buf.duration);
      setIsLoadingSource(false);
      pushNotification(
        'success',
        `Kaynak ses yüklendi: ${name}`,
        `${format.toUpperCase()} · ${(buf.sampleRate / 1000).toFixed(1)} kHz · ${buf.duration.toFixed(1)} sn · Ön tarama: ${preAnalysis.genreLabel} (${preAnalysis.bpm} BPM, ${preAnalysis.issues.length} bulgu)`
      );
    },
    [pushNotification]
  );

  const handleFileUpload = async (file: File) => {
    try {
      setIsLoadingSource(true);
      setNotification(null);

      // 1. Pre-validate file size, extension, and container magic bytes BEFORE disturbing current workspace
      const headerSlice = file.size >= 12 ? new Uint8Array(await file.slice(0, 16).arrayBuffer()) : undefined;
      const preCheck = validateUploadedAudioFile(
        { name: file.name, size: file.size, type: file.type },
        headerSlice
      );
      if (!preCheck.valid) {
        setIsLoadingSource(false);
        pushNotification(
          'error',
          'Geçersiz veya bozuk ses dosyası reddedildi',
          preCheck.error || 'Desteklenen geçerli bir WAV, MP3 veya FLAC ses dosyası yükleyin.'
        );
        return;
      }

      const ext = file.name.split('.').pop()?.toLowerCase() || 'wav';
      // Stream-hash 100% of raw uploaded file bytes (4 MB slices) alongside audio decoding
      const [rawSha, buf] = await Promise.all([computeBlobSha256(file), decodeAudioFile(file)]);

      // 2. Validate decoded PCM safety & 8 GB RAM budget BEFORE replacing active source/master
      const bufCheck = validateStereoBufferSafety(buf);
      if (!bufCheck.valid) {
        setIsLoadingSource(false);
        pushNotification('error', 'Çözümlenen ses verisi bozuk', bufCheck.error || 'Ses tamponu doğrulanamadı.');
        return;
      }
      const memGuard = evaluateMemoryBudgetGuard({
        frameCount: buf.left.length,
        sampleRate: buf.sampleRate,
        ramBudgetGb: settings.ramBudgetGb,
      });
      if (!memGuard.allowed) {
        setIsLoadingSource(false);
        pushNotification(
          'error',
          'Bellek güvenlik sınırı aşıldı — sistem korundu',
          memGuard.blockReason || 'Dosya mevcut RAM güvenlik sınırını aşıyor.'
        );
        return;
      }

      // Do not carry synthetic test references onto a real user upload unless user re-enables explicitly
      if (referenceAudio?.origin === 'synthetic') {
        setSettings((s) => (s.referenceMatchEnabled ? { ...s, referenceMatchEnabled: false } : s));
      }
      await loadSourceAudio(buf, file.name, ext, 'user', file, rawSha);
      if (memGuard.warning) {
        pushNotification('warning', 'Uzun parça bellek uyarısı', memGuard.warning);
      }
    } catch (err) {
      setIsLoadingSource(false);
      pushNotification(
        'error',
        'Ses dosyası çözümlenemedi — önceki çalışma korundu',
        err instanceof Error
          ? err.message
          : 'Desteklenen geçerli bir WAV, MP3 veya FLAC dosyası deneyin.'
      );
    }
  };

  const handleSelectDemo = (presetId: string) => {
    const preset = DEMO_TRACK_PRESETS.find((p) => p.id === presetId) ?? DEMO_TRACK_PRESETS[0];
    const buf = synthesizeDemoTrack(preset.id, 6.0, 44100);
    void loadSourceAudio(buf, `${preset.title}.wav`, 'wav', 'synthetic');
  };

  const handleCancelPipeline = useCallback(() => {
    if (pipelineAbortRef.current && !pipelineAbortRef.current.signal.aborted) {
      pipelineAbortRef.current.abort();
    }
  }, []);

  const handleCancelExport = useCallback(() => {
    if (exportAbortRef.current && !exportAbortRef.current.signal.aborted) {
      exportAbortRef.current.abort();
    }
  }, []);

  const handleRunPipeline = async () => {
    if (!sourceBuffer || !fileName || isProcessing || isLoadingSource || !sourceSha256) return;

    // Pre-flight memory guard BEFORE touching prior valid master
    const memGuard = evaluateMemoryBudgetGuard({
      frameCount: sourceBuffer.left.length,
      sampleRate: sourceBuffer.sampleRate,
      ramBudgetGb: settings.ramBudgetGb,
    });
    if (!memGuard.allowed) {
      pushNotification(
        'error',
        'Bellek güvenlik sınırı aşıldı — işlem güvenli biçimde durduruldu',
        memGuard.blockReason || 'Sistem kilitlenmesini önlemek için işlem başlatılmadı.'
      );
      return;
    }

    // Snapshot prior successful master so cancellation or safety abort NEVER destroys previous valid output
    const prevSnapshot = {
      session,
      processedBuffer,
      preparedWavBytes,
      verifiedExports,
      lastExportFormat,
      abMode,
      pipelineSteps,
    };

    const runId = generateRunId();
    activeRunIdRef.current = runId;
    const abortCtrl = new AbortController();
    pipelineAbortRef.current = abortCtrl;

    // Keep prior master safe in closure; clear live progress steps for the new run
    setNotification(null);
    setExportMessage(null);
    setResonanceAudition(createDefaultResonanceAuditionState());
    setPipelineSteps(createInitialPipelineSteps(runId));
    setIsProcessing(true);
    playerRef.current?.stop();
    setIsPlaying(false);

    const restorePreviousMaster = () => {
      setSession(prevSnapshot.session);
      setProcessedBuffer(prevSnapshot.processedBuffer);
      setPreparedWavBytes(prevSnapshot.preparedWavBytes);
      setVerifiedExports(prevSnapshot.verifiedExports);
      setLastExportFormat(prevSnapshot.lastExportFormat);
      setPipelineSteps(prevSnapshot.pipelineSteps);
      setAbMode(prevSnapshot.abMode);
      if (prevSnapshot.session && prevSnapshot.processedBuffer) {
        const prevDiff =
          prevSnapshot.session.afterAnalysis.integratedLufs -
          prevSnapshot.session.beforeAnalysis.integratedLufs;
        playerRef.current?.loadBuffers(sourceBuffer, prevSnapshot.processedBuffer, prevDiff);
        playerRef.current?.setMode(prevSnapshot.abMode);
      } else {
        playerRef.current?.loadBuffers(sourceBuffer, null, 0);
        playerRef.current?.setMode('original');
      }
    };

    try {
      // Honor explicit user opt-in when user enables 'resonance-removal' in RepairView (remains OFF by default!)
      const effectiveDisabledRepairModules = new Set(disabledRepairModules);
      if (!effectiveDisabledRepairModules.has('resonance-removal')) {
        effectiveDisabledRepairModules.add('__approve-auto-resonance__');
      }

      const result = await runOneClickPipeline({
        runId,
        fileName,
        sourceFormat,
        sourceBuffer,
        expectedSourceSha256: sourceSha256,
        sourceFile,
        sourceFileSha256: sourceFileSha256 ?? undefined,
        settings,
        disabledRepairModules: effectiveDisabledRepairModules,
        mixingControls,
        masteringControls,
        stems,
        referenceAudio,
        signal: abortCtrl.signal,
        onStepUpdate: (steps, stepRunId) => {
          if (activeRunIdRef.current === stepRunId && !abortCtrl.signal.aborted) {
            setPipelineSteps(steps);
          }
        },
      });

      // Drop stale completion if user switched tracks or cancelled
      if (activeRunIdRef.current !== result.runId || abortCtrl.signal.aborted) return;

      setLastExportFormat(null);
      setVerifiedExports([]);
      setAppliedMixingSig(JSON.stringify(mixingControls));
      setAppliedMasteringSig(JSON.stringify(masteringControls));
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

      // Save to persistent Project History (strictly metrics, settings, reports & SHA-256 — zero audio bytes)
      const rec = createHistoryRecordFromSession(result.session, settings, sourceOrigin);
      setHistory((prev) => [rec, ...prev].slice(0, 30));

      const durText = formatDurationLabel(result.session.totalProcessingMs);
      if (!result.session.qcReport.approved || !result.session.sourceIntegrityVerified) {
        pushNotification(
          'error',
          `Kalite Kontrol Başarısız — Dışa Aktarım Engellendi (${durText})`,
          `${result.session.qcReport.failedChecks.length} zorunlu denetim geçemedi. Ayrıntıları Quality Control ekranından inceleyebilirsiniz.`
        );
      } else if (result.session.qcReport.rollbacks.length > 0) {
        pushNotification(
          'warning',
          `Master Onaylandı — ${result.session.qcReport.rollbacks.length} modül seçici geri alındı (${durText})`,
          `${result.session.afterAnalysis.integratedLufs.toFixed(1)} LUFS · ${result.session.afterAnalysis.truePeakDbtp.toFixed(2)} dBTP · Orijinal kalite korunarak onaylandı.`
        );
      } else {
        pushNotification(
          'success',
          `ANALYZE & IMPROVE Tamamlandı (${durText}) — QC Onaylı`,
          `${result.session.afterAnalysis.integratedLufs.toFixed(1)} LUFS · ${result.session.afterAnalysis.truePeakDbtp.toFixed(2)} dBTP · DR ${result.session.afterAnalysis.dynamicRangeDr.toFixed(1)} · A/B dinleme ve Export hazır.`
        );
      }
    } catch (err) {
      if (activeRunIdRef.current === runId) {
        if (isPipelineCancelledError(err) || abortCtrl.signal.aborted) {
          restorePreviousMaster();
          pushNotification(
            'info',
            'İşlem iptal edildi',
            prevSnapshot.session
              ? 'Orijinal ses dosyası ve önceki başarılı master hiçbir veri kaybı olmadan korundu.'
              : 'İşlem güvenli biçimde durduruldu; orijinal ses dosyası korundu.'
          );
        } else if (err instanceof MemoryBudgetExceededError) {
          restorePreviousMaster();
          pushNotification(
            'error',
            'Bellek güvenlik sınırı aşıldı — işlem durduruldu',
            err.message
          );
        } else {
          restorePreviousMaster();
          pushNotification(
            'error',
            'İşleme sırasında hata oluştu — önceki durum korundu',
            err instanceof Error ? err.message : 'Beklenmeyen bir hata oluştu.'
          );
        }
      }
    } finally {
      if (pipelineAbortRef.current === abortCtrl) {
        pipelineAbortRef.current = null;
      }
      if (activeRunIdRef.current === runId) {
        setIsProcessing(false);
      }
    }
  };

  const applyParsedProjectJson = useCallback(
    (rawJson: string, originLabel: string) => {
      const parsed = parseQuantuneProjectJson(rawJson);
      if (!parsed.ok) {
        setProjectStatusMessage(`Proje açılamadı: ${parsed.error}`);
        pushNotification('error', 'Proje Dosyası Geçersiz', parsed.error);
        return;
      }
      const proj = parsed.project;
      setSettings(proj.settings);
      setMixingControls(proj.mixingControls);
      setMasteringControls(proj.masteringControls);
      setDisabledRepairModules(new Set(proj.disabledRepairModules));

      const trackHint = proj.track
        ? `Kaynak referansı: ${proj.track.fileName} (SHA-256: ${proj.track.sourceSha256.slice(0, 12)}…). Aynı ses dosyasını yükleyip ANALYZE & IMPROVE çalıştırabilirsiniz.`
        : 'Tüm motor ayarları, Mixing/Mastering kontrol rafı ve Repair tercihleri yüklendi.';

      setProjectStatusMessage(`"${proj.projectName}" projesi (${originLabel}) geri yüklendi. ${trackHint}`);
      pushNotification('success', `Proje Geri Yüklendi: ${proj.projectName}`, trackHint);
    },
    [pushNotification]
  );

  const handleSaveProject = useCallback(async () => {
    const projectFile = buildQuantuneProjectFile({
      projectName: fileName ? fileName.replace(/\.[^/.]+$/, '') : 'Quantune_Studio_Project',
      settings,
      disabledRepairModules,
      mixingControls,
      masteringControls,
      session,
      sourceMeta:
        sourceBuffer && fileName && sourceSha256
          ? {
              fileName,
              sourceFormat,
              sourceSha256,
              sourceFileSha256: sourceFileSha256 ?? undefined,
              sampleRate: sourceBuffer.sampleRate,
              durationSec: sourceBuffer.duration,
            }
          : null,
      historyCount: history.length,
    });
    const jsonContent = serializeQuantuneProjectFile(projectFile);
    const outFileName = buildSafeProjectFileName(projectFile.projectName);

    const bridge = getQuantuneDesktopBridge();
    if (bridge?.saveProjectFile) {
      const saved = await bridge.saveProjectFile({ fileName: outFileName, jsonContent });
      if (saved.ok) {
        setProjectStatusMessage(`Proje masaüstü klasörüne kaydedildi: ${saved.fullPath || outFileName}`);
        pushNotification('success', 'Proje Masaüstüne Kaydedildi', saved.fullPath || outFileName);
        await refreshDesktopProjects();
        return;
      }
      pushNotification('warning', 'Masaüstü kaydı başarısız, tarayıcı indirmesi deneniyor', saved.error);
    }

    const blob = new Blob([jsonContent], { type: 'application/json;charset=utf-8' });
    triggerBlobDownload(blob, outFileName);
    setProjectStatusMessage(`Proje dosyası indirildi: ${outFileName}`);
    pushNotification('success', 'Proje Dosyası Kaydedildi', outFileName);
  }, [
    fileName,
    settings,
    disabledRepairModules,
    mixingControls,
    masteringControls,
    session,
    sourceBuffer,
    sourceFormat,
    sourceSha256,
    sourceFileSha256,
    history.length,
    pushNotification,
    refreshDesktopProjects,
  ]);

  const handleOpenProjectFile = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        applyParsedProjectJson(text, file.name);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Dosya okunamadı.';
        setProjectStatusMessage(`Proje okuma hatası: ${msg}`);
        pushNotification('error', 'Proje Okuma Hatası', msg);
      }
    },
    [applyParsedProjectJson, pushNotification]
  );

  const handleLoadDesktopProject = useCallback(
    async (targetFileName: string) => {
      const bridge = getQuantuneDesktopBridge();
      if (!bridge?.loadProjectFile) return;
      const res = await bridge.loadProjectFile(targetFileName);
      if (!res.ok || !res.jsonContent) {
        const msg = res.error || 'Proje dosyası açılamadı.';
        setProjectStatusMessage(`Masaüstü proje hatası: ${msg}`);
        pushNotification('error', 'Masaüstü Proje Açılamadı', msg);
        return;
      }
      applyParsedProjectJson(res.jsonContent, targetFileName);
    },
    [applyParsedProjectJson, pushNotification]
  );

  const handleOpenDesktopProjectsFolder = useCallback(async () => {
    const bridge = getQuantuneDesktopBridge();
    if (!bridge?.openProjectsFolder) return;
    const res = await bridge.openProjectsFolder();
    if (!res.ok) {
      pushNotification('error', 'Proje Klasörü Açılamadı', res.error || res.path);
    }
  }, [pushNotification]);

  const handleRestoreHistoryRecord = useCallback(
    (record: ProjectHistoryRecord) => {
      const restored = extractRestorableSettingsFromHistory(record, settings);
      setSettings(restored);
      setProjectStatusMessage(
        `"${record.fileName}" (${record.runId || record.id}) oturumunun motor ayarları geri yüklendi.`
      );
      pushNotification(
        'success',
        'Oturum Ayarları Geri Yüklendi',
        `${record.fileName} · Profil: ${restored.processingProfile === 'balanced-studio' ? 'Balanced / Studio' : 'Natural / Transparent'} · ${restored.exportSampleRate} Hz`
      );
    },
    [settings, pushNotification]
  );

  const handleTogglePlay = useCallback(async () => {
    if (!playerRef.current || !sourceBuffer) return;
    if (isPlaying) {
      playerRef.current.pause();
      setIsPlaying(false);
    } else {
      await playerRef.current.play();
      setIsPlaying(true);
    }
  }, [sourceBuffer, isPlaying]);

  const handleStop = useCallback(() => {
    playerRef.current?.stop();
    setIsPlaying(false);
    setCurrentTime(0);
  }, []);

  const handleSetAbMode = useCallback(
    (mode: ABMode) => {
      if (mode === 'processed' && !processedBuffer) return;
      if (mode === 'reference' && !referenceAudio) return;
      setAbMode(mode);
      playerRef.current?.setMode(mode);
    },
    [processedBuffer, referenceAudio]
  );

  const handleSeek = useCallback((sec: number) => {
    setCurrentTime(sec);
    playerRef.current?.seek(sec);
  }, []);

  const applyLoopState = useCallback(
    (enabled: boolean, start: number, end: number) => {
      const duration = sourceBuffer?.duration ?? 0;
      const norm = normalizeLoopRegion(start, end, duration, enabled);
      setLoopEnabled(norm.enabled);
      setLoopStartSec(norm.startSec);
      setLoopEndSec(norm.endSec);
      playerRef.current?.setLoopRegion(norm.enabled, norm.startSec, norm.endSec);
    },
    [sourceBuffer]
  );

  const handleToggleLoop = useCallback(() => {
    const duration = sourceBuffer?.duration ?? 0;
    if (duration <= 0) return;
    const targetEnd = loopEndSec > loopStartSec + 0.1 ? loopEndSec : duration;
    applyLoopState(!loopEnabled, loopStartSec, targetEnd);
  }, [sourceBuffer, loopEnabled, loopStartSec, loopEndSec, applyLoopState]);

  const handleSetLoopStart = useCallback(() => {
    const duration = sourceBuffer?.duration ?? 0;
    if (duration <= 0) return;
    const nowPos = playerRef.current ? playerRef.current.getCurrentTime() : currentTime;
    const nextEnd = loopEndSec > nowPos + 0.25 ? loopEndSec : duration;
    applyLoopState(true, nowPos, nextEnd);
  }, [sourceBuffer, currentTime, loopEndSec, applyLoopState]);

  const handleSetLoopEnd = useCallback(() => {
    const duration = sourceBuffer?.duration ?? 0;
    if (duration <= 0) return;
    const nowPos = playerRef.current ? playerRef.current.getCurrentTime() : currentTime;
    const nextStart = loopStartSec < nowPos - 0.25 ? loopStartSec : 0;
    applyLoopState(true, nextStart, nowPos);
  }, [sourceBuffer, currentTime, loopStartSec, applyLoopState]);

  const handleResetLoop = useCallback(() => {
    const duration = sourceBuffer?.duration ?? 0;
    applyLoopState(false, 0, duration);
  }, [sourceBuffer, applyLoopState]);

  const getLiveMeterFrame = useCallback((): LiveMeterFrame => {
    if (!playerRef.current) {
      return computeStereoMeterFrame(new Float32Array(0), new Float32Array(0));
    }
    return playerRef.current.getLiveMeterFrame();
  }, []);

  const activeLufsCompensationDb = useMemo(() => {
    const baseLufs = session?.beforeAnalysis.integratedLufs ?? previewAnalysis?.integratedLufs;
    if (baseLufs === undefined) return null;
    const procLufs = session?.afterAnalysis.integratedLufs;
    const abAnchor = procLufs !== undefined ? Math.min(baseLufs, procLufs) : baseLufs;

    if (abMode === 'original' && procLufs !== undefined) {
      const comp = abAnchor - baseLufs; // <= 0 when original is louder than processed
      return comp < -0.05 ? Number(Math.max(-24, comp).toFixed(2)) : 0;
    }
    if (abMode === 'processed' && procLufs !== undefined) {
      const comp = abAnchor - procLufs; // <= 0 when processed is louder than original
      return comp < -0.05 ? Number(Math.max(-24, comp).toFixed(2)) : 0;
    }
    if (abMode === 'reference' && referenceAudio) {
      const comp = abAnchor - referenceAudio.analysis.integratedLufs;
      return comp < -0.05 ? Number(Math.max(-24, comp).toFixed(2)) : 0;
    }
    return null;
  }, [abMode, session, previewAnalysis, referenceAudio]);

  // Global DAW transport keyboard shortcuts across all screens
  const shortcutHandlersRef = useRef({
    togglePlay: handleTogglePlay,
    stop: handleStop,
    setAbMode: handleSetAbMode,
    toggleLoudness: () => setSettings((s) => ({ ...s, loudnessMatchedAB: !s.loudnessMatchedAB })),
    toggleMono: () => setMonoSum((v) => !v),
    toggleDim: () => setDimEnabled((v) => !v),
    toggleLoop: handleToggleLoop,
    setLoopStart: handleSetLoopStart,
    setLoopEnd: handleSetLoopEnd,
  });

  shortcutHandlersRef.current = {
    togglePlay: handleTogglePlay,
    stop: handleStop,
    setAbMode: handleSetAbMode,
    toggleLoudness: () => setSettings((s) => ({ ...s, loudnessMatchedAB: !s.loudnessMatchedAB })),
    toggleMono: () => setMonoSum((v) => !v),
    toggleDim: () => setDimEnabled((v) => !v),
    toggleLoop: handleToggleLoop,
    setLoopStart: handleSetLoopStart,
    setLoopEnd: handleSetLoopEnd,
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (mobileDrawerRef.current) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (!shouldHandleTransportShortcut(e.target as HTMLElement | null)) return;

      const key = e.key;
      const lower = key.toLowerCase();
      if (key === ' ' || e.code === 'Space') {
        e.preventDefault();
        void shortcutHandlersRef.current.togglePlay();
      } else if (key === '0') {
        e.preventDefault();
        shortcutHandlersRef.current.stop();
      } else if (key === '1') {
        e.preventDefault();
        shortcutHandlersRef.current.setAbMode('original');
      } else if (key === '2') {
        e.preventDefault();
        shortcutHandlersRef.current.setAbMode('processed');
      } else if (key === '3') {
        e.preventDefault();
        shortcutHandlersRef.current.setAbMode('reference');
      } else if (lower === 'm') {
        e.preventDefault();
        shortcutHandlersRef.current.toggleMono();
      } else if (lower === 'd') {
        e.preventDefault();
        shortcutHandlersRef.current.toggleDim();
      } else if (lower === 'l') {
        e.preventDefault();
        shortcutHandlersRef.current.toggleLoudness();
      } else if (lower === 'k') {
        e.preventDefault();
        shortcutHandlersRef.current.toggleLoop();
      } else if (key === '[') {
        e.preventDefault();
        shortcutHandlersRef.current.setLoopStart();
      } else if (key === ']') {
        e.preventDefault();
        shortcutHandlersRef.current.setLoopEnd();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Mobile navigation drawer focus trap & global Escape handler (restores focus to trigger button)
  useEffect(() => {
    if (!mobileMenuOpen) return;

    const getFocusableElements = (): HTMLElement[] => {
      const container = mobileDrawerRef.current;
      if (!container) return [];
      const selector =
        'button:not([disabled]):not([tabindex="-1"]), a[href]:not([tabindex="-1"]), input:not([disabled]):not([tabindex="-1"]), select:not([disabled]):not([tabindex="-1"]), textarea:not([disabled]):not([tabindex="-1"]), [tabindex]:not([tabindex="-1"])';
      return Array.from(container.querySelectorAll<HTMLElement>(selector)).filter(
        (el) => !el.hasAttribute('hidden') && el.getClientRects().length > 0
      );
    };

    const initialFocusable = getFocusableElements();
    if (
      initialFocusable.length > 0 &&
      (!document.activeElement || !mobileDrawerRef.current?.contains(document.activeElement))
    ) {
      initialFocusable[0].focus();
    }

    const onDrawerKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setMobileMenuOpen(false);
        mobileMenuTriggerRef.current?.focus();
        return;
      }

      if (e.key !== 'Tab') return;
      const focusable = getFocusableElements();
      if (focusable.length === 0) return;

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement as HTMLElement | null;
      const isInside = Boolean(active && mobileDrawerRef.current?.contains(active));

      if (e.shiftKey) {
        if (!isInside || active === first) {
          e.preventDefault();
          last.focus();
        }
      } else {
        if (!isInside || active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', onDrawerKeyDown, true);
    return () => window.removeEventListener('keydown', onDrawerKeyDown, true);
  }, [mobileMenuOpen]);

  // Non-spammy polite screen-reader announcement for long-running operation state transitions only
  const liveOperationAnnouncement = useMemo(() => {
    if (exportBusy) {
      const spec = EXPORT_FORMAT_SPECS[exportBusy as ExportFormatId];
      return `${spec ? spec.shortLabel : exportBusy.toUpperCase()} dışa aktarımı ve bağımsız kalite kontrolü çalışıyor.`;
    }
    if (isLoadingSource) {
      return 'Ses dosyası doğrulanıyor ve ön tarama yapılıyor.';
    }
    if (isProcessing) {
      return '12 aşamalı ses işleme ve bağımsız kalite kontrol zinciri çalışıyor.';
    }
    return '';
  }, [exportBusy, isLoadingSource, isProcessing]);

  const baseExportName = useMemo(() => {
    const raw = (fileName || 'quantune_track').replace(/\.[^/.]+$/, '');
    return raw.replace(/[^a-zA-Z0-9_-]+/g, '_');
  }, [fileName]);

  const buildExportStamp = () => {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  };

  const handleExportFormat = async (format: ExportFormatId) => {
    const gate = evaluateExportGate(session, processedBuffer);
    if (!gate.allowed || !session || !processedBuffer) {
      pushNotification(
        'error',
        `${EXPORT_FORMAT_SPECS[format].shortLabel} dışa aktarımı engellendi`,
        gate.reasons[0] || 'Bağımsız QC ve tam SHA-256 doğrulaması olmadan çıktı indirilemez.'
      );
      return;
    }

    const abortCtrl = new AbortController();
    exportAbortRef.current = abortCtrl;
    setExportBusy(format);
    setExportMessage(null);
    try {
      const wavSourceBytes =
        preparedWavBytes &&
        preparedWavBytes.runId === session.runId &&
        session.finalMasterVerification?.sampleRate === settings.exportSampleRate
          ? preparedWavBytes.bytes
          : encodeWav24Bit(processedBuffer, settings.exportSampleRate);

      const { blob, verification } = await exportAndVerifyFormatViaServer({
        wavBytes: wavSourceBytes,
        format,
        sampleRate: settings.exportSampleRate,
        runId: session.runId,
        sourceFileName: session.fileName,
        signal: abortCtrl.signal,
        preExport: {
          integratedLufs: session.afterAnalysis.integratedLufs,
          truePeakDbtp: session.afterAnalysis.truePeakDbtp,
          rmsDb: session.afterAnalysis.rmsDb,
          dynamicRangeDr: session.afterAnalysis.dynamicRangeDr,
          phaseCorrelation: session.afterAnalysis.phaseCorrelation,
          stereoWidth: session.afterAnalysis.stereoWidth,
          bands8: session.afterAnalysis.bands8,
        },
      });

      if (abortCtrl.signal.aborted) return;

      triggerBlobDownload(blob, verification.fileName);
      setLastExportFormat(format);
      setVerifiedExports((prev) => [verification, ...prev].slice(0, 12));
      setHistory((prev) => appendVerifiedExportToHistory(prev, session.id, verification));

      const msg = `${EXPORT_FORMAT_SPECS[format].shortLabel} üretildi, yeniden açıldı ve QC ${verification.qcVerdict} ile doğrulandı: ${verification.fileName} (${(verification.byteLength / 1024).toFixed(1)} KB · ${verification.reopened.integratedLufs.toFixed(2)} LUFS · ${verification.reopened.truePeakDbtp.toFixed(2)} dBTP · ${verification.reopened.clippedSamples} clip · SHA-256 ${verification.sha256.slice(0, 12)}…)`;
      setExportMessage(msg);
      pushNotification(
        verification.qcVerdict === 'WARN' ? 'warning' : 'success',
        `${EXPORT_FORMAT_SPECS[format].shortLabel} doğrulandı ve indirildi`,
        msg
      );
    } catch (err) {
      if (isPipelineCancelledError(err) || abortCtrl.signal.aborted) {
        const cancelMsg = `${EXPORT_FORMAT_SPECS[format].shortLabel} dışa aktarımı iptal edildi — yarım kalan dosya indirilmedi ve geçici dosyalar temizlendi.`;
        setExportMessage(cancelMsg);
        pushNotification('info', 'Dışa aktarım iptal edildi', cancelMsg);
      } else {
        const errMsg =
          err instanceof Error
            ? err.message
            : 'Export dosyası yeniden açılırken veya doğrulanırken hata oluştu.';
        setExportMessage(`HATA (${EXPORT_FORMAT_SPECS[format].shortLabel}): ${errMsg}`);
        pushNotification(
          'error',
          `${EXPORT_FORMAT_SPECS[format].shortLabel} dışa aktarımı engellendi`,
          errMsg
        );
      }
    } finally {
      if (exportAbortRef.current === abortCtrl) {
        exportAbortRef.current = null;
      }
      setExportBusy(null);
    }
  };

  const handleDownloadReportJson = () => {
    if (!session) return;
    const jsonText = buildSessionReportJson(session, settings, verifiedExports, sourceOrigin);
    const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
    const outName = `${baseExportName}_QUANTUNE_${buildExportStamp()}_${session.runId}_report.json`;
    triggerBlobDownload(blob, outName);
    pushNotification('info', 'JSON mühendislik raporu indirildi', outName);
  };

  const handleDownloadReportMarkdown = () => {
    if (!session) return;
    const mdText = buildSessionReportMarkdown(session, settings, verifiedExports, sourceOrigin);
    const blob = new Blob([mdText], { type: 'text/markdown;charset=utf-8' });
    const outName = `${baseExportName}_QUANTUNE_${buildExportStamp()}_${session.runId}_report.md`;
    triggerBlobDownload(blob, outName);
    pushNotification('info', 'Markdown mühendislik raporu indirildi', outName);
  };

  const handleApproveResonanceDynamicEq = (frequencyHz: number, cutDb: number) => {
    setResonanceAudition(createDefaultResonanceAuditionState());
    const dynPatch = buildUserApprovedDynamicEqPatch(frequencyHz, cutDb);
    setMasteringControls((prev) => ({
      ...prev,
      bypass: false,
      dynamicEq: dynPatch,
    }));
    setActiveSection('mastering');
    pushNotification(
      'info',
      `${dynPatch.freqHz} Hz için Dynamic EQ Mastering konsoluna aktarıldı`,
      `Kullanıcı onaylı taslak: maks -${dynPatch.maxCutDb.toFixed(1)} dB (eşik ${dynPatch.thresholdDb} dB). Sese uygulamak için Mastering ekranında "Master'a Uygula" butonuna basın.`
    );
  };

  const handleDownloadWindowsPackage = () => {
    const zipBytes = buildWindowsDesktopPackageZip();
    const blob = new Blob([zipBytes.buffer as ArrayBuffer], { type: 'application/zip' });
    triggerBlobDownload(blob, 'QUANTUNE_Windows11_PySide6_Desktop.zip');
    const msg = `Windows 11 masaüstü kaynak paketi indirildi (${(zipBytes.length / 1024).toFixed(1)} KB · Python/PySide6/PyInstaller · Derlenmiş .EXE içermez).`;
    setExportMessage(msg);
    pushNotification('info', 'Windows 11 kaynak paketi indirildi', msg);
  };

  const handleAddStem = async (file: File, role: StemRole) => {
    try {
      const headerSlice = file.size >= 12 ? new Uint8Array(await file.slice(0, 16).arrayBuffer()) : undefined;
      const preCheck = validateUploadedAudioFile(
        { name: file.name, size: file.size, type: file.type },
        headerSlice
      );
      if (!preCheck.valid) {
        pushNotification(
          'error',
          'Geçersiz veya bozuk stem dosyası reddedildi',
          preCheck.error || 'Geçerli bir WAV, MP3 veya FLAC stem dosyası seçin.'
        );
        return;
      }

      const buf = await decodeAudioFile(file);
      const bufCheck = validateStereoBufferSafety(buf);
      if (!bufCheck.valid) {
        pushNotification('error', 'Stem ses verisi bozuk', bufCheck.error || 'Stem tamponu doğrulanamadı.');
        return;
      }
      const totalFramesWithStem =
        (sourceBuffer?.left.length ?? 0) +
        stems.reduce((acc, s) => acc + s.buffer.left.length, 0) +
        buf.left.length;
      const memGuard = evaluateMemoryBudgetGuard({
        frameCount: Math.max(buf.left.length, Math.round(totalFramesWithStem * 0.55)),
        sampleRate: buf.sampleRate,
        ramBudgetGb: settings.ramBudgetGb,
      });
      if (!memGuard.allowed) {
        pushNotification(
          'error',
          'Stem bellek güvenlik sınırını aşıyor',
          memGuard.blockReason || '8 GB RAM koruması nedeniyle ek stem yüklemesi durduruldu.'
        );
        return;
      }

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
      pushNotification('success', `Stem eklendi: ${file.name}`, `Rol: ${role} · Güvenlik ve bellek doğrulaması geçti`);
    } catch {
      pushNotification('error', 'Stem dosyası çözümlenemedi', 'Geçerli bir WAV, MP3 veya FLAC dosyası seçin.');
    }
  };

  const handleUploadReference = async (file: File) => {
    try {
      const headerSlice = file.size >= 12 ? new Uint8Array(await file.slice(0, 16).arrayBuffer()) : undefined;
      const preCheck = validateUploadedAudioFile(
        { name: file.name, size: file.size, type: file.type },
        headerSlice
      );
      if (!preCheck.valid) {
        pushNotification(
          'error',
          'Geçersiz veya bozuk referans dosyası reddedildi',
          preCheck.error || 'Geçerli bir WAV, MP3 veya FLAC referans dosyası seçin.'
        );
        return;
      }

      const buf = await decodeAudioFile(file);
      const bufCheck = validateStereoBufferSafety(buf);
      if (!bufCheck.valid) {
        pushNotification('error', 'Referans ses verisi bozuk', bufCheck.error || 'Referans tamponu doğrulanamadı.');
        return;
      }
      const memGuard = evaluateMemoryBudgetGuard({
        frameCount: buf.left.length,
        sampleRate: buf.sampleRate,
        ramBudgetGb: settings.ramBudgetGb,
      });
      if (!memGuard.allowed) {
        pushNotification(
          'error',
          'Referans dosyası bellek güvenlik sınırını aşıyor',
          memGuard.blockReason || '8 GB RAM koruması nedeniyle referans yüklemesi durduruldu.'
        );
        return;
      }

      const analysis = analyzeAudioBuffer(buf, { fastMode: settings.fastPreScanMode });
      setReferenceAudio({ name: file.name, origin: 'user', buffer: buf, analysis });
      pushNotification(
        'success',
        `Referans parça yüklendi: ${file.name}`,
        'Transport Dock üzerindeki C · Referans kanalı güvenlik doğrulamasıyla dinlemeye açıldı.'
      );
    } catch {
      pushNotification('error', 'Referans ses dosyası okunamadı', 'Geçerli bir ses dosyası deneyin.');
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

  const canExport = Boolean(
    session &&
      processedBuffer &&
      session.qcReport.approved &&
      session.sourceIntegrityVerified &&
      session.finalMasterVerification?.postExportAnalysisVerified
  );

  const signalChainInput = useMemo(
    () => ({
      hasSource: Boolean(sourceBuffer),
      isLoadingSource,
      isProcessing,
      previewAnalysis,
      session,
      pipelineSteps,
      canExport,
      lastExportFormat,
    }),
    [
      sourceBuffer,
      isLoadingSource,
      isProcessing,
      previewAnalysis,
      session,
      pipelineSteps,
      canExport,
      lastExportFormat,
    ]
  );

  const signalChainNodes = useMemo(
    () => deriveSignalChainStages(signalChainInput),
    [signalChainInput]
  );

  const workflowStage = useMemo(
    () => deriveWorkflowStage(signalChainInput),
    [signalChainInput]
  );

  const navStatusMap = useMemo(() => {
    const map = new Map<NavSection, SignalChainStatus>();
    for (const node of signalChainNodes) {
      map.set(node.navSection, node.status);
    }
    return map;
  }, [signalChainNodes]);

  const activeNavMeta = NAV_ITEMS.find((item) => item.id === activeSection) ?? NAV_ITEMS[0];

  const handleRunVerification = () => {
    setVerificationItems(runLiveVerificationSuite());
  };

  return (
    <div className="min-h-screen bg-[#0B0D11] text-[#E6EAF2] flex">
      {/* First keyboard-focusable element in DOM: Skip to Main Content */}
      <a
        href="#main-content"
        onClick={(e) => {
          e.preventDefault();
          const mainEl = document.getElementById('main-content');
          mainEl?.focus();
          mainEl?.scrollIntoView({ block: 'start' });
        }}
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[60] focus:px-4 focus:py-2 focus:rounded-md focus:bg-[#F59E0B] focus:text-[#0B0D11] focus:text-xs focus:font-semibold focus:outline-none focus:ring-2 focus:ring-white"
      >
        Ana içeriğe atla
      </a>

      {/* Screen-reader polite status announcement for long-running DSP & export transitions */}
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {liveOperationAnnouncement}
      </div>

      {/* Desktop Left Navigation Rail (236px) */}
      <aside className="hidden lg:flex lg:flex-col w-[236px] shrink-0 bg-[#0F1219] border-r border-[#202736] sticky top-0 h-screen">
        <div className="h-14 px-5 flex items-center gap-2.5 border-b border-[#202736]">
          <Activity className="w-5 h-5 text-[#F59E0B] shrink-0" />
          <span className="font-display font-bold text-base tracking-tight text-[#F8FAFC] whitespace-nowrap">
            QUANTUNE
          </span>
        </div>

        <nav className="flex-1 overflow-y-auto py-4 px-3 space-y-5" aria-label="Ana çalışma alanları">
          {NAV_GROUPS.map((group) => (
            <div key={group.id} className="space-y-1">
              <div className="px-3 pb-1 text-[11px] font-medium text-[#64748B]">
                {group.label}
              </div>
              {NAV_ITEMS.filter((i) => i.group === group.id).map((item) => {
                const Icon = item.icon;
                const active = activeSection === item.id;
                const stageStatus = navStatusMap.get(item.id);
                const statusCue =
                  stageStatus === 'completed'
                    ? { text: '✓', cls: 'text-[#16A34A]' }
                    : stageStatus === 'active'
                      ? { text: '•', cls: 'text-[#F59E0B]' }
                      : stageStatus === 'warning'
                        ? { text: '!', cls: 'text-[#D97706]' }
                        : stageStatus === 'error'
                          ? { text: '×', cls: 'text-[#DC2626]' }
                          : stageStatus === 'skipped'
                            ? { text: '–', cls: 'text-[#64748B]' }
                            : null;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setActiveSection(item.id)}
                    aria-current={active ? 'page' : undefined}
                    className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                      active
                        ? 'bg-[#1A2130] text-[#F8FAFC]'
                        : 'text-[#8B97AD] hover:text-[#E6EAF2] hover:bg-[#141924]'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-[#F59E0B]' : 'text-[#6B778D]'}`} />
                      <span className="truncate">{item.label}</span>
                    </span>
                    {statusCue && (
                      <span className={`font-mono-tabular text-xs font-semibold shrink-0 ${statusCue.cls}`} aria-hidden="true">
                        {statusCue.text}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="px-5 py-3.5 border-t border-[#202736] text-[11px] text-[#6B778D]">
          Yerel DSP · 8 GB RAM Optimize
        </div>
      </aside>

      {/* Mobile Drawer Navigation */}
      {mobileMenuOpen && (
        <div
          ref={mobileDrawerRef}
          role="dialog"
          aria-modal="true"
          aria-label="Gezinme Menüsü"
          className="fixed inset-0 z-50 lg:hidden flex"
        >
          <div className="w-64 bg-[#0F1219] border-r border-[#202736] flex flex-col h-full">
            <div className="h-14 px-5 flex items-center justify-between border-b border-[#202736]">
              <span className="font-display font-bold text-base text-[#F8FAFC]">QUANTUNE</span>
              <button
                type="button"
                autoFocus
                onClick={() => {
                  setMobileMenuOpen(false);
                  mobileMenuTriggerRef.current?.focus();
                }}
                aria-label="Menüyü Kapat"
                className="p-1.5 text-[#94A3B8] hover:text-[#F8FAFC] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F59E0B] rounded"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav aria-label="Mobil gezinme" className="flex-1 overflow-y-auto py-3 px-3 space-y-4">
              {NAV_GROUPS.map((group) => (
                <div key={group.id} className="space-y-1">
                  <div className="px-3 pb-1 text-[11px] font-medium text-[#64748B]">
                    {group.label}
                  </div>
                  {NAV_ITEMS.filter((i) => i.group === group.id).map((item) => {
                    const Icon = item.icon;
                    const active = activeSection === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        aria-current={active ? 'page' : undefined}
                        onClick={() => {
                          setActiveSection(item.id);
                          setMobileMenuOpen(false);
                          mobileMenuTriggerRef.current?.focus();
                        }}
                        className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-md text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F59E0B] ${
                          active ? 'bg-[#1A2130] text-[#F8FAFC]' : 'text-[#8B97AD]'
                        }`}
                      >
                        <Icon className={`w-4 h-4 ${active ? 'text-[#F59E0B]' : 'text-[#6B778D]'}`} />
                        <span>{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              ))}
            </nav>
          </div>
          <button
            type="button"
            tabIndex={-1}
            aria-label="Menü arkaplanını kapat"
            onClick={() => {
              setMobileMenuOpen(false);
              mobileMenuTriggerRef.current?.focus();
            }}
            className="flex-1 bg-black/60"
          />
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Clean Single-Row Top Bar (3 Zones: Breadcrumb — Active Track Metadata — Single Primary Action) */}
        <header className="h-14 px-3 sm:px-4 lg:px-8 border-b border-[#202736] bg-[#0F1219] sticky top-0 z-30 flex items-center justify-between gap-3 sm:gap-6">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            <button
              ref={mobileMenuTriggerRef}
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Gezinme Menüsünü Aç"
              aria-expanded={mobileMenuOpen}
              className="lg:hidden p-2 -ml-1 text-[#94A3B8] hover:text-[#F8FAFC] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F59E0B] rounded shrink-0"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="text-sm font-medium text-[#F8FAFC] whitespace-nowrap truncate">
              <span className="hidden sm:inline text-[#6B778D]">QUANTUNE</span>
              <span className="hidden sm:inline text-[#475569] mx-2" aria-hidden="true">/</span>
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
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-[#1B2230] hover:bg-[#252E40] border border-[#2D364A] text-[#E6EAF2] text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F59E0B]"
            >
              <Download className="w-3.5 h-3.5 text-[#94A3B8]" />
              Export
            </button>
          ) : (
            <div className="flex items-center gap-2 shrink-0">
              {isProcessing && (
                <button
                  type="button"
                  onClick={handleCancelPipeline}
                  className="inline-flex items-center gap-1 px-3 py-2 rounded-md bg-[#DC2626]/15 hover:bg-[#DC2626]/25 border border-[#DC2626]/50 text-[#FECACA] text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F59E0B]"
                >
                  İptal Et
                </button>
              )}
              <button
                type="button"
                onClick={handleRunPipeline}
                disabled={!sourceBuffer || isProcessing || isLoadingSource || !sourceSha256}
                className="inline-flex items-center gap-1.5 px-3 sm:px-4 py-2 rounded-md bg-[#F59E0B] hover:bg-[#D97706] disabled:bg-[#262D3D] disabled:text-[#64748B] text-[#0B0D11] text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F59E0B]"
              >
                <Zap className="w-3.5 h-3.5" />
                {isLoadingSource ? 'Doğrulanıyor…' : isProcessing ? 'İşleniyor…' : 'ANALYZE & IMPROVE'}
              </button>
            </div>
          )}
        </header>

        <main id="main-content" tabIndex={-1} className="flex-1 p-4 lg:p-8 max-w-[1360px] w-full mx-auto outline-none">
          <StudioNotificationBar
            notification={notification}
            onDismiss={() => setNotification(null)}
          />

          {SIGNAL_CHAIN_SECTIONS.has(activeSection) && (
            <SignalChainStrip
              nodes={signalChainNodes}
              workflow={workflowStage}
              activeSection={activeSection}
              isProcessing={isProcessing || isLoadingSource}
              elapsedMs={processingElapsedMs}
              onSelectStage={(stage: SignalChainStageId) => setActiveSection(stage)}
            />
          )}

          {activeSection === 'dashboard' && (
            <DashboardView
              fileName={fileName}
              sourceFormat={sourceFormat}
              sourceOrigin={sourceOrigin}
              sourceSha256={sourceFileSha256 ?? sourceSha256}
              sourceBuffer={sourceBuffer}
              processedBuffer={processedBuffer}
              hasReference={Boolean(referenceAudio)}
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
              onRunPipeline={handleRunPipeline}
              onCancelPipeline={handleCancelPipeline}
              onTogglePlay={handleTogglePlay}
              onSetAbMode={handleSetAbMode}
              onToggleLoudnessMatched={() =>
                setSettings((s) => ({ ...s, loudnessMatchedAB: !s.loudnessMatchedAB }))
              }
              onSeek={handleSeek}
              onExportWav={() => void handleExportFormat('wav24')}
              onExportMp3={() => void handleExportFormat('mp3')}
              onExportFlac={() => void handleExportFormat('flac')}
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
              session={session}
              sourceBuffer={sourceBuffer}
              processedBuffer={processedBuffer}
              sourceOrigin={sourceOrigin}
              fileName={fileName}
              sourceFileSha256={sourceFileSha256}
              sourcePcmSha256={sourceSha256}
              abMode={abMode}
              currentTime={currentTime}
              isProcessing={isProcessing || isLoadingSource}
              onSeek={handleSeek}
              onFileUpload={handleFileUpload}
              onRunPipeline={handleRunPipeline}
              onOpenDashboard={() => setActiveSection('dashboard')}
            />
          )}

          {activeSection === 'repair' && (
            <RepairView
              session={session}
              hasSource={Boolean(sourceBuffer)}
              disabledRepairModules={disabledRepairModules}
              isProcessing={isProcessing || isLoadingSource}
              onToggleRepairModule={(id) => {
                setDisabledRepairModules((prev) => {
                  const next = new Set(prev);
                  if (next.has(id)) next.delete(id);
                  else next.add(id);
                  return next;
                });
              }}
              onRerunPipeline={handleRunPipeline}
              onOpenDashboard={() => setActiveSection('dashboard')}
            />
          )}

          {activeSection === 'mixing' && (
            <MixingView
              session={session}
              hasSource={Boolean(sourceBuffer)}
              isProcessing={isProcessing || isLoadingSource}
              stems={stems}
              mixingControls={mixingControls}
              hasPendingMixingChanges={JSON.stringify(mixingControls) !== appliedMixingSig}
              abMode={abMode}
              loudnessMatched={settings.loudnessMatchedAB}
              onChangeMixingControls={setMixingControls}
              onResetMixingControls={() => {
                setMixingControls(createDefaultMixingControls());
                pushNotification(
                  'info',
                  'Mixing kontrolleri nötr duruma sıfırlandı',
                  'Sese uygulamak için "Değişiklikleri Sese Uygula" butonuna tıklayın.'
                );
              }}
              onLoadSuggestedMixingControls={() => {
                const basis = session?.beforeAnalysis ?? previewAnalysis;
                if (!basis) return;
                const suggested = deriveSuggestedControlsFromAnalysis(basis, session?.decisionPlan);
                setMixingControls(suggested.mixing);
                pushNotification(
                  'info',
                  'Parçaya özel Mixing önerileri yüklendi',
                  `${basis.genreLabel} (${basis.bpm} BPM) ölçümlerine göre uyarlandı — sese işlemek için uygulayın.`
                );
              }}
              onSetAbMode={handleSetAbMode}
              onToggleLoudnessMatched={() =>
                setSettings((s) => ({ ...s, loudnessMatchedAB: !s.loudnessMatchedAB }))
              }
              onOpenImport={() => setActiveSection('import')}
              onRunPipeline={handleRunPipeline}
              onOpenDashboard={() => setActiveSection('dashboard')}
            />
          )}

          {activeSection === 'mastering' && (
            <MasteringView
              session={session}
              hasSource={Boolean(sourceBuffer)}
              settings={settings}
              isProcessing={isProcessing || isLoadingSource}
              masteringControls={masteringControls}
              hasPendingMasteringChanges={JSON.stringify(masteringControls) !== appliedMasteringSig}
              abMode={abMode}
              loudnessMatched={settings.loudnessMatchedAB}
              onChangeMasteringControls={setMasteringControls}
              onResetMasteringControls={() => {
                setMasteringControls(createDefaultMasteringControls());
                pushNotification(
                  'info',
                  'Mastering kontrolleri nötr duruma sıfırlandı',
                  "Sese uygulamak için \"Master'a Uygula\" butonuna tıklayın."
                );
              }}
              onLoadSuggestedMasteringControls={() => {
                const basis = session?.beforeAnalysis ?? previewAnalysis;
                if (!basis) return;
                const suggested = deriveSuggestedControlsFromAnalysis(basis, session?.decisionPlan);
                setMasteringControls(suggested.mastering);
                pushNotification(
                  'info',
                  'Parçaya özel Mastering önerileri yüklendi',
                  `${basis.genreLabel} (${basis.bpm} BPM) akustik ölçümlerine göre uyarlandı — sese işlemek için uygulayın.`
                );
              }}
              onSetAbMode={handleSetAbMode}
              onToggleLoudnessMatched={() =>
                setSettings((s) => ({ ...s, loudnessMatchedAB: !s.loudnessMatchedAB }))
              }
              onUpdateSettings={(patch) => setSettings((s) => ({ ...s, ...patch }))}
              onRerunPipeline={handleRunPipeline}
              onOpenDashboard={() => setActiveSection('dashboard')}
            />
          )}

          {activeSection === 'qc' && (
            <QualityControlView
              session={session}
              hasSource={Boolean(sourceBuffer)}
              isProcessing={isProcessing || isLoadingSource}
              isPlaying={isPlaying}
              sourceOrigin={sourceOrigin}
              activeFileName={fileName}
              verificationItems={verificationItems}
              resonanceAudition={resonanceAudition}
              onChangeResonanceAudition={setResonanceAudition}
              onApproveResonanceDynamicEq={handleApproveResonanceDynamicEq}
              onRunVerificationSuite={handleRunVerification}
              onSelectDiagnosticTrack={handleSelectDemo}
              onRunPipeline={handleRunPipeline}
              onOpenDashboard={() => setActiveSection('dashboard')}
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
              hasSource={Boolean(sourceBuffer)}
              hasProcessed={Boolean(processedBuffer)}
              abMode={abMode}
              onSetAbMode={handleSetAbMode}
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
              hasSource={Boolean(sourceBuffer)}
              isProcessing={isProcessing || isLoadingSource}
              processedBuffer={processedBuffer}
              exportSampleRate={settings.exportSampleRate}
              exportBusy={exportBusy}
              exportMessage={exportMessage}
              verifiedExports={verifiedExports}
              serverCapabilities={serverCapabilities}
              onChangeSampleRate={(sr) => setSettings((s) => ({ ...s, exportSampleRate: sr }))}
              onExportFormat={(fmt) => void handleExportFormat(fmt)}
              onCancelExport={handleCancelExport}
              onDownloadReportJson={handleDownloadReportJson}
              onDownloadReportMarkdown={handleDownloadReportMarkdown}
              onDownloadWindowsPackage={handleDownloadWindowsPackage}
              onRunPipeline={handleRunPipeline}
              onOpenDashboard={() => setActiveSection('dashboard')}
            />
          )}

          {activeSection === 'history' && (
            <ProjectHistoryView
              history={history}
              onDeleteRecord={(id) => setHistory((prev) => prev.filter((r) => r.id !== id))}
              onClearHistory={() => setHistory([])}
              onSaveProject={() => void handleSaveProject()}
              onOpenProjectFile={(f) => void handleOpenProjectFile(f)}
              onRestoreHistoryRecord={handleRestoreHistoryRecord}
              projectStatusMessage={projectStatusMessage}
              desktopProjects={desktopProjects}
              onLoadDesktopProject={desktopRuntime ? (name) => void handleLoadDesktopProject(name) : undefined}
              onOpenDesktopProjectsFolder={desktopRuntime ? () => void handleOpenDesktopProjectsFolder() : undefined}
            />
          )}

          {activeSection === 'settings' && (
            <SettingsView
              settings={settings}
              onUpdateSettings={(patch) => setSettings((s) => ({ ...s, ...patch }))}
              onResetSettings={() => {
                setSettings(DEFAULT_SETTINGS);
                pushNotification('info', 'Motor ayarları varsayılanlara sıfırlandı');
              }}
              desktopRuntime={desktopRuntime}
              onOpenDesktopProjectsFolder={desktopRuntime ? () => void handleOpenDesktopProjectsFolder() : undefined}
            />
          )}
        </main>

        {/* Persistent DAW Studio Transport & Live Metering Dock across all 11 screens */}
        <StudioTransportDock
          hasSource={Boolean(sourceBuffer)}
          hasProcessed={Boolean(processedBuffer)}
          hasReference={Boolean(referenceAudio)}
          fileName={fileName}
          isPlaying={isPlaying}
          currentTime={currentTime}
          duration={sourceBuffer?.duration ?? 0}
          abMode={abMode}
          loudnessMatched={settings.loudnessMatchedAB}
          lufsCompensationDb={activeLufsCompensationDb}
          monoSum={monoSum}
          dimEnabled={dimEnabled}
          monitorVolumePct={monitorVolumePct}
          loopEnabled={loopEnabled}
          loopStartSec={loopStartSec}
          loopEndSec={loopEndSec}
          getLiveMeterFrame={getLiveMeterFrame}
          onResetPeakHold={() => playerRef.current?.resetPeakHold()}
          onTogglePlay={() => void handleTogglePlay()}
          onStop={handleStop}
          onSeek={handleSeek}
          onSetAbMode={handleSetAbMode}
          onToggleLoudnessMatched={() =>
            setSettings((s) => ({ ...s, loudnessMatchedAB: !s.loudnessMatchedAB }))
          }
          onToggleMono={() => setMonoSum((v) => !v)}
          onToggleDim={() => setDimEnabled((v) => !v)}
          onChangeMonitorVolume={(pct) => setMonitorVolumePct(pct)}
          onToggleLoop={handleToggleLoop}
          onSetLoopStart={handleSetLoopStart}
          onSetLoopEnd={handleSetLoopEnd}
          onResetLoop={handleResetLoop}
        />
      </div>
    </div>
  );
}
