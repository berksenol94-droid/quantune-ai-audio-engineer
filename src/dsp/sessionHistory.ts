import type { VerifiedFormatExportResult } from './exportVerification';
import type {
  EngineSettings,
  ProjectHistoryExportEntry,
  ProjectHistoryRecord,
  ProjectSession,
} from './types';

const FORBIDDEN_BINARY_KEYS = new Set([
  'buffer',
  'sourceBuffer',
  'processedBuffer',
  'wavBytes',
  'finalWavBytes',
  'audioData',
  'pcm',
  'left',
  'right',
  'blob',
  'rawFile',
  'sourceFile',
]);

/**
 * Recursively strips any binary / typed-array / audio-buffer fields so localStorage
 * Session History NEVER stores audio data — strictly metrics, settings, reports, and SHA-256 hashes.
 */
export function sanitizeHistoryRecordForStorage(record: ProjectHistoryRecord): ProjectHistoryRecord {
  const clean = (value: unknown): unknown => {
    if (value === null || value === undefined) return value;
    if (
      value instanceof Float32Array ||
      value instanceof Uint8Array ||
      value instanceof ArrayBuffer ||
      (typeof Blob !== 'undefined' && value instanceof Blob)
    ) {
      return undefined;
    }
    if (Array.isArray(value)) {
      return value.map(clean).filter((item) => item !== undefined);
    }
    if (typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (FORBIDDEN_BINARY_KEYS.has(k)) continue;
        const cleanedVal = clean(v);
        if (cleanedVal !== undefined) out[k] = cleanedVal;
      }
      return out;
    }
    return value;
  };

  return clean(record) as ProjectHistoryRecord;
}

/**
 * Creates a rich, audio-free ProjectHistoryRecord from a completed ProjectSession and EngineSettings.
 */
export function createHistoryRecordFromSession(
  session: ProjectSession,
  settings: EngineSettings,
  sourceOrigin: 'user' | 'synthetic'
): ProjectHistoryRecord {
  const passedCount = session.qcReport.checks.filter((c) => c.verdict !== 'failed').length;
  const totalCount = session.qcReport.checks.length;
  const resonances = session.afterAnalysis.resonances ?? [];

  const record: ProjectHistoryRecord = {
    id: session.id,
    runId: session.runId,
    fileName: session.fileName,
    sourceFormat: session.sourceFormat,
    sourceOrigin,
    sha256: session.sha256,
    sha256Short: session.sha256.slice(0, 12),
    sourceFileSha256: session.sourceFileSha256,
    pcmSha256: session.sourceSha256Before,
    exportedWavSha256: session.finalMasterVerification?.wavSha256,
    genreLabel: session.masteringProfile.name,
    beforeLufs: session.beforeAnalysis.integratedLufs,
    afterLufs: session.afterAnalysis.integratedLufs,
    beforePeak: session.beforeAnalysis.truePeakDbtp,
    afterPeak: session.afterAnalysis.truePeakDbtp,
    beforeDr: session.beforeAnalysis.dynamicRangeDr,
    afterDr: session.afterAnalysis.dynamicRangeDr,
    beforePhase: session.beforeAnalysis.phaseCorrelation,
    afterPhase: session.afterAnalysis.phaseCorrelation,
    beforeClips: session.beforeAnalysis.clippedSamples,
    afterClips: session.afterAnalysis.clippedSamples,
    qcStatus: session.qcReport.overallStatus,
    qcApproved: session.qcReport.approved,
    qcPassedCount: passedCount,
    qcTotalCount: totalCount,
    rollbacksCount: session.qcReport.rollbacks.length,
    decisionPlanSummary: session.decisionPlan?.summary,
    resonanceSummary:
      resonances.length > 0
        ? resonances.map((r) => `${Math.round(r.frequencyHz)} Hz (+${r.excessDb.toFixed(1)} dB)`).join(', ')
        : 'Kritik rezonans tespit edilmedi',
    settingsSnapshot: {
      exportSampleRate: settings.exportSampleRate,
      strictQcRollback: settings.strictQcRollback,
      referenceMatchEnabled: settings.referenceMatchEnabled,
      preserveCharacterWeight: settings.preserveCharacterWeight,
      loudnessMatchedAB: settings.loudnessMatchedAB,
      genreOverride: settings.genreOverride,
      processingProfile: settings.processingProfile ?? 'natural-transparent',
    },
    exports: [],
    createdAt: session.createdAt,
  };

  return sanitizeHistoryRecordForStorage(record);
}

/**
 * Appends a verified real-file export entry (WAV/MP3/FLAC) to the matching session history record.
 */
export function appendVerifiedExportToHistory(
  history: ProjectHistoryRecord[],
  sessionId: string,
  verification: VerifiedFormatExportResult
): ProjectHistoryRecord[] {
  const entry: ProjectHistoryExportEntry = {
    format: verification.format,
    fileName: verification.fileName,
    sha256: verification.sha256,
    byteLength: verification.byteLength,
    sampleRate: verification.sampleRate,
    codecName: verification.codecName,
    reopenedLufs: verification.reopened.integratedLufs,
    reopenedTruePeakDbtp: verification.reopened.truePeakDbtp,
    reopenedClippedSamples: verification.reopened.clippedSamples,
    qcVerdict: verification.qcVerdict,
    qcApproved: verification.qcApproved,
    exportedAt: verification.exportedAt,
  };

  return history.map((rec) => {
    if (rec.id !== sessionId) return rec;
    const prevExports = Array.isArray(rec.exports) ? rec.exports : [];
    return sanitizeHistoryRecordForStorage({
      ...rec,
      exports: [entry, ...prevExports].slice(0, 12),
    });
  });
}

export interface SessionHistoryComparison {
  recordA: ProjectHistoryRecord;
  recordB: ProjectHistoryRecord;
  sameSourceSha256: boolean;
  afterLufsDeltaLu: number;
  afterPeakDeltaDb: number;
  afterDrDelta: number | null;
  afterPhaseDelta: number | null;
  rollbacksDelta: number;
  summary: string;
}

/**
 * Compares two local session history records side-by-side (B minus A).
 */
export function compareHistoryRecords(
  recordA: ProjectHistoryRecord,
  recordB: ProjectHistoryRecord
): SessionHistoryComparison {
  const shaA = recordA.sha256 || recordA.sha256Short;
  const shaB = recordB.sha256 || recordB.sha256Short;
  const sameSourceSha256 = Boolean(shaA && shaB && shaA === shaB);
  const afterLufsDeltaLu = Number((recordB.afterLufs - recordA.afterLufs).toFixed(2));
  const afterPeakDeltaDb = Number((recordB.afterPeak - recordA.afterPeak).toFixed(2));
  const afterDrDelta =
    typeof recordA.afterDr === 'number' && typeof recordB.afterDr === 'number'
      ? Number((recordB.afterDr - recordA.afterDr).toFixed(2))
      : null;
  const afterPhaseDelta =
    typeof recordA.afterPhase === 'number' && typeof recordB.afterPhase === 'number'
      ? Number((recordB.afterPhase - recordA.afterPhase).toFixed(3))
      : null;
  const rollbacksDelta = recordB.rollbacksCount - recordA.rollbacksCount;

  const summary = sameSourceSha256
    ? `Aynı kaynak dosya (${recordA.sha256Short}) üzerinde iki oturum karşılaştırılıyor: ΔLUFS ${afterLufsDeltaLu >= 0 ? '+' : ''}${afterLufsDeltaLu} LU, ΔTrue Peak ${afterPeakDeltaDb >= 0 ? '+' : ''}${afterPeakDeltaDb} dB${afterDrDelta !== null ? `, ΔDR ${afterDrDelta >= 0 ? '+' : ''}${afterDrDelta}` : ''}.`
    : `Farklı kaynaklar (${recordA.fileName} vs ${recordB.fileName}) karşılaştırılıyor: ΔLUFS ${afterLufsDeltaLu >= 0 ? '+' : ''}${afterLufsDeltaLu} LU, ΔTrue Peak ${afterPeakDeltaDb >= 0 ? '+' : ''}${afterPeakDeltaDb} dB.`;

  return {
    recordA,
    recordB,
    sameSourceSha256,
    afterLufsDeltaLu,
    afterPeakDeltaDb,
    afterDrDelta,
    afterPhaseDelta,
    rollbacksDelta,
    summary,
  };
}

/**
 * Generates a complete, auditable JSON engineering report (strictly metrics/reports/SHA-256 — zero audio PCM).
 */
export function buildSessionReportJson(
  session: ProjectSession,
  settings: EngineSettings,
  verifiedExports: VerifiedFormatExportResult[],
  sourceOrigin: 'user' | 'synthetic'
): string {
  const payload = {
    reportVersion: 'quantune-engineering-report-v5',
    generatedAt: new Date().toISOString(),
    sourceOrigin,
    windows11ExeVerification: 'DOĞRULANMADI (Web/Linux çalışma ortamı — Electron Windows 11 .exe derlemesi Windows üzerinde henüz doğrulanmadı)',
    track: {
      fileName: session.fileName,
      runId: session.runId,
      sourceFormat: session.sourceFormat,
      sampleRate: session.sampleRate,
      durationSec: Number(session.durationSec.toFixed(3)),
      genre: session.masteringProfile.name,
      bpm: session.beforeAnalysis.bpm,
      musicalKey: session.beforeAnalysis.musicalKey,
    },
    integrity: {
      sourceIntegrityVerified: session.sourceIntegrityVerified,
      sourceFileSha256Before: session.sourceFileSha256Before ?? null,
      sourceFileSha256After: session.sourceFileSha256After ?? null,
      pcmSha256Before: session.sourceSha256Before,
      pcmSha256After: session.sourceSha256After,
      finalWavSha256: session.finalMasterVerification?.wavSha256 ?? null,
    },
    metrics: {
      before: {
        integratedLufs: session.beforeAnalysis.integratedLufs,
        truePeakDbtp: session.beforeAnalysis.truePeakDbtp,
        rmsDb: session.beforeAnalysis.rmsDb,
        dynamicRangeDr: session.beforeAnalysis.dynamicRangeDr,
        phaseCorrelation: session.beforeAnalysis.phaseCorrelation,
        stereoWidthPct: session.beforeAnalysis.stereoWidth,
        clippedSamples: session.beforeAnalysis.clippedSamples,
      },
      after: {
        source: session.finalMeasurementsSource ?? 'pre-export-buffer',
        integratedLufs: session.afterAnalysis.integratedLufs,
        truePeakDbtp: session.afterAnalysis.truePeakDbtp,
        rmsDb: session.afterAnalysis.rmsDb,
        dynamicRangeDr: session.afterAnalysis.dynamicRangeDr,
        phaseCorrelation: session.afterAnalysis.phaseCorrelation,
        stereoWidthPct: session.afterAnalysis.stereoWidth,
        clippedSamples: session.afterAnalysis.clippedSamples,
        resonances: session.afterAnalysis.resonances,
      },
    },
    settingsSnapshot: {
      exportSampleRate: settings.exportSampleRate,
      strictQcRollback: settings.strictQcRollback,
      referenceMatchEnabled: settings.referenceMatchEnabled,
      preserveCharacterWeight: settings.preserveCharacterWeight,
      loudnessMatchedAB: settings.loudnessMatchedAB,
      genreOverride: settings.genreOverride,
      processingProfile: settings.processingProfile ?? 'natural-transparent',
    },
    qc: {
      approved: session.qcReport.approved,
      overallStatus: session.qcReport.overallStatus,
      summary: session.qcReport.summary,
      checks: session.qcReport.checks,
      failedChecks: session.qcReport.failedChecks,
      rollbacks: session.qcReport.rollbacks,
      bandDeltas: session.qcReport.bandDeltas,
    },
    postExportWavComparison: session.postExportComparison ?? null,
    verifiedFormatExports: verifiedExports.map((v) => ({
      format: v.format,
      fileName: v.fileName,
      sha256: v.sha256,
      byteLength: v.byteLength,
      codecName: v.codecName,
      sampleRate: v.sampleRate,
      channels: v.channels,
      bitRateKbps: v.bitRateKbps,
      bitDepth: v.bitDepth,
      verifiedFromDisk: v.verifiedFromDisk,
      qcApproved: v.qcApproved,
      qcVerdict: v.qcVerdict,
      reopened: {
        integratedLufs: v.reopened.integratedLufs,
        truePeakDbtp: v.reopened.truePeakDbtp,
        rmsDb: v.reopened.rmsDb,
        dynamicRangeDr: v.reopened.dynamicRangeDr,
        phaseCorrelation: v.reopened.phaseCorrelation,
        stereoWidth: v.reopened.stereoWidth,
        clippedSamples: v.reopened.clippedSamples,
      },
      exportedAt: v.exportedAt,
    })),
  };

  return JSON.stringify(payload, null, 2);
}

/**
 * Generates a human-readable Markdown engineering report for archiving or client delivery.
 */
export function buildSessionReportMarkdown(
  session: ProjectSession,
  settings: EngineSettings,
  verifiedExports: VerifiedFormatExportResult[],
  sourceOrigin: 'user' | 'synthetic'
): string {
  const b = session.beforeAnalysis;
  const a = session.afterAnalysis;
  const lines: string[] = [
    `# QUANTUNE AI Audio Engineer — Mühendislik & Kalite Kontrol Raporu`,
    ``,
    `- **Parça:** ${session.fileName}`,
    `- **Kaynak Türü:** ${sourceOrigin === 'user' ? 'Kullanıcı Ses Dosyası (Gerçek Ses)' : 'Sentetik Diagnostic Sinyal'}`,
    `- **Run ID:** \`${session.runId}\``,
    `- **Tür Profili:** ${session.masteringProfile.name} (${b.bpm} BPM · ${b.musicalKey})`,
    `- **QC Kararı:** **${session.qcReport.overallStatus}** (${session.qcReport.approved ? 'ONAYLI' : 'ENGELLENDİ'})`,
    `- **İşlem Profili:** ${(settings.processingProfile ?? 'natural-transparent') === 'balanced-studio' ? 'Balanced / Studio (#2)' : 'Natural / Transparent (#1)'}`,
    `- **Windows 11 .EXE Durumu:** DOĞRULANMADI (Web/Linux çalışma ortamı — Electron Windows 11 .exe derlemesi Windows üzerinde henüz doğrulanmadı)`,
    ``,
    `## 1. SHA-256 Bütünlük Kayıtları`,
    `- **Kaynak Bütünlüğü:** ${session.sourceIntegrityVerified ? 'PASS (0 Değişiklik)' : 'FAIL'}`,
    `- **Ham Dosya SHA-256 (Önce / Sonra):** \`${session.sourceFileSha256Before ?? 'Yok'}\` / \`${session.sourceFileSha256After ?? 'Yok'}\``,
    `- **PCM SHA-256 (Önce / Sonra):** \`${session.sourceSha256Before}\` / \`${session.sourceSha256After}\``,
    `- **Final WAV SHA-256:** \`${session.finalMasterVerification?.wavSha256 ?? 'Yok'}\``,
    ``,
    `## 2. Önce → Sonra Ölçüm Özeti (${session.finalMeasurementsSource === 'exported-wav' ? 'Yeniden Açılan WAV' : 'Ön Tampon'})`,
    `| Ölçüt | Önce | Sonra |`,
    `| --- | ---: | ---: |`,
    `| Integrated LUFS | ${b.integratedLufs.toFixed(2)} LUFS | ${a.integratedLufs.toFixed(2)} LUFS |`,
    `| 4x True Peak | ${b.truePeakDbtp.toFixed(2)} dBTP | ${a.truePeakDbtp.toFixed(2)} dBTP |`,
    `| RMS Seviyesi | ${b.rmsDb.toFixed(2)} dB | ${a.rmsDb.toFixed(2)} dB |`,
    `| Dinamik Aralık (DR) | ${b.dynamicRangeDr.toFixed(1)} | ${a.dynamicRangeDr.toFixed(1)} |`,
    `| Faz Korelasyonu | ${b.phaseCorrelation.toFixed(3)} | ${a.phaseCorrelation.toFixed(3)} |`,
    `| Stereo Genişlik | %${b.stereoWidth.toFixed(1)} | %${a.stereoWidth.toFixed(1)} |`,
    `| Clipping | ${b.clippedSamples} | ${a.clippedSamples} |`,
    ``,
    `## 3. Bağımsız Kalite Kontrol (${session.qcReport.checks.length} Kontrol)`,
    `| Kontrol | Önce | Sonra | Eşik | Karar |`,
    `| --- | --- | --- | --- | --- |`,
    ...session.qcReport.checks.map(
      (c) => `| ${c.metric} | ${c.beforeValue} | ${c.afterValue} | ${c.threshold} | ${c.verdict.toUpperCase()} |`
    ),
    ``,
    `## 4. Rezonans Uyarıları (Otomatik Kesim Uygulanmaz)`,
    ...(a.resonances.length > 0
      ? a.resonances.map(
          (r) => `- ${Math.round(r.frequencyHz)} Hz (+${r.excessDb.toFixed(1)} dB, Q≈${r.qFactor.toFixed(1)}) — Otomatik kesilmedi; kulaktan inceleme önerilir.`
        )
      : [`- Kritik rezonans uyarısı tespit edilmedi.`]),
    ``,
    `## 5. Doğrulanmış Format Çıktıları (Diskten Yeniden Açılan Ölçümler)`,
    ...(verifiedExports.length > 0
      ? [
          `| Format | Dosya | Boyut | Yeniden Açılan LUFS | Yeniden Açılan 4x TP | Clip | QC | SHA-256 (İlk 16) |`,
          `| --- | --- | ---: | ---: | ---: | ---: | --- | --- |`,
          ...verifiedExports.map(
            (v) =>
              `| ${v.format.toUpperCase()} | \`${v.fileName}\` | ${(v.byteLength / 1024).toFixed(1)} KB | ${v.reopened.integratedLufs.toFixed(2)} | ${v.reopened.truePeakDbtp.toFixed(2)} dBTP | ${v.reopened.clippedSamples} | ${v.qcVerdict} | \`${v.sha256.slice(0, 16)}\` |`
          ),
        ]
      : [`- Bu oturumda henüz harici format (WAV 16/24, MP3 320k, FLAC) indirmesi doğrulanmadı.`]),
    ``,
    `## 6. Oturum Ayarları`,
    `- İşlem Profili: ${(settings.processingProfile ?? 'natural-transparent') === 'balanced-studio' ? 'Balanced / Studio' : 'Natural / Transparent'} · Karakter Koruma: %${Math.round(settings.preserveCharacterWeight * 100)} · Export Örnekleme Hızı: ${settings.exportSampleRate} Hz · Katı QC Rollback: ${settings.strictQcRollback ? 'Açık' : 'Kapalı'} · Referans Eşleme: ${settings.referenceMatchEnabled ? 'Açık' : 'Kapalı'} · Eşit Sesli A/B: ${settings.loudnessMatchedAB ? 'Açık' : 'Kapalı'}`,
  ];

  return lines.join('\n');
}
