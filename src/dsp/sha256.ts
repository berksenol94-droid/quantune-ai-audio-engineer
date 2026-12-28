import type { StereoBuffer } from './types';

/**
 * Standard FIPS 180-4 SHA-256 round constants.
 */
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/**
 * True FIPS 180-4 Streaming SHA-256 hasher.
 *
 * Processes arbitrarily large files and PCM buffers in constant O(1) internal memory
 * (64-byte block buffer + 256-byte reusable message schedule), matching WebCrypto and
 * Node `crypto.createHash('sha256')` bit-for-bit without any non-cryptographic fallback.
 */
export class StreamingSha256 {
  private h0 = 0x6a09e667;
  private h1 = 0xbb67ae85;
  private h2 = 0x3c6ef372;
  private h3 = 0xa54ff53a;
  private h4 = 0x510e527f;
  private h5 = 0x9b05688c;
  private h6 = 0x1f83d9ab;
  private h7 = 0x5be0cd19;

  private readonly block = new Uint8Array(64);
  private readonly w = new Uint32Array(64);
  private blockLen = 0;
  private totalBytes = 0;
  private finalized = false;

  update(data: Uint8Array): this {
    if (this.finalized) {
      throw new Error('StreamingSha256 instance already finalized');
    }
    const len = data.length;
    if (len === 0) return this;
    this.totalBytes += len;

    let offset = 0;

    if (this.blockLen > 0) {
      const needed = 64 - this.blockLen;
      if (len < needed) {
        this.block.set(data, this.blockLen);
        this.blockLen += len;
        return this;
      }
      this.block.set(data.subarray(0, needed), this.blockLen);
      this.compressBlock(this.block, 0);
      this.blockLen = 0;
      offset = needed;
    }

    while (offset + 64 <= len) {
      this.compressBlock(data, offset);
      offset += 64;
    }

    if (offset < len) {
      const rem = len - offset;
      this.block.set(data.subarray(offset), 0);
      this.blockLen = rem;
    }

    return this;
  }

  private compressBlock(buf: Uint8Array, offset: number): void {
    const w = this.w;
    for (let i = 0; i < 16; i++) {
      const p = offset + i * 4;
      w[i] =
        ((buf[p] << 24) | (buf[p + 1] << 16) | (buf[p + 2] << 8) | buf[p + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const w15 = w[i - 15];
      const w2 = w[i - 2];
      const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
      const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = this.h0;
    let b = this.h1;
    let c = this.h2;
    let d = this.h3;
    let e = this.h4;
    let f = this.h5;
    let g = this.h6;
    let h = this.h7;

    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    this.h0 = (this.h0 + a) >>> 0;
    this.h1 = (this.h1 + b) >>> 0;
    this.h2 = (this.h2 + c) >>> 0;
    this.h3 = (this.h3 + d) >>> 0;
    this.h4 = (this.h4 + e) >>> 0;
    this.h5 = (this.h5 + f) >>> 0;
    this.h6 = (this.h6 + g) >>> 0;
    this.h7 = (this.h7 + h) >>> 0;
  }

  digest(): Uint8Array {
    if (!this.finalized) {
      this.finalized = true;
      const bitLenHigh = Math.floor(this.totalBytes / 0x20000000) >>> 0;
      const bitLenLow = ((this.totalBytes * 8) >>> 0);

      this.block[this.blockLen++] = 0x80;
      if (this.blockLen > 56) {
        this.block.fill(0, this.blockLen, 64);
        this.compressBlock(this.block, 0);
        this.blockLen = 0;
      }
      this.block.fill(0, this.blockLen, 56);

      const dv = new DataView(this.block.buffer);
      dv.setUint32(56, bitLenHigh, false);
      dv.setUint32(60, bitLenLow, false);
      this.compressBlock(this.block, 0);
    }

    const out = new Uint8Array(32);
    const view = new DataView(out.buffer);
    view.setUint32(0, this.h0, false);
    view.setUint32(4, this.h1, false);
    view.setUint32(8, this.h2, false);
    view.setUint32(12, this.h3, false);
    view.setUint32(16, this.h4, false);
    view.setUint32(20, this.h5, false);
    view.setUint32(24, this.h6, false);
    view.setUint32(28, this.h7, false);
    return out;
  }

  digestHex(): string {
    const bytes = this.digest();
    let hex = '';
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes[i].toString(16).padStart(2, '0');
    }
    return hex;
  }
}

const WEBCRYPTO_MAX_DIRECT_BYTES = 32 * 1024 * 1024; // 32 MB threshold to avoid RAM spikes on 8 GB systems
const STREAM_CHUNK_BYTES = 1024 * 1024; // 1 MB chunk size
const PCM_HASH_CHUNK_FRAMES = 65536; // 512 KB fixed scratch buffer for stereo Float32 PCM

const yieldToEventLoop = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * Computes genuine FIPS 180-4 SHA-256 over 100% of `bytes`.
 * Uses WebCrypto for payloads <= 32 MB when available and chunked streaming SHA-256
 * for larger payloads or environments without `crypto.subtle`. Zero non-SHA-256 fallback.
 */
export async function computeBytesSha256(bytes: Uint8Array): Promise<string> {
  if (
    bytes.byteLength <= WEBCRYPTO_MAX_DIRECT_BYTES &&
    typeof crypto !== 'undefined' &&
    crypto.subtle
  ) {
    const bufferSlice =
      bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
        ? (bytes.buffer as ArrayBuffer)
        : bytes.slice().buffer;
    const digest = await crypto.subtle.digest('SHA-256', bufferSlice);
    const out = new Uint8Array(digest);
    let hex = '';
    for (let i = 0; i < out.length; i++) {
      hex += out[i].toString(16).padStart(2, '0');
    }
    return hex;
  }

  const hasher = new StreamingSha256();
  let chunksProcessed = 0;
  for (let offset = 0; offset < bytes.byteLength; offset += STREAM_CHUNK_BYTES) {
    const end = Math.min(offset + STREAM_CHUNK_BYTES, bytes.byteLength);
    hasher.update(bytes.subarray(offset, end));
    chunksProcessed++;
    if (chunksProcessed % 16 === 0) {
      await yieldToEventLoop();
    }
  }
  return hasher.digestHex();
}

/**
 * Computes genuine FIPS 180-4 SHA-256 over 100% of a File or Blob in fixed 4 MB slices
 * so multi-hundred-MB WAV/FLAC/MP3 files stay safe on 8 GB RAM systems.
 */
export async function computeBlobSha256(
  blob: Blob,
  chunkBytes = 4 * 1024 * 1024
): Promise<string> {
  const hasher = new StreamingSha256();
  for (let offset = 0; offset < blob.size; offset += chunkBytes) {
    const end = Math.min(offset + chunkBytes, blob.size);
    const sliceBuf = await blob.slice(offset, end).arrayBuffer();
    hasher.update(new Uint8Array(sliceBuf));
  }
  return hasher.digestHex();
}

/**
 * Encodes the canonical 12-byte PCM header `[sampleRate, channels=2, numFrames]` (little-endian)
 * followed by EVERY stereo Float32 sample (`left[i], right[i]`, IEEE-754 LE) through StreamingSha256.
 *
 * Constant ~512 KB scratch memory regardless of track length — 0 skipped samples.
 */
export function computeStereoBufferSha256Sync(buf: StereoBuffer): string {
  const numFrames = Math.min(buf.left.length, buf.right.length);
  const hasher = new StreamingSha256();

  const header = new Uint8Array(12);
  const hv = new DataView(header.buffer);
  hv.setUint32(0, buf.sampleRate >>> 0, true);
  hv.setUint32(4, 2, true);
  hv.setUint32(8, numFrames >>> 0, true);
  hasher.update(header);

  const chunkFrames = Math.min(PCM_HASH_CHUNK_FRAMES, Math.max(1, numFrames));
  const scratch = new Uint8Array(chunkFrames * 8);
  const sv = new DataView(scratch.buffer);

  for (let frameOffset = 0; frameOffset < numFrames; frameOffset += chunkFrames) {
    const count = Math.min(chunkFrames, numFrames - frameOffset);
    for (let i = 0; i < count; i++) {
      const idx = frameOffset + i;
      sv.setFloat32(i * 8, buf.left[idx], true);
      sv.setFloat32(i * 8 + 4, buf.right[idx], true);
    }
    hasher.update(count === chunkFrames ? scratch : scratch.subarray(0, count * 8));
  }

  return hasher.digestHex();
}

/**
 * Async chunked FIPS 180-4 SHA-256 over 100% of every frame in a StereoBuffer.
 * Yields periodically on large multi-minute tracks so the UI remains responsive and
 * peak extra memory stays fixed at ~512 KB (safe for 8 GB RAM systems).
 */
export async function computeStereoBufferSha256(
  buf: StereoBuffer,
  chunkFramesOverride?: number
): Promise<string> {
  const numFrames = Math.min(buf.left.length, buf.right.length);
  const hasher = new StreamingSha256();

  const header = new Uint8Array(12);
  const hv = new DataView(header.buffer);
  hv.setUint32(0, buf.sampleRate >>> 0, true);
  hv.setUint32(4, 2, true);
  hv.setUint32(8, numFrames >>> 0, true);
  hasher.update(header);

  const requestedChunk =
    chunkFramesOverride && Number.isFinite(chunkFramesOverride)
      ? Math.max(4096, Math.min(PCM_HASH_CHUNK_FRAMES, Math.floor(chunkFramesOverride)))
      : PCM_HASH_CHUNK_FRAMES;
  const chunkFrames = Math.min(requestedChunk, Math.max(1, numFrames));
  const scratch = new Uint8Array(chunkFrames * 8);
  const sv = new DataView(scratch.buffer);

  let chunksProcessed = 0;
  for (let frameOffset = 0; frameOffset < numFrames; frameOffset += chunkFrames) {
    const count = Math.min(chunkFrames, numFrames - frameOffset);
    for (let i = 0; i < count; i++) {
      const idx = frameOffset + i;
      sv.setFloat32(i * 8, buf.left[idx], true);
      sv.setFloat32(i * 8 + 4, buf.right[idx], true);
    }
    hasher.update(count === chunkFrames ? scratch : scratch.subarray(0, count * 8));
    chunksProcessed++;
    if (chunksProcessed % 16 === 0) {
      await yieldToEventLoop();
    }
  }

  return hasher.digestHex();
}
