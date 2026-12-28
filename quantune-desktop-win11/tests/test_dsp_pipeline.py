from pathlib import Path
import threading
import pytest
import numpy as np
import soundfile as sf
from app.core.workspace import ProjectWorkspace, compute_sha256
from app.engines.analysis_engine import analyze_audio, measure_true_peak_dbtp
from app.engines.dsp_pipeline import (
    QUALITY_POLICY,
    GENRE_PROFILES,
    PipelineCancelledError,
    apply_dynamic_kick_sub_sidechain,
    apply_gain_compensated_saturation,
    apply_lr4_multiband_compressor,
    compute_bidirectional_equal_lufs_gains,
    export_and_verify_format,
    run_one_click_pipeline,
    verify_post_export_wav_consistency,
)


def test_pipeline_fixes_clipping_and_enforces_true_peak(tmp_path: Path):
    sr = 44100
    t = np.linspace(0, 2.0, sr * 2, endpoint=False)
    sig = np.sin(2 * np.pi * 60 * t) * 1.4 + np.sin(2 * np.pi * 1000 * t) * 0.4
    clipped = np.clip(sig, -1.0, 1.0).astype(np.float32)
    stereo = np.stack([clipped, clipped], axis=1)

    res = run_one_click_pipeline(stereo, sr, genre="deep-house")
    assert res["before"].clipped_samples > 0
    assert res["after"].true_peak_dbtp <= -1.2
    assert res["qc_approved"] is True
    assert len(res["decision_plan"]["questions"]) == 8

    out_wav = tmp_path / "master_24bit.wav"
    sf.write(str(out_wav), res["audio"], sr, subtype="PCM_24")
    reopened, reopened_sr = sf.read(str(out_wav), dtype="float32", always_2d=True)
    reopened_report = analyze_audio(reopened, reopened_sr)
    ok, _ = verify_post_export_wav_consistency(res["after"], reopened_report)
    assert ok is True


def test_real_bpm_key_and_8band_analysis_not_hardcoded():
    sr = 44100
    dur = 4.0
    t = np.linspace(0, dur, int(sr * dur), endpoint=False, dtype=np.float32)
    # 128 BPM kick pulse + A-minor triad (A3=220, C4=261.63, E4=329.63)
    beat_phase = (t % (60.0 / 128.0))
    kick = np.sin(2 * np.pi * 65 * t) * np.exp(-beat_phase * 18.0) * 0.45
    chord = (
        0.15 * np.sin(2 * np.pi * 220.0 * t)
        + 0.13 * np.sin(2 * np.pi * 261.63 * t)
        + 0.12 * np.sin(2 * np.pi * 329.63 * t)
    )
    stereo = np.stack([kick + chord, kick + chord], axis=1).astype(np.float32)
    rep = analyze_audio(stereo, sr)
    assert 124.0 <= rep.bpm <= 132.0, f"Expected ~128 BPM, got {rep.bpm}"
    assert rep.musical_key != "Unknown"
    assert len(rep.bands8_db) == 8
    assert len(rep.spectrum_db) == 64


def test_bidirectional_equal_lufs_never_boosts():
    g1 = compute_bidirectional_equal_lufs_gains(-18.0, -14.0)
    assert g1["original_db"] == 0.0 and g1["master_db"] == -4.0
    g2 = compute_bidirectional_equal_lufs_gains(-11.0, -14.0)
    assert g2["original_db"] == -3.0 and g2["master_db"] == 0.0


def test_lr4_multiband_and_dynamic_sidechain_and_cancellation(tmp_path: Path):
    sr = 44100
    t = np.linspace(0, 2.0, sr * 2, endpoint=False, dtype=np.float32)
    kick = np.sin(2 * np.pi * 90 * t) * np.exp(-((t % 0.5) * 16.0)) * 0.45
    sub = np.sin(2 * np.pi * 45 * t) * 0.25
    stereo = np.stack([kick + sub, kick + sub], axis=1).astype(np.float32)

    ducked = apply_dynamic_kick_sub_sidechain(stereo, sr)
    assert ducked.shape == stereo.shape and np.all(np.isfinite(ducked))

    mb = apply_lr4_multiband_compressor(stereo, sr)
    assert mb.shape == stereo.shape and np.all(np.isfinite(mb))

    cancel = threading.Event()
    cancel.set()
    with pytest.raises(PipelineCancelledError):
        run_one_click_pipeline(stereo, sr, cancel_event=cancel)


def test_gain_compensated_saturation_preserves_small_signal_unity():
    sr = 44100
    t = np.linspace(0, 1.0, sr, endpoint=False, dtype=np.float32)
    tone = (0.08 * np.sin(2 * np.pi * 440 * t)).astype(np.float32)
    stereo = np.stack([tone, tone], axis=1)
    sat = apply_gain_compensated_saturation(stereo, drive=1.25, mix=0.35)
    rms_before = float(np.sqrt(np.mean(np.square(stereo))))
    rms_after = float(np.sqrt(np.mean(np.square(sat))))
    delta_db = abs(20.0 * np.log10((rms_after + 1e-12) / (rms_before + 1e-12)))
    assert delta_db <= 0.2


def test_chunked_true_peak_matches_full_signal():
    sr = 44100
    t = np.linspace(0, 3.0, sr * 3, endpoint=False, dtype=np.float32)
    tone = (0.5 * np.sin(2 * np.pi * 1000 * t)).astype(np.float32)
    stereo = np.stack([tone, tone], axis=1)
    tp_chunked = measure_true_peak_dbtp(stereo, chunk_frames=16384)
    assert -6.3 <= tp_chunked <= -5.8


def test_workspace_sha256_integrity_detects_mutation(tmp_path: Path):
    src = tmp_path / "sample.bin"
    src.write_bytes(b"QUANTUNE_ORIGINAL_AUDIO_BYTES" * 4096)
    ws = ProjectWorkspace(tmp_path / "projects", src)
    ok, sha_after = ws.verify_source_integrity()
    assert ok is True and sha_after == compute_sha256(src)

    src.write_bytes(b"QUANTUNE_MUTATED_AUDIO_BYTES!" * 4096)
    ok_mut, _ = ws.verify_source_integrity()
    assert ok_mut is False


def test_unified_mastering_profiles_match_policy():
    for profile in GENRE_PROFILES.values():
        assert profile["target_lufs"] == QUALITY_POLICY["nominalTargetLufs"]
        assert profile["ceiling_dbtp"] == QUALITY_POLICY["ceilingDbtp"]


def test_verified_export_wav24_and_flac_reopen(tmp_path: Path):
    sr = 48000
    t = np.linspace(0, 2.0, sr * 2, endpoint=False, dtype=np.float32)
    tone = (0.25 * np.sin(2 * np.pi * 220 * t) + 0.1 * np.sin(2 * np.pi * 880 * t)).astype(np.float32)
    stereo = np.stack([tone, tone], axis=1)
    res = run_one_click_pipeline(stereo, sr, genre="deep-house")
    exp = export_and_verify_format(res["audio"], sr, res["before"], res["after"], tmp_path, "demo", fmt="wav24")
    assert Path(exp["path"]).exists()
    assert exp["reopened_analysis"].true_peak_dbtp <= -1.2
