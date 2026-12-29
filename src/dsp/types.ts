export interface StereoBuffer {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
  duration: number;
}

export type GenreId =
  | 'deep-house'
  | 'afro-house'
  | 'arabic-deep-house'
  | 'melodic-house'
  | 'organic-house'
  | 'unknown-hybrid';

export type StemRole = 'drums' | 'bass' | 'vocals' | 'synths';

export interface StemTrack {
  id: string;
  name: string;
  role: StemRole;
  buffer: StereoBuffer;
  gainDb: number;
  pan: number; // -1 to +1
  muted: boolean;
  solo: boolean;
}

export interface FrequencyBandsDb {
  sub: number;       // 20 - 60 Hz
  bass: number;      // 60 - 250 Hz
  lowMid: number;    // 250 - 500 Hz
  mid: number;       // 500 - 2000 Hz
  upperMid: number;  // 2000 - 6000 Hz
  high: number;      // 6000 - 20000 Hz
}

export interface FrequencyBands8Db {
  sub20_60: number;       // 20 - 60 Hz
  bass60_120: number;     // 60 - 120 Hz
  upperBass120_250: number; // 120 - 250 Hz
  lowMid250_500: number;  // 250 - 500 Hz
  mid500_2k: number;      // 500 Hz - 2 kHz
  upperMid2k_6k: number;  // 2 - 6 kHz
  presence6k_12k: number; // 6 - 12 kHz
  air12k_20k: number;     // 12 - 20 kHz
}

export interface ResonancePeak {
  frequencyHz: number;
  excessDb: number;
  qFactor: number;
}

export interface ProblemSegment {
  startSec: number;
  endSec: number;
  issueType: 'clipping' | 'phase' | 'harshness' | 'mud' | 'noise';
  severity: 'low' | 'medium' | 'high';
  detail: string;
}

export interface DetectedIssue {
  id: string;
  category: 'repair' | 'mixing' | 'mastering';
  severity: 'info' | 'warning' | 'critical';
  title: string;
  measurement: string;
  recommendedAction: string;
}

export interface GenreScoreDetail {
  genre: GenreId;
  label: string;
  score: number; // 0..100 raw multi-feature match score
  probabilityPct: number; // 0..100 calibrated likelihood
}

export interface GenreFeatureBreakdown {
  bpmRhythmScore: number;
  kickBassCharacter: string;
  percussionDensity: number; // 0..100
  offbeatGrooveRatio: number; // 0..100
  hijazModalIndex: number; // 0..100 (Phrygian Dominant / Hijaz scale affinity)
  vocalInstrumentCue: string;
  stereoCharacter: string;
}

export type ConfidenceLevel = 'Yüksek' | 'Orta' | 'Düşük';

export interface DimensionConfidence {
  dimension: string;
  valueSummary: string;
  confidencePct: number;
  level: ConfidenceLevel;
  evidence: string;
  uncertainWarning?: string;
}

export interface KickBassClashMetrics {
  clashScore: number; // 0..100 (higher = stronger masking/overlap between sub & kick)
  severity: 'Yok' | 'Hafif' | 'Orta' | 'Yüksek';
  subEnergyDb: number;
  kickEnergyDb: number;
  subToKickRatioDb: number;
  temporalOverlapPct: number; // 0..100 envelope overlap between 20-60 Hz and 60-120 Hz
  recommendation: string;
}

export interface SubBassControlMetrics {
  status: 'Dengeli' | 'Eksik' | 'Taşma / Rumble' | 'Faz Riskli';
  subsonicRatioDb: number; // 15-30 Hz vs 30-65 Hz
  lowEndPhaseCorrelation: number;
  monoSafetyHz: number;
  detail: string;
}

export interface SibilanceMetrics {
  band5k_9kDb: number;
  sibilanceIndexDb: number; // (5-9 kHz) - (500-2000 Hz)
  peakSibilanceHz: number;
  severity: 'Doğal' | 'Hafif' | 'Belirgin' | 'Sert';
  detail: string;
}

export interface InstrumentSeparationMetrics {
  separationScore: number; // 0..100
  vocalClarityStatus: 'Belirgin' | 'Dengeli' | 'Maskeli' | 'Enstrümantal';
  percussionClarityStatus: 'Keskin' | 'Doğal' | 'Yumuşak';
  lowMidMaskingDb: number;
  detail: string;
}

export interface AudioIntelligenceReport {
  subgenre: string;
  subgenreConfidencePct: number;
  subgenreRationale: string;
  dimensionConfidences: DimensionConfidence[];
  uncertainDimensions: string[];
  kickBassClash: KickBassClashMetrics;
  subBassControl: SubBassControlMetrics;
  sibilance: SibilanceMetrics;
  instrumentSeparation: InstrumentSeparationMetrics;
  harmonicComplexityScore: number; // 0..100
  characterRisks: string[];
}

export interface DecisionQuestionAnswer {
  index: number;
  question: string;
  verdict: string;
  justification: string;
  status: 'Müdahale Gerekli' | 'Koruma / Bypass' | 'Dikkat';
}

export interface PlannedModuleAction {
  id: string;
  name: string;
  stage: 'repair' | 'mixing' | 'mastering';
  action: 'active' | 'bypass';
  priority: 'kritik' | 'önerilen' | 'opsiyonel' | 'bypass';
  measurableTrigger: string;
  rationale: string;
  targetParameters: string;
}

export interface DecisionDspOverrides {
  deEsser: {
    enabled: boolean;
    centerHz: number;
    q: number;
    maxCutDb: number;
    adaptiveHeadroomDb: number;
    reason: string;
  };
  deHarsher: {
    enabled: boolean;
    centerHz: number;
    q: number;
    maxCutDb: number;
    adaptiveHeadroomDb: number;
    reason: string;
  };
  kickBassBalance: {
    enabled: boolean;
    subAdjDb: number;
    kickFocusHz: number;
    kickAdjDb: number;
    reason: string;
  };
  multibandComp: {
    enabled: boolean;
    lowThresholdDb: number;
    midThresholdDb: number;
    highThresholdDb: number;
    lowRatio: number;
    midRatio: number;
    highRatio: number;
    reason: string;
  };
  transientControl: {
    enabled: boolean;
    mode: 'enhance' | 'tame' | 'bypass';
    strength: number;
    reason: string;
  };
  harmonicSaturation: {
    enabled: boolean;
    drive: number;
    reason: string;
  };
  midSideEq: {
    enabled: boolean;
    sideHpfHz: number;
    midPresenceHz: number;
    midPresenceDb: number;
    sideAirDb: number;
    reason: string;
  };
  stereoImaging: {
    mode: 'tighten' | 'widen' | 'bypass';
    monoCrossoverHz: number;
    sideScale: number;
    reason: string;
  };
  tonalEq: {
    enabled: boolean;
    subGainDb: number;
    kickGainDb: number;
    lowMidGainDb: number;
    presenceGainDb: number;
    airGainDb: number;
    reason: string;
  };
  limiter: {
    enabled: boolean;
    targetLufs: number;
    ceilingDbtp: number;
    maxGrDb: number;
    reason: string;
  };
}

export interface MasteringDecisionPlan {
  planId: string;
  fingerprint: string;
  genre: GenreId;
  subgenre: string;
  summary: string;
  characterRiskLevel: 'Düşük' | 'Orta' | 'Yüksek';
  characterPreservationRisks: string[];
  questions: DecisionQuestionAnswer[];
  moduleActions: PlannedModuleAction[];
  dspOverrides: DecisionDspOverrides;
}

export interface AnalysisReport {
  // Musical character
  genre: GenreId;
  genreLabel: string;
  genreConfidence: number;
  genreScores: GenreScoreDetail[];
  genreEvidence: string;
  genreFeatures: GenreFeatureBreakdown;
  bpm: number;
  musicalKey: string;
  vocalPresence: number; // 0..100%
  vocalDetected: boolean;
  instruments: string[];

  // Spectral & tonal
  spectrumDb: number[]; // 64 log-spaced bins for visualization (20Hz..20kHz)
  spectrumFreqs: number[];
  bands: FrequencyBandsDb;
  bands8: FrequencyBands8Db;
  spectralCentroidHz: number;
  spectralBalanceScore: number; // 0..100
  kickBassRatioDb: number;
  midrangeClarityDb: number;
  highFreqBrightnessDb: number;
  vocalHarshnessIndexDb: number;

  // Stereo & phase
  stereoWidth: number; // 0..150%
  phaseCorrelation: number; // -1..+1
  lowEndPhaseCorrelation: number; // -1..+1 (<140 Hz)
  monoCompatibilityLossDb: number; // dB drop when summed to mono (closer to 0 is better)
  monoCompatibility: 'Uygun' | 'Dikkat' | 'Riskli';
  lrBalanceDb: number;

  // Loudness & dynamics (ITU-R BS.1770-4 + 4x Oversampled True Peak)
  lufsStandard: string;
  truePeakMethod: string;
  integratedLufs: number;
  truePeakDbtp: number;
  loudnessRangeLu: number;
  crestFactorDb: number;
  dynamicRangeDr: number;
  rmsDb: number;

  // Artifacts & defects
  clippedSamples: number;
  clippingRatioPct: number;
  distortionEstimatePct: number;
  resonances: ResonancePeak[];
  noiseFloorDb: number;
  transientPunchScore: number; // 0..100
  grooveStabilityScore: number; // 0..100

  // Targeted deep scan
  preScanDurationMs: number;
  deepScanDurationMs: number;
  problemSegments: ProblemSegment[];
  issues: DetectedIssue[];
  intelligence?: AudioIntelligenceReport;
}

export interface ModuleMetricSnapshot {
  integratedLufs: number;
  truePeakDbtp: number;
  phaseCorrelation: number;
  monoCompatibilityLossDb: number;
  stereoWidth: number;
  dynamicRangeDr: number;
  clippedSamples: number;
  lowMid250_500Db: number;
  upperMid2k_6kDb: number;
  presence6k_12kDb: number;
  kickBassRatioDb: number;
}

export interface ModuleExecutionLog {
  id: string;
  name: string;
  stage: 'repair' | 'mixing' | 'mastering';
  active: boolean;
  rolledBack?: boolean;
  rollbackReason?: string | null;
  reason: string;
  parameters: string;
  impactSummary: string;
  beforeMetrics?: ModuleMetricSnapshot;
  afterMetrics?: ModuleMetricSnapshot;
}

export interface RepairResult {
  buffer: StereoBuffer;
  modules: ModuleExecutionLog[];
  rollbacks: RollbackEvent[];
  activeCount: number;
}

export interface MixingResult {
  buffer: StereoBuffer;
  modules: ModuleExecutionLog[];
  rollbacks: RollbackEvent[];
  activeCount: number;
  multitrackUsed: boolean;
}

export interface MasteringProfile {
  id: GenreId;
  name: string;
  targetLufs: number;
  ceilingDbtp: number;
  subWeightDb: number;
  bassPunchDb: number;
  lowMidCleanDb: number;
  presenceDb: number;
  airShelfDb: number;
  stereoWidthTarget: number; // %
  harmonicDrive: number; // 0..1
  glueRatio: number;
  characterNote: string;
}

export interface MasteringResult {
  buffer: StereoBuffer;
  profile: MasteringProfile;
  modules: ModuleExecutionLog[];
  rollbacks: RollbackEvent[];
  appliedGainDb: number;
  limiterReductionMaxDb: number;
  characterPreservationPct: number;
}

export interface ReferenceComparison {
  referenceName: string;
  referenceBands: FrequencyBandsDb;
  targetBands: FrequencyBandsDb;
  bandDeltasDb: FrequencyBandsDb;
  clampedCorrectionsDb: FrequencyBandsDb;
  lufsDelta: number;
  dynamicRangeDelta: number;
  stereoWidthDelta: number;
  bassEnergyDelta: number;
  midEnergyDelta: number;
  highEnergyDelta: number;
  matchStrengthPct: number; // 0..100
  summary: string;
}

export interface QcCheckItem {
  id: string;
  metric: string;
  beforeValue: string;
  afterValue: string;
  threshold: string;
  verdict: 'passed' | 'warning' | 'failed';
  note: string;
}

export interface RollbackEvent {
  stage: 'repair' | 'mixing' | 'mastering' | 'reference';
  moduleId?: string;
  moduleName?: string;
  reason: string;
  restoredMetric: string;
  beforeSummary?: string;
  rejectedSummary?: string;
  timestamp: string;
}

export interface BandDeltaRow {
  band: string;
  rangeHz: string;
  beforeDb: number;
  afterDb: number;
  rawDeltaDb: number;
  normalizedDeltaDb: number; // loudness-normalized tonal shift
}

export interface QualityControlReport {
  approved: boolean;
  overallStatus: 'ONAYLANDI' | 'GERİ ALINDI VE ONAYLANDI' | 'DİKKAT GEREKTİRİR';
  checks: QcCheckItem[];
  failedChecks: QcCheckItem[];
  bandDeltas: BandDeltaRow[];
  rollbacks: RollbackEvent[];
  rollbackDiagnosis: string;
  loudnessMatchedNote: string;
  audioVerificationPassed: boolean;
  summary: string;
}

export interface StepErrorInfo {
  failedFunction: string;
  errorMessage: string;
  stackTrace: string;
}

export interface PostExportComparison {
  preExportLufs: number;
  exportedLufs: number;
  lufsDeltaLu: number;
  lufsToleranceLu: number;
  lufsWithinTolerance: boolean;
  preExportTruePeakDbtp: number;
  exportedTruePeakDbtp: number;
  truePeakDeltaDb: number;
  truePeakToleranceDb: number;
  truePeakWithinTolerance: boolean;
  preExportRmsDb?: number;
  exportedRmsDb?: number;
  rmsDeltaDb?: number;
  preExportDynamicRangeDr: number;
  exportedDynamicRangeDr: number;
  preExportPhaseCorrelation: number;
  exportedPhaseCorrelation: number;
  preExportStereoWidth: number;
  exportedStereoWidth: number;
  preExportClippedSamples: number;
  exportedClippedSamples: number;
  exportedBandDeltas?: BandDeltaRow[];
  decodedFormat: 'PCM_INT_16' | 'PCM_INT_24' | 'PCM_INT_32' | 'IEEE_FLOAT_32';
  decodedSampleRate: number;
  decodedBitDepth: number;
  decodedChannels: number;
  decodedFrames: number;
  withinTolerance: boolean;
}

export interface FinalMasterVerification {
  runId: string;
  sampleRate: number;
  bitDepth: number;
  channels: number;
  numFrames: number;
  byteLength: number;
  riffHeaderValid: boolean;
  wavSha256: string;
  diskVerified: boolean;
  diskReadbackSha256?: string;
  decodedFormat?: 'PCM_INT_16' | 'PCM_INT_24' | 'PCM_INT_32' | 'IEEE_FLOAT_32';
  postExportAnalysisVerified?: boolean;
  postExportComparison?: PostExportComparison;
}

export interface PipelineStep {
  index: number;
  title: string;
  status: 'pending' | 'running' | 'done' | 'rolled_back' | 'error';
  detail: string;
  durationMs?: number;
  runId?: string;
  errorInfo?: StepErrorInfo;
}

export type ProcessingProfileId = 'natural-transparent' | 'balanced-studio';

export interface EngineSettings {
  chunkSizeFrames: 16384 | 32768 | 65536;
  fastPreScanMode: boolean;
  strictQcRollback: boolean;
  preserveCharacterWeight: number; // 0.3..0.9
  genreOverride: GenreId | 'auto';
  processingProfile?: ProcessingProfileId;
  referenceMatchEnabled: boolean;
  referenceStrengthPct: number; // 20..80
  loudnessMatchedAB: boolean;
  exportSampleRate: 44100 | 48000;
  ramBudgetGb: 8;
}

export interface ProjectSession {
  id: string;
  runId: string;
  fileName: string;
  sourceFormat: string;
  sha256: string;
  sourceSha256Before: string;
  sourceSha256After: string;
  sourceIntegrityVerified: boolean;
  sourceFileSha256?: string;
  sourceFileSha256Before?: string;
  sourceFileSha256After?: string;
  sampleRate: number;
  durationSec: number;
  createdAt: string;
  beforeAnalysis: AnalysisReport;
  afterAnalysis: AnalysisReport;
  decisionPlan?: MasteringDecisionPlan | null;
  preExportAfterAnalysis?: AnalysisReport;
  postExportComparison?: PostExportComparison | null;
  finalMeasurementsSource?: 'exported-wav' | 'pre-export-buffer';
  repairModules: ModuleExecutionLog[];
  mixingModules: ModuleExecutionLog[];
  masteringProfile: MasteringProfile;
  masteringModules: ModuleExecutionLog[];
  characterPreservationPct: number;
  referenceComparison: ReferenceComparison | null;
  qcReport: QualityControlReport;
  finalMasterVerification?: FinalMasterVerification | null;
  totalProcessingMs: number;
}

export interface ProjectHistoryExportEntry {
  format: 'wav24' | 'wav16' | 'mp3' | 'flac' | 'aac';
  fileName: string;
  sha256: string;
  byteLength: number;
  sampleRate: number;
  codecName: string;
  reopenedLufs: number;
  reopenedTruePeakDbtp: number;
  reopenedClippedSamples: number;
  qcVerdict: 'PASS' | 'WARN' | 'FAIL';
  qcApproved: boolean;
  exportedAt: string;
}

export interface ProjectHistoryRecord {
  id: string;
  runId?: string;
  fileName: string;
  sourceFormat?: string;
  sourceOrigin?: 'user' | 'synthetic';
  sha256?: string;
  sha256Short: string;
  sourceFileSha256?: string;
  pcmSha256?: string;
  exportedWavSha256?: string;
  genreLabel: string;
  beforeLufs: number;
  afterLufs: number;
  beforePeak: number;
  afterPeak: number;
  beforeDr?: number;
  afterDr?: number;
  beforePhase?: number;
  afterPhase?: number;
  beforeClips?: number;
  afterClips?: number;
  qcStatus: QualityControlReport['overallStatus'];
  qcApproved?: boolean;
  qcPassedCount?: number;
  qcTotalCount?: number;
  rollbacksCount: number;
  decisionPlanSummary?: string;
  resonanceSummary?: string;
  settingsSnapshot?: {
    exportSampleRate: 44100 | 48000;
    strictQcRollback: boolean;
    referenceMatchEnabled: boolean;
    preserveCharacterWeight: number;
    loudnessMatchedAB: boolean;
    genreOverride: GenreId | 'auto';
    processingProfile?: ProcessingProfileId;
  };
  exports?: ProjectHistoryExportEntry[];
  createdAt: string;
}

export type VerificationStatus = 'VAR' | 'ÇALIŞIYOR' | 'DOĞRULANDI';

export interface VerificationSuiteItem {
  id: string;
  module: string;
  capability: string;
  status: VerificationStatus;
  measuredProof: string;
  durationMs: number;
}
