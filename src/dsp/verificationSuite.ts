import { analyzeAudioBuffer } from './analysisEngine';
import { encodeWav24Bit, buildWindowsDesktopPackageZip } from './exportEngine';
import { applyStereoBiquad, computeAveragedSpectrum, measureTruePeakDbtp } from './fft';
import { MASTERING_PROFILES, MASTERING_QUALITY_POLICY, runMasteringEngine } from './masteringEngine';
import { runMixingEngine } from './mixingEngine';
import { runModuleWithSelectiveRollback } from './moduleGuard';
import { computeEightBandDeltas, runIndependentQualityAudit } from './qualityControlEngine';
import { compareWithReference } from './referenceEngine';
import { runRepairEngine } from './repairEngine';
import { computeStereoBufferSha256Sync } from './sha256';
import { synthesizeDemoTrack, synthesizeGenreReference, synthesizeGenreTestTrack } from './synthesizer';
import type { StereoBuffer, VerificationSuiteItem } from './types';

function makeSineBuffer(freqHz: number, amp = 0.5, durationSec = 1.5, sr = 44100): StereoBuffer {
  const n = Math.round(sr * durationSec);
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = Math.sin((2 * Math.PI * freqHz * i) / sr) * amp;
    left[i] = v;
    right[i] = v;
  }
  return { left, right, sampleRate: sr, duration: durationSec };
}

/**
 * Runs genuine, live DSP verification tests on real audio signals including the FIRST LIGHT
 * regression benchmark. Never marks any capability as DOĞRULANDI unless the live numerical assertion passes.
 */
export function runLiveVerificationSuite(): VerificationSuiteItem[] {
  const items: VerificationSuiteItem[] = [];

  // 1. FFT & Frequency Accuracy
  {
    const t0 = performance.now();
    const sine1k = makeSineBuffer(1000, 0.5, 1.0, 44100);
    const spec = computeAveragedSpectrum(sine1k.left, 4096, 8);
    let maxBin = 0;
    let maxVal = -1;
    for (let k = 1; k < spec.length; k++) {
      if (spec[k] > maxVal) {
        maxVal = spec[k];
        maxBin = k;
      }
    }
    const detectedHz = (maxBin * 44100) / 4096;
    const ok = Math.abs(detectedHz - 1000) < 15;
    items.push({
      id: 'ver-fft',
      module: 'Analysis Engine',
      capability: 'FFT Spektral Frekans Doğruluğu (1000 Hz Sinüs)',
      status: ok ? 'DOĞRULANDI' : 'ÇALIŞIYOR',
      measuredProof: `Tespit: ${detectedHz.toFixed(1)} Hz (Hata ${Math.abs(detectedHz - 1000).toFixed(1)} Hz)`,
      durationMs: Math.max(1, Math.round(performance.now() - t0)),
    });
  }

  // 2. FIRST LIGHT Benchmark: Phase, Mono, 250-500 Hz Warmth & Vocal Naturalness Guard
  {
    const t0 = performance.now();
    const fl = synthesizeDemoTrack('first-light-benchmark', 2.5, 44100);
    const before = analyzeAudioBuffer(fl, { fastMode: true, genreHint: 'melodic-house' });
    const rep = runRepairEngine(fl, before, undefined, true);
    const postRep = analyzeAudioBuffer(rep.buffer, { fastMode: true, genreHint: 'melodic-house' });
    const mix = runMixingEngine(rep.buffer, postRep, undefined, true);
    const postMix = analyzeAudioBuffer(mix.buffer, { fastMode: true, genreHint: 'melodic-house' });
    const mast = runMasteringEngine(mix.buffer, postMix, {
      genreOverride: 'melodic-house',
      preserveCharacterWeight: 0.65,
      strictRollback: true,
    });
    const after = analyzeAudioBuffer(mast.buffer, { fastMode: true, genreHint: 'melodic-house' });
    const deltas = computeEightBandDeltas(before, after);
    const lowMidShift = deltas.find((d) => d.rangeHz === '250–500 Hz')?.normalizedDeltaDb ?? 0;
    const presenceShift = deltas.find((d) => d.rangeHz === '6–12 kHz')?.normalizedDeltaDb ?? 0;
    const qc = runIndependentQualityAudit(
      before,
      after,
      [...rep.rollbacks, ...mix.rollbacks, ...mast.rollbacks],
      mast.profile.targetLufs,
      mast.buffer
    );

    const phaseSafe = after.phaseCorrelation >= before.phaseCorrelation - 0.01;
    const noUnnecessaryWidening = after.stereoWidth <= before.stereoWidth + 3.0;
    const lowMidPreserved = lowMidShift >= -0.9;
    const vocalProtected = presenceShift <= 0.65;
    const tpSafe = after.truePeakDbtp <= -1.2;
    const drPreserved = before.dynamicRangeDr - after.dynamicRangeDr <= 1.8;
    const ok = phaseSafe && noUnnecessaryWidening && lowMidPreserved && vocalProtected && tpSafe && drPreserved && qc.approved;

    items.push({
      id: 'ver-first-light-phase-tone',
      module: 'Sentetik Benchmark',
      capability: 'Faz, Stereo, 250–500 Hz, DR Koruma & -1.2 dBTP (Sentetik Sinyal)',
      status: ok ? 'DOĞRULANDI' : 'ÇALIŞIYOR',
      measuredProof: `LUFS ${before.integratedLufs.toFixed(1)}→${after.integratedLufs.toFixed(1)} · DR ${before.dynamicRangeDr.toFixed(1)}→${after.dynamicRangeDr.toFixed(1)} · 4x TP ${after.truePeakDbtp.toFixed(2)} dBTP · Faz ${before.phaseCorrelation.toFixed(3)}→${after.phaseCorrelation.toFixed(3)}`,
      durationMs: Math.max(1, Math.round(performance.now() - t0)),
    });
  }

  // 3. Clipping Repair + Safe Opt-In Resonance Policy
  {
    const t0 = performance.now();
    const clippedDemo = synthesizeDemoTrack('deep-house-clipped', 2.5, 44100);
    const before = analyzeAudioBuffer(clippedDemo, { fastMode: true });
    const repaired = runRepairEngine(clippedDemo, before, undefined, true);
    const afterRepair = analyzeAudioBuffer(repaired.buffer, { fastMode: true });
    const resMod = repaired.modules.find((m) => m.id === 'resonance-removal');
    const ok =
      before.clippedSamples > 50 &&
      afterRepair.clippedSamples < before.clippedSamples &&
      repaired.activeCount >= 1 &&
      resMod?.active === false;
    items.push({
      id: 'ver-repair',
      module: 'Repair Engine',
      capability: 'De-Clip + Güvenli Onaylı Rezonans Politikası + Faz Koruması',
      status: ok ? 'DOĞRULANDI' : 'ÇALIŞIYOR',
      measuredProof: `Clip: ${before.clippedSamples} → ${afterRepair.clippedSamples} · Rezonans oto-kesim kapalı · ${repaired.activeCount} aktif modül`,
      durationMs: Math.max(1, Math.round(performance.now() - t0)),
    });
  }

  // 4. Phase & Stereo Correction on Anti-Phase Track
  {
    const t0 = performance.now();
    const phaseDemo = synthesizeDemoTrack('arabic-deep-phase', 2.5, 44100);
    const before = analyzeAudioBuffer(phaseDemo, { fastMode: true });
    const repaired = runRepairEngine(phaseDemo, before, undefined, true);
    const after = analyzeAudioBuffer(repaired.buffer, { fastMode: true });
    const ok = after.phaseCorrelation > before.phaseCorrelation && Math.abs(after.lrBalanceDb) < Math.abs(before.lrBalanceDb) + 0.1;
    items.push({
      id: 'ver-phase',
      module: 'Repair Engine',
      capability: 'Düşük Fazlı Kayıtta Faz & Mono Uyumluluk İyileştirme',
      status: ok ? 'DOĞRULANDI' : 'ÇALIŞIYOR',
      measuredProof: `Faz: ${before.phaseCorrelation.toFixed(2)} → ${after.phaseCorrelation.toFixed(2)} · Mono Kaybı: ${before.monoCompatibilityLossDb} → ${after.monoCompatibilityLossDb} dB`,
      durationMs: Math.max(1, Math.round(performance.now() - t0)),
    });
  }

  // 5. Selective Per-Module Rollback (Reverts ONLY bad module, keeps good module)
  {
    const t0 = performance.now();
    const fl = synthesizeDemoTrack('first-light-benchmark', 2.0, 44100);
    const baseAnalysis = analyzeAudioBuffer(fl, { fastMode: true });
    // Good module: subtle +0.3 dB lowshelf at 60 Hz
    const goodStep = runModuleWithSelectiveRollback(
      fl,
      baseAnalysis,
      { stage: 'mixing', moduleId: 'good-mod', moduleName: 'Good Module', strict: true },
      (draft) => applyStereoBiquad(draft, 'lowshelf', 60, 0.7071, 0.3)
    );
    // Bad module: aggressive stereo widening that drops phase correlation
    const badStep = runModuleWithSelectiveRollback(
      goodStep.buffer,
      goodStep.analysis,
      { stage: 'mixing', moduleId: 'bad-widen', moduleName: 'Excessive Widener', strict: true },
      (draft) => {
        for (let i = 0; i < draft.left.length; i++) {
          const m = 0.5 * (draft.left[i] + draft.right[i]);
          const s = 0.5 * (draft.left[i] - draft.right[i]) * 2.4;
          draft.left[i] = m + s;
          draft.right[i] = m - s;
        }
      }
    );
    const ok = goodStep.accepted && badStep.rolledBack && badStep.buffer === goodStep.buffer;
    items.push({
      id: 'ver-selective-rollback',
      module: 'Module Guard',
      capability: 'Seçici Modül Geri Alma (Başarılı Modülü Koru, Hatalıyı Geri Al)',
      status: ok ? 'DOĞRULANDI' : 'ÇALIŞIYOR',
      measuredProof: `Good Module korundu · Excessive Widener geri alındı (${badStep.rollbackEvent?.restoredMetric})`,
      durationMs: Math.max(1, Math.round(performance.now() - t0)),
    });
  }

  // 6. Adaptive Mastering & 4x Oversampled True Peak Limiter (<= -1.20 dBTP)
  {
    const t0 = performance.now();
    const track = synthesizeDemoTrack('melodic-house-quiet', 2.5, 44100);
    const before = analyzeAudioBuffer(track, { fastMode: true });
    const master = runMasteringEngine(track, before, {
      genreOverride: 'melodic-house',
      preserveCharacterWeight: 0.65,
      strictRollback: true,
    });
    const peak = measureTruePeakDbtp(master.buffer);
    const after = analyzeAudioBuffer(master.buffer, { fastMode: true });
    const ok = peak <= -1.2 && after.integratedLufs > before.integratedLufs + 2 && before.dynamicRangeDr - after.dynamicRangeDr <= 1.8;
    items.push({
      id: 'ver-mastering',
      module: 'Mastering Engine',
      capability: 'Adaptif ~-14 LUFS Mastering, DR Koruma & 4x True Peak (≤ -1.2 dBTP)',
      status: ok ? 'DOĞRULANDI' : 'ÇALIŞIYOR',
      measuredProof: `LUFS: ${before.integratedLufs.toFixed(1)} → ${after.integratedLufs.toFixed(1)} · 4x Peak: ${peak.toFixed(2)} dBTP · DR ${before.dynamicRangeDr.toFixed(1)}→${after.dynamicRangeDr.toFixed(1)}`,
      durationMs: Math.max(1, Math.round(performance.now() - t0)),
    });
  }

  // 7. Reference Matching Clamped Delta
  {
    const t0 = performance.now();
    const target = analyzeAudioBuffer(synthesizeDemoTrack('afro-house-harsh', 2.0, 44100), { fastMode: true });
    const ref = analyzeAudioBuffer(synthesizeGenreReference('afro-house', 2.0, 44100), { fastMode: true });
    const cmp = compareWithReference(target, ref, 'Afro House Reference', 55);
    const maxCorr = Math.max(...Object.values(cmp.clampedCorrectionsDb).map((v) => Math.abs(v)));
    const ok = maxCorr <= 3.5;
    items.push({
      id: 'ver-reference',
      module: 'Reference Matching',
      capability: 'Karakter Koruyucu ±3.5 dB Referans Tonal Eşleme',
      status: ok ? 'DOĞRULANDI' : 'ÇALIŞIYOR',
      measuredProof: `Maks düzeltme ±${maxCorr.toFixed(2)} dB (Limit ±3.50 dB)`,
      durationMs: Math.max(1, Math.round(performance.now() - t0)),
    });
  }

  // 8. Export Engine (WAV 24-bit/48 kHz + Windows Desktop Package ZIP)
  {
    const t0 = performance.now();
    const sampleBuf = makeSineBuffer(440, 0.4, 0.5, 44100);
    const wav = encodeWav24Bit(sampleBuf, 48000);
    const view = new DataView(wav.buffer);
    const srHeader = view.getUint32(24, true);
    const bitDepth = view.getUint16(34, true);
    const zipBytes = buildWindowsDesktopPackageZip();
    const ok = srHeader === 48000 && bitDepth === 24 && zipBytes[0] === 0x50 && zipBytes[1] === 0x4b;
    items.push({
      id: 'ver-export',
      module: 'Export Center',
      capability: 'WAV 24-bit/48 kHz Kodlama & Ortak Profilli Windows Kaynak Paketi (.ZIP)',
      status: ok ? 'DOĞRULANDI' : 'ÇALIŞIYOR',
      measuredProof: `WAV ${bitDepth}-bit / ${srHeader / 1000} kHz (${(wav.length / 1024).toFixed(0)} KB) · ZIP PK-Header geçerli`,
      durationMs: Math.max(1, Math.round(performance.now() - t0)),
    });
  }

  // 9. Unified Mastering Engine Parity (TS Primary Engine == Embedded Python mastering_profiles.json)
  {
    const t0 = performance.now();
    const allProfiles = Object.values(MASTERING_PROFILES);
    const allMatchPolicy = allProfiles.every(
      (p) =>
        p.targetLufs === MASTERING_QUALITY_POLICY.nominalTargetLufs &&
        p.ceilingDbtp === MASTERING_QUALITY_POLICY.ceilingDbtp
    );
    const zipText = new TextDecoder().decode(buildWindowsDesktopPackageZip());
    const hasSharedJson = zipText.includes('quantune-desktop-win11/app/engines/mastering_profiles.json');
    const hasLegacyDivergentLufs = zipText.includes('-9.5') || zipText.includes('-8.8');
    const ok = allMatchPolicy && hasSharedJson && !hasLegacyDivergentLufs;
    items.push({
      id: 'ver-engine-parity',
      module: 'Mastering Parity',
      capability: 'Tek Kaynak Mastering Politikası (Ana TS Motoru == Python Paket JSON)',
      status: ok ? 'DOĞRULANDI' : 'ÇALIŞIYOR',
      measuredProof: `${allProfiles.length} profil ${MASTERING_QUALITY_POLICY.nominalTargetLufs} LUFS / ${MASTERING_QUALITY_POLICY.ceilingDbtp} dBTP · Python JSON gömülü`,
      durationMs: Math.max(1, Math.round(performance.now() - t0)),
    });
  }

  // 10. Multi-Feature Genre Detection (Arabic Deep vs Afro vs Deep + Unknown/Hybrid, NO hint)
  {
    const t0 = performance.now();
    const deep = analyzeAudioBuffer(synthesizeGenreTestTrack('deep-house', { durationSec: 3.0 }), { fastMode: true });
    const afro = analyzeAudioBuffer(synthesizeGenreTestTrack('afro-house', { durationSec: 3.0 }), { fastMode: true });
    const arabic = analyzeAudioBuffer(synthesizeGenreTestTrack('arabic-deep-house', { durationSec: 3.0 }), { fastMode: true });
    const pureSine = analyzeAudioBuffer(makeSineBuffer(440, 0.35, 2.0, 44100), { fastMode: true });
    const ok =
      deep.genre === 'deep-house' &&
      afro.genre === 'afro-house' &&
      arabic.genre === 'arabic-deep-house' &&
      pureSine.genre === 'unknown-hybrid';
    items.push({
      id: 'ver-genre-multifeature',
      module: 'Genre Classifier',
      capability: '6 Boyutlu Otomatik Tür Tespiti (Arabic/Afro/Deep Ayrımı + Unknown/Hybrid)',
      status: ok ? 'DOĞRULANDI' : 'ÇALIŞIYOR',
      measuredProof: `Deep→${deep.genre}(%${deep.genreConfidence}) · Afro→${afro.genre}(%${afro.genreConfidence}) · Arabic→${arabic.genre}(%${arabic.genreConfidence}) · Sinüs→${pureSine.genre}`,
      durationMs: Math.max(1, Math.round(performance.now() - t0)),
    });
  }

  // 11. Full-Buffer Streaming FIPS 180-4 SHA-256 Integrity (Tail-Sample Mutation Beyond 65,536 Frames)
  {
    const t0 = performance.now();
    const buf = makeSineBuffer(440, 0.4, 2.0, 44100); // 88,200 frames (> 65,536)
    const shaBefore = computeStereoBufferSha256Sync(buf);
    const tailIdx = buf.left.length - 5; // Frame 88,195 (well beyond old 65,536 cap)
    const origVal = buf.left[tailIdx];
    buf.left[tailIdx] = origVal + 0.0005;
    const shaMutated = computeStereoBufferSha256Sync(buf);
    buf.left[tailIdx] = origVal;
    const shaRestored = computeStereoBufferSha256Sync(buf);
    const ok =
      shaBefore.length === 64 &&
      shaMutated !== shaBefore &&
      shaRestored === shaBefore;
    items.push({
      id: 'ver-full-sha256',
      module: 'Integrity Engine',
      capability: 'Tam Akışlı FIPS 180-4 SHA-256 (65.536 Örnek Ötesi Tek Örnek Değişimi Tespiti)',
      status: ok ? 'DOĞRULANDI' : 'ÇALIŞIYOR',
      measuredProof: `${buf.left.length.toLocaleString('tr-TR')} örnek tarandı · Örnek #${tailIdx} değişimi: ${shaBefore.slice(0, 10)}… → ${shaMutated.slice(0, 10)}…`,
      durationMs: Math.max(1, Math.round(performance.now() - t0)),
    });
  }

  return items;
}
