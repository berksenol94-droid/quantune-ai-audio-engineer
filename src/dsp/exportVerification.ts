import { isPipelineCancelledError, PipelineCancelledError } from './runtimeSafety';
import type { AnalysisReport, BandDeltaRow, ProjectSession, StereoBuffer } from './types';

export type ExportFormatId = 'wav24' | 'wav16' | 'mp3' | 'flac' | 'aac';

export interface ExportFormatSpec {
  id: ExportFormatId;
  label: string;
  shortLabel: string;
  extension: 'wav' | 'mp3' | 'flac' | 'm4a';
  mimeType: string;
  lossless: boolean;
  bitDepthLabel: string;
  description: string;
  maxLufsDeltaLu: number;
  maxTruePeakDeltaDb: number;
  maxTruePeakCeilingDbtp: number;
  maxClippedSamples: number;
  maxPhaseDrop: number;
}

export const EXPORT_FORMAT_SPECS: Record<ExportFormatId, ExportFormatSpec> = {
  wav24: {
    id: 'wav24',
    label: 'Master WAV (24-bit PCM)',
    shortLabel: 'WAV 24-bit',
    extension: 'wav',
    mimeType: 'audio/wav',
    lossless: true,
    bitDepthLabel: '24-bit PCM',
    description: 'Stüdyo dağıtımı ve arşivleme için sıkıştırılmamış 24-bit PCM master. Diskten yeniden açılıp bağımsız ölçülür.',
    maxLufsDeltaLu: 0.35,
    maxTruePeakDeltaDb: 0.25,
    maxTruePeakCeilingDbtp: -1.2,
    maxClippedSamples: 0,
    maxPhaseDrop: 0.02,
  },
  wav16: {
    id: 'wav16',
    label: 'CD / Dağıtım WAV (16-bit TPDF Dither)',
    shortLabel: 'WAV 16-bit',
    extension: 'wav',
    mimeType: 'audio/wav',
    lossless: true,
    bitDepthLabel: '16-bit TPDF PCM',
    description: 'Triangular (TPDF) dither ile 16-bit CD/dağıtım PCM. FFmpeg ile kodlanır, yeniden açılır ve bağımsız QC ile doğrulanır.',
    maxLufsDeltaLu: 0.4,
    maxTruePeakDeltaDb: 0.3,
    maxTruePeakCeilingDbtp: -1.2,
    maxClippedSamples: 0,
    maxPhaseDrop: 0.02,
  },
  flac: {
    id: 'flac',
    label: 'FLAC Lossless (24-bit)',
    shortLabel: 'FLAC 24-bit',
    extension: 'flac',
    mimeType: 'audio/flac',
    lossless: true,
    bitDepthLabel: '24-bit Lossless',
    description: 'Yerel FFmpeg FLAC kodlayıcı ile kayıpsız sıkıştırma; oluşturulan .flac dosyası yeniden açılıp bağımsız QC ile doğrulanır.',
    maxLufsDeltaLu: 0.35,
    maxTruePeakDeltaDb: 0.25,
    maxTruePeakCeilingDbtp: -1.2,
    maxClippedSamples: 0,
    maxPhaseDrop: 0.02,
  },
  mp3: {
    id: 'mp3',
    label: 'MP3 (320 kbps CBR)',
    shortLabel: 'MP3 320k',
    extension: 'mp3',
    mimeType: 'audio/mpeg',
    lossless: false,
    bitDepthLabel: '320 kbps LAME',
    description: 'Yerel FFmpeg libmp3lame 320 kbps çıktı; oluşturulan .mp3 dosyası yeniden açılıp inter-sample True Peak ve QC ile doğrulanır.',
    maxLufsDeltaLu: 0.6,
    maxTruePeakDeltaDb: 0.85,
    maxTruePeakCeilingDbtp: -0.5,
    maxClippedSamples: 0,
    maxPhaseDrop: 0.03,
  },
  aac: {
    id: 'aac',
    label: 'AAC / M4A (256 kbps Streaming)',
    shortLabel: 'AAC 256k',
    extension: 'm4a',
    mimeType: 'audio/mp4',
    lossless: false,
    bitDepthLabel: '256 kbps AAC-LC',
    description: 'Apple Music ve modern dijital yayın standardı 256 kbps AAC (.m4a); dosya diskten yeniden açılıp True Peak ve QC ile doğrulanır.',
    maxLufsDeltaLu: 0.6,
    maxTruePeakDeltaDb: 0.85,
    maxTruePeakCeilingDbtp: -0.5,
    maxClippedSamples: 0,
    maxPhaseDrop: 0.03,
  },
};

export interface ReopenedExportMeasurements {
  integratedLufs: number;
  truePeakDbtp: number;
  rmsDb: number;
  dynamicRangeDr: number;
  phaseCorrelation: number;
  stereoWidth: number;
  clippedSamples: number;
  sampleRate: number;
  durationSec: number;
  bandDeltas: BandDeltaRow[];
}

export interface ExportFormatQcCheck {
  id: string;
  label: string;
  measured: string;
  threshold: string;
  verdict: 'passed' | 'warning' | 'failed';
}

export interface VerifiedFormatExportResult {
  format: ExportFormatId;
  fileName: string;
  mimeType: string;
  byteLength: number;
  sha256: string;
  codecName: string;
  containerFormat: string;
  sampleRate: number;
  channels: number;
  bitRateKbps: number | null;
  bitDepth: number | null;
  verifiedFromDisk: boolean;
  reopened: ReopenedExportMeasurements;
  lufsDeltaLu: number;
  truePeakDeltaDb: number;
  phaseDelta: number;
  qcApproved: boolean;
  qcVerdict: 'PASS' | 'WARN' | 'FAIL';
  qcChecks: ExportFormatQcCheck[];
  blockReason: string | null;
  exportedAt: string;
}

export interface ExportGateEvaluation {
  allowed: boolean;
  reasons: string[];
}

/**
 * Hard Export Gate (Rule 5 & Rule 6):
 * Export is strictly blocked whenever QC failed, source SHA-256 integrity is unverified,
 * or post-export re-opened WAV verification has not passed.
 */
export function evaluateExportGate(
  session: ProjectSession | null,
  processedBuffer: StereoBuffer | null
): ExportGateEvaluation {
  const reasons: string[] = [];
  if (!session || !processedBuffer) {
    reasons.push('Henüz doğrulanmış bir master oturumu bulunmuyor.');
    return { allowed: false, reasons };
  }
  if (!session.sourceIntegrityVerified) {
    reasons.push('Orijinal dosya SHA-256 bütünlük doğrulaması başarısız.');
  }
  if (!session.qcReport.approved) {
    reasons.push(
      `Bağımsız QC başarısız (${session.qcReport.failedChecks.length} zorunlu denetim geçemedi) — dışa aktarım kesin olarak engellendi.`
    );
  }
  if (!session.finalMasterVerification?.postExportAnalysisVerified) {
    reasons.push('Export sonrası yeniden açılan WAV bağımsız ölçüm onayı tamamlanmadı.');
  }
  return {
    allowed: reasons.length === 0,
    reasons,
  };
}

export interface ReopenedExportQcInput {
  format: ExportFormatId;
  preExport: Pick<
    AnalysisReport,
    'integratedLufs' | 'truePeakDbtp' | 'rmsDb' | 'dynamicRangeDr' | 'phaseCorrelation' | 'stereoWidth' | 'bands8'
  >;
  reopened: ReopenedExportMeasurements;
}

/**
 * Evaluates independent QC checks directly on a re-opened, decoded exported file (WAV / MP3 / FLAC).
 * Never returns PASS if clipping, ceiling violation, loudness drift, or phase collapse occurs.
 */
export function evaluateReopenedExportQc(input: ReopenedExportQcInput): {
  qcApproved: boolean;
  qcVerdict: 'PASS' | 'WARN' | 'FAIL';
  lufsDeltaLu: number;
  truePeakDeltaDb: number;
  phaseDelta: number;
  checks: ExportFormatQcCheck[];
  blockReason: string | null;
} {
  const spec = EXPORT_FORMAT_SPECS[input.format];
  const lufsDeltaLu = Number((input.reopened.integratedLufs - input.preExport.integratedLufs).toFixed(2));
  const truePeakDeltaDb = Number((input.reopened.truePeakDbtp - input.preExport.truePeakDbtp).toFixed(2));
  const phaseDelta = Number((input.reopened.phaseCorrelation - input.preExport.phaseCorrelation).toFixed(3));

  const checks: ExportFormatQcCheck[] = [];

  // 1. Re-opened Integrated LUFS consistency
  const lufsOk = Number.isFinite(input.reopened.integratedLufs) && Math.abs(lufsDeltaLu) <= spec.maxLufsDeltaLu;
  checks.push({
    id: 'reopen-lufs',
    label: 'Yeniden Açılan Integrated LUFS',
    measured: `${input.reopened.integratedLufs.toFixed(2)} LUFS (Δ${lufsDeltaLu >= 0 ? '+' : ''}${lufsDeltaLu.toFixed(2)} LU)`,
    threshold: `|ΔLUFS| ≤ ${spec.maxLufsDeltaLu.toFixed(2)} LU`,
    verdict: lufsOk ? 'passed' : 'failed',
  });

  // 2. Re-opened 4x Oversampled True Peak ceiling & delta
  const tpCeilingHardOk =
    Number.isFinite(input.reopened.truePeakDbtp) &&
    input.reopened.truePeakDbtp <= spec.maxTruePeakCeilingDbtp;
  const tpDeltaOk = Math.abs(truePeakDeltaDb) <= spec.maxTruePeakDeltaDb;
  const mp3SoftWarn =
    !spec.lossless &&
    tpCeilingHardOk &&
    tpDeltaOk &&
    input.reopened.truePeakDbtp > -1.2;

  checks.push({
    id: 'reopen-true-peak',
    label: 'Yeniden Açılan 4x True Peak',
    measured: `${input.reopened.truePeakDbtp.toFixed(2)} dBTP (Δ${truePeakDeltaDb >= 0 ? '+' : ''}${truePeakDeltaDb.toFixed(2)} dB)`,
    threshold: `≤ ${spec.maxTruePeakCeilingDbtp.toFixed(2)} dBTP · |ΔTP| ≤ ${spec.maxTruePeakDeltaDb.toFixed(2)} dB`,
    verdict: !tpCeilingHardOk || !tpDeltaOk ? 'failed' : mp3SoftWarn ? 'warning' : 'passed',
  });

  // 3. Re-opened Clipping check (0 sample required across all formats)
  const clipOk = input.reopened.clippedSamples <= spec.maxClippedSamples;
  checks.push({
    id: 'reopen-clipping',
    label: 'Yeniden Açılan Clipping',
    measured: `${input.reopened.clippedSamples} sample`,
    threshold: `≤ ${spec.maxClippedSamples} sample`,
    verdict: clipOk ? 'passed' : 'failed',
  });

  // 4. Re-opened Phase Correlation check
  const phaseOk =
    Number.isFinite(input.reopened.phaseCorrelation) &&
    input.reopened.phaseCorrelation >= 0.5 &&
    phaseDelta >= -spec.maxPhaseDrop;
  checks.push({
    id: 'reopen-phase',
    label: 'Yeniden Açılan Faz Korelasyonu',
    measured: `${input.reopened.phaseCorrelation.toFixed(3)} (Δ${phaseDelta >= 0 ? '+' : ''}${phaseDelta.toFixed(3)})`,
    threshold: `≥ 0.500 · düşüş ≤ ${spec.maxPhaseDrop.toFixed(3)}`,
    verdict: phaseOk ? 'passed' : 'failed',
  });

  // 5. Re-opened Dynamic Range sanity check
  const drLoss = Number((input.preExport.dynamicRangeDr - input.reopened.dynamicRangeDr).toFixed(2));
  const drOk = Number.isFinite(input.reopened.dynamicRangeDr) && drLoss <= (spec.lossless ? 0.5 : 1.0);
  checks.push({
    id: 'reopen-dr',
    label: 'Yeniden Açılan Dinamik Aralık',
    measured: `DR ${input.reopened.dynamicRangeDr.toFixed(1)} (Δ${-drLoss >= 0 ? '+' : ''}${(-drLoss).toFixed(1)})`,
    threshold: `Kayıp ≤ ${spec.lossless ? '0.5' : '1.0'} DR`,
    verdict: drOk ? 'passed' : 'failed',
  });

  const failed = checks.filter((c) => c.verdict === 'failed');
  const warnings = checks.filter((c) => c.verdict === 'warning');
  const qcApproved = failed.length === 0;
  const qcVerdict: 'PASS' | 'WARN' | 'FAIL' = !qcApproved
    ? 'FAIL'
    : warnings.length > 0
      ? 'WARN'
      : 'PASS';

  const blockReason =
    failed.length > 0
      ? `${spec.shortLabel} yeniden açılan dosya QC başarısız (${failed.map((f) => `${f.label}: ${f.measured}`).join(' · ')}) — dışa aktarım engellendi.`
      : null;

  return {
    qcApproved,
    qcVerdict,
    lufsDeltaLu,
    truePeakDeltaDb,
    phaseDelta,
    checks,
    blockReason,
  };
}

/**
 * Generates collision-free studio export filenames containing track stem, timestamp, runId,
 * short SHA-256 hash, and format metadata.
 */
export function buildVerifiedExportFileName(params: {
  sourceFileName: string;
  format: ExportFormatId;
  sampleRate: 44100 | 48000;
  runId: string;
  sha256: string;
  date?: Date;
}): string {
  const stem = (params.sourceFileName || 'quantune_track')
    .replace(/\.[^/.]+$/, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'quantune_track';
  const d = params.date ?? new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  const safeRun = params.runId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'run';
  const shortSha = params.sha256.replace(/[^a-f0-9]/gi, '').slice(0, 8) || 'verified';
  const srTag = params.sampleRate === 44100 ? '44.1kHz' : '48kHz';

  switch (params.format) {
    case 'wav24':
      return `${stem}_QUANTUNE_${stamp}_${safeRun}_${shortSha}_24bit_${srTag}.wav`;
    case 'wav16':
      return `${stem}_QUANTUNE_${stamp}_${safeRun}_${shortSha}_16bit_${srTag}.wav`;
    case 'flac':
      return `${stem}_QUANTUNE_${stamp}_${safeRun}_${shortSha}_24bit_${srTag}.flac`;
    case 'mp3':
      return `${stem}_QUANTUNE_${stamp}_${safeRun}_${shortSha}_320kbps_${srTag}.mp3`;
    case 'aac':
      return `${stem}_QUANTUNE_${stamp}_${safeRun}_${shortSha}_256kbps_${srTag}.m4a`;
  }
}

/**
 * Calls the local Express + FFmpeg verified export endpoint which writes the real WAV/MP3/FLAC file
 * to disk, probes it with ffprobe, decodes it back to PCM, runs independent acoustic measurements,
 * and blocks returning any audio if re-opened QC fails.
 */
export async function exportAndVerifyFormatViaServer(params: {
  wavBytes: Uint8Array;
  format: ExportFormatId;
  sampleRate: 44100 | 48000;
  runId: string;
  sourceFileName: string;
  preExport: ReopenedExportQcInput['preExport'];
  signal?: AbortSignal;
}): Promise<{ blob: Blob; verification: VerifiedFormatExportResult }> {
  const url = `/api/export-transcode-verify?format=${encodeURIComponent(params.format)}&sampleRate=${params.sampleRate}&runId=${encodeURIComponent(params.runId)}`;
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      signal: params.signal,
      headers: {
        'Content-Type': 'audio/wav',
        'X-Pre-Export-Metrics': encodeURIComponent(
          JSON.stringify({
            integratedLufs: params.preExport.integratedLufs,
            truePeakDbtp: params.preExport.truePeakDbtp,
            rmsDb: params.preExport.rmsDb,
            dynamicRangeDr: params.preExport.dynamicRangeDr,
            phaseCorrelation: params.preExport.phaseCorrelation,
            stereoWidth: params.preExport.stereoWidth,
            bands8: params.preExport.bands8,
          })
        ),
        'X-Source-File-Name': encodeURIComponent(params.sourceFileName),
      },
      body: new Blob([params.wavBytes.buffer as ArrayBuffer], { type: 'audio/wav' }),
    });
  } catch (err) {
    if (params.signal?.aborted || isPipelineCancelledError(err)) {
      throw new PipelineCancelledError(`${EXPORT_FORMAT_SPECS[params.format].shortLabel} dışa aktarımı`);
    }
    throw err;
  }

  if (!res.ok) {
    let errDetail = `Doğrulamalı export hatası (${res.status})`;
    try {
      const errJson = (await res.json()) as {
        error?: string;
        verification?: VerifiedFormatExportResult;
      };
      if (errJson.verification?.blockReason) {
        errDetail = errJson.verification.blockReason;
      } else if (errJson.error) {
        errDetail = errJson.error;
      }
    } catch {
      const txt = await res.text().catch(() => '');
      if (txt) errDetail = txt;
    }
    throw new Error(errDetail);
  }

  const verifyHeader = res.headers.get('X-Quantune-Export-Verify');
  if (!verifyHeader) {
    throw new Error('Sunucu yeniden açılan dosya QC doğrulama başlığını döndürmedi — dışa aktarım engellendi.');
  }

  const decodedJson = atob(verifyHeader);
  const bytes = Uint8Array.from(decodedJson, (c) => c.charCodeAt(0));
  const verification = JSON.parse(new TextDecoder().decode(bytes)) as VerifiedFormatExportResult;

  if (!verification.qcApproved || !verification.verifiedFromDisk) {
    throw new Error(
      verification.blockReason || 'Yeniden açılan dosya bağımsız QC onayından geçemedi — dışa aktarım engellendi.'
    );
  }

  const blob = await res.blob();
  if (blob.size !== verification.byteLength || blob.size < 44) {
    throw new Error(
      `İndirilen dosya boyutu sunucu doğrulamasıyla uyuşmuyor (${blob.size} B ≠ ${verification.byteLength} B).`
    );
  }

  return { blob, verification };
}
