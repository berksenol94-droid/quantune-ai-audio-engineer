import {
  createDefaultMasteringControls,
  createDefaultMixingControls,
  type MasteringControlsState,
  type MixingControlsState,
  type ParametricEqBand,
} from './studioControls';
import type {
  EngineSettings,
  GenreId,
  ProcessingProfileId,
  ProjectHistoryRecord,
  ProjectSession,
  QualityControlReport,
} from './types';

function clampNum(val: unknown, fallback: number, min: number, max: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, val));
}

function sanitizeEqBands(
  rawBands: unknown,
  defaults: ParametricEqBand[]
): ParametricEqBand[] {
  if (!Array.isArray(rawBands) || rawBands.length === 0) {
    return defaults.map((b) => ({ ...b }));
  }
  return defaults.map((def, idx) => {
    const src = rawBands[idx] as Partial<ParametricEqBand> | undefined;
    if (!src || typeof src !== 'object') return { ...def };
    const type =
      src.type === 'lowshelf' || src.type === 'peaking' || src.type === 'highshelf'
        ? src.type
        : def.type;
    return {
      id: typeof src.id === 'string' && src.id.trim() ? src.id.slice(0, 40) : def.id,
      label: typeof src.label === 'string' && src.label.trim() ? src.label.slice(0, 40) : def.label,
      type,
      enabled: typeof src.enabled === 'boolean' ? src.enabled : def.enabled,
      freqHz: Math.round(clampNum(src.freqHz, def.freqHz, 20, 20000)),
      gainDb: Number(clampNum(src.gainDb, def.gainDb, -12, 12).toFixed(2)),
      q: Number(clampNum(src.q, def.q, 0.3, 12).toFixed(2)),
    };
  });
}

export function sanitizeMixingControls(
  raw: Partial<MixingControlsState> | null | undefined
): MixingControlsState {
  const def = createDefaultMixingControls();
  const c = raw ?? {};
  return {
    bypass: Boolean(c.bypass),
    volumeBypass: Boolean(c.volumeBypass),
    volumeDb: Number(clampNum(c.volumeDb, def.volumeDb, -18, 6).toFixed(2)),
    panBypass: Boolean(c.panBypass),
    pan: Number(clampNum(c.pan, def.pan, -1, 1).toFixed(2)),
    filters: {
      bypass: typeof c.filters?.bypass === 'boolean' ? c.filters.bypass : def.filters.bypass,
      hpfEnabled: typeof c.filters?.hpfEnabled === 'boolean' ? c.filters.hpfEnabled : def.filters.hpfEnabled,
      hpfHz: Math.round(clampNum(c.filters?.hpfHz, def.filters.hpfHz, 20, 300)),
      lpfEnabled: typeof c.filters?.lpfEnabled === 'boolean' ? c.filters.lpfEnabled : def.filters.lpfEnabled,
      lpfHz: Math.round(clampNum(c.filters?.lpfHz, def.filters.lpfHz, 4000, 20000)),
    },
    parametricEq: {
      bypass: typeof c.parametricEq?.bypass === 'boolean' ? c.parametricEq.bypass : def.parametricEq.bypass,
      bands: sanitizeEqBands(c.parametricEq?.bands, def.parametricEq.bands),
    },
    multibandComp: {
      bypass: typeof c.multibandComp?.bypass === 'boolean' ? c.multibandComp.bypass : def.multibandComp.bypass,
      lowCrossoverHz: Math.round(clampNum(c.multibandComp?.lowCrossoverHz, def.multibandComp.lowCrossoverHz, 120, 400)),
      highCrossoverHz: Math.round(clampNum(c.multibandComp?.highCrossoverHz, def.multibandComp.highCrossoverHz, 2000, 6000)),
      lowThresholdDb: Number(clampNum(c.multibandComp?.lowThresholdDb, def.multibandComp.lowThresholdDb, -36, -6).toFixed(1)),
      midThresholdDb: Number(clampNum(c.multibandComp?.midThresholdDb, def.multibandComp.midThresholdDb, -36, -6).toFixed(1)),
      highThresholdDb: Number(clampNum(c.multibandComp?.highThresholdDb, def.multibandComp.highThresholdDb, -36, -6).toFixed(1)),
      ratio: Number(clampNum(c.multibandComp?.ratio, def.multibandComp.ratio, 1.0, 6.0).toFixed(2)),
      makeupDb: Number(clampNum(c.multibandComp?.makeupDb, def.multibandComp.makeupDb, 0, 6).toFixed(2)),
    },
    saturation: {
      bypass: typeof c.saturation?.bypass === 'boolean' ? c.saturation.bypass : def.saturation.bypass,
      drivePct: Math.round(clampNum(c.saturation?.drivePct, def.saturation.drivePct, 0, 100)),
      mixPct: Math.round(clampNum(c.saturation?.mixPct, def.saturation.mixPct, 0, 100)),
    },
    stereoWidth: {
      bypass: typeof c.stereoWidth?.bypass === 'boolean' ? c.stereoWidth.bypass : def.stereoWidth.bypass,
      widthPct: Math.round(clampNum(c.stereoWidth?.widthPct, def.stereoWidth.widthPct, 0, 180)),
      monoBassHz: Math.round(clampNum(c.stereoWidth?.monoBassHz, def.stereoWidth.monoBassHz, 0, 220)),
    },
    midSide: {
      bypass: typeof c.midSide?.bypass === 'boolean' ? c.midSide.bypass : def.midSide.bypass,
      midGainDb: Number(clampNum(c.midSide?.midGainDb, def.midSide.midGainDb, -6, 6).toFixed(2)),
      sideGainDb: Number(clampNum(c.midSide?.sideGainDb, def.midSide.sideGainDb, -6, 6).toFixed(2)),
      midEqHz: Math.round(clampNum(c.midSide?.midEqHz, def.midSide.midEqHz, 400, 4500)),
      midEqDb: Number(clampNum(c.midSide?.midEqDb, def.midSide.midEqDb, -6, 6).toFixed(2)),
      sideHpfHz: Math.round(clampNum(c.midSide?.sideHpfHz, def.midSide.sideHpfHz, 0, 300)),
    },
  };
}

export function sanitizeMasteringControls(
  raw: Partial<MasteringControlsState> | null | undefined
): MasteringControlsState {
  const def = createDefaultMasteringControls();
  const c = raw ?? {};
  return {
    bypass: Boolean(c.bypass),
    parametricEq: {
      bypass: typeof c.parametricEq?.bypass === 'boolean' ? c.parametricEq.bypass : def.parametricEq.bypass,
      bands: sanitizeEqBands(c.parametricEq?.bands, def.parametricEq.bands),
    },
    dynamicEq: {
      bypass: typeof c.dynamicEq?.bypass === 'boolean' ? c.dynamicEq.bypass : def.dynamicEq.bypass,
      freqHz: Math.round(clampNum(c.dynamicEq?.freqHz, def.dynamicEq.freqHz, 100, 10000)),
      q: Number(clampNum(c.dynamicEq?.q, def.dynamicEq.q, 0.8, 6.0).toFixed(2)),
      thresholdDb: Number(clampNum(c.dynamicEq?.thresholdDb, def.dynamicEq.thresholdDb, -36, -6).toFixed(1)),
      maxCutDb: Number(clampNum(c.dynamicEq?.maxCutDb, def.dynamicEq.maxCutDb, 0, 6).toFixed(2)),
    },
    multibandComp: {
      bypass: typeof c.multibandComp?.bypass === 'boolean' ? c.multibandComp.bypass : def.multibandComp.bypass,
      lowThresholdDb: Number(clampNum(c.multibandComp?.lowThresholdDb, def.multibandComp.lowThresholdDb, -32, -6).toFixed(1)),
      midThresholdDb: Number(clampNum(c.multibandComp?.midThresholdDb, def.multibandComp.midThresholdDb, -32, -6).toFixed(1)),
      highThresholdDb: Number(clampNum(c.multibandComp?.highThresholdDb, def.multibandComp.highThresholdDb, -32, -6).toFixed(1)),
      ratio: Number(clampNum(c.multibandComp?.ratio, def.multibandComp.ratio, 1.0, 4.0).toFixed(2)),
      mixPct: Math.round(clampNum(c.multibandComp?.mixPct, def.multibandComp.mixPct, 0, 100)),
    },
    deEsser: {
      bypass: typeof c.deEsser?.bypass === 'boolean' ? c.deEsser.bypass : def.deEsser.bypass,
      freqHz: Math.round(clampNum(c.deEsser?.freqHz, def.deEsser.freqHz, 4500, 9500)),
      thresholdDb: Number(clampNum(c.deEsser?.thresholdDb, def.deEsser.thresholdDb, -36, -8).toFixed(1)),
      maxReductionDb: Number(clampNum(c.deEsser?.maxReductionDb, def.deEsser.maxReductionDb, 0, 8).toFixed(2)),
    },
    harmonicSaturation: {
      bypass: typeof c.harmonicSaturation?.bypass === 'boolean' ? c.harmonicSaturation.bypass : def.harmonicSaturation.bypass,
      drivePct: Math.round(clampNum(c.harmonicSaturation?.drivePct, def.harmonicSaturation.drivePct, 0, 100)),
      mixPct: Math.round(clampNum(c.harmonicSaturation?.mixPct, def.harmonicSaturation.mixPct, 0, 100)),
    },
    transientControl: {
      bypass: typeof c.transientControl?.bypass === 'boolean' ? c.transientControl.bypass : def.transientControl.bypass,
      attackPct: Math.round(clampNum(c.transientControl?.attackPct, def.transientControl.attackPct, -50, 50)),
      sustainPct: Math.round(clampNum(c.transientControl?.sustainPct, def.transientControl.sustainPct, -50, 50)),
    },
    stereoControl: {
      bypass: typeof c.stereoControl?.bypass === 'boolean' ? c.stereoControl.bypass : def.stereoControl.bypass,
      widthPct: Math.round(clampNum(c.stereoControl?.widthPct, def.stereoControl.widthPct, 50, 140)),
      monoBassHz: Math.round(clampNum(c.stereoControl?.monoBassHz, def.stereoControl.monoBassHz, 0, 220)),
      monoCheckSafe:
        typeof c.stereoControl?.monoCheckSafe === 'boolean'
          ? c.stereoControl.monoCheckSafe
          : def.stereoControl.monoCheckSafe,
    },
    limiter: {
      bypass: typeof c.limiter?.bypass === 'boolean' ? c.limiter.bypass : def.limiter.bypass,
      inputGainDb: Number(clampNum(c.limiter?.inputGainDb, def.limiter.inputGainDb, -4, 8).toFixed(2)),
      ceilingDbtp: Number(clampNum(c.limiter?.ceilingDbtp, def.limiter.ceilingDbtp, -3.0, -0.3).toFixed(2)),
    },
  };
}

export const QUANTUNE_PROJECT_SCHEMA_VERSION = 1 as const;
export const QUANTUNE_PROJECT_EXTENSION = '.quantune.json';
export const MAX_PROJECT_JSON_BYTES = 2 * 1024 * 1024; // 2 MiB hard safety limit

const VALID_GENRES: ReadonlySet<string> = new Set<string>([
  'auto',
  'deep-house',
  'afro-house',
  'arabic-deep-house',
  'melodic-house',
  'organic-house',
  'unknown-hybrid',
]);

export interface QuantuneProjectTrackMetadata {
  fileName: string;
  sourceFormat: string;
  sourceSha256: string;
  sourceFileSha256?: string;
  sampleRate: number;
  durationSec: number;
}

export interface QuantuneProjectSessionSummary {
  runId: string;
  createdAt: string;
  genreLabel: string;
  bpm: number;
  musicalKey: string;
  beforeLufs: number;
  afterLufs: number;
  beforeTruePeakDbtp: number;
  afterTruePeakDbtp: number;
  beforeDr: number;
  afterDr: number;
  qcApproved: boolean;
  qcVerdict: QualityControlReport['overallStatus'];
  characterPreservationPct: number;
  decisionSummary: string;
}

export interface QuantuneProjectFile {
  schemaVersion: typeof QUANTUNE_PROJECT_SCHEMA_VERSION;
  app: 'QUANTUNE AI Audio Engineer';
  savedAt: string;
  projectName: string;
  track: QuantuneProjectTrackMetadata | null;
  settings: EngineSettings;
  disabledRepairModules: string[];
  mixingControls: MixingControlsState;
  masteringControls: MasteringControlsState;
  sessionSummary: QuantuneProjectSessionSummary | null;
  historyCount: number;
}

export interface BuildProjectFileParams {
  projectName?: string;
  settings: EngineSettings;
  disabledRepairModules: Set<string> | string[];
  mixingControls: MixingControlsState;
  masteringControls: MasteringControlsState;
  session: ProjectSession | null;
  sourceMeta?: {
    fileName: string;
    sourceFormat: string;
    sourceSha256: string;
    sourceFileSha256?: string;
    sampleRate: number;
    durationSec: number;
  } | null;
  historyCount?: number;
  savedAt?: string;
}

export function sanitizeEngineSettings(raw: Partial<EngineSettings> | null | undefined): EngineSettings {
  const s = raw ?? {};
  const genreOverride =
    typeof s.genreOverride === 'string' && VALID_GENRES.has(s.genreOverride)
      ? (s.genreOverride as 'auto' | GenreId)
      : 'auto';
  const processingProfile: ProcessingProfileId =
    s.processingProfile === 'balanced-studio' ? 'balanced-studio' : 'natural-transparent';
  const exportSampleRate: 44100 | 48000 = s.exportSampleRate === 44100 ? 44100 : 48000;
  const preserveWeightRaw =
    typeof s.preserveCharacterWeight === 'number' && Number.isFinite(s.preserveCharacterWeight)
      ? s.preserveCharacterWeight
      : processingProfile === 'balanced-studio'
        ? 0.55
        : 0.78;
  const preserveCharacterWeight = Number(
    Math.max(0.35, Math.min(0.9, preserveWeightRaw)).toFixed(2)
  );
  const refStrengthRaw =
    typeof s.referenceStrengthPct === 'number' && Number.isFinite(s.referenceStrengthPct)
      ? s.referenceStrengthPct
      : 55;
  const referenceStrengthPct = Math.round(Math.max(20, Math.min(80, refStrengthRaw)));
  const chunkSizeFrames: 16384 | 32768 | 65536 =
    s.chunkSizeFrames === 16384 || s.chunkSizeFrames === 65536 ? s.chunkSizeFrames : 32768;

  return {
    chunkSizeFrames,
    fastPreScanMode: Boolean(s.fastPreScanMode),
    strictQcRollback: s.strictQcRollback !== false,
    preserveCharacterWeight,
    genreOverride,
    processingProfile,
    referenceMatchEnabled: Boolean(s.referenceMatchEnabled),
    referenceStrengthPct,
    loudnessMatchedAB: s.loudnessMatchedAB !== false,
    exportSampleRate,
    ramBudgetGb: 8,
  };
}

export function buildQuantuneProjectFile(params: BuildProjectFileParams): QuantuneProjectFile {
  const cleanSettings = sanitizeEngineSettings(params.settings);
  const cleanMixing = sanitizeMixingControls(params.mixingControls);
  const cleanMastering = sanitizeMasteringControls(params.masteringControls);
  const disabledList = Array.from(params.disabledRepairModules)
    .filter((id): id is string => typeof id === 'string' && id.trim().length > 0 && !id.startsWith('__'))
    .sort();

  const track: QuantuneProjectTrackMetadata | null = params.session
    ? {
        fileName: params.session.fileName,
        sourceFormat: params.session.sourceFormat,
        sourceSha256: params.session.sourceSha256Before || params.session.sha256,
        sourceFileSha256: params.session.sourceFileSha256,
        sampleRate: params.session.sampleRate,
        durationSec: Number(params.session.durationSec.toFixed(3)),
      }
    : params.sourceMeta
      ? {
          fileName: params.sourceMeta.fileName,
          sourceFormat: params.sourceMeta.sourceFormat,
          sourceSha256: params.sourceMeta.sourceSha256,
          sourceFileSha256: params.sourceMeta.sourceFileSha256,
          sampleRate: params.sourceMeta.sampleRate,
          durationSec: Number(params.sourceMeta.durationSec.toFixed(3)),
        }
      : null;

  const fallbackName = track?.fileName
    ? track.fileName.replace(/\.[^/.]+$/, '')
    : 'Quantune_Studio_Project';
  const projectName = (params.projectName?.trim() || fallbackName).slice(0, 120);

  const sessionSummary: QuantuneProjectSessionSummary | null = params.session
    ? {
        runId: params.session.runId,
        createdAt: params.session.createdAt,
        genreLabel: params.session.beforeAnalysis.genreLabel,
        bpm: params.session.beforeAnalysis.bpm,
        musicalKey: params.session.beforeAnalysis.musicalKey,
        beforeLufs: params.session.beforeAnalysis.integratedLufs,
        afterLufs: params.session.afterAnalysis.integratedLufs,
        beforeTruePeakDbtp: params.session.beforeAnalysis.truePeakDbtp,
        afterTruePeakDbtp: params.session.afterAnalysis.truePeakDbtp,
        beforeDr: params.session.beforeAnalysis.dynamicRangeDr,
        afterDr: params.session.afterAnalysis.dynamicRangeDr,
        qcApproved: params.session.qcReport.approved,
        qcVerdict: params.session.qcReport.overallStatus,
        characterPreservationPct: params.session.characterPreservationPct,
        decisionSummary: params.session.decisionPlan?.summary || '',
      }
    : null;

  return {
    schemaVersion: QUANTUNE_PROJECT_SCHEMA_VERSION,
    app: 'QUANTUNE AI Audio Engineer',
    savedAt: params.savedAt || new Date().toISOString(),
    projectName,
    track,
    settings: cleanSettings,
    disabledRepairModules: disabledList,
    mixingControls: cleanMixing,
    masteringControls: cleanMastering,
    sessionSummary,
    historyCount: Math.max(0, Math.floor(params.historyCount ?? 0)),
  };
}

export function serializeQuantuneProjectFile(project: QuantuneProjectFile): string {
  return JSON.stringify(project, null, 2);
}

export function buildSafeProjectFileName(projectName: string, date: Date = new Date()): string {
  const stem =
    (projectName || 'quantune_project')
      .replace(/\.quantune\.json$/i, '')
      .replace(/\.[^/.]+$/, '')
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 64) || 'quantune_project';
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}`;
  return `${stem}_${stamp}${QUANTUNE_PROJECT_EXTENSION}`;
}

export interface ParsedQuantuneProjectResult {
  ok: true;
  project: QuantuneProjectFile;
}

export interface ParsedQuantuneProjectError {
  ok: false;
  error: string;
}

export function parseQuantuneProjectJson(
  rawJson: string
): ParsedQuantuneProjectResult | ParsedQuantuneProjectError {
  if (typeof rawJson !== 'string' || rawJson.trim().length === 0) {
    return { ok: false, error: 'Proje dosyası boş veya okunamadı.' };
  }
  if (rawJson.length > MAX_PROJECT_JSON_BYTES) {
    return { ok: false, error: 'Proje dosyası güvenlik boyut sınırını (2 MB) aşıyor.' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, error: 'Geçersiz JSON biçimi — proje dosyası bozuk olabilir.' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'Proje dosyası geçerli bir QUANTUNE nesnesi içermiyor.' };
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.schemaVersion !== QUANTUNE_PROJECT_SCHEMA_VERSION) {
    return {
      ok: false,
      error: `Desteklenmeyen proje şema sürümü: ${String(obj.schemaVersion ?? 'yok')} (beklenen: ${QUANTUNE_PROJECT_SCHEMA_VERSION}).`,
    };
  }

  if (obj.app !== 'QUANTUNE AI Audio Engineer') {
    return { ok: false, error: 'Bu dosya geçerli bir QUANTUNE AI Audio Engineer projesi değil.' };
  }

  const settings = sanitizeEngineSettings(
    obj.settings && typeof obj.settings === 'object'
      ? (obj.settings as Partial<EngineSettings>)
      : undefined
  );
  const mixingControls =
    obj.mixingControls && typeof obj.mixingControls === 'object'
      ? sanitizeMixingControls({
          ...createDefaultMixingControls(),
          ...(obj.mixingControls as Partial<MixingControlsState>),
        })
      : createDefaultMixingControls();
  const masteringControls =
    obj.masteringControls && typeof obj.masteringControls === 'object'
      ? sanitizeMasteringControls({
          ...createDefaultMasteringControls(),
          ...(obj.masteringControls as Partial<MasteringControlsState>),
        })
      : createDefaultMasteringControls();

  const disabledRepairModules = Array.isArray(obj.disabledRepairModules)
    ? obj.disabledRepairModules.filter(
        (item): item is string => typeof item === 'string' && item.trim().length > 0 && !item.startsWith('__')
      )
    : ['resonance-removal'];

  let track: QuantuneProjectTrackMetadata | null = null;
  if (obj.track && typeof obj.track === 'object' && !Array.isArray(obj.track)) {
    const t = obj.track as Record<string, unknown>;
    if (typeof t.fileName === 'string' && t.fileName.trim().length > 0) {
      track = {
        fileName: t.fileName.slice(0, 240),
        sourceFormat: typeof t.sourceFormat === 'string' ? t.sourceFormat.slice(0, 32) : 'WAV',
        sourceSha256: typeof t.sourceSha256 === 'string' ? t.sourceSha256.slice(0, 128) : '',
        sourceFileSha256:
          typeof t.sourceFileSha256 === 'string' ? t.sourceFileSha256.slice(0, 128) : undefined,
        sampleRate:
          typeof t.sampleRate === 'number' && Number.isFinite(t.sampleRate) && t.sampleRate > 0
            ? Math.round(t.sampleRate)
            : 48000,
        durationSec:
          typeof t.durationSec === 'number' && Number.isFinite(t.durationSec) && t.durationSec >= 0
            ? Number(t.durationSec.toFixed(3))
            : 0,
      };
    }
  }

  let sessionSummary: QuantuneProjectSessionSummary | null = null;
  if (obj.sessionSummary && typeof obj.sessionSummary === 'object' && !Array.isArray(obj.sessionSummary)) {
    const s = obj.sessionSummary as Record<string, unknown>;
    if (typeof s.runId === 'string' && typeof s.beforeLufs === 'number' && typeof s.afterLufs === 'number') {
      sessionSummary = {
        runId: s.runId.slice(0, 80),
        createdAt: typeof s.createdAt === 'string' ? s.createdAt : new Date().toISOString(),
        genreLabel: typeof s.genreLabel === 'string' ? s.genreLabel.slice(0, 80) : 'Standart',
        bpm: typeof s.bpm === 'number' && Number.isFinite(s.bpm) ? s.bpm : 120,
        musicalKey: typeof s.musicalKey === 'string' ? s.musicalKey.slice(0, 32) : 'C Major',
        beforeLufs: Number(s.beforeLufs),
        afterLufs: Number(s.afterLufs),
        beforeTruePeakDbtp: typeof s.beforeTruePeakDbtp === 'number' ? s.beforeTruePeakDbtp : 0,
        afterTruePeakDbtp: typeof s.afterTruePeakDbtp === 'number' ? s.afterTruePeakDbtp : -1.2,
        beforeDr: typeof s.beforeDr === 'number' ? s.beforeDr : 0,
        afterDr: typeof s.afterDr === 'number' ? s.afterDr : 0,
        qcApproved: Boolean(s.qcApproved),
        qcVerdict:
          s.qcVerdict === 'ONAYLANDI' || s.qcVerdict === 'GERİ ALINDI VE ONAYLANDI'
            ? s.qcVerdict
            : 'DİKKAT GEREKTİRİR',
        characterPreservationPct:
          typeof s.characterPreservationPct === 'number' ? Math.round(s.characterPreservationPct) : 100,
        decisionSummary: typeof s.decisionSummary === 'string' ? s.decisionSummary.slice(0, 500) : '',
      };
    }
  }

  const projectName =
    typeof obj.projectName === 'string' && obj.projectName.trim().length > 0
      ? obj.projectName.trim().slice(0, 120)
      : track?.fileName.replace(/\.[^/.]+$/, '') || 'Quantune_Project';

  return {
    ok: true,
    project: {
      schemaVersion: QUANTUNE_PROJECT_SCHEMA_VERSION,
      app: 'QUANTUNE AI Audio Engineer',
      savedAt: typeof obj.savedAt === 'string' ? obj.savedAt : new Date().toISOString(),
      projectName,
      track,
      settings,
      disabledRepairModules,
      mixingControls,
      masteringControls,
      sessionSummary,
      historyCount:
        typeof obj.historyCount === 'number' && Number.isFinite(obj.historyCount) && obj.historyCount >= 0
          ? Math.floor(obj.historyCount)
          : 0,
    },
  };
}

/**
 * Extracts sanitized EngineSettings from a stored ProjectHistoryRecord for one-click History Restore.
 */
export function extractRestorableSettingsFromHistory(
  record: ProjectHistoryRecord,
  currentSettings?: EngineSettings
): EngineSettings {
  return sanitizeEngineSettings({
    ...(currentSettings ?? {}),
    ...(record.settingsSnapshot ?? {}),
    processingProfile:
      record.settingsSnapshot?.processingProfile ??
      currentSettings?.processingProfile ??
      'natural-transparent',
  });
}

export const WORKSPACE_RECOVERY_STORAGE_KEY = 'quantune_workspace_recovery_draft_v1';

export interface WorkspaceRecoveryDraft {
  schemaVersion: typeof QUANTUNE_PROJECT_SCHEMA_VERSION;
  savedAt: string;
  disabledRepairModules: string[];
  mixingControls: MixingControlsState;
  masteringControls: MasteringControlsState;
  lastTrackName?: string;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/**
 * Saves lightweight (< 15 KB, zero PCM audio) workspace rack & repair toggles for crash/reload recovery.
 */
export function saveWorkspaceRecoveryDraft(
  draft: Omit<WorkspaceRecoveryDraft, 'schemaVersion' | 'savedAt'> & { savedAt?: string },
  storage?: StorageLike | null
): boolean {
  const target = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!target) return false;
  try {
    const clean: WorkspaceRecoveryDraft = {
      schemaVersion: QUANTUNE_PROJECT_SCHEMA_VERSION,
      savedAt: draft.savedAt ?? new Date().toISOString(),
      disabledRepairModules: Array.from(new Set(draft.disabledRepairModules))
        .filter((id): id is string => typeof id === 'string' && id.trim().length > 0 && !id.startsWith('__'))
        .sort(),
      mixingControls: sanitizeMixingControls(draft.mixingControls),
      masteringControls: sanitizeMasteringControls(draft.masteringControls),
      lastTrackName:
        typeof draft.lastTrackName === 'string' && draft.lastTrackName.trim()
          ? draft.lastTrackName.trim().slice(0, 200)
          : undefined,
    };
    target.setItem(WORKSPACE_RECOVERY_STORAGE_KEY, JSON.stringify(clean));
    return true;
  } catch {
    return false;
  }
}

/**
 * Loads & validates workspace recovery draft. Automatically quarantines/clears corrupt JSON safely.
 */
export function loadWorkspaceRecoveryDraft(
  storage?: StorageLike | null
): WorkspaceRecoveryDraft | null {
  const target = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!target) return null;
  try {
    const raw = target.getItem(WORKSPACE_RECOVERY_STORAGE_KEY);
    if (!raw) return null;
    if (raw.length > 64 * 1024) {
      target.removeItem(WORKSPACE_RECOVERY_STORAGE_KEY);
      return null;
    }
    const parsed = JSON.parse(raw) as Partial<WorkspaceRecoveryDraft> | null;
    if (!parsed || typeof parsed !== 'object' || parsed.schemaVersion !== QUANTUNE_PROJECT_SCHEMA_VERSION) {
      target.removeItem(WORKSPACE_RECOVERY_STORAGE_KEY);
      return null;
    }
    return {
      schemaVersion: QUANTUNE_PROJECT_SCHEMA_VERSION,
      savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : new Date().toISOString(),
      disabledRepairModules: Array.isArray(parsed.disabledRepairModules)
        ? parsed.disabledRepairModules.filter(
            (id): id is string => typeof id === 'string' && id.trim().length > 0 && !id.startsWith('__')
          )
        : ['resonance-removal'],
      mixingControls: sanitizeMixingControls(parsed.mixingControls),
      masteringControls: sanitizeMasteringControls(parsed.masteringControls),
      lastTrackName: typeof parsed.lastTrackName === 'string' ? parsed.lastTrackName.slice(0, 200) : undefined,
    };
  } catch {
    try {
      target.removeItem(WORKSPACE_RECOVERY_STORAGE_KEY);
    } catch {
      // ignore storage cleanup error
    }
    return null;
  }
}

export function clearWorkspaceRecoveryDraft(storage?: StorageLike | null): void {
  const target = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!target) return;
  try {
    target.removeItem(WORKSPACE_RECOVERY_STORAGE_KEY);
  } catch {
    // ignore
  }
}
