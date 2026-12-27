import type {
  AnalysisReport,
  ModuleExecutionLog,
  PipelineStep,
  ProjectSession,
} from '../dsp/types';

export type SignalChainStageId =
  | 'analysis'
  | 'repair'
  | 'mixing'
  | 'mastering'
  | 'qc'
  | 'export';

export type SignalChainStatus =
  | 'pending'
  | 'active'
  | 'completed'
  | 'skipped'
  | 'warning'
  | 'error';

export interface SignalChainNode {
  id: SignalChainStageId;
  navSection: SignalChainStageId;
  order: number;
  label: string;
  shortLabel: string;
  status: SignalChainStatus;
  statusLabel: string;
  summary: string;
  detail: string;
  durationMs: number | null;
}

export interface WorkflowStageSummary {
  phase: 'upload' | 'ready' | 'processing' | 'approved' | 'blocked' | 'error';
  stepLabel: string;
  title: string;
  detail: string;
  progressPct: number;
  totalDurationMs: number | null;
}

export interface SignalChainInput {
  hasSource: boolean;
  isLoadingSource: boolean;
  isProcessing: boolean;
  previewAnalysis: AnalysisReport | null;
  session: ProjectSession | null;
  pipelineSteps: PipelineStep[];
  canExport: boolean;
  lastExportFormat: string | null;
}

export function formatDurationLabel(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} sn`;
}

function getStepsInRange(steps: PipelineStep[], startIdx: number, endIdx: number): PipelineStep[] {
  return steps.filter((s) => s.index >= startIdx && s.index <= endIdx);
}

function summarizeModules(
  modules: ModuleExecutionLog[],
  runningStep: PipelineStep | undefined,
  errorStep: PipelineStep | undefined,
  rolledBackStep: PipelineStep | undefined,
  doneStep: PipelineStep | undefined,
  fallbackIdle: string
): { status: SignalChainStatus; statusLabel: string; summary: string; detail: string } {
  if (errorStep) {
    return {
      status: 'error',
      statusLabel: 'Hata',
      summary: errorStep.errorInfo?.failedFunction ?? 'İşlem hatası',
      detail: errorStep.errorInfo?.errorMessage ?? errorStep.detail,
    };
  }
  if (runningStep) {
    return {
      status: 'active',
      statusLabel: 'Çalışıyor',
      summary: 'İşleniyor…',
      detail: runningStep.detail,
    };
  }
  if (modules.length > 0) {
    const activeCount = modules.filter((m) => m.active && !m.rolledBack).length;
    const rolledBackCount = modules.filter((m) => m.rolledBack).length;
    if (rolledBackCount > 0 && activeCount === 0) {
      return {
        status: 'warning',
        statusLabel: 'Geri Alındı',
        summary: `${rolledBackCount} modül geri alındı`,
        detail: 'Kalite koruması için müdahale geri alındı; kaynak korundu.',
      };
    }
    if (rolledBackCount > 0) {
      return {
        status: 'warning',
        statusLabel: 'Kısmi Rollback',
        summary: `${activeCount}/${modules.length} · ${rolledBackCount} geri`,
        detail: `${activeCount} modül uygulandı, ${rolledBackCount} modül seçici olarak geri alındı.`,
      };
    }
    if (activeCount === 0) {
      return {
        status: 'skipped',
        statusLabel: 'Atlandı',
        summary: 'Gerekmedi',
        detail: 'Ölçümler eşik içinde olduğu için müdahale gerekmedi.',
      };
    }
    return {
      status: 'completed',
      statusLabel: 'Tamamlandı',
      summary: `${activeCount}/${modules.length} aktif`,
      detail: `${activeCount} DSP modülü doğrulamayla uygulandı.`,
    };
  }
  if (rolledBackStep) {
    return {
      status: 'warning',
      statusLabel: 'Geri Alındı',
      summary: 'Seçici geri alma',
      detail: rolledBackStep.detail,
    };
  }
  if (doneStep) {
    return {
      status: 'completed',
      statusLabel: 'Tamamlandı',
      summary: 'Tamamlandı',
      detail: doneStep.detail,
    };
  }
  return {
    status: 'pending',
    statusLabel: 'Bekliyor',
    summary: fallbackIdle,
    detail: fallbackIdle,
  };
}

/**
 * Derives the 6 real DAW Signal Chain nodes (Analysis -> Repair -> Mixing -> Mastering -> QC -> Export)
 * exclusively from live engine state (sourceBuffer, previewAnalysis, pipelineSteps, session, export gate).
 */
export function deriveSignalChainStages(input: SignalChainInput): SignalChainNode[] {
  const {
    hasSource,
    isLoadingSource,
    isProcessing,
    previewAnalysis,
    session,
    pipelineSteps,
    canExport,
    lastExportFormat,
  } = input;

  // 1. ANALYSIS (Steps 1..5)
  const analysisSteps = getStepsInRange(pipelineSteps, 1, 5);
  const analysisError = analysisSteps.find((s) => s.status === 'error');
  const analysisRunning = analysisSteps.find((s) => s.status === 'running');
  const analysisAllDone =
    analysisSteps.length > 0 && analysisSteps.every((s) => s.status === 'done' || s.status === 'rolled_back');

  let analysisStatus: SignalChainStatus = 'pending';
  let analysisStatusLabel = 'Bekliyor';
  let analysisSummary = 'Kaynak bekleniyor';
  let analysisDetail = '24 noktalı akustik analiz için ses dosyası yükleyin.';
  let analysisDurationMs: number | null = null;

  if (analysisError) {
    analysisStatus = 'error';
    analysisStatusLabel = 'Hata';
    analysisSummary = 'Analiz başarısız';
    analysisDetail = analysisError.errorInfo?.errorMessage ?? analysisError.detail;
  } else if (isLoadingSource || analysisRunning) {
    analysisStatus = 'active';
    analysisStatusLabel = 'Çalışıyor';
    analysisSummary = isLoadingSource ? 'Ön tarama…' : `${analysisRunning?.index}/12 taranıyor`;
    analysisDetail = isLoadingSource
      ? 'SHA-256 doğrulama ve ön tarama yapılıyor.'
      : analysisRunning?.detail ?? 'Analiz ediliyor…';
  } else if (session) {
    analysisStatus = 'completed';
    analysisStatusLabel = 'Tamamlandı';
    analysisSummary = session.beforeAnalysis.genreLabel;
    analysisDetail = `${session.beforeAnalysis.genreLabel} · ${session.beforeAnalysis.bpm} BPM · ${session.beforeAnalysis.issues.length} bulgu · ${session.beforeAnalysis.integratedLufs.toFixed(1)} LUFS giriş`;
    analysisDurationMs =
      session.beforeAnalysis.preScanDurationMs + session.beforeAnalysis.deepScanDurationMs;
  } else if (analysisAllDone) {
    analysisStatus = 'completed';
    analysisStatusLabel = 'Tamamlandı';
    analysisSummary = 'Ön analiz tamam';
    analysisDetail = 'Analiz tamamlandı.';
  } else if (hasSource && previewAnalysis) {
    analysisStatus = 'active';
    analysisStatusLabel = 'Ön Tarama Hazır';
    analysisSummary = previewAnalysis.genreLabel;
    analysisDetail = `${previewAnalysis.genreLabel} · ${previewAnalysis.bpm} BPM · ${previewAnalysis.issues.length} bulgu tespit edildi; tam zincir için Analyze & Improve başlatın.`;
    analysisDurationMs = previewAnalysis.preScanDurationMs + previewAnalysis.deepScanDurationMs;
  }

  // 2. REPAIR (Step 6)
  const repairStep = pipelineSteps.find((s) => s.index === 6);
  const repairSummary = summarizeModules(
    session?.repairModules ?? [],
    repairStep?.status === 'running' ? repairStep : undefined,
    repairStep?.status === 'error' ? repairStep : undefined,
    repairStep?.status === 'rolled_back' ? repairStep : undefined,
    repairStep?.status === 'done' ? repairStep : undefined,
    hasSource ? 'Zincir bekleniyor' : 'Bekliyor'
  );

  // 3. MIXING (Step 7)
  const mixingStep = pipelineSteps.find((s) => s.index === 7);
  const mixingSummary = summarizeModules(
    session?.mixingModules ?? [],
    mixingStep?.status === 'running' ? mixingStep : undefined,
    mixingStep?.status === 'error' ? mixingStep : undefined,
    mixingStep?.status === 'rolled_back' ? mixingStep : undefined,
    mixingStep?.status === 'done' ? mixingStep : undefined,
    hasSource ? 'Zincir bekleniyor' : 'Bekliyor'
  );

  // 4. MASTERING (Step 8)
  const masteringStep = pipelineSteps.find((s) => s.index === 8);
  const masteringBase = summarizeModules(
    session?.masteringModules ?? [],
    masteringStep?.status === 'running' ? masteringStep : undefined,
    masteringStep?.status === 'error' ? masteringStep : undefined,
    masteringStep?.status === 'rolled_back' ? masteringStep : undefined,
    masteringStep?.status === 'done' ? masteringStep : undefined,
    hasSource ? 'Zincir bekleniyor' : 'Bekliyor'
  );
  if (session && masteringBase.status === 'completed') {
    masteringBase.summary = `${session.afterAnalysis.integratedLufs.toFixed(1)} LUFS / ${session.afterAnalysis.truePeakDbtp.toFixed(1)}`;
    masteringBase.detail = `${session.masteringProfile.name} · ${session.afterAnalysis.integratedLufs.toFixed(1)} LUFS · ${session.afterAnalysis.truePeakDbtp.toFixed(2)} dBTP · Karakter Koruma %${session.characterPreservationPct}`;
  }

  // 5. QUALITY CONTROL (Steps 9..11)
  const qcSteps = getStepsInRange(pipelineSteps, 9, 11);
  const qcError = qcSteps.find((s) => s.status === 'error');
  const qcRunning = qcSteps.find((s) => s.status === 'running');
  let qcStatus: SignalChainStatus = 'pending';
  let qcStatusLabel = 'Bekliyor';
  let qcSummary = hasSource ? 'Denetim bekleniyor' : 'Bekliyor';
  let qcDetail = 'Bağımsız 9-noktalı kalite kontrolü mastering sonrası çalışır.';

  if (qcError) {
    qcStatus = 'error';
    qcStatusLabel = 'Hata';
    qcSummary = 'QC denetim hatası';
    qcDetail = qcError.errorInfo?.errorMessage ?? qcError.detail;
  } else if (qcRunning) {
    qcStatus = 'active';
    qcStatusLabel = 'Denetleniyor';
    qcSummary = 'Ölçüm doğrulanıyor…';
    qcDetail = qcRunning.detail;
  } else if (session) {
    const totalChecks = session.qcReport.checks.length;
    const failedCount = session.qcReport.failedChecks.length;
    const passedCount = totalChecks - failedCount;
    if (!session.qcReport.approved || !session.sourceIntegrityVerified) {
      qcStatus = 'error';
      qcStatusLabel = 'Reddedildi';
      qcSummary = `${failedCount} kontrol başarısız`;
      qcDetail = session.qcReport.summary;
    } else if (session.qcReport.rollbacks.length > 0) {
      qcStatus = 'warning';
      qcStatusLabel = 'Geri Alındı & Onaylı';
      qcSummary = `${passedCount}/${totalChecks} · ${session.qcReport.rollbacks.length} geri`;
      qcDetail = session.qcReport.summary;
    } else {
      qcStatus = 'completed';
      qcStatusLabel = 'Onaylandı';
      qcSummary = `${passedCount}/${totalChecks} onaylı`;
      qcDetail = session.qcReport.summary;
    }
  }

  // 6. EXPORT (Step 12 + Export Gate)
  const exportStep = pipelineSteps.find((s) => s.index === 12);
  let exportStatus: SignalChainStatus = 'pending';
  let exportStatusLabel = 'Bekliyor';
  let exportSummary = 'Master bekleniyor';
  let exportDetail = 'Export yalnızca bağımsız QC onayı sonrası açılır.';

  if (exportStep?.status === 'error') {
    exportStatus = 'error';
    exportStatusLabel = 'Hata';
    exportSummary = 'Hazırlama hatası';
    exportDetail = exportStep.errorInfo?.errorMessage ?? exportStep.detail;
  } else if (exportStep?.status === 'running') {
    exportStatus = 'active';
    exportStatusLabel = 'Hazırlanıyor';
    exportSummary = 'Master tamponu…';
    exportDetail = exportStep.detail;
  } else if (session) {
    if (!canExport) {
      exportStatus = 'error';
      exportStatusLabel = 'Engellendi';
      exportSummary = 'QC onayı gerekli';
      exportDetail = 'Başarısız QC nedeniyle dışa aktarım güvenlik gereği kilitlidir.';
    } else if (lastExportFormat) {
      exportStatus = 'completed';
      exportStatusLabel = 'İndirildi';
      exportSummary = `${lastExportFormat.toUpperCase()} oluşturuldu`;
      exportDetail = 'Onaylı final çıktı başarıyla indirildi; orijinal dosya korundu.';
    } else {
      exportStatus = 'active';
      exportStatusLabel = 'Hazır';
      exportSummary = 'WAV · MP3 · FLAC';
      exportDetail = 'Export sonrası WAV doğrulaması geçti; indirmeye hazır.';
    }
  } else if (isProcessing) {
    exportStatus = 'pending';
    exportStatusLabel = 'Bekliyor';
    exportSummary = 'Zincir sürüyor';
    exportDetail = 'Önceki aşamalar tamamlandığında açılır.';
  }

  return [
    {
      id: 'analysis',
      navSection: 'analysis',
      order: 1,
      label: 'Analysis',
      shortLabel: 'Analysis',
      status: analysisStatus,
      statusLabel: analysisStatusLabel,
      summary: analysisSummary,
      detail: analysisDetail,
      durationMs: analysisDurationMs,
    },
    {
      id: 'repair',
      navSection: 'repair',
      order: 2,
      label: 'Repair',
      shortLabel: 'Repair',
      status: repairSummary.status,
      statusLabel: repairSummary.statusLabel,
      summary: repairSummary.summary,
      detail: repairSummary.detail,
      durationMs: null,
    },
    {
      id: 'mixing',
      navSection: 'mixing',
      order: 3,
      label: 'Mixing',
      shortLabel: 'Mixing',
      status: mixingSummary.status,
      statusLabel: mixingSummary.statusLabel,
      summary: mixingSummary.summary,
      detail: mixingSummary.detail,
      durationMs: null,
    },
    {
      id: 'mastering',
      navSection: 'mastering',
      order: 4,
      label: 'Mastering',
      shortLabel: 'Mastering',
      status: masteringBase.status,
      statusLabel: masteringBase.statusLabel,
      summary: masteringBase.summary,
      detail: masteringBase.detail,
      durationMs: null,
    },
    {
      id: 'qc',
      navSection: 'qc',
      order: 5,
      label: 'QC',
      shortLabel: 'QC',
      status: qcStatus,
      statusLabel: qcStatusLabel,
      summary: qcSummary,
      detail: qcDetail,
      durationMs: null,
    },
    {
      id: 'export',
      navSection: 'export',
      order: 6,
      label: 'Export',
      shortLabel: 'Export',
      status: exportStatus,
      statusLabel: exportStatusLabel,
      summary: exportSummary,
      detail: exportDetail,
      durationMs: session ? session.totalProcessingMs : null,
    },
  ];
}

/**
 * Computes a clear, plain-language workflow stage indicator for the workspace header & signal chain bar.
 */
export function deriveWorkflowStage(input: SignalChainInput): WorkflowStageSummary {
  const { hasSource, isLoadingSource, isProcessing, session, pipelineSteps, canExport } = input;
  const totalSteps = Math.max(1, pipelineSteps.length);
  const doneSteps = pipelineSteps.filter(
    (s) => s.status === 'done' || s.status === 'rolled_back'
  ).length;
  const progressPct = Math.round((doneSteps / totalSteps) * 100);
  const errorStep = pipelineSteps.find((s) => s.status === 'error');
  const activeStep = pipelineSteps.find((s) => s.status === 'running');

  if (errorStep) {
    return {
      phase: 'error',
      stepLabel: `Hata · Adım ${errorStep.index}/12`,
      title: `${errorStep.title} aşamasında hata`,
      detail: errorStep.errorInfo?.errorMessage ?? errorStep.detail,
      progressPct,
      totalDurationMs: null,
    };
  }

  if (isLoadingSource) {
    return {
      phase: 'processing',
      stepLabel: 'Aşama 1/4 · Yükleniyor',
      title: 'Kaynak ses dosyası çözümleniyor ve SHA-256 doğrulanıyor…',
      detail: 'Orijinal dosyanız izole çalışma tamponuna alınıyor.',
      progressPct: 10,
      totalDurationMs: null,
    };
  }

  if (isProcessing) {
    return {
      phase: 'processing',
      stepLabel: `Aşama 3/4 · İşleniyor (%${progressPct})`,
      title: activeStep ? `${activeStep.index}/12 · ${activeStep.title}` : 'DSP zinciri çalışıyor…',
      detail: activeStep?.detail ?? 'Ses mühendisliği zinciri yürütülüyor.',
      progressPct,
      totalDurationMs: null,
    };
  }

  if (!hasSource) {
    return {
      phase: 'upload',
      stepLabel: 'Aşama 1/4 · Kaynak Bekleniyor',
      title: 'Başlamak için bir ses dosyası yükleyin',
      detail: 'WAV, MP3 veya FLAC dosyanızı yüklediğinizde analiz ve mastering zinciri hazır olur.',
      progressPct: 0,
      totalDurationMs: null,
    };
  }

  if (!session) {
    return {
      phase: 'ready',
      stepLabel: 'Aşama 2/4 · İşlemeye Hazır',
      title: 'Ön tarama tamamlandı — ANALYZE & IMPROVE başlatılabilir',
      detail: 'Tek tıkla onarım, mixing, mastering ve bağımsız kalite kontrol zincirini çalıştırın.',
      progressPct: 0,
      totalDurationMs: null,
    };
  }

  if (!canExport) {
    return {
      phase: 'blocked',
      stepLabel: 'Aşama 4/4 · QC Engellendi',
      title: 'Bağımsız Kalite Kontrol onayı alınamadı — Export kilitli',
      detail: `${session.qcReport.failedChecks.length} zorunlu denetim eşik dışında; detayları Quality Control ekranında inceleyin.`,
      progressPct: 100,
      totalDurationMs: session.totalProcessingMs,
    };
  }

  return {
    phase: 'approved',
    stepLabel: 'Aşama 4/4 · Master Onaylandı',
    title: `İşlem tamamlandı (${formatDurationLabel(session.totalProcessingMs)}) — A/B dinleme ve Export hazır`,
    detail: `${session.afterAnalysis.integratedLufs.toFixed(1)} LUFS · ${session.afterAnalysis.truePeakDbtp.toFixed(2)} dBTP · ${session.qcReport.overallStatus}`,
    progressPct: 100,
    totalDurationMs: session.totalProcessingMs,
  };
}
