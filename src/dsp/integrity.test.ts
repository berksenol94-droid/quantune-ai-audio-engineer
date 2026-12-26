import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { analyzeAudioBuffer } from './analysisEngine';
import {
  buildWindowsDesktopPackageZip,
  computeBytesSha256,
  encodeWav24Bit,
  verifyWav24BitHeader,
} from './exportEngine';
import { MASTERING_QUALITY_POLICY } from './masteringProfiles';
import { computeBufferSha256, runOneClickPipeline } from './orchestrator';
import {
  auditExportedWavBytes,
  comparePreAndPostExportAnalysis,
} from './qualityControlEngine';
import {
  computeBlobSha256,
  computeStereoBufferSha256Sync,
  StreamingSha256,
} from './sha256';
import { synthesizeDemoTrack } from './synthesizer';
import type { EngineSettings, StereoBuffer } from './types';
import {
  decodeWavBytes,
  parseWavHeader,
  WAVE_FORMAT_EXTENSIBLE,
  WAVE_FORMAT_IEEE_FLOAT,
  WAVE_FORMAT_PCM,
} from './wavCodec';

const DEFAULT_SETTINGS: EngineSettings = {
  chunkSizeFrames: 32768,
  fastPreScanMode: true,
  strictQcRollback: true,
  preserveCharacterWeight: 0.65,
  genreOverride: 'auto',
  referenceMatchEnabled: false,
  referenceStrengthPct: 55,
  loudnessMatchedAB: true,
  exportSampleRate: 48000,
  ramBudgetGb: 8,
};

function referenceNodeBufferSha256(buf: StereoBuffer): string {
  const numFrames = Math.min(buf.left.length, buf.right.length);
  const hash = crypto.createHash('sha256');
  const header = Buffer.alloc(12);
  header.writeUInt32LE(buf.sampleRate >>> 0, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(numFrames >>> 0, 8);
  hash.update(header);

  const raw = Buffer.alloc(numFrames * 8);
  for (let i = 0; i < numFrames; i++) {
    raw.writeFloatLE(buf.left[i], i * 8);
    raw.writeFloatLE(buf.right[i], i * 8 + 4);
  }
  hash.update(raw);
  return hash.digest('hex');
}

function extractStoreZip(zipBytes: Uint8Array, destDir: string): string[] {
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const decoder = new TextDecoder();
  const extracted: string[] = [];
  let offset = 0;
  while (offset + 30 <= zipBytes.length && view.getUint32(offset, true) === 0x04034b50) {
    const compMethod = view.getUint16(offset + 8, true);
    assert.equal(compMethod, 0, 'Expected store-mode ZIP entry');
    const compSize = view.getUint32(offset + 18, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const name = decoder.decode(zipBytes.subarray(offset + 30, offset + 30 + nameLen));
    const dataStart = offset + 30 + nameLen + extraLen;
    const data = zipBytes.subarray(dataStart, dataStart + compSize);

    const outPath = path.join(destDir, name);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, data);
    extracted.push(name);
    offset = dataStart + compSize;
  }
  return extracted;
}

test('Integrity 1: StreamingSha256 matches NIST FIPS 180-4 vectors and node:crypto bit-for-bit', async () => {
  const vectors: [string, string][] = [
    ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
    [
      'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq',
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    ],
  ];

  const enc = new TextEncoder();
  for (const [input, expected] of vectors) {
    const bytes = enc.encode(input);
    const streamed = new StreamingSha256().update(bytes).digestHex();
    const viaBytes = await computeBytesSha256(bytes);
    assert.equal(streamed, expected, `NIST vector mismatch for "${input}"`);
    assert.equal(viaBytes, expected, `computeBytesSha256 mismatch for "${input}"`);
  }

  // Multi-chunk 260 KB payload fed in irregular chunk sizes (13 bytes, 63 bytes, 4097 bytes...)
  const payload = crypto.randomBytes(260_000);
  const expectedHex = crypto.createHash('sha256').update(payload).digest('hex');
  const h = new StreamingSha256();
  const sizes = [13, 63, 64, 65, 4097, 16384, 65535];
  let pos = 0;
  let si = 0;
  while (pos < payload.length) {
    const step = sizes[si % sizes.length];
    h.update(payload.subarray(pos, Math.min(pos + step, payload.length)));
    pos += step;
    si++;
  }
  assert.equal(h.digestHex(), expectedHex);
  assert.equal(await computeBytesSha256(payload), expectedHex);
  assert.equal(await computeBlobSha256(new Blob([payload]), 32768), expectedHex);
});

test('Integrity 2: Full-buffer SHA-256 covers 100% of samples beyond 65,536 frames & matches node:crypto', async () => {
  // 3.5 seconds @ 44.1 kHz = 154,350 stereo frames (well beyond old 65,536 strided limit)
  const buf = synthesizeDemoTrack('first-light-benchmark', 3.5, 44100);
  assert.ok(buf.left.length > 150_000);

  const fullAsync = await computeBufferSha256(buf);
  const fullSync = computeStereoBufferSha256Sync(buf);
  const nodeRef = referenceNodeBufferSha256(buf);

  assert.equal(fullAsync, nodeRef, 'Async streaming buffer SHA-256 must match node:crypto bit-for-bit');
  assert.equal(fullSync, nodeRef, 'Sync streaming buffer SHA-256 must match node:crypto bit-for-bit');

  // Mutate a SINGLE sample deep in the tail (index 154,342 — previously completely skipped!)
  const tailIdx = buf.left.length - 8;
  const orig = buf.right[tailIdx];
  buf.right[tailIdx] = orig + 0.00025;
  const mutatedHash = await computeBufferSha256(buf);
  assert.notEqual(
    mutatedHash,
    fullAsync,
    `Single-sample mutation at frame ${tailIdx} MUST change full SHA-256`
  );

  // Restore exact sample -> hash must return to original
  buf.right[tailIdx] = orig;
  const restoredHash = await computeBufferSha256(buf);
  assert.equal(restoredHash, fullAsync);
});

test('Integrity 3: Large 1,000,000-frame stereo buffer hashes cleanly via chunked streaming', async () => {
  const n = 1_000_000; // ~8 MB stereo float32 (~22.7s @ 44.1 kHz)
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = Math.sin(i * 0.01) * 0.25;
    left[i] = v;
    right[i] = -v * 0.8;
  }
  const largeBuf: StereoBuffer = { left, right, sampleRate: 44100, duration: n / 44100 };
  const streamed = await computeBufferSha256(largeBuf);
  const ref = referenceNodeBufferSha256(largeBuf);
  assert.equal(streamed, ref);
  assert.equal(streamed.length, 64);
});

test('Integrity 4: Pipeline preserves original buffer bit-for-bit & verifies before/after SHA-256', async () => {
  const source = synthesizeDemoTrack('deep-house-clipped', 3.0, 44100);
  const shaExternalBefore = await computeBufferSha256(source);

  const result = await runOneClickPipeline({
    fileName: 'integrity_clean_test.wav',
    sourceFormat: 'wav',
    sourceBuffer: source,
    expectedSourceSha256: shaExternalBefore,
    settings: DEFAULT_SETTINGS,
  });

  const shaExternalAfter = await computeBufferSha256(source);
  assert.equal(shaExternalAfter, shaExternalBefore, 'Source buffer must never be modified');
  assert.equal(result.session.sourceSha256Before, shaExternalBefore);
  assert.equal(result.session.sourceSha256After, shaExternalBefore);
  assert.equal(result.session.sourceIntegrityVerified, true);
  assert.equal(result.session.qcReport.approved, true);
  assert.ok(result.finalWavBytes && result.finalWavBytes.length > 44);

  const wavHeader = verifyWav24BitHeader(result.finalWavBytes!, 48000);
  assert.equal(wavHeader.valid, true, `Export WAV header invalid: ${wavHeader.error}`);
  const wavNodeSha = crypto.createHash('sha256').update(result.finalWavBytes!).digest('hex');
  assert.equal(result.session.finalMasterVerification?.wavSha256, wavNodeSha);
});

test('Integrity 5: Hash mismatch (wrong expected SHA-256) strictly blocks WAV export', async () => {
  const source = synthesizeDemoTrack('melodic-house-quiet', 2.5, 44100);
  const fakeExpectedSha = '0'.repeat(64);

  const result = await runOneClickPipeline({
    fileName: 'mismatch_expected_test.wav',
    sourceFormat: 'wav',
    sourceBuffer: source,
    expectedSourceSha256: fakeExpectedSha,
    settings: DEFAULT_SETTINGS,
  });

  assert.equal(result.session.sourceIntegrityVerified, false);
  assert.equal(result.session.qcReport.approved, false);
  assert.equal(result.finalWavBytes, null, 'Export MUST be blocked when expected SHA-256 mismatches');
  assert.equal(result.steps[10].status, 'error');
});

test('Integrity 6: Mid-pipeline external mutation of source tail sample is caught and blocks export', async () => {
  const source = synthesizeDemoTrack('first-light-benchmark', 2.5, 44100); // 110,250 frames (> 65,536)
  let mutated = false;

  const result = await runOneClickPipeline({
    fileName: 'midrun_mutation_test.wav',
    sourceFormat: 'wav',
    sourceBuffer: source,
    settings: DEFAULT_SETTINGS,
    onStepUpdate: (steps) => {
      // Simulate an external corruption of 1 tail sample while Step 8 completes
      if (!mutated && steps[7]?.status === 'done') {
        mutated = true;
        source.left[source.left.length - 5] += 0.005;
      }
    },
  });

  assert.equal(mutated, true);
  assert.notEqual(result.session.sourceSha256After, result.session.sourceSha256Before);
  assert.equal(result.session.sourceIntegrityVerified, false);
  assert.equal(result.session.qcReport.approved, false);
  assert.equal(result.finalWavBytes, null, 'Export MUST be blocked when source mutates mid-pipeline');
  assert.equal(result.steps[10].status, 'error');
  assert.ok(
    result.session.qcReport.failedChecks.some((c) => c.id === 'qc-source-integrity'),
    'QC report must include failed qc-source-integrity item'
  );
});

test('Integrity 7: Windows 11 desktop source ZIP has valid Python syntax, unified profiles, 8 GB RAM guards & PyInstaller config', () => {
  const zipBytes = buildWindowsDesktopPackageZip();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quantune_winpkg_'));
  try {
    const entries = extractStoreZip(zipBytes, tmpDir);
    const root = path.join(tmpDir, 'quantune-desktop-win11');

    // Verify required files exist
    const required = [
      'quantune-desktop-win11/requirements.txt',
      'quantune-desktop-win11/build_windows_exe.ps1',
      'quantune-desktop-win11/app/main.py',
      'quantune-desktop-win11/app/core/workspace.py',
      'quantune-desktop-win11/app/engines/analysis_engine.py',
      'quantune-desktop-win11/app/engines/dsp_pipeline.py',
      'quantune-desktop-win11/app/engines/mastering_profiles.json',
      'quantune-desktop-win11/tests/test_dsp_pipeline.py',
    ];
    for (const req of required) {
      assert.ok(entries.includes(req), `Missing ZIP entry: ${req}`);
    }

    // Verify mastering_profiles.json parity with TS single source of truth
    const sharedJson = JSON.parse(
      fs.readFileSync(path.join(root, 'app/engines/mastering_profiles.json'), 'utf-8')
    );
    assert.equal(sharedJson.policy.nominalTargetLufs, MASTERING_QUALITY_POLICY.nominalTargetLufs);
    assert.equal(sharedJson.policy.ceilingDbtp, MASTERING_QUALITY_POLICY.ceilingDbtp);

    // Verify requirements.txt & PyInstaller script hygiene
    const reqTxt = fs.readFileSync(path.join(root, 'requirements.txt'), 'utf-8');
    assert.ok(reqTxt.includes('PySide6'), 'PySide6 must be in requirements.txt');
    assert.ok(reqTxt.includes('pyinstaller'), 'pyinstaller must be in requirements.txt');
    assert.ok(!reqTxt.includes('librosa'), 'Unused heavy librosa must not bloat 8 GB RAM bundle');
    assert.ok(!reqTxt.includes('pedalboard'), 'Unused pedalboard must not bloat 8 GB RAM bundle');

    const ps1 = fs.readFileSync(path.join(root, 'build_windows_exe.ps1'), 'utf-8');
    assert.ok(
      ps1.includes('--add-data "app/engines/mastering_profiles.json;app/engines"'),
      'PyInstaller script must bundle mastering_profiles.json'
    );
    assert.ok(ps1.includes('ffmpeg'), 'Build script must check FFmpeg availability');

    // Verify 8 GB RAM chunking & post-processing SHA-256 verification exist in Python source
    const analysisPy = fs.readFileSync(path.join(root, 'app/engines/analysis_engine.py'), 'utf-8');
    assert.ok(analysisPy.includes('chunk_frames: int = 65536'), 'True Peak must use chunked 4x resampling');
    const mainPy = fs.readFileSync(path.join(root, 'app/main.py'), 'utf-8');
    assert.ok(mainPy.includes('verify_source_integrity()'), 'Desktop main.py must re-verify SHA-256 before export');
    assert.ok(mainPy.includes('MAX_SAFE_TRACK_RAM_MB'), 'Desktop main.py must enforce 8 GB RAM safety guard');

    // Compile-check ALL embedded Python files with real python3 -m py_compile
    const pyFiles = entries
      .filter((e) => e.endsWith('.py'))
      .map((e) => path.join(tmpDir, e));
    execFileSync('python3', ['-m', 'py_compile', ...pyFiles], { stdio: 'pipe' });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Integrity 8: Raw container file (MP3/WAV) SHA-256 and decoded PCM SHA-256 are verified in separate domains (never cross-compared)', async () => {
  const decodedPcm = synthesizeDemoTrack('first-light-benchmark', 3.0, 44100);
  // Simulate an original MP3 container file whose raw bytes differ completely from decoded Float32 PCM
  const rawMp3Bytes = crypto.randomBytes(128_000);
  const rawMp3Blob = new Blob([rawMp3Bytes], { type: 'audio/mpeg' });

  const expectedRawFileSha = crypto.createHash('sha256').update(rawMp3Bytes).digest('hex');
  const expectedPcmSha = await computeBufferSha256(decodedPcm);
  assert.notEqual(expectedRawFileSha, expectedPcmSha, 'Raw MP3 bytes hash and decoded PCM hash must differ');

  const result = await runOneClickPipeline({
    fileName: 'FIRST_LIGHT_real_container.mp3',
    sourceFormat: 'mp3',
    sourceBuffer: decodedPcm,
    expectedSourceSha256: expectedPcmSha,
    sourceFile: rawMp3Blob,
    sourceFileSha256: expectedRawFileSha,
    settings: DEFAULT_SETTINGS,
  });

  assert.equal(result.session.sourceIntegrityVerified, true);
  assert.equal(result.session.sourceSha256Before, expectedPcmSha);
  assert.equal(result.session.sourceSha256After, expectedPcmSha);
  assert.equal(result.session.sourceFileSha256Before, expectedRawFileSha);
  assert.equal(result.session.sourceFileSha256After, expectedRawFileSha);
  assert.equal(result.session.sha256, expectedRawFileSha, 'Session canonical hash displays original file SHA-256 when file is present');
  assert.equal(result.session.qcReport.approved, true);
  assert.ok(result.finalWavBytes && result.finalWavBytes.length > 44);
  assert.equal(result.steps[10].status, 'done');
});

test('Integrity 9: Raw original file SHA-256 mismatch strictly blocks export even when PCM buffer is intact', async () => {
  const decodedPcm = synthesizeDemoTrack('first-light-benchmark', 2.5, 44100);
  const rawMp3Bytes = crypto.randomBytes(64_000);
  const rawMp3Blob = new Blob([rawMp3Bytes], { type: 'audio/mpeg' });
  const expectedPcmSha = await computeBufferSha256(decodedPcm);

  const result = await runOneClickPipeline({
    fileName: 'FIRST_LIGHT_tampered_file.mp3',
    sourceFormat: 'mp3',
    sourceBuffer: decodedPcm,
    expectedSourceSha256: expectedPcmSha,
    sourceFile: rawMp3Blob,
    sourceFileSha256: 'f'.repeat(64), // Tampered / mismatched raw file hash
    settings: DEFAULT_SETTINGS,
  });

  assert.equal(result.session.sourceIntegrityVerified, false);
  assert.equal(result.session.qcReport.approved, false);
  assert.equal(result.finalWavBytes, null, 'Export MUST be blocked if raw original file SHA-256 mismatches');
  assert.equal(result.steps[10].status, 'error');
});

function buildCustomWavBytes(options: {
  audioFormat: number;
  bitsPerSample: number;
  channels?: number;
  sampleRate?: number;
  samples: number[]; // interleaved values in [-1, 1]
  includeJunkChunk?: boolean;
  extensibleSubFormat?: number;
}): Uint8Array {
  const channels = options.channels ?? 2;
  const sampleRate = options.sampleRate ?? 48000;
  const bitsPerSample = options.bitsPerSample;
  const bytesPerSample = Math.max(1, bitsPerSample / 8);
  const blockAlign = channels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const numSamples = options.samples.length;
  const dataSize = numSamples * bytesPerSample;

  const isExtensible = options.audioFormat === WAVE_FORMAT_EXTENSIBLE;
  const fmtChunkSize = isExtensible ? 40 : 16;
  const junkChunkTotal = options.includeJunkChunk ? 12 : 0; // 8-byte header + 4-byte payload
  const totalSize = 12 + junkChunkTotal + (8 + fmtChunkSize) + (8 + dataSize);

  const buf = new ArrayBuffer(totalSize);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) bytes[off + i] = s.charCodeAt(i);
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, totalSize - 8, true);
  writeStr(8, 'WAVE');

  let pos = 12;
  if (options.includeJunkChunk) {
    writeStr(pos, 'JUNK');
    view.setUint32(pos + 4, 4, true);
    pos += 12;
  }

  writeStr(pos, 'fmt ');
  view.setUint32(pos + 4, fmtChunkSize, true);
  const fmtPayload = pos + 8;
  view.setUint16(fmtPayload + 0, options.audioFormat, true);
  view.setUint16(fmtPayload + 2, channels, true);
  view.setUint32(fmtPayload + 4, sampleRate, true);
  view.setUint32(fmtPayload + 8, byteRate, true);
  view.setUint16(fmtPayload + 12, blockAlign, true);
  view.setUint16(fmtPayload + 14, bitsPerSample, true);

  if (isExtensible) {
    view.setUint16(fmtPayload + 16, 22, true); // cbSize
    view.setUint16(fmtPayload + 18, bitsPerSample, true); // wValidBitsPerSample
    view.setUint32(fmtPayload + 20, 3, true); // dwChannelMask (FL | FR)
    view.setUint16(fmtPayload + 24, options.extensibleSubFormat ?? WAVE_FORMAT_PCM, true);
    view.setUint16(fmtPayload + 26, 0, true);
    const guidTail = [0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71];
    for (let i = 0; i < guidTail.length; i++) {
      bytes[fmtPayload + 28 + i] = guidTail[i];
    }
  }
  pos = fmtPayload + fmtChunkSize;

  writeStr(pos, 'data');
  view.setUint32(pos + 4, dataSize, true);
  let dp = pos + 8;

  const effectiveFmt = isExtensible
    ? (options.extensibleSubFormat ?? WAVE_FORMAT_PCM)
    : options.audioFormat;

  for (let i = 0; i < numSamples; i++) {
    const v = options.samples[i];
    if (effectiveFmt === WAVE_FORMAT_IEEE_FLOAT && bitsPerSample === 32) {
      view.setFloat32(dp, v, true);
      dp += 4;
    } else if (bitsPerSample === 16) {
      view.setInt16(dp, Math.round(v * 32767), true);
      dp += 2;
    } else if (bitsPerSample === 24) {
      const iv = Math.round(v * 8388607);
      bytes[dp] = iv & 0xff;
      bytes[dp + 1] = (iv >> 8) & 0xff;
      bytes[dp + 2] = (iv >> 16) & 0xff;
      dp += 3;
    } else if (bitsPerSample === 32) {
      view.setInt32(dp, Math.round(v * 2147483647), true);
      dp += 4;
    } else {
      dp += bytesPerSample;
    }
  }
  return bytes;
}

test('Integrity 10: WAV reader distinguishes 16/24/32-bit PCM Integer vs 32-bit IEEE Float (+ Extensible) and rejects unsupported formats', () => {
  const refSamples = [0.5, -0.5, 0.25, -0.75, 0.0, 0.125, -0.25, 0.625];

  // 16-bit PCM Integer
  const wav16 = buildCustomWavBytes({ audioFormat: WAVE_FORMAT_PCM, bitsPerSample: 16, samples: refSamples });
  const dec16 = decodeWavBytes(wav16);
  assert.equal(dec16.header.sampleFormat, 'PCM_INT_16');
  assert.equal(dec16.header.audioFormat, 1);
  assert.ok(Math.abs(dec16.buffer.left[0] - 0.5) < 1e-4);
  assert.ok(Math.abs(dec16.buffer.right[1] - -0.75) < 1e-4);

  // 24-bit PCM Integer (with leading JUNK chunk)
  const wav24 = buildCustomWavBytes({
    audioFormat: WAVE_FORMAT_PCM,
    bitsPerSample: 24,
    samples: refSamples,
    includeJunkChunk: true,
  });
  const dec24 = decodeWavBytes(wav24);
  assert.equal(dec24.header.sampleFormat, 'PCM_INT_24');
  assert.ok(Math.abs(dec24.buffer.left[0] - 0.5) < 1e-6);
  assert.ok(Math.abs(dec24.buffer.right[3] - 0.625) < 1e-6);

  // 32-bit PCM Integer (audioFormat = 1, bits = 32) — MUST decode as Int32, NEVER as Float32!
  const wav32Int = buildCustomWavBytes({ audioFormat: WAVE_FORMAT_PCM, bitsPerSample: 32, samples: refSamples });
  const dec32Int = decodeWavBytes(wav32Int);
  assert.equal(dec32Int.header.sampleFormat, 'PCM_INT_32');
  assert.equal(dec32Int.header.effectiveFormat, WAVE_FORMAT_PCM);
  assert.ok(Math.abs(dec32Int.buffer.left[0] - 0.5) < 1e-6, `32-bit Int PCM misdecoded: ${dec32Int.buffer.left[0]}`);
  assert.ok(Math.abs(dec32Int.buffer.right[0] - -0.5) < 1e-6, `32-bit Int PCM misdecoded: ${dec32Int.buffer.right[0]}`);
  assert.ok(Math.abs(dec32Int.buffer.right[1] - -0.75) < 1e-6);

  // 32-bit IEEE Float (audioFormat = 3, bits = 32)
  const wav32Float = buildCustomWavBytes({
    audioFormat: WAVE_FORMAT_IEEE_FLOAT,
    bitsPerSample: 32,
    samples: refSamples,
  });
  const dec32Float = decodeWavBytes(wav32Float);
  assert.equal(dec32Float.header.sampleFormat, 'IEEE_FLOAT_32');
  assert.equal(dec32Float.header.effectiveFormat, WAVE_FORMAT_IEEE_FLOAT);
  assert.ok(Math.abs(dec32Float.buffer.left[0] - 0.5) < 1e-6);
  assert.ok(Math.abs(dec32Float.buffer.right[1] - -0.75) < 1e-6);

  // WAVE_FORMAT_EXTENSIBLE wrapping 32-bit PCM Int & 32-bit IEEE Float
  const wavExtInt = buildCustomWavBytes({
    audioFormat: WAVE_FORMAT_EXTENSIBLE,
    extensibleSubFormat: WAVE_FORMAT_PCM,
    bitsPerSample: 32,
    samples: refSamples,
  });
  const decExtInt = decodeWavBytes(wavExtInt);
  assert.equal(decExtInt.header.sampleFormat, 'PCM_INT_32');
  assert.ok(Math.abs(decExtInt.buffer.left[0] - 0.5) < 1e-6);

  const wavExtFloat = buildCustomWavBytes({
    audioFormat: WAVE_FORMAT_EXTENSIBLE,
    extensibleSubFormat: WAVE_FORMAT_IEEE_FLOAT,
    bitsPerSample: 32,
    samples: refSamples,
  });
  const decExtFloat = decodeWavBytes(wavExtFloat);
  assert.equal(decExtFloat.header.sampleFormat, 'IEEE_FLOAT_32');
  assert.ok(Math.abs(decExtFloat.buffer.right[1] - -0.75) < 1e-6);

  // Unsupported format codes and bit depths MUST throw explicit descriptive errors
  const adpcmWav = buildCustomWavBytes({ audioFormat: 0x0002, bitsPerSample: 16, samples: refSamples });
  assert.throws(() => parseWavHeader(adpcmWav), /Desteklenmeyen WAV ses format kodu/);

  const aLawWav = buildCustomWavBytes({ audioFormat: 0x0006, bitsPerSample: 8, samples: refSamples });
  assert.throws(() => parseWavHeader(aLawWav), /Desteklenmeyen WAV ses format kodu/);

  const pcm8Wav = buildCustomWavBytes({ audioFormat: WAVE_FORMAT_PCM, bitsPerSample: 8, samples: refSamples });
  assert.throws(() => parseWavHeader(pcm8Wav), /Desteklenmeyen PCM Integer WAV bit derinliği/);

  const float64Wav = buildCustomWavBytes({ audioFormat: WAVE_FORMAT_IEEE_FLOAT, bitsPerSample: 64, samples: refSamples });
  assert.throws(() => parseWavHeader(float64Wav), /Desteklenmeyen IEEE Float WAV bit derinliği/);
});

test('Integrity 11: Post-export disk WAV re-open & re-measurement matches on-screen session.afterAnalysis exactly', async () => {
  const source = synthesizeDemoTrack('first-light-benchmark', 3.0, 44100);
  const result = await runOneClickPipeline({
    fileName: 'post_export_parity_test.wav',
    sourceFormat: 'wav',
    sourceBuffer: source,
    settings: DEFAULT_SETTINGS,
  });

  assert.equal(result.session.qcReport.approved, true);
  assert.equal(result.session.finalMeasurementsSource, 'exported-wav');
  assert.ok(result.session.postExportComparison, 'postExportComparison must be populated');
  assert.equal(result.session.postExportComparison?.withinTolerance, true);
  assert.equal(result.session.finalMasterVerification?.postExportAnalysisVerified, true);
  assert.ok(result.finalWavBytes && result.finalWavBytes.length > 44);

  // Write final WAV to disk, re-open, decode 24-bit PCM, re-measure with analyzeAudioBuffer
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quantune_post_export_'));
  const wavPath = path.join(tmpDir, 'master_24bit.wav');
  try {
    fs.writeFileSync(wavPath, result.finalWavBytes!);
    const diskBytes = new Uint8Array(fs.readFileSync(wavPath));
    const { buffer: reopenedBuf, header: reopenedHeader } = decodeWavBytes(diskBytes);
    assert.equal(reopenedHeader.sampleFormat, 'PCM_INT_24');
    assert.equal(reopenedHeader.sampleRate, 48000);
    assert.equal(reopenedHeader.channels, 2);

    const diskAnalysis = analyzeAudioBuffer(reopenedBuf, { fastMode: false });
    const uiAfter = result.session.afterAnalysis;

    assert.equal(uiAfter.integratedLufs, diskAnalysis.integratedLufs, 'UI LUFS must come from exported WAV');
    assert.equal(uiAfter.truePeakDbtp, diskAnalysis.truePeakDbtp, 'UI True Peak must come from exported WAV');
    assert.equal(uiAfter.clippedSamples, diskAnalysis.clippedSamples, 'UI clipping must come from exported WAV');
    assert.equal(uiAfter.dynamicRangeDr, diskAnalysis.dynamicRangeDr, 'UI DR must come from exported WAV');
    assert.equal(uiAfter.phaseCorrelation, diskAnalysis.phaseCorrelation, 'UI phase must come from exported WAV');
    assert.equal(uiAfter.stereoWidth, diskAnalysis.stereoWidth, 'UI stereo width must come from exported WAV');

    const postQcItem = result.session.qcReport.checks.find((c) => c.id === 'qc-post-export-wav');
    assert.ok(postQcItem, 'QC report must include qc-post-export-wav check');
    assert.equal(postQcItem?.verdict, 'passed');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Integrity 12: Post-export WAV QC fails and blocks export when LUFS or True Peak drifts outside tolerance', async () => {
  const source = synthesizeDemoTrack('first-light-benchmark', 2.5, 44100);
  const beforeAnalysis = analyzeAudioBuffer(source, { fastMode: false });

  // Run pipeline normally first to obtain valid preExportAfterAnalysis and master buffer
  const cleanRun = await runOneClickPipeline({
    fileName: 'tolerance_gate_test.wav',
    sourceFormat: 'wav',
    sourceBuffer: source,
    settings: DEFAULT_SETTINGS,
  });
  assert.equal(cleanRun.session.qcReport.approved, true);
  const preExportAfter = cleanRun.session.preExportAfterAnalysis ?? cleanRun.session.afterAnalysis;

  // Create a tampered 24-bit WAV with +1.8 dB gain shift (exceeds ±0.35 LU & ±0.35 dB True Peak tolerance + ceiling!)
  const gainLin = Math.pow(10, 1.8 / 20);
  const tamperedBuf: StereoBuffer = {
    left: cleanRun.processedBuffer.left.map((v) => v * gainLin),
    right: cleanRun.processedBuffer.right.map((v) => v * gainLin),
    sampleRate: cleanRun.processedBuffer.sampleRate,
    duration: cleanRun.processedBuffer.duration,
  };
  const tamperedWav = encodeWav24Bit(tamperedBuf, 48000);

  const audit = auditExportedWavBytes({
    wavBytes: tamperedWav,
    beforeAnalysis,
    preExportAfterAnalysis: preExportAfter,
    rollbacks: [],
    targetLufs: cleanRun.session.masteringProfile.targetLufs,
    expectedSampleFormat: 'PCM_INT_24',
    expectedSampleRate: 48000,
  });

  assert.equal(audit.postExportComparison.withinTolerance, false, 'Drifted WAV must breach post-export tolerance');
  assert.equal(audit.postExportComparison.lufsWithinTolerance, false, 'LUFS drift must fail tolerance');
  assert.equal(audit.qcReport.approved, false, 'Out-of-tolerance exported WAV MUST fail QC');
  assert.equal(audit.qcReport.overallStatus, 'DİKKAT GEREKTİRİR');
  assert.ok(
    audit.qcReport.failedChecks.some((c) => c.id === 'qc-post-export-wav'),
    'Failed checks must include qc-post-export-wav'
  );

  // Also test pure tolerance boundaries directly: 0.20 LU / 0.15 dB passes; 0.55 LU > 0.50 LU fails; 0.45 dB > 0.35 dB fails
  const dummyHeader = parseWavHeader(cleanRun.finalWavBytes!);
  const passCmp = comparePreAndPostExportAnalysis(
    preExportAfter,
    { ...preExportAfter, integratedLufs: preExportAfter.integratedLufs + 0.2, truePeakDbtp: preExportAfter.truePeakDbtp - 0.15 },
    dummyHeader
  );
  assert.equal(passCmp.withinTolerance, true);

  const failLufsCmp = comparePreAndPostExportAnalysis(
    preExportAfter,
    { ...preExportAfter, integratedLufs: preExportAfter.integratedLufs + 0.55 },
    dummyHeader
  );
  assert.equal(failLufsCmp.lufsWithinTolerance, false);
  assert.equal(failLufsCmp.withinTolerance, false);

  const failTpCmp = comparePreAndPostExportAnalysis(
    preExportAfter,
    { ...preExportAfter, truePeakDbtp: preExportAfter.truePeakDbtp + 0.45 },
    dummyHeader
  );
  assert.equal(failTpCmp.truePeakWithinTolerance, false);
  assert.equal(failTpCmp.withinTolerance, false);
});
