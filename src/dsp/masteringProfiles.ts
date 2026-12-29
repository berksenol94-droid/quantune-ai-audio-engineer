import type { GenreId, MasteringProfile, ProcessingProfileId } from './types';

export interface ProcessingProfileSpec {
  id: ProcessingProfileId;
  priorityRank: 1 | 2;
  name: string;
  shortLabel: string;
  badge: string;
  description: string;
  defaultPreserveCharacterWeight: number;
  adaptationScale: number;
  maxLimiterGrCapDb: number;
}

/**
 * Studio Processing Character Profiles:
 * #1 Priority (Default): Natural / Transparent — maximum original character & DR preservation.
 * #2 Choice: Balanced / Studio — slightly more decisive tonal & dynamic polish within strict 10-point QC.
 */
export const PROCESSING_PROFILES: Record<ProcessingProfileId, ProcessingProfileSpec> = {
  'natural-transparent': {
    id: 'natural-transparent',
    priorityRank: 1,
    name: 'Natural / Transparent',
    shortLabel: 'Natural / Transparent',
    badge: 'Öncelik #1 · Varsayılan',
    description:
      'Minimum müdahale ile parçanın doğal tınısını, vokal sıcaklığını ve dinamik nefesini azami düzeyde korur. Sıkıştırma ve limiter kazanç azaltımı en şeffaf sınırlarda tutulur.',
    defaultPreserveCharacterWeight: 0.78,
    adaptationScale: 0.8,
    maxLimiterGrCapDb: 1.5,
  },
  'balanced-studio': {
    id: 'balanced-studio',
    priorityRank: 2,
    name: 'Balanced / Studio',
    shortLabel: 'Balanced / Studio',
    badge: 'Tercih #2 · Dengeli Stüdyo',
    description:
      'Aynı -14.0 LUFS / -1.2 dBTP ve 10 noktalı QC sınırları içinde biraz daha kararlı tonal netlik, kick-bas ayrımı ve stüdyo tutkalı sağlar.',
    defaultPreserveCharacterWeight: 0.55,
    adaptationScale: 1.0,
    maxLimiterGrCapDb: 1.8,
  },
};

export function resolveProcessingProfile(
  profile?: ProcessingProfileId
): ProcessingProfileSpec {
  if (profile === 'balanced-studio') {
    return PROCESSING_PROFILES['balanced-studio'];
  }
  return PROCESSING_PROFILES['natural-transparent'];
}

/**
 * Single technical quality policy enforced identically across ALL mastering profiles
 * (Deep House, Afro House, Arabic Deep House, Melodic House, Organic House, Unknown / Hybrid)
 * and across both the primary TypeScript engine and the desktop runtime.
 */
export interface MasteringQualityPolicy {
  readonly nominalTargetLufs: number;
  readonly ceilingDbtp: number;
  readonly maxDrLoss: number;
  readonly minDynamicRangeDr: number;
  readonly maxLowMidNormalizedLossDb: number;
  readonly maxVocalHarshRiseDb: number;
  readonly minPhaseCorrelation: number;
  readonly maxPhaseDrop: number;
  readonly maxStereoWidthPct: number;
  readonly maxUnnecessaryWidthGainPct: number;
  readonly maxLimiterGainReductionDb: number;
  readonly maxClippedSamples: number;
  readonly maxPostExportLufsDeltaLu: number;
  readonly maxPostExportTruePeakDeltaDb: number;
}

export const MASTERING_QUALITY_POLICY: MasteringQualityPolicy = {
  nominalTargetLufs: -14.0,
  ceilingDbtp: -1.2,
  maxDrLoss: 1.8,
  minDynamicRangeDr: 6.5,
  maxLowMidNormalizedLossDb: 1.1,
  maxVocalHarshRiseDb: 0.75,
  minPhaseCorrelation: 0.5,
  maxPhaseDrop: 0.02,
  maxStereoWidthPct: 85,
  maxUnnecessaryWidthGainPct: 4.5,
  maxLimiterGainReductionDb: 1.0,
  maxClippedSamples: 2,
  maxPostExportLufsDeltaLu: 0.5,
  maxPostExportTruePeakDeltaDb: 0.35,
};

/**
 * Adaptive sensitivity thresholds per genre profile.
 * These NEVER apply blind fixed EQ; they only define when a genuine spectral/dynamic
 * imbalance exists for that genre and how gently to correct it within MASTERING_QUALITY_POLICY.
 */
export interface AdaptiveProfileTuning {
  subDeficitTriggerDb: number;
  subExcessTriggerDb: number;
  maxSubCorrectionDb: number;
  kickPunchTriggerDb: number;
  maxKickCorrectionDb: number;
  lowMidMudTriggerDb: number;
  maxLowMidCutDb: number;
  upperDullTriggerDb: number;
  maxPresenceCorrectionDb: number;
  airDullTriggerDb: number;
  maxAirCorrectionDb: number;
  vocalHarshGuardDb: number;
  lowEndMonoCrossoverHz: number;
}

export interface UnifiedMasteringProfile extends MasteringProfile {
  adaptive: AdaptiveProfileTuning;
}

export const UNIFIED_MASTERING_PROFILES: Record<GenreId, UnifiedMasteringProfile> = {
  'deep-house': {
    id: 'deep-house',
    name: 'Deep House Adaptive Master',
    targetLufs: MASTERING_QUALITY_POLICY.nominalTargetLufs,
    ceilingDbtp: MASTERING_QUALITY_POLICY.ceilingDbtp,
    subWeightDb: 0.5,
    bassPunchDb: 0.3,
    lowMidCleanDb: -0.3,
    presenceDb: 0.2,
    airShelfDb: 0.2,
    stereoWidthTarget: 36,
    harmonicDrive: 0.08,
    glueRatio: 1.25,
    characterNote:
      'Ortak -14.0 LUFS / -1.2 dBTP politikasıyla sıcak sub-bas derinliğini, 250–500 Hz gövdeyi ve yumuşak kulüp groove dengesini koruyan adaptif master.',
    adaptive: {
      subDeficitTriggerDb: 4.0,
      subExcessTriggerDb: -5.8,
      maxSubCorrectionDb: 0.75,
      kickPunchTriggerDb: 5.5,
      maxKickCorrectionDb: 0.45,
      lowMidMudTriggerDb: 7.3,
      maxLowMidCutDb: 0.5,
      upperDullTriggerDb: 11.2,
      maxPresenceCorrectionDb: 0.35,
      airDullTriggerDb: 14.0,
      maxAirCorrectionDb: 0.4,
      vocalHarshGuardDb: -8.5,
      lowEndMonoCrossoverHz: 115,
    },
  },
  'afro-house': {
    id: 'afro-house',
    name: 'Afro House Adaptive Master',
    targetLufs: MASTERING_QUALITY_POLICY.nominalTargetLufs,
    ceilingDbtp: MASTERING_QUALITY_POLICY.ceilingDbtp,
    subWeightDb: 0.4,
    bassPunchDb: 0.4,
    lowMidCleanDb: -0.3,
    presenceDb: 0.2,
    airShelfDb: 0.2,
    stereoWidthTarget: 38,
    harmonicDrive: 0.08,
    glueRatio: 1.25,
    characterNote:
      'Ortak -14.0 LUFS / -1.2 dBTP politikasıyla perküsyon transientlerini, sıkı kick-bas vuruşunu ve doğal DR değerini koruyan adaptif master.',
    adaptive: {
      subDeficitTriggerDb: 4.6,
      subExcessTriggerDb: -5.2,
      maxSubCorrectionDb: 0.65,
      kickPunchTriggerDb: 4.8,
      maxKickCorrectionDb: 0.5,
      lowMidMudTriggerDb: 7.1,
      maxLowMidCutDb: 0.5,
      upperDullTriggerDb: 11.5,
      maxPresenceCorrectionDb: 0.35,
      airDullTriggerDb: 13.8,
      maxAirCorrectionDb: 0.4,
      vocalHarshGuardDb: -8.0,
      lowEndMonoCrossoverHz: 120,
    },
  },
  'arabic-deep-house': {
    id: 'arabic-deep-house',
    name: 'Arabic Deep House Adaptive Master',
    targetLufs: MASTERING_QUALITY_POLICY.nominalTargetLufs,
    ceilingDbtp: MASTERING_QUALITY_POLICY.ceilingDbtp,
    subWeightDb: 0.5,
    bassPunchDb: 0.3,
    lowMidCleanDb: -0.2,
    presenceDb: 0.2,
    airShelfDb: 0.2,
    stereoWidthTarget: 40,
    harmonicDrive: 0.07,
    glueRatio: 1.2,
    characterNote:
      'Ortak -14.0 LUFS / -1.2 dBTP politikasıyla ud, ney, makamsal orta frekanslar ve etnik vokal doğallığını ezmeden derin sub-bas dengesi sağlayan adaptif master.',
    adaptive: {
      subDeficitTriggerDb: 4.1,
      subExcessTriggerDb: -5.6,
      maxSubCorrectionDb: 0.7,
      kickPunchTriggerDb: 5.5,
      maxKickCorrectionDb: 0.4,
      lowMidMudTriggerDb: 7.8,
      maxLowMidCutDb: 0.45,
      upperDullTriggerDb: 11.8,
      maxPresenceCorrectionDb: 0.3,
      airDullTriggerDb: 14.5,
      maxAirCorrectionDb: 0.35,
      vocalHarshGuardDb: -9.0,
      lowEndMonoCrossoverHz: 115,
    },
  },
  'melodic-house': {
    id: 'melodic-house',
    name: 'Melodic House Adaptive Master',
    targetLufs: MASTERING_QUALITY_POLICY.nominalTargetLufs,
    ceilingDbtp: MASTERING_QUALITY_POLICY.ceilingDbtp,
    subWeightDb: 0.4,
    bassPunchDb: 0.3,
    lowMidCleanDb: -0.3,
    presenceDb: 0.2,
    airShelfDb: 0.3,
    stereoWidthTarget: 42,
    harmonicDrive: 0.07,
    glueRatio: 1.25,
    characterNote:
      'Ortak -14.0 LUFS / -1.2 dBTP politikasıyla geniş synth sahnesini, doğal vokal parlaklığını ve dinamik nefes alanını koruyan şeffaf master.',
    adaptive: {
      subDeficitTriggerDb: 4.5,
      subExcessTriggerDb: -5.5,
      maxSubCorrectionDb: 0.7,
      kickPunchTriggerDb: 5.2,
      maxKickCorrectionDb: 0.45,
      lowMidMudTriggerDb: 7.2,
      maxLowMidCutDb: 0.5,
      upperDullTriggerDb: 10.5,
      maxPresenceCorrectionDb: 0.4,
      airDullTriggerDb: 13.0,
      maxAirCorrectionDb: 0.45,
      vocalHarshGuardDb: -8.5,
      lowEndMonoCrossoverHz: 115,
    },
  },
  'organic-house': {
    id: 'organic-house',
    name: 'Organic House Adaptive Master',
    targetLufs: MASTERING_QUALITY_POLICY.nominalTargetLufs,
    ceilingDbtp: MASTERING_QUALITY_POLICY.ceilingDbtp,
    subWeightDb: 0.3,
    bassPunchDb: 0.2,
    lowMidCleanDb: -0.2,
    presenceDb: 0.2,
    airShelfDb: 0.2,
    stereoWidthTarget: 38,
    harmonicDrive: 0.06,
    glueRatio: 1.2,
    characterNote:
      'Ortak -14.0 LUFS / -1.2 dBTP politikasıyla akustik enstrüman sıcaklığını, yüksek dinamik aralığı ve organik stereo doğallığını koruyan master.',
    adaptive: {
      subDeficitTriggerDb: 5.2,
      subExcessTriggerDb: -5.5,
      maxSubCorrectionDb: 0.6,
      kickPunchTriggerDb: 5.8,
      maxKickCorrectionDb: 0.35,
      lowMidMudTriggerDb: 8.0,
      maxLowMidCutDb: 0.4,
      upperDullTriggerDb: 11.8,
      maxPresenceCorrectionDb: 0.3,
      airDullTriggerDb: 14.2,
      maxAirCorrectionDb: 0.35,
      vocalHarshGuardDb: -9.0,
      lowEndMonoCrossoverHz: 110,
    },
  },
  'unknown-hybrid': {
    id: 'unknown-hybrid',
    name: 'Unknown / Hybrid Transparent Master',
    targetLufs: MASTERING_QUALITY_POLICY.nominalTargetLufs,
    ceilingDbtp: MASTERING_QUALITY_POLICY.ceilingDbtp,
    subWeightDb: 0.2,
    bassPunchDb: 0.2,
    lowMidCleanDb: -0.2,
    presenceDb: 0.2,
    airShelfDb: 0.2,
    stereoWidthTarget: 36,
    harmonicDrive: 0.05,
    glueRatio: 1.15,
    characterNote:
      'Tür kesinleşmediğinde veya hibrit karakterde devreye girer; ortak -14.0 LUFS / -1.2 dBTP sınırlarıyla renklendirmesiz, yalnızca sorun odaklı şeffaf master uygular.',
    adaptive: {
      subDeficitTriggerDb: 5.5,
      subExcessTriggerDb: -6.0,
      maxSubCorrectionDb: 0.55,
      kickPunchTriggerDb: 6.2,
      maxKickCorrectionDb: 0.35,
      lowMidMudTriggerDb: 7.8,
      maxLowMidCutDb: 0.4,
      upperDullTriggerDb: 12.0,
      maxPresenceCorrectionDb: 0.3,
      airDullTriggerDb: 14.5,
      maxAirCorrectionDb: 0.35,
      vocalHarshGuardDb: -9.0,
      lowEndMonoCrossoverHz: 110,
    },
  },
};

export function getMasteringProfile(genre: GenreId): UnifiedMasteringProfile {
  return UNIFIED_MASTERING_PROFILES[genre] ?? UNIFIED_MASTERING_PROFILES['unknown-hybrid'];
}

/**
 * Serializes the exact unified profiles & quality policy as JSON-compatible Python dict data
 * so the desktop Python package uses the exact same targets and quality bounds as the primary engine.
 */
export function buildSharedProfilesSnapshot() {
  return {
    policy: { ...MASTERING_QUALITY_POLICY },
    profiles: Object.fromEntries(
      Object.values(UNIFIED_MASTERING_PROFILES).map((p) => [
        p.id,
        {
          id: p.id,
          name: p.name,
          target_lufs: p.targetLufs,
          ceiling_dbtp: p.ceilingDbtp,
          max_dr_loss: MASTERING_QUALITY_POLICY.maxDrLoss,
          min_phase_correlation: MASTERING_QUALITY_POLICY.minPhaseCorrelation,
          stereo_width_target: p.stereoWidthTarget,
          low_end_mono_hz: p.adaptive.lowEndMonoCrossoverHz,
          sub_deficit_trigger_db: p.adaptive.subDeficitTriggerDb,
          low_mid_mud_trigger_db: p.adaptive.lowMidMudTriggerDb,
        },
      ])
    ),
  };
}
