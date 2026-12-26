import { clamp } from './fft';
import type { AnalysisReport, FrequencyBandsDb, ReferenceComparison } from './types';

/**
 * Compares target track against a reference track without blindly copying the reference.
 * Clamps all EQ corrections to ±3.5 dB scaled by user matchStrengthPct so the target's musical identity stays intact.
 */
export function compareWithReference(
  target: AnalysisReport,
  reference: AnalysisReport,
  referenceName: string,
  matchStrengthPct = 55
): ReferenceComparison {
  const strength = clamp(matchStrengthPct / 100, 0.15, 0.85);

  // Normalize each track's bands relative to its own average band energy so comparison is loudness-independent
  const meanOf = (b: FrequencyBandsDb) =>
    (b.sub + b.bass + b.lowMid + b.mid + b.upperMid + b.high) / 6;

  const tMean = meanOf(target.bands);
  const rMean = meanOf(reference.bands);

  const relDelta = (rVal: number, tVal: number) =>
    Number(((rVal - rMean) - (tVal - tMean)).toFixed(2));

  const bandDeltasDb: FrequencyBandsDb = {
    sub: relDelta(reference.bands.sub, target.bands.sub),
    bass: relDelta(reference.bands.bass, target.bands.bass),
    lowMid: relDelta(reference.bands.lowMid, target.bands.lowMid),
    mid: relDelta(reference.bands.mid, target.bands.mid),
    upperMid: relDelta(reference.bands.upperMid, target.bands.upperMid),
    high: relDelta(reference.bands.high, target.bands.high),
  };

  const clampCorr = (delta: number) => Number(clamp(delta * strength * 0.55, -3.5, 3.5).toFixed(2));

  const clampedCorrectionsDb: FrequencyBandsDb = {
    sub: clampCorr(bandDeltasDb.sub),
    bass: clampCorr(bandDeltasDb.bass),
    lowMid: clampCorr(bandDeltasDb.lowMid),
    mid: clampCorr(bandDeltasDb.mid),
    upperMid: clampCorr(bandDeltasDb.upperMid),
    high: clampCorr(bandDeltasDb.high),
  };

  const lufsDelta = Number((reference.integratedLufs - target.integratedLufs).toFixed(2));
  const dynamicRangeDelta = Number((reference.dynamicRangeDr - target.dynamicRangeDr).toFixed(2));
  const stereoWidthDelta = Number((reference.stereoWidth - target.stereoWidth).toFixed(1));
  const bassEnergyDelta = Number(((bandDeltasDb.sub + bandDeltasDb.bass) / 2).toFixed(2));
  const midEnergyDelta = Number(((bandDeltasDb.lowMid + bandDeltasDb.mid) / 2).toFixed(2));
  const highEnergyDelta = Number(((bandDeltasDb.upperMid + bandDeltasDb.high) / 2).toFixed(2));

  const directions: string[] = [];
  if (Math.abs(bassEnergyDelta) > 1.2) {
    directions.push(bassEnergyDelta > 0 ? 'bas ağırlığı hafifçe desteklenecek' : 'bas yoğunluğu hafifçe sıkılaştırılacak');
  }
  if (Math.abs(midEnergyDelta) > 1.2) {
    directions.push(midEnergyDelta > 0 ? 'orta bant netliği öne alınacak' : 'alt-orta birikimi sadeleştirilecek');
  }
  if (Math.abs(highEnergyDelta) > 1.2) {
    directions.push(highEnergyDelta > 0 ? 'üst frekans havası açılacak' : 'üst parlaklık yumuşatılacak');
  }

  const summary =
    directions.length > 0
      ? `Referans karşılaştırması (%${Math.round(strength * 100)} etki, ±3.5 dB sınır): ${directions.join(', ')}.`
      : 'Hedef parça referansın tonal profiline zaten çok yakın; yalnızca ince mastering cilası uygulanacak.';

  return {
    referenceName,
    referenceBands: reference.bands,
    targetBands: target.bands,
    bandDeltasDb,
    clampedCorrectionsDb,
    lufsDelta,
    dynamicRangeDelta,
    stereoWidthDelta,
    bassEnergyDelta,
    midEnergyDelta,
    highEnergyDelta,
    matchStrengthPct: Math.round(strength * 100),
    summary,
  };
}
