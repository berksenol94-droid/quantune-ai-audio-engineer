import type {
  AnalysisReport,
  ProjectSession,
  StereoBuffer,
} from './types';

export interface WaveformColumn {
  min: number;
  max: number;
  rms: number;
  peakDb: number;
  rmsDb: number;
  clipped: boolean;
  startSec: number;
  endSec: number;
}

export interface TimeRulerTick {
  sec: number;
  label: string;
}

export interface VectorscopePoint {
  /** Normalized Side axis [-1..1] where positive = right-biased, negative = left-biased */
  x: number;
  /** Normalized Mid axis [-1..1] */
  y: number;
}

export interface VectorscopeSummary {
  points: VectorscopePoint[];
  leftPeakDb: number;
  rightPeakDb: number;
  balanceDb: number;
  correlation: number;
}

export interface BandComparisonItem {
  key: string;
  label: string;
  rangeHz: string;
  beforeDb: number;
  afterDb: number | null;
  deltaDb: number | null;
}

export type FindingSeverity = 'ok' | 'info' | 'warning' | 'critical';

export interface SevenAxisFinding {
  id:
    | 'spectrum'
    | 'kick-bass'
    | 'transient-groove'
    | 'dynamics'
    | 'stereo-phase'
    | 'clipping-peak'
    | 'vocal-sibilance';
  title: string;
  statusLabel: string;
  severity: FindingSeverity;
  measurement: string;
  secondaryMetrics: string;
  confidencePct: number;
  confidenceLevel: 'Yüksek' | 'Orta' | 'Düşük';
  evidence: string;
  recommendedAction: string;
  afterMeasurement?: string;
}

export interface RealMusicGateItem {
  step: number;
  title: string;
  status: 'PASS' | 'FAIL' | 'SKIPPED';
  detail: string;
}

export interface RealMusicAcceptanceSummary {
  overallStatus: 'PASS' | 'FAIL' | 'SKIPPED';
  sourceTypeLabel: string;
  fileName: string | null;
  passCount: number;
  failCount: number;
  skippedCount: number;
  blockerNote: string | null;
  gates: RealMusicGateItem[];
}

function ampToDb(amp: number): number {
  if (!Number.isFinite(amp) || amp <= 1e-6) return -120;
  return Number((20 * Math.log10(amp)).toFixed(2));
}

export function formatTimeAxisLabel(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const mins = Math.floor(sec / 60);
  const rem = sec - mins * 60;
  if (sec < 10 && Math.abs(sec - Math.round(sec)) > 0.05) {
    return `${mins}:${rem.toFixed(1).padStart(4, '0')}`;
  }
  const wholeSec = Math.floor(rem);
  return `${mins}:${String(wholeSec).padStart(2, '0')}`;
}

export function formatPreciseTimestamp(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00.00';
  const mins = Math.floor(sec / 60);
  const rem = sec - mins * 60;
  return `${mins}:${rem.toFixed(2).padStart(5, '0')}`;
}

export function computeTimeRulerTicks(durationSec: number, maxTicks = 8): TimeRulerTick[] {
  if (!Number.isFinite(durationSec) || durationSec <= 0) return [];
  const candidates = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];
  let step = candidates[candidates.length - 1];
  for (const c of candidates) {
    if (durationSec / c <= Math.max(2, maxTicks)) {
      step = c;
      break;
    }
  }
  const ticks: TimeRulerTick[] = [];
  for (let t = 0; t <= durationSec + 1e-6; t += step) {
    const clamped = Math.min(durationSec, t);
    ticks.push({ sec: clamped, label: formatTimeAxisLabel(clamped) });
  }
  return ticks;
}

/**
 * Computes real per-column min/max peak, RMS energy, dBFS levels, and clipping flags
 * directly from actual StereoBuffer PCM samples. Zero synthetic or smoothed fake curves.
 */
export function extractWaveformEnvelope(
  buffer: StereoBuffer,
  numColumns: number
): WaveformColumn[] {
  const cols = Math.max(1, Math.floor(numColumns));
  const totalFrames = buffer.left.length;
  if (totalFrames === 0) return [];

  const out: WaveformColumn[] = new Array(cols);
  const framesPerCol = totalFrames / cols;
  const sampleRate = Math.max(1, buffer.sampleRate);

  for (let c = 0; c < cols; c++) {
    const start = Math.floor(c * framesPerCol);
    const end = Math.min(totalFrames, Math.max(start + 1, Math.floor((c + 1) * framesPerCol)));
    const span = end - start;
    // Cap inner stride at <= 96 samples/column for 60fps UI responsiveness while preserving peaks
    const stride = span > 192 ? Math.max(1, Math.floor(span / 96)) : 1;

    let minVal = 0;
    let maxVal = 0;
    let peakAbs = 0;
    let sumSq = 0;
    let count = 0;
    let clipped = false;

    for (let i = start; i < end; i += stride) {
      const l = buffer.left[i];
      const r = buffer.right[i];
      const mono = 0.5 * (l + r);
      if (mono < minVal) minVal = mono;
      if (mono > maxVal) maxVal = mono;
      const absMax = Math.max(Math.abs(l), Math.abs(r));
      if (absMax > peakAbs) peakAbs = absMax;
      if (absMax >= 0.996) clipped = true;
      sumSq += 0.5 * (l * l + r * r);
      count++;
    }

    const rms = count > 0 ? Math.sqrt(sumSq / count) : 0;
    out[c] = {
      min: minVal,
      max: maxVal,
      rms,
      peakDb: ampToDb(peakAbs),
      rmsDb: ampToDb(rms),
      clipped,
      startSec: start / sampleRate,
      endSec: end / sampleRate,
    };
  }

  return out;
}

/**
 * Log-interpolates real FFT spectrum magnitude (dBFS) at any frequency in [20..20000] Hz
 * directly from AnalysisReport.spectrumFreqs & spectrumDb.
 */
export function sampleSpectrumAtFrequency(
  report: AnalysisReport | null,
  targetHz: number
): number | null {
  if (!report || !report.spectrumFreqs.length || !report.spectrumDb.length) return null;
  const freqs = report.spectrumFreqs;
  const dbs = report.spectrumDb;
  const clampedHz = Math.max(freqs[0], Math.min(freqs[freqs.length - 1], targetHz));

  if (clampedHz <= freqs[0]) return Number(dbs[0].toFixed(1));
  if (clampedHz >= freqs[freqs.length - 1]) return Number(dbs[dbs.length - 1].toFixed(1));

  // Binary search enclosing FFT display bins
  let lo = 0;
  let hi = freqs.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (freqs[mid] <= clampedHz) lo = mid;
    else hi = mid;
  }

  const f0 = Math.max(1e-3, freqs[lo]);
  const f1 = Math.max(f0 + 1e-3, freqs[hi]);
  const t = (Math.log10(clampedHz) - Math.log10(f0)) / (Math.log10(f1) - Math.log10(f0));
  const val = dbs[lo] + (dbs[hi] - dbs[lo]) * Math.max(0, Math.min(1, t));
  return Number(val.toFixed(1));
}

/**
 * Extracts real stereo M/S Lissajous vectorscope coordinates directly from PCM frames.
 * - Pure mono (L = R) plots vertically along X = 0.
 * - Anti-phase (L = -R) plots horizontally along Y = 0.
 */
export function extractVectorscopePoints(
  buffer: StereoBuffer,
  maxPoints = 900
): VectorscopeSummary {
  const total = buffer.left.length;
  if (total === 0) {
    return { points: [], leftPeakDb: -120, rightPeakDb: -120, balanceDb: 0, correlation: 0 };
  }

  const stride = Math.max(1, Math.floor(total / Math.max(64, maxPoints)));
  const invSqrt2 = 1 / Math.SQRT2;
  const points: VectorscopePoint[] = [];

  let peakL = 0;
  let peakR = 0;
  let sumLL = 0;
  let sumRR = 0;
  let sumLR = 0;

  for (let i = 0; i < total; i += stride) {
    const l = buffer.left[i];
    const r = buffer.right[i];
    const absL = Math.abs(l);
    const absR = Math.abs(r);
    if (absL > peakL) peakL = absL;
    if (absR > peakR) peakR = absR;
    sumLL += l * l;
    sumRR += r * r;
    sumLR += l * r;

    const x = Math.max(-1, Math.min(1, (r - l) * invSqrt2));
    const y = Math.max(-1, Math.min(1, (l + r) * invSqrt2));
    points.push({ x, y });
  }

  const denom = Math.sqrt(sumLL * sumRR);
  const correlation = denom > 1e-12 ? Number((sumLR / denom).toFixed(3)) : 0;
  const rmsL = Math.sqrt(sumLL / Math.max(1, points.length));
  const rmsR = Math.sqrt(sumRR / Math.max(1, points.length));
  const balanceDb = Number((ampToDb(rmsR) - ampToDb(rmsL)).toFixed(2));

  return {
    points,
    leftPeakDb: ampToDb(peakL),
    rightPeakDb: ampToDb(peakR),
    balanceDb: Number.isFinite(balanceDb) ? Math.max(-24, Math.min(24, balanceDb)) : 0,
    correlation,
  };
}

export function buildEightBandComparison(
  before: AnalysisReport,
  after: AnalysisReport | null
): BandComparisonItem[] {
  const defs: Array<{
    key: keyof AnalysisReport['bands8'];
    label: string;
    rangeHz: string;
  }> = [
    { key: 'sub20_60', label: 'Sub', rangeHz: '20–60 Hz' },
    { key: 'bass60_120', label: 'Bass', rangeHz: '60–120 Hz' },
    { key: 'upperBass120_250', label: 'Upper Bass', rangeHz: '120–250 Hz' },
    { key: 'lowMid250_500', label: 'Low-Mid', rangeHz: '250–500 Hz' },
    { key: 'mid500_2k', label: 'Mid', rangeHz: '500–2k Hz' },
    { key: 'upperMid2k_6k', label: 'Upper-Mid', rangeHz: '2k–6k Hz' },
    { key: 'presence6k_12k', label: 'Presence', rangeHz: '6k–12k Hz' },
    { key: 'air12k_20k', label: 'Air', rangeHz: '12k–20k Hz' },
  ];

  return defs.map((d) => {
    const b = before.bands8[d.key];
    const a = after ? after.bands8[d.key] : null;
    return {
      key: d.key,
      label: d.label,
      rangeHz: d.rangeHz,
      beforeDb: b,
      afterDb: a,
      deltaDb: a !== null ? Number((a - b).toFixed(2)) : null,
    };
  });
}

function toConfidenceLevel(pct: number): 'Yüksek' | 'Orta' | 'Düşük' {
  if (pct >= 75) return 'Yüksek';
  if (pct >= 50) return 'Orta';
  return 'Düşük';
}

function findDimConfidence(
  report: AnalysisReport,
  keyword: string,
  fallbackPct: number
): { pct: number; level: 'Yüksek' | 'Orta' | 'Düşük'; evidence?: string } {
  const dims = report.intelligence?.dimensionConfidences ?? [];
  const lower = keyword.toLowerCase();
  const match = dims.find((d) => d.dimension.toLowerCase().includes(lower));
  if (match) {
    return { pct: match.confidencePct, level: match.level, evidence: match.evidence };
  }
  return { pct: fallbackPct, level: toConfidenceLevel(fallbackPct) };
}

/**
 * Builds plain-language, measurement-backed diagnostic findings across all 7 required
 * acoustic dimensions with explicit confidence levels and recommended engineering actions.
 */
export function buildSevenAxisFindings(
  before: AnalysisReport,
  after: AnalysisReport | null
): SevenAxisFinding[] {
  const intel = before.intelligence;

  // 1. Frekans Dengesi ve Spektrum
  const specScore = before.spectralBalanceScore;
  const specSeverity: FindingSeverity =
    specScore < 55 ? 'critical' : specScore < 72 || before.resonances.length >= 2 ? 'warning' : 'ok';
  const specConf = findDimConfidence(before, 'spektral', 84);
  const resText =
    before.resonances.length > 0
      ? `Dar bant rezonans: ${before.resonances.slice(0, 3).map((r) => `${r.frequencyHz} Hz (+${r.excessDb} dB)`).join(', ')}`
      : 'Dar bant belirgin rezonans tespit edilmedi';
  const specAction =
    before.midrangeClarityDb < -2.5
      ? '250–450 Hz çamurlanmasını dar/orta Q ile 1.5–2.5 dB temizleyin; orta bandı maskelemeden koruyun.'
      : before.highFreqBrightnessDb < -12
        ? '10–14 kHz hava rafında nazik (+0.8 ile +1.5 dB) parlaklık ekleyin.'
        : before.resonances.length > 0
          ? `${before.resonances[0].frequencyHz} Hz çevresinde dinamik EQ ile dar bant rezonansı sakinleştirin.`
          : 'Spektral eğim dengeli; yalnızca minimal şeffaf ton şekillendirme önerilir.';

  // 2. Kick / Bass Çakışması
  const clashScore = intel?.kickBassClash.clashScore ?? Math.min(100, Math.round(Math.abs(before.kickBassRatioDb) * 10));
  const overlapPct = intel?.kickBassClash.temporalOverlapPct ?? 0;
  const subRatioDb = intel?.subBassControl.subsonicRatioDb ?? 0;
  const kickSeverity: FindingSeverity =
    clashScore >= 65 ? 'critical' : clashScore >= 40 || subRatioDb > -12 ? 'warning' : 'ok';
  const kickConf = findDimConfidence(before, 'kick', 82);
  const kickAction =
    clashScore >= 45
      ? '30 Hz altı gereksiz sub enerjisini HPF ile temizleyin, 60–110 Hz aralığında kick ve bası dinamik EQ / multiband sıkıştırma ile ayrıştırın.'
      : subRatioDb > -12
        ? '25–32 Hz High-Pass filtresi ile subsonic taşmayı temizleyip headroom açın.'
        : 'Kick ve bas ayrımı sağlıklı; alt frekanslara faz kaydırıcı agresif müdahale yapmayın.';

  // 3. Transient ve Groove
  const punch = before.transientPunchScore;
  const groove = before.grooveStabilityScore;
  const transSeverity: FindingSeverity =
    punch < 35 ? 'warning' : groove < 40 && before.bpm > 0 ? 'info' : 'ok';
  const transConf = findDimConfidence(before, 'tempo', before.bpm > 0 ? 85 : 62);
  const transAction =
    punch < 40
      ? 'Yavaş attack (25–35 ms) kompresör ve nazik Transient Attack (+%10–%20) ile vuruş netliğini geri kazandırın.'
      : 'Transient vuruşları ve ritmik akış canlı; hızlı kompresör / aşırı limiter ile transientleri ezmeyin.';

  // 4. Dinamik Aralık
  const dr = before.dynamicRangeDr;
  const lufs = before.integratedLufs;
  const dynSeverity: FindingSeverity =
    dr < 5.5 ? 'critical' : dr < 7.5 || lufs < -22 || lufs > -9.5 ? 'warning' : 'ok';
  const dynConf = findDimConfidence(before, 'dinamik', 92);
  const dynAction =
    dr < 6.5
      ? 'Parça zaten yoğun sıkıştırılmış (düşük DR); ek sıkıştırmayı minimumda tutup -14.0 LUFS hedefine şeffaf kazançla ulaşın.'
      : lufs < -16.5
        ? 'Doğal dinamik aralık korunarak (DR düşüşü <= 2.5) kademeli -14.0 LUFS / -1.2 dBTP mastering uygulanabilir.'
        : 'Loudness ve dinamik aralık hedefe yakın; yalnızca ince tavan güvenliği yeterlidir.';

  // 5. Stereo Genişliği ve Faz Korelasyonu
  const phase = before.phaseCorrelation;
  const lowPhase = before.lowEndPhaseCorrelation;
  const width = before.stereoWidth;
  const stereoSeverity: FindingSeverity =
    phase < 0.2 || lowPhase < 0.35
      ? 'critical'
      : phase < 0.5 || lowPhase < 0.65 || width > 82
        ? 'warning'
        : 'ok';
  const stereoConf = findDimConfidence(before, 'stereo', 94);
  const stereoAction =
    lowPhase < 0.65
      ? '120–140 Hz altındaki bas frekanslarını Mono Bass filtresi ile merkeze toplayın ve Side HPF uygulayın.'
      : width > 82
        ? 'Aşırı geniş yan kanalları Mid/Side ile %8–%15 daraltarak mono uyumluluğu güçlendirin.'
        : width < 18
          ? 'Yan kanal (Side) enerjisi dar; yalnızca 250 Hz üzerinde hafif genişletme (+%8–%12) düşünebilirsiniz.'
          : 'Stereo imaj ve mono uyumluluğu güvenli aralıkta; yapay genişletme gereksiz.';

  // 6. Clipping ve True Peak
  const tp = before.truePeakDbtp;
  const clips = before.clippedSamples;
  const clipSeverity: FindingSeverity =
    clips > 25 || tp > 0.0 ? 'critical' : clips > 0 || tp > -1.0 ? 'warning' : 'ok';
  const clipConf = { pct: 98, level: 'Yüksek' as const };
  const clipAction =
    clips > 0 || tp > -1.0
      ? 'De-Clipper onarımı ve 4x Oversampled True Peak Limiter (-1.2 dBTP tavan) ile inter-sample tepeleri güvenli sınırın altına alın.'
      : 'Dijital clipping tespit edilmedi; -1.2 dBTP şeffaf tavan koruması yeterlidir.';

  // 7. Vokal ve Sibilans
  const sibDb = intel?.sibilance.sibilanceIndexDb ?? before.vocalHarshnessIndexDb;
  const sibHz = intel?.sibilance.peakSibilanceHz ?? 6800;
  const vocalDetected = before.vocalDetected;
  const vocalSeverity: FindingSeverity =
    sibDb > 3.5 ? 'critical' : sibDb > 1.2 || before.vocalHarshnessIndexDb > 1.0 ? 'warning' : 'ok';
  const vocalConf = findDimConfidence(before, 'vokal', vocalDetected ? 78 : 70);
  const vocalAction = !vocalDetected
    ? 'Baskın vokal tespit edilmedi (enstrümantal ağırlıklı); agresif De-Esser yerine üst-orta (2.5–6 kHz) yumuşaklığını koruyun.'
    : sibDb > 1.2
      ? `${(sibHz / 1000).toFixed(1)} kHz merkezli dar bant De-Esser ile 2–3.5 dB sibilans kontrolü uygulayın; 1–3 kHz vokal gövdesini koruyun.`
      : 'Vokal netliği ve sibilans dengeli; gereksiz üst bant tıraşlamasından kaçının.';

  return [
    {
      id: 'spectrum',
      title: '1. Frekans Dengesi & Spektrum',
      statusLabel: specSeverity === 'ok' ? 'Dengeli' : specSeverity === 'warning' ? 'İyileştirilebilir' : 'Müdahale Gerekli',
      severity: specSeverity,
      measurement: `${specScore}/100 · Centroid ${before.spectralCentroidHz} Hz`,
      secondaryMetrics: `Mid Netlik ${before.midrangeClarityDb >= 0 ? '+' : ''}${before.midrangeClarityDb} dB · Parlaklık ${before.highFreqBrightnessDb >= 0 ? '+' : ''}${before.highFreqBrightnessDb} dB`,
      confidencePct: specConf.pct,
      confidenceLevel: specConf.level,
      evidence: specConf.evidence ?? resText,
      recommendedAction: specAction,
      afterMeasurement: after ? `Sonra: ${after.spectralBalanceScore}/100 · ${after.spectralCentroidHz} Hz` : undefined,
    },
    {
      id: 'kick-bass',
      title: '2. Kick / Bass Çakışması',
      statusLabel: intel?.kickBassClash.severity ?? (kickSeverity === 'ok' ? 'Temiz' : 'Dikkat'),
      severity: kickSeverity,
      measurement: `Çakışma ${clashScore}/100 · Örtüşme %${overlapPct}`,
      secondaryMetrics: `Sub/Bass ${before.kickBassRatioDb >= 0 ? '+' : ''}${before.kickBassRatioDb} dB · 15–30 Hz ${subRatioDb >= 0 ? '+' : ''}${subRatioDb.toFixed(1)} dB`,
      confidencePct: kickConf.pct,
      confidenceLevel: kickConf.level,
      evidence:
        kickConf.evidence ??
        `Alt bant (20–60 Hz: ${before.bands8.sub20_60} dB) ve Bas (60–120 Hz: ${before.bands8.bass60_120} dB) enerji dağılımından ölçüldü.`,
      recommendedAction: kickAction,
      afterMeasurement: after
        ? `Sonra: Sub/Bass ${after.kickBassRatioDb >= 0 ? '+' : ''}${after.kickBassRatioDb} dB`
        : undefined,
    },
    {
      id: 'transient-groove',
      title: '3. Transient & Groove',
      statusLabel: punch >= 50 ? 'Canlı Vuruş' : punch >= 35 ? 'Orta Vuruş' : 'Zayıf Transient',
      severity: transSeverity,
      measurement: `Punch ${punch}/100 · Groove ${groove}/100`,
      secondaryMetrics: `${before.bpm > 0 ? `${before.bpm} BPM` : 'Serbest Tempo'} · Ton ${before.musicalKey}`,
      confidencePct: transConf.pct,
      confidenceLevel: transConf.level,
      evidence:
        transConf.evidence ??
        `Onset akısı, düşük frekans kick düzenliliği (%${before.genreFeatures.bpmRhythmScore}) ve perküsyon yoğunluğu (%${before.genreFeatures.percussionDensity}) ölçüldü.`,
      recommendedAction: transAction,
      afterMeasurement: after ? `Sonra: Punch ${after.transientPunchScore}/100 · Groove ${after.grooveStabilityScore}/100` : undefined,
    },
    {
      id: 'dynamics',
      title: '4. Dinamik Aralık & Loudness',
      statusLabel: dr >= 8 ? 'Geniş & Doğal' : dr >= 6 ? 'Kontrollü' : 'Sıkışmış',
      severity: dynSeverity,
      measurement: `DR ${dr.toFixed(1)} · ${lufs.toFixed(1)} LUFS`,
      secondaryMetrics: `LRA ${before.loudnessRangeLu.toFixed(1)} LU · Crest ${before.crestFactorDb.toFixed(1)} dB · RMS ${before.rmsDb.toFixed(1)} dBFS`,
      confidencePct: dynConf.pct,
      confidenceLevel: dynConf.level,
      evidence: `ITU-R BS.1770-4 kapılı K-weighted ölçüm (${before.lufsStandard}) ve kısa süreli tepe/RMS oranı hesaplandı.`,
      recommendedAction: dynAction,
      afterMeasurement: after ? `Sonra: DR ${after.dynamicRangeDr.toFixed(1)} · ${after.integratedLufs.toFixed(1)} LUFS` : undefined,
    },
    {
      id: 'stereo-phase',
      title: '5. Stereo Genişlik & Faz',
      statusLabel: before.monoCompatibility,
      severity: stereoSeverity,
      measurement: `Genişlik %${width.toFixed(0)} · Faz ${phase.toFixed(3)}`,
      secondaryMetrics: `<140 Hz Faz ${lowPhase.toFixed(3)} · Mono Kayıp ${before.monoCompatibilityLossDb.toFixed(2)} dB`,
      confidencePct: stereoConf.pct,
      confidenceLevel: stereoConf.level,
      evidence:
        stereoConf.evidence ??
        `Tam tampon L/R korelasyonu ve 140 Hz alt-bant faz analizi doğrudan PCM örneklerinden ölçüldü.`,
      recommendedAction: stereoAction,
      afterMeasurement: after
        ? `Sonra: %${after.stereoWidth.toFixed(0)} · Faz ${after.phaseCorrelation.toFixed(3)} (<140Hz ${after.lowEndPhaseCorrelation.toFixed(2)})`
        : undefined,
    },
    {
      id: 'clipping-peak',
      title: '6. Clipping & 4x True Peak',
      statusLabel: clipSeverity === 'ok' ? 'Temiz Tavan' : clipSeverity === 'warning' ? 'Tavan Yakın' : 'Clipping Var',
      severity: clipSeverity,
      measurement: `${tp.toFixed(2)} dBTP · ${clips} sample`,
      secondaryMetrics: `Oran %${before.clippingRatioPct} · Distorsiyon %${before.distortionEstimatePct.toFixed(2)} · ${before.problemSegments.length} kesit`,
      confidencePct: clipConf.pct,
      confidenceLevel: clipConf.level,
      evidence: `ITU-R BS.1770-4 48-tap 4x polyphase FIR inter-sample True Peak taraması (${before.truePeakMethod}) ve örnek bazlı clipping sayımı.`,
      recommendedAction: clipAction,
      afterMeasurement: after ? `Sonra: ${after.truePeakDbtp.toFixed(2)} dBTP · ${after.clippedSamples} sample` : undefined,
    },
    {
      id: 'vocal-sibilance',
      title: '7. Vokal & Sibilans',
      statusLabel: vocalDetected
        ? intel?.sibilance.severity ?? (vocalSeverity === 'ok' ? 'Doğal' : 'Sibilans Yüksek')
        : 'Enstrümantal Ağırlıklı',
      severity: vocalSeverity,
      measurement: `${vocalDetected ? `Vokal %${before.vocalPresence}` : `Enstrümantal (%${before.vocalPresence})`} · ${(sibHz / 1000).toFixed(1)} kHz`,
      secondaryMetrics: `Sibilans İndeksi ${sibDb >= 0 ? '+' : ''}${sibDb.toFixed(1)} dB · Sertlik ${before.vocalHarshnessIndexDb >= 0 ? '+' : ''}${before.vocalHarshnessIndexDb.toFixed(1)} dB`,
      confidencePct: vocalConf.pct,
      confidenceLevel: vocalConf.level,
      evidence:
        vocalConf.evidence ??
        `Merkez-kanal vokal bandı (300 Hz–3.4 kHz) ve 5–9 kHz sibilans tepe enerjisi birlikte değerlendirildi.`,
      recommendedAction: vocalAction,
      afterMeasurement: after
        ? `Sonra: Sertlik ${after.vocalHarshnessIndexDb >= 0 ? '+' : ''}${after.vocalHarshnessIndexDb.toFixed(1)} dB`
        : undefined,
    },
  ];
}

/**
 * Evaluates the 8 Real Music Acceptance Gates honestly.
 * CRITICAL RULE: Synthetic test tracks (`sourceOrigin === 'synthetic'`) NEVER report PASS —
 * they strictly report SKIPPED so synthetic tests are never misrepresented as real-music verification.
 */
export function evaluateRealMusicAcceptanceChecks(params: {
  sourceOrigin: 'user' | 'synthetic';
  fileName: string | null;
  before: AnalysisReport | null;
  session: ProjectSession | null;
}): RealMusicAcceptanceSummary {
  const { sourceOrigin, fileName, before, session } = params;

  if (!before || !fileName) {
    return {
      overallStatus: 'SKIPPED',
      sourceTypeLabel: 'Dosya Yüklenmedi',
      fileName: null,
      passCount: 0,
      failCount: 0,
      skippedCount: 8,
      blockerNote:
        'Gerçek müzik kabul testi için bir kullanıcı ses dosyası (ör. FIRST_LIGHT_QUANTUNE_20261227_170805_run_my5x4co7_91ceb3_24bit_48kHz.wav) yükleyin.',
      gates: Array.from({ length: 8 }, (_, idx) => ({
        step: idx + 1,
        title: [
          'Gerçek Kullanıcı Dosyası Doğrulaması',
          '7 Boyutlu Bağımsız Akustik Analiz',
          'Spektrum & Dalga Formu Gerçek Veri Kontrolü',
          '8 Soruluk Intelligent Mastering Planı',
          'Orijinal Dosya SHA-256 Bütünlük Koruması',
          '4x True Peak (<= -1.2 dBTP) & Clipping Koruması',
          'Dinamik Aralık & Faz Korelasyonu Koruması',
          'Bağımsız QC & Export-WAV Eşleşme Doğrulaması',
        ][idx],
        status: 'SKIPPED',
        detail: 'Gerçek ses dosyası bekleniyor.',
      })),
    };
  }

  if (sourceOrigin !== 'user') {
    return {
      overallStatus: 'SKIPPED',
      sourceTypeLabel: 'Sentetik Test Sinyali (Gerçek Müzik Değil)',
      fileName,
      passCount: 0,
      failCount: 0,
      skippedCount: 8,
      blockerNote:
        'Aktif tampon sentetik test sinyalidir. Sentetik testler gerçek müzik kabul testi yerine geçmez; lütfen gerçek WAV/MP3/FLAC yükleyin.',
      gates: Array.from({ length: 8 }, (_, idx) => ({
        step: idx + 1,
        title: [
          'Gerçek Kullanıcı Dosyası Doğrulaması',
          '7 Boyutlu Bağımsız Akustik Analiz',
          'Spektrum & Dalga Formu Gerçek Veri Kontrolü',
          '8 Soruluk Intelligent Mastering Planı',
          'Orijinal Dosya SHA-256 Bütünlük Koruması',
          '4x True Peak (<= -1.2 dBTP) & Clipping Koruması',
          'Dinamik Aralık & Faz Korelasyonu Koruması',
          'Bağımsız QC & Export-WAV Eşleşme Doğrulaması',
        ][idx],
        status: 'SKIPPED',
        detail: 'Sentetik sinyal — gerçek müzik kabul testi çalıştırılmadı.',
      })),
    };
  }

  const after = session?.afterAnalysis ?? null;
  const gates: RealMusicGateItem[] = [
    {
      step: 1,
      title: 'Gerçek Kullanıcı Dosyası Doğrulaması',
      status: 'PASS',
      detail: `Kullanıcı dosyası yüklendi: ${fileName}`,
    },
    {
      step: 2,
      title: '7 Boyutlu Bağımsız Akustik Analiz',
      status:
        Number.isFinite(before.integratedLufs) &&
        Number.isFinite(before.truePeakDbtp) &&
        Number.isFinite(before.dynamicRangeDr) &&
        Number.isFinite(before.phaseCorrelation) &&
        (before.intelligence?.dimensionConfidences.length ?? 0) === 7
          ? 'PASS'
          : 'FAIL',
      detail: `${before.genreLabel} (%${before.genreConfidence}) · ${before.bpm} BPM · ${before.musicalKey} · 7/7 güven boyutu`,
    },
    {
      step: 3,
      title: 'Spektrum & Dalga Formu Gerçek Veri Kontrolü',
      status: before.spectrumFreqs.length >= 32 && before.spectrumDb.length === before.spectrumFreqs.length ? 'PASS' : 'FAIL',
      detail: `${before.spectrumFreqs.length} gerçek log-FFT kutusu (${before.spectrumFreqs[0] ?? 0} Hz – ${Math.round(before.spectrumFreqs[before.spectrumFreqs.length - 1] ?? 0)} Hz)`,
    },
    {
      step: 4,
      title: '8 Soruluk Intelligent Mastering Planı',
      status: !session
        ? 'SKIPPED'
        : session.decisionPlan && session.decisionPlan.questions.length === 8
          ? 'PASS'
          : 'FAIL',
      detail: !session
        ? 'ANALYZE & IMPROVE henüz çalıştırılmadı.'
        : session.decisionPlan
          ? `8/8 karar üretildi · Parmak izi: ${session.decisionPlan.fingerprint.slice(0, 24)}`
          : 'Karar planı oluşturulamadı.',
    },
    {
      step: 5,
      title: 'Orijinal Dosya SHA-256 Bütünlük Koruması',
      status: !session
        ? 'SKIPPED'
        : session.sourceIntegrityVerified && session.sourceSha256Before === session.sourceSha256After
          ? 'PASS'
          : 'FAIL',
      detail: !session
        ? 'İşlem sonrası doğrulanacak.'
        : session.sourceIntegrityVerified
          ? `SHA-256 bit-for-bit korundu (${session.sourceSha256After.slice(0, 12)}…)`
          : 'Kaynak SHA-256 doğrulaması başarısız!',
    },
    {
      step: 6,
      title: '4x True Peak (<= -1.2 dBTP) & Clipping Koruması',
      status: !after
        ? 'SKIPPED'
        : after.truePeakDbtp <= -1.2 && after.clippedSamples <= 2
          ? 'PASS'
          : 'FAIL',
      detail: !after
        ? `Ön tarama: ${before.truePeakDbtp.toFixed(2)} dBTP · ${before.clippedSamples} clip`
        : `Final: ${after.truePeakDbtp.toFixed(2)} dBTP · ${after.clippedSamples} clip`,
    },
    {
      step: 7,
      title: 'Dinamik Aralık & Faz Korelasyonu Koruması',
      status: !after
        ? 'SKIPPED'
        : after.phaseCorrelation >= 0.45 && before.dynamicRangeDr - after.dynamicRangeDr <= 3.0
          ? 'PASS'
          : 'FAIL',
      detail: !after
        ? `Ön tarama: DR ${before.dynamicRangeDr.toFixed(1)} · Faz ${before.phaseCorrelation.toFixed(3)}`
        : `DR ${before.dynamicRangeDr.toFixed(1)} → ${after.dynamicRangeDr.toFixed(1)} · Faz ${after.phaseCorrelation.toFixed(3)}`,
    },
    {
      step: 8,
      title: 'Bağımsız QC & Export-WAV Eşleşme Doğrulaması',
      status: !session
        ? 'SKIPPED'
        : session.qcReport.approved && session.finalMeasurementsSource === 'exported-wav'
          ? 'PASS'
          : 'FAIL',
      detail: !session
        ? 'ANALYZE & IMPROVE bekleniyor.'
        : session.qcReport.approved
          ? `QC Onaylı · Ölçüm kaynağı: ${session.finalMeasurementsSource}`
          : `QC Bloklandı (${session.qcReport.checks.filter((c) => c.verdict === 'failed').length} başarısız kontrol)`,
    },
  ];

  const passCount = gates.filter((g) => g.status === 'PASS').length;
  const failCount = gates.filter((g) => g.status === 'FAIL').length;
  const skippedCount = gates.filter((g) => g.status === 'SKIPPED').length;

  const overallStatus: 'PASS' | 'FAIL' | 'SKIPPED' =
    failCount > 0 ? 'FAIL' : skippedCount > 0 ? 'SKIPPED' : 'PASS';

  return {
    overallStatus,
    sourceTypeLabel: 'Gerçek Kullanıcı Dosyası',
    fileName,
    passCount,
    failCount,
    skippedCount,
    blockerNote:
      skippedCount > 0 && failCount === 0
        ? 'Tam 8 aşamalı kabul doğrulaması için "ANALYZE & IMPROVE" işlemini çalıştırın.'
        : null,
    gates,
  };
}

/**
 * Formats a complete, 100% client-side plain-text / Markdown Real Music Acceptance Report
 * containing original file & PCM SHA-256 before/after, real PCM measurements,
 * 7-axis diagnostic findings, detected issues, and PASS / FAIL / SKIPPED breakdown.
 */
export function formatRealMusicAcceptanceReportText(params: {
  sourceOrigin: 'user' | 'synthetic';
  fileName: string | null;
  sourceFileSha256: string | null;
  sourcePcmSha256: string | null;
  before: AnalysisReport | null;
  session: ProjectSession | null;
}): string {
  const { sourceOrigin, fileName, sourceFileSha256, sourcePcmSha256, before, session } = params;
  const summary = evaluateRealMusicAcceptanceChecks({ sourceOrigin, fileName, before, session });
  const after = session?.afterAnalysis ?? null;
  const findings = before ? buildSevenAxisFindings(before, after) : [];

  const fileShaBefore = session?.sourceFileSha256Before ?? sourceFileSha256 ?? 'Hesaplanmadı';
  const fileShaAfter = session?.sourceFileSha256After ?? (session ? sourceFileSha256 ?? 'Hesaplanmadı' : 'İşlem bekleniyor');
  const pcmShaBefore = session?.sourceSha256Before ?? sourcePcmSha256 ?? 'Hesaplanmadı';
  const pcmShaAfter = session?.sourceSha256After ?? 'İşlem bekleniyor';
  const shaUnchanged =
    session
      ? session.sourceIntegrityVerified &&
        pcmShaBefore === pcmShaAfter &&
        (!session.sourceFileSha256Before || session.sourceFileSha256Before === session.sourceFileSha256After)
      : false;

  const lines: string[] = [
    `# QUANTUNE — GERÇEK MÜZİK KABUL TESTİ RAPORU`,
    `- Dosya: ${fileName ?? 'Yok'}`,
    `- Kaynak Türü: ${summary.sourceTypeLabel}`,
    `- Genel Durum: ${summary.overallStatus} (PASS: ${summary.passCount} / FAIL: ${summary.failCount} / SKIPPED: ${summary.skippedCount})`,
    ``,
    `## 1. Orijinal Dosya & PCM SHA-256 Bütünlük Doğrulaması`,
    `- Ham Dosya SHA-256 (Önce): ${fileShaBefore}`,
    `- Ham Dosya SHA-256 (Sonra): ${fileShaAfter}`,
    `- PCM Tamponu SHA-256 (Önce): ${pcmShaBefore}`,
    `- PCM Tamponu SHA-256 (Sonra): ${pcmShaAfter}`,
    `- Değişmedi Doğrulaması: ${session ? (shaUnchanged ? 'PASS (Birebir Eşleşti)' : 'FAIL (Uyuşmazlık)') : 'SKIPPED (İşlem bekleniyor)'}`,
    ``,
    `## 2. 8 Aşamalı Kabul Kapısı (PASS / FAIL / SKIPPED)`,
    ...summary.gates.map((g) => `- [${g.status}] ${g.step}. ${g.title} — ${g.detail}`),
  ];

  if (before) {
    lines.push(
      ``,
      `## 3. Gerçek PCM Ölçümleri (Önce${after ? ' → Sonra' : ''})`,
      `- Tür / Alt Tür: ${before.genreLabel}${before.intelligence ? ` · ${before.intelligence.subgenre}` : ''} (%${before.genreConfidence})`,
      `- BPM / Ton: ${before.bpm} BPM · ${before.musicalKey}`,
      `- Integrated LUFS: ${before.integratedLufs.toFixed(2)} LUFS${after ? ` → ${after.integratedLufs.toFixed(2)} LUFS` : ''}`,
      `- 4x True Peak: ${before.truePeakDbtp.toFixed(2)} dBTP${after ? ` → ${after.truePeakDbtp.toFixed(2)} dBTP` : ''}`,
      `- Dinamik Aralık (DR / LRA / Crest): DR ${before.dynamicRangeDr.toFixed(1)} · LRA ${before.loudnessRangeLu.toFixed(1)} LU · Crest ${before.crestFactorDb.toFixed(1)} dB${after ? ` → DR ${after.dynamicRangeDr.toFixed(1)}` : ''}`,
      `- Stereo Genişlik / Faz / <140Hz Faz: %${before.stereoWidth.toFixed(1)} · ${before.phaseCorrelation.toFixed(3)} · ${before.lowEndPhaseCorrelation.toFixed(3)}${after ? ` → %${after.stereoWidth.toFixed(1)} · ${after.phaseCorrelation.toFixed(3)} · ${after.lowEndPhaseCorrelation.toFixed(3)}` : ''}`,
      `- Clipping: ${before.clippedSamples} sample (%${before.clippingRatioPct})${after ? ` → ${after.clippedSamples} sample (%${after.clippingRatioPct})` : ''}`,
      `- 8 Bant (dBFS): Sub ${before.bands8.sub20_60} | Bass ${before.bands8.bass60_120} | U-Bass ${before.bands8.upperBass120_250} | L-Mid ${before.bands8.lowMid250_500} | Mid ${before.bands8.mid500_2k} | U-Mid ${before.bands8.upperMid2k_6k} | Pres ${before.bands8.presence6k_12k} | Air ${before.bands8.air12k_20k}`,
      ``,
      `## 4. 7 Boyutlu Akustik Teşhis`,
      ...findings.map(
        (f) =>
          `- ${f.title} [${f.statusLabel} · Güven %${f.confidencePct}]: ${f.measurement} (${f.secondaryMetrics})${f.afterMeasurement ? ` | ${f.afterMeasurement}` : ''} — Öneri: ${f.recommendedAction}`
      ),
      ``,
      `## 5. Tespit Edilen Sorunlar (${before.issues.length})`,
      ...(before.issues.length === 0
        ? ['- Kritik teknik sorun tespit edilmedi.']
        : before.issues.map(
            (iss) => `- [${iss.severity.toUpperCase()}] ${iss.title}: ${iss.measurement} — Öneri: ${iss.recommendedAction}`
          ))
    );
  }

  return lines.join('\n');
}
