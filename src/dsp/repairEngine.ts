import {
  applyStereoBiquad,
  clamp,
  cloneBuffer,
  dbToLinear,
  designBiquad,
} from './fft';
import { captureModuleMetrics, runModuleWithSelectiveRollback } from './moduleGuard';
import type {
  AnalysisReport,
  MasteringDecisionPlan,
  ModuleExecutionLog,
  RepairResult,
  RollbackEvent,
  StereoBuffer,
} from './types';

function repairClippedChannel(ch: Float32Array, threshold = 0.992): number {
  let repairedRuns = 0;
  let i = 0;
  const n = ch.length;

  while (i < n) {
    if (Math.abs(ch[i]) >= threshold) {
      const start = i;
      const sign = ch[i] >= 0 ? 1 : -1;
      while (i < n && Math.abs(ch[i]) >= threshold && i - start < 96) {
        i++;
      }
      const end = i - 1;
      const runLen = end - start + 1;
      if (runLen >= 2 && start > 1 && end < n - 2) {
        repairedRuns++;
        const leftVal = ch[start - 1];
        const rightVal = ch[end + 1];
        const crestBoost = Math.min(0.18, runLen * 0.014);
        for (let k = start; k <= end; k++) {
          const u = (k - start + 1) / (runLen + 1);
          const linear = leftVal + (rightVal - leftVal) * u;
          const arch = Math.sin(Math.PI * u) * crestBoost * sign;
          ch[k] = linear + arch;
        }
      }
    } else {
      i++;
    }
  }
  return repairedRuns;
}

function countClicksReadOnly(ch: Float32Array): number {
  let clicks = 0;
  const n = ch.length;
  for (let i = 2; i < n - 2; i++) {
    const localAvg = 0.25 * (ch[i - 2] + ch[i - 1] + ch[i + 1] + ch[i + 2]);
    const localSpan =
      0.25 *
      (Math.abs(ch[i - 1] - ch[i - 2]) +
        Math.abs(ch[i + 2] - ch[i + 1]) +
        Math.abs(ch[i + 1] - ch[i - 1]));
    if (Math.abs(ch[i] - localAvg) > Math.max(0.28, localSpan * 6.5)) {
      clicks++;
    }
  }
  return clicks;
}

function repairClicks(ch: Float32Array): number {
  let clicksFixed = 0;
  const n = ch.length;
  for (let i = 2; i < n - 2; i++) {
    const localAvg = 0.25 * (ch[i - 2] + ch[i - 1] + ch[i + 1] + ch[i + 2]);
    const localSpan =
      0.25 *
      (Math.abs(ch[i - 1] - ch[i - 2]) +
        Math.abs(ch[i + 2] - ch[i + 1]) +
        Math.abs(ch[i + 1] - ch[i - 1]));
    if (Math.abs(ch[i] - localAvg) > Math.max(0.28, localSpan * 6.5)) {
      ch[i] = 0.5 * (ch[i - 1] + ch[i + 1]);
      clicksFixed++;
    }
  }
  return clicksFixed;
}

function applySplitBandDynamicAttenuation(
  buf: StereoBuffer,
  centerHz: number,
  q: number,
  thresholdLinear: number,
  maxCutDb: number,
  adaptiveHeadroomDb?: number
): void {
  const bp = designBiquad('bandpass', buf.sampleRate, centerHz, q, 0);
  const { b0, b1, b2, a1, a2 } = bp;
  const len = buf.left.length;

  // Level-adaptive threshold anchored to actual band RMS (streamed in O(1) memory)
  let effectiveThreshold = thresholdLinear;
  if (typeof adaptiveHeadroomDb === 'number' && Number.isFinite(adaptiveHeadroomDb)) {
    let bandSq = 0;
    let x1L = 0, x2L = 0, y1L = 0, y2L = 0;
    let x1R = 0, x2R = 0, y1R = 0, y2R = 0;
    for (let i = 0; i < len; i++) {
      const xL = buf.left[i];
      const yL = Math.fround(b0 * xL + b1 * x1L + b2 * x2L - a1 * y1L - a2 * y2L);
      x2L = x1L; x1L = xL; y2L = y1L; y1L = yL;

      const xR = buf.right[i];
      const yR = Math.fround(b0 * xR + b1 * x1R + b2 * x2R - a1 * y1R - a2 * y2R);
      x2R = x1R; x1R = xR; y2R = y1R; y1R = yR;

      bandSq += yL * yL + yR * yR;
    }
    const bandRms = Math.sqrt(bandSq / Math.max(1, 2 * len));
    effectiveThreshold = clamp(bandRms * dbToLinear(adaptiveHeadroomDb), 0.0012, 0.25);
  }

  const attack = Math.exp(-1 / (buf.sampleRate * 0.004));
  const release = Math.exp(-1 / (buf.sampleRate * 0.045));
  const maxReduction = 1 - dbToLinear(-Math.abs(maxCutDb));

  let env = 0;
  let x1L = 0, x2L = 0, y1L = 0, y2L = 0;
  let x1R = 0, x2R = 0, y1R = 0, y2R = 0;
  for (let i = 0; i < len; i++) {
    const xL = buf.left[i];
    const yL = Math.fround(b0 * xL + b1 * x1L + b2 * x2L - a1 * y1L - a2 * y2L);
    x2L = x1L; x1L = xL; y2L = y1L; y1L = yL;

    const xR = buf.right[i];
    const yR = Math.fround(b0 * xR + b1 * x1R + b2 * x2R - a1 * y1R - a2 * y2R);
    x2R = x1R; x1R = xR; y2R = y1R; y1R = yR;

    const det = Math.max(Math.abs(yL), Math.abs(yR));
    env = det > env ? attack * env + (1 - attack) * det : release * env + (1 - release) * det;
    if (env > effectiveThreshold) {
      const over = clamp((env - effectiveThreshold) / Math.max(0.0025, effectiveThreshold * 1.65), 0, 1);
      const cut = over * maxReduction;
      buf.left[i] = xL - yL * cut;
      buf.right[i] = xR - yR * cut;
    }
  }
}

/**
 * Mastering-grade Mid/Side Elliptical Mono Maker:
 * Leaves Mid = 0.5 * (L + R) 100% bit-exact untouched (zero phase shift, zero crossover ripple),
 * and applies a cascaded LR4 (24 dB/oct) High-Pass filter strictly to Side = 0.5 * (L - R) below crossoverHz.
 */
export function monoMakerBelowHz(buf: StereoBuffer, crossoverHz: number): void {
  const safeHz = clamp(crossoverHz, 20, Math.min(400, buf.sampleRate * 0.25));
  const hp = designBiquad('highpass', buf.sampleRate, safeHz, 0.70710678, 0);
  const { b0, b1, b2, a1, a2 } = hp;
  // Two cascaded 2nd-order Butterworth HPF stages = LR4 (24 dB/oct) strictly on Side channel
  let x1a = 0, x2a = 0, y1a = 0, y2a = 0;
  let x1b = 0, x2b = 0, y1b = 0, y2b = 0;

  for (let i = 0; i < buf.left.length; i++) {
    const xL = buf.left[i];
    const xR = buf.right[i];
    const mid = 0.5 * (xL + xR);
    const side = 0.5 * (xL - xR);

    // Bit-exact fast path when sample is already mono and filter state is settled
    if (side === 0 && x1a === 0 && x2a === 0 && y1a === 0 && y2a === 0 && x1b === 0 && x2b === 0 && y1b === 0 && y2b === 0) {
      continue;
    }

    const s1 = b0 * side + b1 * x1a + b2 * x2a - a1 * y1a - a2 * y2a;
    x2a = x1a; x1a = side; y2a = y1a; y1a = s1;

    const s2 = b0 * s1 + b1 * x1b + b2 * x2b - a1 * y1b - a2 * y2b;
    x2b = x1b; x1b = s1; y2b = y1b; y1b = s2;

    buf.left[i] = mid + s2;
    buf.right[i] = mid - s2;
  }
}

/**
 * Intelligent Audio Repair Engine (Selective Per-Module Rollback + Strict Need-Driven Thresholds):
 * - Logs exact Before/After acoustic metrics for every active module.
 * - Rolls back ONLY a degrading module while preserving all successful modules.
 * - Protects 20-60 Hz sub energy, 250-500 Hz warmth, vocal naturalness, and stereo phase.
 */
export function runRepairEngine(
  source: StereoBuffer,
  initialAnalysis: AnalysisReport,
  disabledModules?: Set<string>,
  strictRollback = true,
  decisionPlan?: MasteringDecisionPlan | null
): RepairResult {
  let currentBuf = cloneBuffer(source);
  let currentAnalysis = initialAnalysis;
  const modules: ModuleExecutionLog[] = [];
  const rollbacks: RollbackEvent[] = [];
  const isEnabled = (id: string) => !disabledModules?.has(id);

  const pushBypass = (id: string, name: string, reason: string) => {
    const snap = captureModuleMetrics(currentAnalysis);
    modules.push({
      id,
      name,
      stage: 'repair',
      active: false,
      rolledBack: false,
      reason,
      parameters: 'Bypass',
      impactSummary: 'Gereksiz işlem uygulanmadı',
      beforeMetrics: snap,
      afterMetrics: snap,
    });
  };

  const runGuarded = (
    id: string,
    name: string,
    reason: string,
    parameters: string,
    impactSummary: string,
    applyFn: (draft: StereoBuffer) => void,
    extraPolicy?: { allowPhaseDropMax?: number; allowLowMidDropMaxDb?: number }
  ) => {
    const res = runModuleWithSelectiveRollback(
      currentBuf,
      currentAnalysis,
      {
        stage: 'repair',
        moduleId: id,
        moduleName: name,
        strict: strictRollback,
        baselineAnalysis: initialAnalysis,
        ...extraPolicy,
      },
      applyFn
    );

    if (res.accepted) {
      currentBuf = res.buffer;
      currentAnalysis = res.analysis;
      modules.push({
        id,
        name,
        stage: 'repair',
        active: true,
        rolledBack: false,
        reason,
        parameters,
        impactSummary,
        beforeMetrics: res.beforeMetrics,
        afterMetrics: res.afterMetrics,
      });
    } else {
      if (res.rollbackEvent) rollbacks.push(res.rollbackEvent);
      modules.push({
        id,
        name,
        stage: 'repair',
        active: false,
        rolledBack: true,
        rollbackReason: res.rollbackReason,
        reason,
        parameters: `${parameters} (Geri Alındı)`,
        impactSummary: res.rollbackReason ?? 'Kalite koruması nedeniyle yalnızca bu modül geri alındı',
        beforeMetrics: res.beforeMetrics,
        afterMetrics: res.afterMetrics,
      });
    }
  };

  // 1. De-Clip
  const needsDeClip = currentAnalysis.clippedSamples >= 8 || currentAnalysis.truePeakDbtp > -0.15;
  if (needsDeClip && isEnabled('de-clip')) {
    let repairedRuns = 0;
    runGuarded(
      'de-clip',
      'De-Clip',
      `${currentAnalysis.clippedSamples} clipped sample ve ${currentAnalysis.truePeakDbtp} dBTP tespit edildi`,
      'Hermite crest onarımı + -2.4 dB iç headroom',
      'Dijital kırpılma tepeleri yeniden şekillendirildi',
      (draft) => {
        repairedRuns = repairClippedChannel(draft.left) + repairClippedChannel(draft.right);
        const headroomGain = dbToLinear(-2.4);
        for (let i = 0; i < draft.left.length; i++) {
          draft.left[i] *= headroomGain;
          draft.right[i] *= headroomGain;
        }
      }
    );
    if (repairedRuns > 0 && modules[modules.length - 1]?.active) {
      modules[modules.length - 1].impactSummary = `${repairedRuns} tepe dizisi yeniden şekillendirildi`;
    }
  } else {
    pushBypass('de-clip', 'De-Clip', 'Clipping eşik altında — işlem atlandı');
  }

  // 2. De-Click (zero-allocation read-only scan before running guarded module)
  if (isEnabled('de-click')) {
    const totalClicks = countClicksReadOnly(currentBuf.left) + countClicksReadOnly(currentBuf.right);
    if (totalClicks > 0) {
      let repairedCount = totalClicks;
      runGuarded(
        'de-click',
        'De-Click',
        `${totalClicks} ani impuls/tık tespit edildi`,
        'Adaptif komşuluk interpolasyonu',
        `${totalClicks} impuls temizlendi`,
        (draft) => {
          repairedCount = repairClicks(draft.left) + repairClicks(draft.right);
        }
      );
      if (repairedCount > 0 && modules[modules.length - 1]?.active) {
        modules[modules.length - 1].impactSummary = `${repairedCount} impuls temizlendi`;
      }
    } else {
      pushBypass('de-click', 'De-Click', 'Ani impuls/tık tespit edilmedi');
    }
  } else {
    pushBypass('de-click', 'De-Click', 'Kullanıcı tarafından devre dışı bırakıldı');
  }

  // 3. Low Frequency Cleanup (Gentle 22 Hz subsonic protection + <120 Hz mono phase safety ONLY when needed)
  const needsSubRumbleCut = currentAnalysis.bands8.sub20_60 - currentAnalysis.bands8.bass60_120 > 6.5;
  const needsLowMonoLock = currentAnalysis.lowEndPhaseCorrelation < 0.93;
  if ((needsSubRumbleCut || needsLowMonoLock) && isEnabled('low-freq-cleanup')) {
    const params = [
      needsSubRumbleCut ? '22 Hz Subsonic HPF (20–60 Hz korumalı)' : null,
      needsLowMonoLock ? `<120 Hz Faz-Güvenli Mono Sabitleme (Alt Faz ${currentAnalysis.lowEndPhaseCorrelation.toFixed(2)})` : null,
    ]
      .filter(Boolean)
      .join(' + ');

    runGuarded(
      'low-freq-cleanup',
      'Low Frequency Cleanup',
      needsLowMonoLock
        ? `Alt frekans (<140 Hz) faz korelasyonu ${currentAnalysis.lowEndPhaseCorrelation.toFixed(2)} — mono güvenlik gerekli`
        : '22 Hz altı sub-rumble taşması tespit edildi',
      params,
      '20–60 Hz sub enerjisini koruyarak düşük frekans faz güvenliği sağlandı',
      (draft) => {
        if (needsSubRumbleCut) {
          applyStereoBiquad(draft, 'highpass', 22, 0.7071, 0);
        }
        if (needsLowMonoLock) {
          monoMakerBelowHz(draft, 120);
        }
      }
    );
  } else {
    pushBypass(
      'low-freq-cleanup',
      'Low Frequency Cleanup',
      `Alt frekans fazı (${currentAnalysis.lowEndPhaseCorrelation.toFixed(2)}) ve 20–60 Hz dengesi temiz`
    );
  }

  // 4. Phase Correction (Only when overall phase correlation is weak)
  const needsPhase = currentAnalysis.phaseCorrelation < 0.55;
  if (needsPhase && isEnabled('phase-correction')) {
    const sideAtten = currentAnalysis.phaseCorrelation < 0.15 ? 0.42 : 0.72;
    runGuarded(
      'phase-correction',
      'Phase Correction',
      `Faz korelasyonu düşük (${currentAnalysis.phaseCorrelation.toFixed(3)})`,
      `M/S anti-faz kontrolü (Side × ${sideAtten.toFixed(2)})`,
      'Mono uyumluluk ve faz hizalaması iyileştirildi',
      (draft) => {
        for (let i = 0; i < draft.left.length; i++) {
          const m = 0.5 * (draft.left[i] + draft.right[i]);
          const s = 0.5 * (draft.left[i] - draft.right[i]) * sideAtten;
          draft.left[i] = m + s;
          draft.right[i] = m - s;
        }
      }
    );
  } else {
    pushBypass(
      'phase-correction',
      'Phase Correction',
      `Faz korelasyonu sağlıklı (${currentAnalysis.phaseCorrelation.toFixed(3)})`
    );
  }

  // 5. Stereo Correction (L/R balance)
  const needsStereoCorr = Math.abs(currentAnalysis.lrBalanceDb) > 0.9;
  if (needsStereoCorr && isEnabled('stereo-correction')) {
    const corrDb = clamp(-currentAnalysis.lrBalanceDb * 0.5, -3.5, 3.5);
    runGuarded(
      'stereo-correction',
      'Stereo Correction',
      `L/R dengesizliği (${currentAnalysis.lrBalanceDb.toFixed(1)} dB)`,
      `L: ${corrDb > 0 ? '+' : ''}${corrDb.toFixed(1)} dB · R: ${-corrDb > 0 ? '+' : ''}${(-corrDb).toFixed(1)} dB`,
      'Sol/sağ enerji merkezi dengelendi',
      (draft) => {
        const gainL = dbToLinear(corrDb);
        const gainR = dbToLinear(-corrDb);
        for (let i = 0; i < draft.left.length; i++) {
          draft.left[i] *= gainL;
          draft.right[i] *= gainR;
        }
      }
    );
  } else {
    pushBypass(
      'stereo-correction',
      'Stereo Correction',
      `L/R dengesi nominal (${currentAnalysis.lrBalanceDb.toFixed(1)} dB)`
    );
  }

  // 6. Resonance Removal — OPT-IN ONLY (never auto-cut without explicit user approval!)
  // By policy, detected spectral peaks are auditioned first in Resonance Audition / Dynamic EQ
  // and only cut automatically if caller explicitly opts in via `approvedAutoResonance` (not default).
  const safeResonances = currentAnalysis.resonances.filter(
    (p) => p.frequencyHz < 200 || p.frequencyHz > 550 || p.excessDb >= 14.5
  );
  const autoResonanceExplicitlyApproved =
    disabledModules !== undefined && disabledModules.has('__approve-auto-resonance__');
  const needsResonance = safeResonances.length > 0;
  if (needsResonance && autoResonanceExplicitlyApproved && isEnabled('resonance-removal')) {
    const peaks = safeResonances.slice(0, 3);
    const getPeakParams = (p: { frequencyHz: number; excessDb: number; qFactor: number }) => {
      const inBodyBand = p.frequencyHz >= 200 && p.frequencyHz <= 550;
      const cutDb = inBodyBand
        ? -clamp((p.excessDb - 13) * 0.35, 1.0, 2.2)
        : -clamp((p.excessDb - 10) * 0.4, 1.8, 5.5);
      const q = inBodyBand ? Math.max(6.5, p.qFactor) : p.qFactor;
      return { cutDb, q };
    };
    const desc = peaks
      .map((p) => {
        const { cutDb, q } = getPeakParams(p);
        return `${p.frequencyHz} Hz (${cutDb.toFixed(1)} dB, Q=${q.toFixed(1)})`;
      })
      .join(' · ');
    runGuarded(
      'resonance-removal',
      'Resonance Removal',
      `${peaks.length} dar bantlı rezonans tepesi kullanıcı onayıyla bastırılıyor`,
      desc,
      '250–500 Hz gövdeyi koruyarak kullanıcı onaylı rezonans tepe noktaları bastırıldı',
      (draft) => {
        for (const p of peaks) {
          const { cutDb, q } = getPeakParams(p);
          applyStereoBiquad(draft, 'peaking', p.frequencyHz, q, cutDb);
        }
      }
    );
  } else {
    pushBypass(
      'resonance-removal',
      'Resonance Removal',
      needsResonance
        ? `${safeResonances.length} spektral tepe tespit edildi — otomatik kesim kapalı; yalnızca Resonance Audition / Dynamic EQ üzerinden kullanıcı onayıyla uygulanır`
        : 'Rahatsız edici dar bant rezonans tespit edilmedi'
    );
  }

  // 7. Parametric EQ — Strictly need-driven mud correction (avoids unnecessary 250-500 Hz scooping!)
  const mudExcess = currentAnalysis.bands8.lowMid250_500 - currentAnalysis.bands8.mid500_2k;
  const needsParametric = mudExcess > 7.2;
  if (needsParametric && isEnabled('parametric-eq')) {
    const cutDb = -clamp((mudExcess - 6.8) * 0.32, 0.5, 1.4);
    runGuarded(
      'parametric-eq',
      'Parametric EQ',
      `Gerçek 250–500 Hz çamurlaşma birikimi tespit edildi (+${mudExcess.toFixed(1)} dB)`,
      `275 Hz Bell · ${cutDb.toFixed(1)} dB · Q=1.8`,
      'Gövdeyi boşaltmadan yalnızca aşırı alt-orta birikimi temizlendi',
      (draft) => {
        applyStereoBiquad(draft, 'peaking', 275, 1.8, cutDb);
      },
      { allowLowMidDropMaxDb: 0.9 }
    );
  } else {
    pushBypass(
      'parametric-eq',
      'Parametric EQ',
      `250–500 Hz gövde dengesi sağlıklı (+${mudExcess.toFixed(1)} dB) — gereksiz kesim yapılmadı`
    );
  }

  // 8. Dynamic EQ (Only on extreme dynamic low-end/mud build-up)
  const needsDynEq =
    currentAnalysis.bands8.upperBass120_250 - currentAnalysis.bands8.mid500_2k > 12.5 ||
    mudExcess > 8.5;
  if (needsDynEq && isEnabled('dynamic-eq')) {
    runGuarded(
      'dynamic-eq',
      'Dynamic EQ',
      'Yoğun pasajlarda aşırı 180–240 Hz şişmesi mevcut',
      '200 Hz Dinamik Zayıflatma · Maks -1.2 dB',
      'Yalnızca yoğun vuruşlarda alt-orta kontrol altına alındı',
      (draft) => {
        applySplitBandDynamicAttenuation(draft, 200, 2.0, 0.18, 1.2);
      },
      { allowLowMidDropMaxDb: 0.85 }
    );
  } else {
    pushBypass('dynamic-eq', 'Dynamic EQ', 'Dinamik bant taşması tespit edilmedi');
  }

  // 9. De-Esser (5–10 kHz level-adaptive sibilance protection driven by Decision Plan)
  const sibilanceExcess = currentAnalysis.bands8.presence6k_12k - currentAnalysis.bands8.mid500_2k;
  const planDeEss = decisionPlan?.dspOverrides.deEsser;
  const needsDeEss = planDeEss ? planDeEss.enabled : sibilanceExcess > -2.5;
  if (needsDeEss && isEnabled('de-esser')) {
    const centerHz = planDeEss?.centerHz ?? currentAnalysis.intelligence?.sibilance.peakSibilanceHz ?? 7000;
    const q = planDeEss?.q ?? 2.2;
    const maxCutDb = planDeEss?.maxCutDb ?? 3.5;
    const adaptiveHeadroomDb = planDeEss?.adaptiveHeadroomDb ?? 3.2;
    runGuarded(
      'de-esser',
      'De-Esser',
      planDeEss?.reason ?? `6–12 kHz sibilans / parlaklık eşik üstünde (${sibilanceExcess.toFixed(1)} dB)`,
      `${(centerHz / 1000).toFixed(1)} kHz Seviye-Adaptif Split-Band · Q=${q.toFixed(1)} · Maks -${maxCutDb.toFixed(1)} dB`,
      'Parçanın seviyesine uyarlanan dinamik eşikle sert "S" ve hi-hat parlamaları yumuşatıldı',
      (draft) => {
        applySplitBandDynamicAttenuation(draft, centerHz, q, 0.04, maxCutDb, adaptiveHeadroomDb);
      }
    );
  } else {
    pushBypass('de-esser', 'De-Esser', planDeEss?.reason ?? '5–9 kHz sibilans seviyesi doğal aralıkta');
  }

  // 10. De-Harshing (2.5–5.5 kHz level-adaptive control)
  const upperMidExcess = currentAnalysis.bands8.upperMid2k_6k - currentAnalysis.bands8.mid500_2k;
  const planDeHarsh = decisionPlan?.dspOverrides.deHarsher;
  const needsDeHarsh = planDeHarsh ? planDeHarsh.enabled : upperMidExcess > 1.2;
  if (needsDeHarsh && isEnabled('de-harshing')) {
    const centerHz = planDeHarsh?.centerHz ?? 3600;
    const q = planDeHarsh?.q ?? 1.8;
    const maxCutDb = planDeHarsh?.maxCutDb ?? 2.8;
    const adaptiveHeadroomDb = planDeHarsh?.adaptiveHeadroomDb ?? 3.6;
    runGuarded(
      'de-harshing',
      'De-Harshing',
      planDeHarsh?.reason ?? `2–6 kHz üst-orta bölgede kulak yorucu sertlik mevcut (+${upperMidExcess.toFixed(1)} dB)`,
      `${(centerHz / 1000).toFixed(1)} kHz Seviye-Adaptif Dinamik Bastırma · Maks -${maxCutDb.toFixed(1)} dB`,
      'Üst-orta kulak yorgunluğu azaltıldı',
      (draft) => {
        applySplitBandDynamicAttenuation(draft, centerHz, q, 0.05, maxCutDb, adaptiveHeadroomDb);
      }
    );
  } else {
    pushBypass('de-harshing', 'De-Harshing', planDeHarsh?.reason ?? '2–6 kHz üst-orta bölgesi doğal ve dengeli');
  }

  // 11. Noise Reduction
  const needsNoiseRed = currentAnalysis.noiseFloorDb > -46 && currentAnalysis.integratedLufs < -14;
  if (needsNoiseRed && isEnabled('noise-reduction')) {
    const thresh = dbToLinear(currentAnalysis.noiseFloorDb + 4);
    runGuarded(
      'noise-reduction',
      'Noise Reduction',
      `Dip gürültü seviyesi yüksek (${currentAnalysis.noiseFloorDb.toFixed(1)} dB)`,
      `Downward Expander · Eşik ${(currentAnalysis.noiseFloorDb + 4).toFixed(1)} dB`,
      'Sessiz bölümlerdeki dip gürültüsü bastırıldı',
      (draft) => {
        let env = 0;
        const atk = Math.exp(-1 / (draft.sampleRate * 0.005));
        const rel = Math.exp(-1 / (draft.sampleRate * 0.08));
        for (let i = 0; i < draft.left.length; i++) {
          const mag = Math.max(Math.abs(draft.left[i]), Math.abs(draft.right[i]));
          env = mag > env ? atk * env + (1 - atk) * mag : rel * env + (1 - rel) * mag;
          if (env < thresh) {
            const gain = clamp(0.45 + 0.55 * (env / Math.max(1e-6, thresh)), 0.45, 1.0);
            draft.left[i] *= gain;
            draft.right[i] *= gain;
          }
        }
      }
    );
  } else {
    pushBypass('noise-reduction', 'Noise Reduction', `Dip gürültüsü temiz (${currentAnalysis.noiseFloorDb.toFixed(1)} dB)`);
  }

  // 12. Transient Repair / Control (Enhance weak attacks OR gently tame extreme spikes)
  const planTransient = decisionPlan?.dspOverrides.transientControl;
  const needsTransientRepair = planTransient
    ? planTransient.enabled
    : currentAnalysis.transientPunchScore < 50 || currentAnalysis.crestFactorDb < 7.2;
  const transientMode = planTransient?.mode ?? (needsTransientRepair ? 'enhance' : 'bypass');
  const transientStrength = planTransient?.strength ?? 0.2;
  if (needsTransientRepair && transientMode !== 'bypass' && isEnabled('transient-repair')) {
    runGuarded(
      'transient-repair',
      'Transient Repair',
      planTransient?.reason ?? `Zayıf transient saldırısı (Punch ${currentAnalysis.transientPunchScore}/100)`,
      transientMode === 'enhance'
        ? `Attack kurtarma · Güç ${(transientStrength * 100).toFixed(0)}% · Fast/Slow zarf`
        : `Aşırı tepe yumuşatma · Güç ${(transientStrength * 100).toFixed(0)}% · Fast/Slow zarf`,
      transientMode === 'enhance'
        ? 'Kick ve perküsyon vuruş netliği geri kazandırıldı'
        : 'Sivri perküsyon tepeleri dinamik aralığı bozmadan yumuşatıldı',
      (draft) => {
        let fastEnv = 0;
        let slowEnv = 0;
        const fCoeff = Math.exp(-1 / (draft.sampleRate * 0.003));
        const sCoeff = Math.exp(-1 / (draft.sampleRate * 0.045));
        for (let i = 0; i < draft.left.length; i++) {
          const mag = 0.5 * (Math.abs(draft.left[i]) + Math.abs(draft.right[i]));
          fastEnv = fCoeff * fastEnv + (1 - fCoeff) * mag;
          slowEnv = sCoeff * slowEnv + (1 - sCoeff) * mag;
          const diff = Math.max(0, fastEnv - slowEnv);
          const gain =
            transientMode === 'enhance'
              ? 1 + clamp(diff * 1.9, 0, transientStrength)
              : 1 - clamp(diff * 1.4, 0, transientStrength);
          draft.left[i] *= gain;
          draft.right[i] *= gain;
        }
      }
    );
  } else {
    pushBypass(
      'transient-repair',
      'Transient Repair',
      planTransient?.reason ?? `Transient yapısı sağlıklı (${currentAnalysis.transientPunchScore}/100)`
    );
  }

  // 13. Distortion Reduction
  const needsDistRed = currentAnalysis.distortionEstimatePct > 3.2;
  if (needsDistRed && isEnabled('distortion-reduction')) {
    runGuarded(
      'distortion-reduction',
      'Distortion Reduction',
      `Yüksek harmonik distorsiyon tahmini (%${currentAnalysis.distortionEstimatePct.toFixed(1)})`,
      '11.5 kHz üstü intermodülasyon yumuşatma (-1.5 dB)',
      'Kırpılma kaynaklı üst harmonik pürüzler yumuşatıldı',
      (draft) => {
        applyStereoBiquad(draft, 'highshelf', 11500, 0.7071, -1.5);
      }
    );
  } else {
    pushBypass('distortion-reduction', 'Distortion Reduction', `Distorsiyon düşük (%${currentAnalysis.distortionEstimatePct.toFixed(1)})`);
  }

  // 14. Vocal Clarity Enhancement (ONLY if vocals are dull AND not already bright/harsh)
  const needsVocalClarity =
    currentAnalysis.vocalDetected &&
    currentAnalysis.midrangeClarityDb < -4.0 &&
    currentAnalysis.vocalHarshnessIndexDb < -6.5;
  if (needsVocalClarity && isEnabled('vocal-clarity')) {
    runGuarded(
      'vocal-clarity',
      'Vocal Clarity Enhancement',
      `Vokal orta bandı geride (${currentAnalysis.midrangeClarityDb.toFixed(1)} dB) ve üstler yumuşak`,
      'Mid kanal 2.4 kHz +1.0 dB · Q=1.1 (Sertlik Korumalı)',
      'Vokal doğallığını bozmadan anlaşılırlık desteklendi',
      (draft) => {
        const { b0, b1, b2, a1, a2 } = designBiquad('peaking', draft.sampleRate, 2400, 1.1, 1.0);
        let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
        for (let i = 0; i < draft.left.length; i++) {
          const mid = Math.fround(0.5 * (draft.left[i] + draft.right[i]));
          const side = Math.fround(0.5 * (draft.left[i] - draft.right[i]));
          const midEnh = Math.fround(b0 * mid + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2);
          x2 = x1; x1 = mid; y2 = y1; y1 = midEnh;
          draft.left[i] = midEnh + side;
          draft.right[i] = midEnh - side;
        }
      }
    );
  } else {
    pushBypass(
      'vocal-clarity',
      'Vocal Clarity Enhancement',
      currentAnalysis.vocalDetected
        ? 'Vokal netliği ve üst frekans doğallığı zaten dengeli — sertlik riski alınmadı'
        : 'Baskın vokal algılanmadı'
    );
  }

  return {
    buffer: currentBuf,
    modules,
    rollbacks,
    activeCount: modules.filter((m) => m.active).length,
  };
}
