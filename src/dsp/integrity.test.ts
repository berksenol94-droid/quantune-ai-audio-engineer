import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildWindowsDesktopPackageZip,
  computeBytesSha256,
  verifyWav24BitHeader,
} from './exportEngine';
import { MASTERING_QUALITY_POLICY } from './masteringProfiles';
import { computeBufferSha256, runOneClickPipeline } from './orchestrator';
import {
  computeBlobSha256,
  computeStereoBufferSha256Sync,
  StreamingSha256,
} from './sha256';
import { synthesizeDemoTrack } from './synthesizer';
import type { EngineSettings, StereoBuffer } from './types';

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
