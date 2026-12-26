import type { StereoBuffer } from './types';

export const WAVE_FORMAT_PCM = 0x0001;
export const WAVE_FORMAT_IEEE_FLOAT = 0x0003;
export const WAVE_FORMAT_EXTENSIBLE = 0xfffe;

// Standard Microsoft KSDATAFORMAT_SUBTYPE_* GUID tail bytes (bytes 4..15)
const KSDATAFORMAT_GUID_TAIL = [
  0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71,
] as const;

export type WavSampleFormat =
  | 'PCM_INT_16'
  | 'PCM_INT_24'
  | 'PCM_INT_32'
  | 'IEEE_FLOAT_32';

export interface ParsedWavHeader {
  /** Raw wFormatTag from the fmt chunk (1 = PCM, 3 = IEEE Float, 0xFFFE = Extensible). */
  audioFormat: number;
  /** Resolved effective audio format code after checking WAVE_FORMAT_EXTENSIBLE SubFormat GUID. */
  effectiveFormat: typeof WAVE_FORMAT_PCM | typeof WAVE_FORMAT_IEEE_FLOAT;
  sampleFormat: WavSampleFormat;
  channels: number;
  sampleRate: number;
  byteRate: number;
  blockAlign: number;
  bitsPerSample: number;
  dataOffset: number;
  dataSize: number;
  numFrames: number;
}

export interface DecodedWavResult {
  buffer: StereoBuffer;
  header: ParsedWavHeader;
}

function readFourCC(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset],
    bytes[offset + 1],
    bytes[offset + 2],
    bytes[offset + 3]
  );
}

function matchesGuidTail(bytes: Uint8Array, offset: number): boolean {
  for (let i = 0; i < KSDATAFORMAT_GUID_TAIL.length; i++) {
    if (bytes[offset + i] !== KSDATAFORMAT_GUID_TAIL[i]) {
      return false;
    }
  }
  return true;
}

function describeAudioFormat(code: number): string {
  switch (code) {
    case WAVE_FORMAT_PCM:
      return 'PCM Integer (0x0001)';
    case 0x0002:
      return 'Microsoft ADPCM (0x0002)';
    case WAVE_FORMAT_IEEE_FLOAT:
      return 'IEEE Float (0x0003)';
    case 0x0006:
      return 'A-Law (0x0006)';
    case 0x0007:
      return 'mu-Law (0x0007)';
    case 0x0055:
      return 'MPEG Layer-3 (0x0055)';
    case WAVE_FORMAT_EXTENSIBLE:
      return 'WAVE_FORMAT_EXTENSIBLE (0xFFFE)';
    default:
      return `0x${code.toString(16).toUpperCase().padStart(4, '0')} (${code})`;
  }
}

/**
 * Parses and strictly validates a RIFF/WAVE header, walking arbitrary chunks
 * (`fmt `, `data`, `JUNK`, `LIST`, `fact`, `bext`, etc.) and explicitly
 * distinguishing PCM Integer (16/24/32-bit) from IEEE Float (32-bit) via the
 * `fmt ` chunk `wFormatTag` (and `SubFormat` GUID for `WAVE_FORMAT_EXTENSIBLE`).
 *
 * Throws a descriptive error for unsupported audio format codes, bit depths, or malformed headers.
 */
export function parseWavHeader(bytes: Uint8Array): ParsedWavHeader {
  if (!bytes || bytes.byteLength < 44) {
    throw new Error(
      `Geçersiz WAV dosyası: boyut ${bytes?.byteLength ?? 0} bayt (en az 44 bayt gerekli)`
    );
  }

  const riff = readFourCC(bytes, 0);
  const wave = readFourCC(bytes, 8);
  if (riff !== 'RIFF' || wave !== 'WAVE') {
    throw new Error(
      `Geçersiz RIFF/WAVE imzası: "${riff}" / "${wave}" (beklenen "RIFF" / "WAVE")`
    );
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  let fmtOffset = -1;
  let fmtSize = 0;
  let dataOffset = -1;
  let dataSize = 0;

  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const chunkId = readFourCC(bytes, offset);
    const chunkSize = view.getUint32(offset + 4, true);
    const payloadOffset = offset + 8;

    if (chunkId === 'fmt ') {
      fmtOffset = payloadOffset;
      fmtSize = chunkSize;
    } else if (chunkId === 'data') {
      dataOffset = payloadOffset;
      dataSize = chunkSize;
    }

    // RIFF chunks are padded to even byte boundaries
    const paddedSize = chunkSize + (chunkSize & 1);
    const nextOffset = payloadOffset + paddedSize;
    if (nextOffset <= offset) {
      throw new Error(`Bozuk RIFF chunk boyutu ("${chunkId}", boyut=${chunkSize})`);
    }
    offset = nextOffset;
  }

  if (fmtOffset < 0 || fmtSize < 16 || fmtOffset + 16 > bytes.byteLength) {
    throw new Error('Geçersiz WAV dosyası: geçerli "fmt " chunk bulunamadı');
  }
  if (dataOffset < 0 || dataOffset > bytes.byteLength) {
    throw new Error('Geçersiz WAV dosyası: "data" chunk bulunamadı');
  }

  const audioFormat = view.getUint16(fmtOffset, true);
  const channels = view.getUint16(fmtOffset + 2, true);
  const sampleRate = view.getUint32(fmtOffset + 4, true);
  const byteRate = view.getUint32(fmtOffset + 8, true);
  const blockAlign = view.getUint16(fmtOffset + 12, true);
  const bitsPerSample = view.getUint16(fmtOffset + 14, true);

  if (channels < 1 || channels > 32) {
    throw new Error(`Desteklenmeyen WAV kanal sayısı: ${channels}`);
  }
  if (sampleRate < 8000 || sampleRate > 384000) {
    throw new Error(`Desteklenmeyen WAV örnekleme hızı: ${sampleRate} Hz`);
  }

  let effectiveFormat: typeof WAVE_FORMAT_PCM | typeof WAVE_FORMAT_IEEE_FLOAT;
  if (audioFormat === WAVE_FORMAT_PCM) {
    effectiveFormat = WAVE_FORMAT_PCM;
  } else if (audioFormat === WAVE_FORMAT_IEEE_FLOAT) {
    effectiveFormat = WAVE_FORMAT_IEEE_FLOAT;
  } else if (audioFormat === WAVE_FORMAT_EXTENSIBLE) {
    if (fmtSize < 40 || fmtOffset + 40 > bytes.byteLength) {
      throw new Error(
        `Geçersiz WAVE_FORMAT_EXTENSIBLE fmt chunk boyutu: ${fmtSize} bayt (en az 40 bayt gerekli)`
      );
    }
    const cbSize = view.getUint16(fmtOffset + 16, true);
    if (cbSize < 22) {
      throw new Error(`Geçersiz WAVE_FORMAT_EXTENSIBLE cbSize: ${cbSize} (en az 22 gerekli)`);
    }
    const subFormatCode = view.getUint16(fmtOffset + 24, true);
    const subFormatHigh = view.getUint16(fmtOffset + 26, true);
    if (
      subFormatHigh !== 0 ||
      !matchesGuidTail(bytes, fmtOffset + 28) ||
      (subFormatCode !== WAVE_FORMAT_PCM && subFormatCode !== WAVE_FORMAT_IEEE_FLOAT)
    ) {
      throw new Error(
        `Desteklenmeyen WAVE_FORMAT_EXTENSIBLE SubFormat kodu: ${describeAudioFormat(subFormatCode)}`
      );
    }
    effectiveFormat = subFormatCode;
  } else {
    throw new Error(
      `Desteklenmeyen WAV ses format kodu: ${describeAudioFormat(audioFormat)}. Yalnızca 16/24/32-bit PCM Integer (1) ve 32-bit IEEE Float (3) desteklenir.`
    );
  }

  let sampleFormat: WavSampleFormat;
  if (effectiveFormat === WAVE_FORMAT_PCM) {
    if (bitsPerSample === 16) {
      sampleFormat = 'PCM_INT_16';
    } else if (bitsPerSample === 24) {
      sampleFormat = 'PCM_INT_24';
    } else if (bitsPerSample === 32) {
      sampleFormat = 'PCM_INT_32';
    } else {
      throw new Error(
        `Desteklenmeyen PCM Integer WAV bit derinliği: ${bitsPerSample}-bit (yalnızca 16, 24 veya 32-bit PCM desteklenir)`
      );
    }
  } else {
    if (bitsPerSample === 32) {
      sampleFormat = 'IEEE_FLOAT_32';
    } else {
      throw new Error(
        `Desteklenmeyen IEEE Float WAV bit derinliği: ${bitsPerSample}-bit (yalnızca 32-bit IEEE Float desteklenir)`
      );
    }
  }

  const bytesPerSample = bitsPerSample / 8;
  const minBlockAlign = channels * bytesPerSample;
  if (blockAlign < minBlockAlign) {
    throw new Error(
      `Geçersiz WAV blockAlign: ${blockAlign} (en az ${minBlockAlign} olmalı)`
    );
  }

  const availableDataBytes = Math.min(dataSize, bytes.byteLength - dataOffset);
  if (availableDataBytes < blockAlign) {
    throw new Error(
      `Geçersiz WAV veri boyutu: ${availableDataBytes} bayt (en az 1 frame = ${blockAlign} bayt gerekli)`
    );
  }

  const numFrames = Math.floor(availableDataBytes / blockAlign);

  return {
    audioFormat,
    effectiveFormat,
    sampleFormat,
    channels,
    sampleRate,
    byteRate,
    blockAlign,
    bitsPerSample,
    dataOffset,
    dataSize: availableDataBytes,
    numFrames,
  };
}

/**
 * Decodes RIFF/WAVE bytes into a normalized Float32 StereoBuffer with strict
 * format code discrimination:
 * - 16-bit PCM Integer (`audioFormat = 1`, `bitsPerSample = 16`)
 * - 24-bit PCM Integer (`audioFormat = 1`, `bitsPerSample = 24`)
 * - 32-bit PCM Integer (`audioFormat = 1`, `bitsPerSample = 32`)
 * - 32-bit IEEE Float  (`audioFormat = 3`, `bitsPerSample = 32`)
 * (including `WAVE_FORMAT_EXTENSIBLE` 0xFFFE wrappers for PCM and IEEE Float).
 */
export function decodeWavBytes(bytes: Uint8Array): DecodedWavResult {
  const header = parseWavHeader(bytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const { sampleFormat, channels, sampleRate, blockAlign, dataOffset, numFrames } = header;

  const left = new Float32Array(numFrames);
  const right = new Float32Array(numFrames);
  const bytesPerSample = header.bitsPerSample / 8;

  const readSampleAt = (pos: number): number => {
    switch (sampleFormat) {
      case 'PCM_INT_16':
        return view.getInt16(pos, true) / 32768;
      case 'PCM_INT_24': {
        let s = bytes[pos] | (bytes[pos + 1] << 8) | (bytes[pos + 2] << 16);
        if (s & 0x800000) s |= ~0xffffff;
        return s / 8388608;
      }
      case 'PCM_INT_32':
        return view.getInt32(pos, true) / 2147483648;
      case 'IEEE_FLOAT_32':
        return view.getFloat32(pos, true);
    }
  };

  for (let i = 0; i < numFrames; i++) {
    const framePos = dataOffset + i * blockAlign;
    const l = readSampleAt(framePos);
    const r = channels >= 2 ? readSampleAt(framePos + bytesPerSample) : l;
    left[i] = l;
    right[i] = r;
  }

  return {
    buffer: {
      left,
      right,
      sampleRate,
      duration: numFrames / sampleRate,
    },
    header,
  };
}
