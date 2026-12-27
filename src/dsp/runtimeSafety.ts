import type { StereoBuffer } from './types';

export class PipelineCancelledError extends Error {
  readonly code = 'QUANTUNE_CANCELLED';
  readonly stageLabel: string;

  constructor(stageLabel = 'İşlem') {
    super(`${stageLabel} kullanıcı tarafından güvenli biçimde iptal edildi. Orijinal ses ve önceki başarılı master korundu.`);
    this.name = 'PipelineCancelledError';
    this.stageLabel = stageLabel;
  }
}

export class MemoryBudgetExceededError extends Error {
  readonly code = 'QUANTUNE_MEMORY_LIMIT';
  readonly estimatedMb: number;
  readonly limitMb: number;

  constructor(estimatedMb: number, limitMb: number, reason: string) {
    super(reason);
    this.name = 'MemoryBudgetExceededError';
    this.estimatedMb = estimatedMb;
    this.limitMb = limitMb;
  }
}

export function isPipelineCancelledError(err: unknown): err is PipelineCancelledError {
  if (err instanceof PipelineCancelledError) return true;
  if (err && typeof err === 'object') {
    const rec = err as { name?: string; code?: string };
    return rec.name === 'AbortError' || rec.code === 'QUANTUNE_CANCELLED';
  }
  return false;
}

export function throwIfAborted(signal?: AbortSignal | null, stageLabel = 'İşlem'): void {
  if (signal?.aborted) {
    throw new PipelineCancelledError(stageLabel);
  }
}

export interface MemoryBudgetEstimate {
  allowed: boolean;
  durationSec: number;
  singleBufferMb: number;
  estimatedWorkingSetMb: number;
  budgetLimitMb: number;
  warning: string | null;
  blockReason: string | null;
}

/**
 * Estimates realistic working-set RAM for non-destructive stereo Float32 processing
 * (source + repair/mix/master working buffers + rollback snapshot + 24-bit WAV output).
 * Enforces a hard safety stop before allocating huge clones so an 8 GB RAM workstation never freezes.
 */
export function evaluateMemoryBudgetGuard(params: {
  frameCount: number;
  sampleRate: number;
  ramBudgetGb: number;
  maxDurationMinutes?: number;
}): MemoryBudgetEstimate {
  const safeSr = Number.isFinite(params.sampleRate) && params.sampleRate > 0 ? params.sampleRate : 48000;
  const safeFrames = Math.max(0, Math.floor(params.frameCount));
  const durationSec = safeFrames / safeSr;

  // 1 stereo Float32 buffer = frames * 2 channels * 4 bytes
  const singleBufferMb = (safeFrames * 2 * 4) / (1024 * 1024);
  // Peak non-destructive working set: ~5.5x single stereo buffer (source + work + snapshot + export 24-bit WAV)
  const estimatedWorkingSetMb = Number((singleBufferMb * 5.5).toFixed(1));

  // Reserve generous headroom for OS + browser/Qt UI: allow up to 22% of configured RAM budget (capped at 1800 MB)
  const clampedRamGb = Math.max(1, Math.min(64, Number.isFinite(params.ramBudgetGb) ? params.ramBudgetGb : 8));
  const budgetLimitMb = Number(Math.min(1800, clampedRamGb * 1024 * 0.22).toFixed(1));
  const maxDurationSec = (params.maxDurationMinutes ?? 25) * 60;

  if (durationSec > maxDurationSec) {
    return {
      allowed: false,
      durationSec: Number(durationSec.toFixed(2)),
      singleBufferMb: Number(singleBufferMb.toFixed(1)),
      estimatedWorkingSetMb,
      budgetLimitMb,
      warning: null,
      blockReason: `Ses süresi (${(durationSec / 60).toFixed(1)} dk) güvenli üst sınırı (${(maxDurationSec / 60).toFixed(0)} dk) aşıyor — bellek koruması nedeniyle işlem güvenli biçimde durduruldu.`,
    };
  }

  if (estimatedWorkingSetMb > budgetLimitMb) {
    return {
      allowed: false,
      durationSec: Number(durationSec.toFixed(2)),
      singleBufferMb: Number(singleBufferMb.toFixed(1)),
      estimatedWorkingSetMb,
      budgetLimitMb,
      warning: null,
      blockReason: `Tahmini çalışma belleği (${estimatedWorkingSetMb.toFixed(0)} MB), ${clampedRamGb} GB RAM güvenlik sınırını (${budgetLimitMb.toFixed(0)} MB) aşıyor — sistem kilitlenmesini önlemek için işlem güvenli biçimde durduruldu.`,
    };
  }

  const warning =
    estimatedWorkingSetMb >= budgetLimitMb * 0.72
      ? `Uzun parça (${(durationSec / 60).toFixed(1)} dk · tahmini ${estimatedWorkingSetMb.toFixed(0)} MB / ${budgetLimitMb.toFixed(0)} MB sınır) — bellek güvenli modda işlenecek.`
      : null;

  return {
    allowed: true,
    durationSec: Number(durationSec.toFixed(2)),
    singleBufferMb: Number(singleBufferMb.toFixed(1)),
    estimatedWorkingSetMb,
    budgetLimitMb,
    warning,
    blockReason: null,
  };
}

export interface AudioFileValidationResult {
  valid: boolean;
  detectedFormat: 'WAV' | 'MP3' | 'FLAC' | 'AUDIO' | 'UNKNOWN';
  error: string | null;
}

const SUPPORTED_EXTS = new Set(['wav', 'mp3', 'flac', 'aiff', 'aif', 'm4a', 'ogg', 'webm']);
const MAX_UPLOAD_BYTES = 450 * 1024 * 1024; // 450 MB hard cap for browser safety

/**
 * Pre-validates an uploaded audio file (size, extension, and container magic bytes)
 * BEFORE mutating any active workspace source buffer or session.
 */
export function validateUploadedAudioFile(
  file: { name: string; size: number; type?: string },
  headerBytes?: Uint8Array
): AudioFileValidationResult {
  const cleanName = (file.name || '').trim();
  const ext = cleanName.includes('.') ? cleanName.split('.').pop()!.toLowerCase() : '';

  if (!file.size || file.size <= 0) {
    return {
      valid: false,
      detectedFormat: 'UNKNOWN',
      error: `"${cleanName || 'Seçilen dosya'}" boş (0 bayt) — geçerli bir WAV, MP3 veya FLAC ses dosyası seçin.`,
    };
  }

  if (file.size < 44) {
    return {
      valid: false,
      detectedFormat: 'UNKNOWN',
      error: `"${cleanName || 'Seçilen dosya'}" geçerli bir ses dosyası için çok küçük (${file.size} bayt).`,
    };
  }

  if (file.size > MAX_UPLOAD_BYTES) {
    return {
      valid: false,
      detectedFormat: 'UNKNOWN',
      error: `Dosya boyutu (${(file.size / (1024 * 1024)).toFixed(1)} MB) güvenli bellek üst sınırını (450 MB) aşıyor — sistem kararlılığı için yükleme engellendi.`,
    };
  }

  const mime = (file.type || '').toLowerCase();
  const extSupported = SUPPORTED_EXTS.has(ext);
  const mimeSupported = mime.startsWith('audio/');
  if (!extSupported && !mimeSupported) {
    return {
      valid: false,
      detectedFormat: 'UNKNOWN',
      error: `Desteklenmeyen dosya türü (.${ext || 'yok'}). Lütfen WAV, MP3 veya FLAC ses dosyası yükleyin.`,
    };
  }

  // Inspect actual container magic bytes when available to catch corrupted / misnamed files early
  if (headerBytes && headerBytes.length >= 12) {
    const ascii4 = String.fromCharCode(headerBytes[0], headerBytes[1], headerBytes[2], headerBytes[3]);
    const ascii8_12 = String.fromCharCode(headerBytes[8], headerBytes[9], headerBytes[10], headerBytes[11]);
    const isRiffWave = (ascii4 === 'RIFF' || ascii4 === 'RF64') && ascii8_12 === 'WAVE';
    const isFlac = ascii4 === 'fLaC';
    const isId3 = headerBytes[0] === 0x49 && headerBytes[1] === 0x44 && headerBytes[2] === 0x33;
    const isMpegSync = headerBytes[0] === 0xff && (headerBytes[1] & 0xe0) === 0xe0;
    const isOgg = ascii4 === 'OggS';
    const isFormAiff = ascii4 === 'FORM';
    const isFtypM4a = String.fromCharCode(headerBytes[4], headerBytes[5], headerBytes[6], headerBytes[7]) === 'ftyp';
    const isWebm = headerBytes[0] === 0x1a && headerBytes[1] === 0x45 && headerBytes[2] === 0xdf && headerBytes[3] === 0xa3;

    if (ext === 'wav' && !isRiffWave) {
      return {
        valid: false,
        detectedFormat: 'UNKNOWN',
        error: `"${cleanName}" geçerli bir RIFF/WAVE ses başlığına sahip değil (bozuk veya yanlış uzantılı dosya).`,
      };
    }
    if (ext === 'flac' && !isFlac) {
      return {
        valid: false,
        detectedFormat: 'UNKNOWN',
        error: `"${cleanName}" geçerli bir FLAC ("fLaC") başlığına sahip değil (bozuk veya yanlış uzantılı dosya).`,
      };
    }
    if (ext === 'mp3' && !isId3 && !isMpegSync) {
      return {
        valid: false,
        detectedFormat: 'UNKNOWN',
        error: `"${cleanName}" geçerli bir MP3 (ID3 / MPEG frame) başlığına sahip değil (bozuk veya yanlış uzantılı dosya).`,
      };
    }
    if (!isRiffWave && !isFlac && !isId3 && !isMpegSync && !isOgg && !isFormAiff && !isFtypM4a && !isWebm) {
      return {
        valid: false,
        detectedFormat: 'UNKNOWN',
        error: `"${cleanName}" tanınan bir ses konteyner imzası taşımıyor (bozuk dosya veya metin/ikili veri).`,
      };
    }

    if (isRiffWave) return { valid: true, detectedFormat: 'WAV', error: null };
    if (isFlac) return { valid: true, detectedFormat: 'FLAC', error: null };
    if (isId3 || isMpegSync) return { valid: true, detectedFormat: 'MP3', error: null };
    return { valid: true, detectedFormat: 'AUDIO', error: null };
  }

  const fallbackFmt = ext === 'wav' ? 'WAV' : ext === 'mp3' ? 'MP3' : ext === 'flac' ? 'FLAC' : 'AUDIO';
  return { valid: true, detectedFormat: fallbackFmt, error: null };
}

/**
 * Validates decoded StereoBuffer integrity before DSP execution (non-empty, finite samples, valid sampleRate).
 */
export function validateStereoBufferSafety(buffer: StereoBuffer): { valid: boolean; error: string | null } {
  if (!buffer || !buffer.left || !buffer.right) {
    return { valid: false, error: 'Çözümlenen ses tamponu eksik veya bozuk.' };
  }
  if (!Number.isFinite(buffer.sampleRate) || buffer.sampleRate < 8000 || buffer.sampleRate > 384000) {
    return { valid: false, error: `Geçersiz örnekleme hızı (${String(buffer.sampleRate)} Hz).` };
  }
  const lenL = buffer.left.length;
  const lenR = buffer.right.length;
  if (lenL === 0 || lenR === 0 || lenL !== lenR) {
    return { valid: false, error: `Bozuk kanal uzunluğu (Sol: ${lenL}, Sağ: ${lenR}).` };
  }
  const durationSec = lenL / buffer.sampleRate;
  if (!Number.isFinite(durationSec) || durationSec < 0.1) {
    return { valid: false, error: `Ses dosyası işleme için çok kısa (${durationSec.toFixed(3)} sn; en az 0.10 sn gerekli).` };
  }
  // Sample-check stride for NaN / Infinity corruption (fast O(1) for huge files + exact on short files)
  const stride = Math.max(1, Math.floor(lenL / 8192));
  for (let i = 0; i < lenL; i += stride) {
    if (!Number.isFinite(buffer.left[i]) || !Number.isFinite(buffer.right[i])) {
      return { valid: false, error: 'Ses tamponunda bozuk sayısal örnek (NaN/Infinity) tespit edildi.' };
    }
  }
  return { valid: true, error: null };
}
