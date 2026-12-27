import type { ResonancePeak } from './types';

export type ResonanceAuditionMode = 'bypass' | 'solo-band' | 'preview-attenuate';

export interface ResonanceAuditionState {
  /** Strictly defaults to 'bypass' — never applies automatic cutting. */
  mode: ResonanceAuditionMode;
  frequencyHz: number | null;
  qFactor: number;
  previewCutDb: number; // Conservative monitor-only preview cut (-1.5 .. -2.5 dB)
}

export interface ResonanceCharacterAssessment {
  frequencyHz: number;
  excessDb: number;
  qFactor: number;
  musicalZone: string;
  characterRole: string;
  staticCutRisk: string;
  recommendedListeningCheck: string;
  conservativePreviewCutDb: number;
  conservativeQ: number;
  autoCutApplied: false;
}

export function createDefaultResonanceAuditionState(): ResonanceAuditionState {
  return {
    mode: 'bypass',
    frequencyHz: null,
    qFactor: 5.0,
    previewCutDb: -2.0,
  };
}

/**
 * Evaluates a detected spectral resonance peak from a musical-character perspective.
 * Never recommends or triggers automatic blind static notch cutting.
 */
export function assessResonanceCharacter(peak: ResonancePeak): ResonanceCharacterAssessment {
  const hz = Math.round(peak.frequencyHz);
  const safeQ = Number(Math.max(4.0, Math.min(7.0, peak.qFactor || 5.0)).toFixed(1));
  const conservativeCutDb = peak.excessDb >= 13.5 ? -2.2 : peak.excessDb >= 11.5 ? -2.0 : -1.5;

  if (hz < 450) {
    return {
      frequencyHz: hz,
      excessDb: peak.excessDb,
      qFactor: safeQ,
      musicalZone: 'Alt-Orta Gövde / Bas Harmoniği',
      characterRole: 'Bas temeli, gövde sıcaklığı ve kick-bass ağırlığı bu bölgede bulunur.',
      staticCutRisk: 'Kör statik kesim parçanın gövdesini ve sıcaklığını zayıflatabilir.',
      recommendedListeningCheck: 'Önce "Bandı Dinle (Solo)" ile boğukluk mu yoksa müzikal gövde mi olduğunu kulaktan kontrol edin.',
      conservativePreviewCutDb: conservativeCutDb,
      conservativeQ: safeQ,
      autoCutApplied: false,
    };
  }

  if (hz < 1400) {
    return {
      frequencyHz: hz,
      excessDb: peak.excessDb,
      qFactor: safeQ,
      musicalZone: 'Üst-Orta Gövde / Vokal & Enstrüman Formantı (~1 kHz)',
      characterRole: 'Vokal gövdesi, ana synth/ud/piyano motifi ve enstrüman temel enerjisi bu bantta yer alır.',
      staticCutRisk: 'Statik çentik kesimi ana melodinin kimliğini boşaltabilir veya kaydı cansızlaştırabilir.',
      recommendedListeningCheck: 'Önce eşit sesli A/B ve Mono modda kulak yorgunluğu / nazal sertlik olup olmadığını dinleyin; yalnızca sertlik teyit edilirse hafif Dynamic EQ değerlendirin.',
      conservativePreviewCutDb: conservativeCutDb,
      conservativeQ: safeQ,
      autoCutApplied: false,
    };
  }

  if (hz < 3000) {
    return {
      frequencyHz: hz,
      excessDb: peak.excessDb,
      qFactor: safeQ,
      musicalZone: 'Netlik, Artikülasyon & Harmonik Atak (1.4–3.0 kHz)',
      characterRole: 'Vokal anlaşılırlığı, perküsyon atağı ve ana enstrümanların mikste öne çıkma hissi bu bölgededir.',
      staticCutRisk: 'Otomatik kesim parçanın öne çıkışını, canlılığını ve artikülasyonunu matlaştırabilir.',
      recommendedListeningCheck: 'Önce "Hafif Kesim Önizle (-2.0 dB)" ile Bypass arasında kulakla A/B yapın; müzik matlaşıyorsa dokunmadan bırakın.',
      conservativePreviewCutDb: conservativeCutDb,
      conservativeQ: safeQ,
      autoCutApplied: false,
    };
  }

  if (hz < 5500) {
    return {
      frequencyHz: hz,
      excessDb: peak.excessDb,
      qFactor: safeQ,
      musicalZone: 'Üst Varlık / Parlaklık Bölgesi (3.0–5.5 kHz)',
      characterRole: 'Vokal varlığı ve parlak enstrüman harmonikleri bulunur; yüksek ses seviyesinde kulak hassasiyeti yüksektir.',
      staticCutRisk: 'Gereksiz statik kesim enerjiyi düşürür; aşırı sertlik varsa yalnızca eşik kontrollü Dynamic EQ tercih edilmelidir.',
      recommendedListeningCheck: 'Yüksek dinleme ve Dim -12 dB modunda sertlik/çınlama olup olmadığını karşılaştırın.',
      conservativePreviewCutDb: conservativeCutDb,
      conservativeQ: safeQ,
      autoCutApplied: false,
    };
  }

  return {
    frequencyHz: hz,
    excessDb: peak.excessDb,
    qFactor: safeQ,
    musicalZone: 'Sibilans & Üst Parlaklık (5.5 kHz+)',
    characterRole: 'Hi-hat parlaklığı, vokal sibilansı ve hava harmonikleri bu bölgededir.',
    staticCutRisk: 'Statik kesim tiz açıklığı ve hava hissini köreltebilir.',
    recommendedListeningCheck: 'Bandı Solo dinleyip sürekli parlaklık mı yoksa keskin sibilans mı olduğunu doğrulayın.',
    conservativePreviewCutDb: conservativeCutDb,
    conservativeQ: safeQ,
    autoCutApplied: false,
  };
}

/**
 * Builds an explicit user-approved Dynamic EQ staging patch for MasteringControlsState.
 * Clamps attenuation strictly within conservative studio limits (-1.5 .. -2.5 dB).
 */
export function buildUserApprovedDynamicEqPatch(
  frequencyHz: number,
  requestedCutDb: number
): {
  bypass: false;
  freqHz: number;
  q: number;
  maxCutDb: number;
  thresholdDb: number;
} {
  const safeFreq = Math.max(120, Math.min(12000, Math.round(frequencyHz)));
  const clampedCut = Number(Math.max(1.0, Math.min(3.0, Math.abs(requestedCutDb))).toFixed(1));
  return {
    bypass: false,
    freqHz: safeFreq,
    q: 5.0,
    maxCutDb: clampedCut,
    thresholdDb: -16,
  };
}
