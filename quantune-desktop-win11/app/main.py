"""QUANTUNE AI AUDIO ENGINEER — Full-Parity PySide6 Windows 11 Desktop Studio (8 GB RAM Safe)."""
from __future__ import annotations
import gc
import subprocess
import sys
import threading
from pathlib import Path
import numpy as np
import soundfile as sf
from PySide6.QtCore import Qt, QThread, Signal, QBuffer, QIODevice
from PySide6.QtGui import QColor, QPainter, QPen
from PySide6.QtWidgets import (
    QApplication, QCheckBox, QComboBox, QDoubleSpinBox, QFileDialog, QFormLayout,
    QGroupBox, QHBoxLayout, QLabel, QMainWindow, QProgressBar, QPushButton,
    QSlider, QTabWidget, QTextEdit, QVBoxLayout, QWidget,
)
try:
    from PySide6.QtMultimedia import QAudioFormat, QAudioSink, QMediaDevices
    HAS_QT_AUDIO = True
except Exception:
    HAS_QT_AUDIO = False

from app.core.workspace import (
    MAX_SAFE_TRACK_RAM_MB,
    ProjectWorkspace,
    check_ffmpeg_available,
    estimate_pcm_ram_mb,
)
from app.engines.analysis_engine import analyze_audio
from app.engines.dsp_pipeline import (
    PipelineCancelledError,
    compute_bidirectional_equal_lufs_gains,
    export_and_verify_format,
    run_one_click_pipeline,
)


def load_audio_safe(ws: ProjectWorkspace) -> tuple[np.ndarray, int]:
    """Loads WAV/FLAC via SoundFile or decodes MP3/M4A via FFmpeg into temp dir (never touches source)."""
    target = ws.source_copy
    ext = target.suffix.lower()
    if ext not in {".wav", ".flac", ".ogg"}:
        ffmpeg_bin = check_ffmpeg_available()
        if not ffmpeg_bin:
            raise RuntimeError(
                f"FFmpeg PATH üzerinde bulunamadı. '{ext}' dosyalarını çözümlemek için FFmpeg kurun."
            )
        decoded_wav = ws.temp_dir / "decoded_input.wav"
        subprocess.run(
            [ffmpeg_bin, "-y", "-i", str(target), "-ac", "2", "-c:a", "pcm_s24le", str(decoded_wav)],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
        )
        target = decoded_wav

    info = sf.info(str(target))
    est_ram_mb = estimate_pcm_ram_mb(info.frames, info.channels)
    if est_ram_mb > MAX_SAFE_TRACK_RAM_MB:
        raise MemoryError(
            f"8 GB RAM güvenlik sınırı aşıldı: Tahmini bellek {est_ram_mb:.0f} MB > {MAX_SAFE_TRACK_RAM_MB:.0f} MB. "
            "Daha kısa veya daha düşük örnekleme hızlı bir parça seçin."
        )
    data, sr = sf.read(str(target), dtype="float32", always_2d=True)
    if data.shape[1] == 1:
        data = np.repeat(data, 2, axis=1)
    elif data.shape[1] > 2:
        data = data[:, :2]
    return data, int(sr)


class WaveformWidget(QWidget):
    """Native QPainter Before/After Waveform visualizer."""
    def __init__(self) -> None:
        super().__init__()
        self.setMinimumHeight(96)
        self.before_peaks: list[float] = []
        self.after_peaks: list[float] = []

    def set_peaks(self, before: list[float], after: list[float] | None = None) -> None:
        self.before_peaks = before
        self.after_peaks = after or []
        self.update()

    def paintEvent(self, _event) -> None:
        p = QPainter(self)
        p.fillRect(self.rect(), QColor("#11161F"))
        w, h = self.width(), self.height()
        mid_y = h / 2.0
        p.setPen(QPen(QColor("#243044"), 1))
        p.drawLine(0, int(mid_y), w, int(mid_y))

        def _draw_series(peaks: list[float], color: QColor) -> None:
            if not peaks:
                return
            p.setPen(QPen(color, 1.5))
            step = w / max(1, len(peaks))
            for i, val in enumerate(peaks):
                x = int(i * step)
                amp = min(1.0, abs(val)) * (h * 0.44)
                p.drawLine(x, int(mid_y - amp), x, int(mid_y + amp))

        _draw_series(self.before_peaks, QColor(148, 163, 184, 140))
        _draw_series(self.after_peaks, QColor(245, 158, 11, 220))
        p.end()


class SpectrumWidget(QWidget):
    """Native QPainter 64-Band Log FFT Spectrum overlay (Before vs After)."""
    def __init__(self) -> None:
        super().__init__()
        self.setMinimumHeight(110)
        self.before_spec: list[float] = []
        self.after_spec: list[float] = []

    def set_spectra(self, before: list[float], after: list[float] | None = None) -> None:
        self.before_spec = before
        self.after_spec = after or []
        self.update()

    def paintEvent(self, _event) -> None:
        p = QPainter(self)
        p.fillRect(self.rect(), QColor("#11161F"))
        w, h = self.width(), self.height()

        def _draw_curve(bins: list[float], color: QColor) -> None:
            if len(bins) < 2:
                return
            p.setPen(QPen(color, 2))
            for i in range(len(bins) - 1):
                x1 = int((i / (len(bins) - 1)) * w)
                x2 = int(((i + 1) / (len(bins) - 1)) * w)
                y1 = int(h - ((bins[i] + 90.0) / 90.0) * (h - 10) - 5)
                y2 = int(h - ((bins[i + 1] + 90.0) / 90.0) * (h - 10) - 5)
                p.drawLine(x1, y1, x2, y2)

        _draw_curve(self.before_spec, QColor("#64748B"))
        _draw_curve(self.after_spec, QColor("#38BDF8"))
        p.end()


class VectorscopeWidget(QWidget):
    """Native QPainter Stereo Lissajous Vectorscope."""
    def __init__(self) -> None:
        super().__init__()
        self.setMinimumSize(130, 110)
        self.points: list[tuple[float, float]] = []

    def set_audio(self, audio: np.ndarray) -> None:
        n = len(audio)
        if n == 0:
            self.points = []
            self.update()
            return
        stride = max(1, n // 400)
        seg = audio[::stride][:400]
        self.points = [(float(0.5 * (l - r)), float(0.5 * (l + r))) for l, r in seg]
        self.update()

    def paintEvent(self, _event) -> None:
        p = QPainter(self)
        p.fillRect(self.rect(), QColor("#11161F"))
        cx, cy = self.width() / 2.0, self.height() / 2.0
        r = min(cx, cy) * 0.85
        p.setPen(QPen(QColor("#243044"), 1))
        p.drawLine(int(cx), 4, int(cx), self.height() - 4)
        p.drawLine(4, int(cy), self.width() - 4, int(cy))
        p.setPen(QPen(QColor("#10B981"), 2))
        for x, y in self.points:
            px = int(cx + np.clip(x, -1.0, 1.0) * r)
            py = int(cy - np.clip(y, -1.0, 1.0) * r)
            p.drawPoint(px, py)
        p.end()


class PipelineWorker(QThread):
    progress = Signal(int, str)
    finished = Signal(dict)
    cancelled = Signal(str)
    failed = Signal(str)

    def __init__(
        self,
        source_path: Path,
        genre: str = "auto",
        controls: dict | None = None,
        approve_resonance: bool = False,
    ) -> None:
        super().__init__()
        self.source_path = source_path
        self.genre = genre
        self.controls = controls or {}
        self.approve_resonance = approve_resonance
        self.cancel_event = threading.Event()

    def request_cancel(self) -> None:
        self.cancel_event.set()

    def run(self) -> None:
        ws: ProjectWorkspace | None = None
        try:
            self.progress.emit(5, "Tam SHA-256 çalışma alanı oluşturuluyor (orijinal dosya salt-okunur)...")
            ws = ProjectWorkspace(Path.home() / "QuantuneProjects", self.source_path)
            if self.cancel_event.is_set():
                raise PipelineCancelledError("İşlem başlatma sırasında iptal edildi.")

            self.progress.emit(12, "Ses 8 GB RAM güvenlik sınırı ile yükleniyor...")
            audio, sr = load_audio_safe(ws)
            result = run_one_click_pipeline(
                audio,
                sr,
                genre=self.genre,
                user_controls=self.controls,
                approve_auto_resonance=self.approve_resonance,
                cancel_event=self.cancel_event,
                progress_cb=lambda pct, msg: self.progress.emit(pct, msg),
            )

            if not result["qc_approved"]:
                raise RuntimeError(f"Bağımsız QC başarısız — dışa aktarım engellendi: {result['qc_message']}")

            self.progress.emit(92, "Orijinal dosya tam SHA-256 bütünlüğü ve 24-bit WAV disk QC doğrulanıyor...")
            intact, post_sha = ws.verify_source_integrity()
            if not intact:
                raise RuntimeError(
                    f"SHA-256 UYUŞMAZLIĞI — Dışa aktarım engellendi! Önce: {ws.sha256[:16]}.. Sonra: {post_sha[:16]}.."
                )

            exp_info = export_and_verify_format(
                result["audio"],
                sr,
                result["before"],
                result["after"],
                ws.export_dir,
                self.source_path.stem,
                fmt="wav24",
                cancel_event=self.cancel_event,
            )
            result["after"] = exp_info["reopened_analysis"]
            ws.save_manifest({
                "sha256_before": ws.sha256,
                "sha256_after": post_sha,
                "source_integrity_verified": intact,
                "post_export_verified": True,
                "decision_plan": result["decision_plan"],
                "before": result["before"].to_dict(),
                "after": result["after"].to_dict(),
                "rollbacks": result["rollbacks"],
                "export_wav": exp_info["path"],
            })
            self.progress.emit(100, "Tamamlandı!")
            self.finished.emit({
                "export_wav": exp_info["path"],
                "workspace": ws,
                "source_audio": audio,
                "sr": sr,
                **result,
            })
        except PipelineCancelledError as exc:
            self.cancelled.emit(str(exc))
        except Exception as exc:
            self.failed.emit(str(exc))
        finally:
            if ws is not None:
                ws.cleanup_temp()
            gc.collect()


class QuantuneMainWindow(QMainWindow):
    def __init__(self) -> None:
        super().__init__()
        self.setWindowTitle("QUANTUNE AI AUDIO ENGINEER — Professional Edition")
        self.resize(1240, 820)
        self.selected_file: Path | None = None
        self.reference_file: Path | None = None
        self.reference_audio: np.ndarray | None = None
        self.reference_lufs: float | None = None
        self.last_valid_result: dict | None = None
        self.worker: PipelineWorker | None = None
        self.audio_sink = None
        self.audio_qbuf: QBuffer | None = None
        self.ab_mode: str = "B"

        root = QWidget()
        self.setCentralWidget(root)
        layout = QVBoxLayout(root)
        layout.setContentsMargins(20, 18, 20, 18)
        layout.setSpacing(12)

        header = QHBoxLayout()
        title = QLabel("QUANTUNE AI AUDIO ENGINEER")
        title.setStyleSheet("font-size: 20px; font-weight: 700; color: #F59E0B;")
        ffmpeg_status = check_ffmpeg_available()
        env_label = QLabel(
            f"8 GB RAM Güvenli Mod · FFmpeg: {'Hazır' if ffmpeg_status else 'Eksik (yalnızca WAV/FLAC)'}"
        )
        env_label.setStyleSheet("font-size: 12px; color: #94A3B8;")
        header.addWidget(title)
        header.addStretch(1)
        header.addWidget(env_label)
        layout.addLayout(header)

        # Source + Reference File Bar
        file_row = QHBoxLayout()
        self.file_label = QLabel("Henüz ses dosyası seçilmedi (WAV / MP3 / FLAC)")
        self.btn_import = QPushButton("Ses Dosyası Yükle")
        self.btn_import.clicked.connect(self.pick_file)
        self.btn_ref = QPushButton("Referans (C) Yükle")
        self.btn_ref.clicked.connect(self.pick_reference)
        file_row.addWidget(self.file_label, 1)
        file_row.addWidget(self.btn_import)
        file_row.addWidget(self.btn_ref)
        layout.addLayout(file_row)

        # Primary Action + Cancel Row
        act_row = QHBoxLayout()
        self.btn_run = QPushButton("ANALYZE & IMPROVE")
        self.btn_run.setMinimumHeight(46)
        self.btn_run.setEnabled(False)
        self.btn_run.setStyleSheet(
            "background: #F59E0B; color: #0B0D11; font-weight: 700; font-size: 15px; border-radius: 6px;"
        )
        self.btn_run.clicked.connect(self.start_pipeline)
        self.btn_cancel = QPushButton("İptal Et")
        self.btn_cancel.setMinimumHeight(46)
        self.btn_cancel.setEnabled(False)
        self.btn_cancel.clicked.connect(self.cancel_pipeline)
        act_row.addWidget(self.btn_run, 3)
        act_row.addWidget(self.btn_cancel, 1)
        layout.addLayout(act_row)

        self.progress = QProgressBar()
        self.progress.setRange(0, 100)
        layout.addWidget(self.progress)

        # Real-time Visualization Strip (Waveform + Spectrum + Vectorscope)
        viz_row = QHBoxLayout()
        self.waveform_widget = WaveformWidget()
        self.spectrum_widget = SpectrumWidget()
        self.vectorscope_widget = VectorscopeWidget()
        viz_row.addWidget(self.waveform_widget, 3)
        viz_row.addWidget(self.spectrum_widget, 3)
        viz_row.addWidget(self.vectorscope_widget, 1)
        layout.addLayout(viz_row)

        # Interactive Studio Tabs
        self.tabs = QTabWidget()
        layout.addWidget(self.tabs, 1)

        # Tab 1: Overview & Diagnostics Log
        tab_overview = QWidget()
        ov_lay = QVBoxLayout(tab_overview)
        self.chk_approve_res = QCheckBox(
            "Otomatik Rezonans Kesimine İzin Ver (Varsayılan KAPALI — güvenli cerrahi koruma)"
        )
        self.chk_approve_res.setChecked(False)
        ov_lay.addWidget(self.chk_approve_res)
        self.log = QTextEdit()
        self.log.setReadOnly(True)
        ov_lay.addWidget(self.log, 1)
        self.tabs.addTab(tab_overview, "Analiz & Rapor")

        # Tab 2: Mixing & Mastering Control Rack
        tab_controls = QWidget()
        ctrl_lay = QHBoxLayout(tab_controls)
        mix_box = QGroupBox("Mixing Kontrol Rafı")
        mix_form = QFormLayout(mix_box)
        self.spin_low_eq = QDoubleSpinBox()
        self.spin_low_eq.setRange(-4.0, 4.0)
        self.spin_low_eq.setSingleStep(0.25)
        self.spin_mid_eq = QDoubleSpinBox()
        self.spin_mid_eq.setRange(-4.0, 4.0)
        self.spin_mid_eq.setSingleStep(0.25)
        self.spin_high_eq = QDoubleSpinBox()
        self.spin_high_eq.setRange(-4.0, 4.0)
        self.spin_high_eq.setSingleStep(0.25)
        self.chk_sidechain = QCheckBox("Kick → Sub Dinamik Sidechain")
        self.chk_sidechain.setChecked(True)
        self.chk_multiband = QCheckBox("Linkwitz-Riley LR4 3-Bant Multiband")
        self.chk_multiband.setChecked(False)
        self.chk_sat = QCheckBox("Kazanç-Kompanzasyonlu Saturation")
        self.chk_sat.setChecked(False)
        mix_form.addRow("Low Shelf (95 Hz dB):", self.spin_low_eq)
        mix_form.addRow("Mid Bell (1.2 kHz dB):", self.spin_mid_eq)
        mix_form.addRow("High Shelf (8.5 kHz dB):", self.spin_high_eq)
        mix_form.addRow(self.chk_sidechain)
        mix_form.addRow(self.chk_multiband)
        mix_form.addRow(self.chk_sat)
        ctrl_lay.addWidget(mix_box)

        mast_box = QGroupBox("Mastering Kontrol Rafı")
        mast_form = QFormLayout(mast_box)
        self.combo_genre = QComboBox()
        self.combo_genre.addItems([
            "auto", "deep-house", "afro-house", "arabic-deep-house",
            "melodic-house", "organic-house", "unknown-hybrid",
        ])
        self.spin_target_lufs = QDoubleSpinBox()
        self.spin_target_lufs.setRange(-18.0, -10.0)
        self.spin_target_lufs.setValue(-14.0)
        self.spin_target_lufs.setSingleStep(0.5)
        self.spin_ceiling = QDoubleSpinBox()
        self.spin_ceiling.setRange(-2.5, -1.0)
        self.spin_ceiling.setValue(-1.2)
        self.spin_ceiling.setSingleStep(0.1)
        self.slider_width = QSlider(Qt.Orientation.Horizontal)
        self.slider_width.setRange(50, 140)
        self.slider_width.setValue(100)
        mast_form.addRow("Tür Profili:", self.combo_genre)
        mast_form.addRow("Hedef LUFS:", self.spin_target_lufs)
        mast_form.addRow("True Peak Tavanı (dBTP):", self.spin_ceiling)
        mast_form.addRow("Stereo Genişlik (%):", self.slider_width)
        ctrl_lay.addWidget(mast_box)
        self.tabs.addTab(tab_controls, "Mixing & Mastering")

        # Tab 3: A/B/C Equal-LUFS Audition & 4-Format Export
        tab_export = QWidget()
        exp_lay = QVBoxLayout(tab_export)
        ab_row = QHBoxLayout()
        self.chk_equal_lufs = QCheckBox("Çift-Yönlü Equal-LUFS Eşitleme (Sadece yüksek olanı kısar)")
        self.chk_equal_lufs.setChecked(True)
        self.btn_play_a = QPushButton("▶ A (Orijinal)")
        self.btn_play_b = QPushButton("▶ B (Master)")
        self.btn_play_c = QPushButton("▶ C (Referans)")
        self.btn_stop = QPushButton("■ Durdur")
        self.btn_play_a.clicked.connect(lambda: self.play_mode("A"))
        self.btn_play_b.clicked.connect(lambda: self.play_mode("B"))
        self.btn_play_c.clicked.connect(lambda: self.play_mode("C"))
        self.btn_stop.clicked.connect(self.stop_playback)
        ab_row.addWidget(self.chk_equal_lufs)
        ab_row.addWidget(self.btn_play_a)
        ab_row.addWidget(self.btn_play_b)
        ab_row.addWidget(self.btn_play_c)
        ab_row.addWidget(self.btn_stop)
        exp_lay.addLayout(ab_row)

        fmt_row = QHBoxLayout()
        for fmt_id, label in [
            ("wav24", "WAV 24-bit / 48 kHz"),
            ("wav16", "WAV 16-bit / 44.1 kHz"),
            ("flac", "FLAC 24-bit / 48 kHz"),
            ("mp3", "MP3 320 kbps"),
        ]:
            btn = QPushButton(f"Dışa Aktar & QC: {label}")
            btn.clicked.connect(lambda _checked=False, f=fmt_id: self.export_format(f))
            fmt_row.addWidget(btn)
        exp_lay.addLayout(fmt_row)
        self.export_status = QLabel("Önce 'ANALYZE & IMPROVE' işlemini tamamlayın.")
        exp_lay.addWidget(self.export_status)
        exp_lay.addStretch(1)
        self.tabs.addTab(tab_export, "A/B/C Dinleme & Export")

    def pick_file(self) -> None:
        path, _ = QFileDialog.getOpenFileName(self, "Ses Dosyası Seç", "", "Audio Files (*.wav *.flac *.mp3)")
        if path:
            self.selected_file = Path(path)
            self.file_label.setText(str(self.selected_file))
            self.btn_run.setEnabled(True)

    def pick_reference(self) -> None:
        path, _ = QFileDialog.getOpenFileName(self, "Referans (C) Seç", "", "Audio Files (*.wav *.flac *.mp3)")
        if path:
            self.reference_file = Path(path)
            try:
                ref_ws = ProjectWorkspace(Path.home() / "QuantuneProjects", self.reference_file)
                ref_audio, ref_sr = load_audio_safe(ref_ws)
                ref_rep = analyze_audio(ref_audio, ref_sr)
                self.reference_audio = ref_audio
                self.reference_lufs = ref_rep.integrated_lufs
                ref_ws.cleanup_temp()
                self.log.append(f"Referans (C) yüklendi: {self.reference_file.name} ({ref_rep.integrated_lufs} LUFS)")
            except Exception as exc:
                self.log.append(f"Referans yükleme hatası: {exc}")

    def _collect_controls(self) -> dict:
        return {
            "low_eq_db": self.spin_low_eq.value(),
            "mid_eq_db": self.spin_mid_eq.value(),
            "high_eq_db": self.spin_high_eq.value(),
            "kick_sub_sidechain": self.chk_sidechain.isChecked(),
            "multiband_enabled": self.chk_multiband.isChecked(),
            "saturation_enabled": self.chk_sat.isChecked(),
            "target_lufs": self.spin_target_lufs.value(),
            "ceiling_dbtp": self.spin_ceiling.value(),
            "stereo_width_pct": float(self.slider_width.value()),
        }

    def start_pipeline(self) -> None:
        if not self.selected_file:
            return
        self.stop_playback()
        self.btn_run.setEnabled(False)
        self.btn_cancel.setEnabled(True)
        self.worker = PipelineWorker(
            self.selected_file,
            genre=self.combo_genre.currentText(),
            controls=self._collect_controls(),
            approve_resonance=self.chk_approve_res.isChecked(),
        )
        self.worker.progress.connect(self.on_progress)
        self.worker.finished.connect(self.on_finished)
        self.worker.cancelled.connect(self.on_cancelled)
        self.worker.failed.connect(self.on_failed)
        self.worker.start()

    def cancel_pipeline(self) -> None:
        if self.worker is not None and self.worker.isRunning():
            self.worker.request_cancel()
            self.log.append("İptal isteği gönderildi — önceki geçerli master korunacak...")

    def on_progress(self, pct: int, msg: str) -> None:
        self.progress.setValue(pct)
        self.log.append(f"[{pct}%] {msg}")

    def on_finished(self, res: dict) -> None:
        self.btn_run.setEnabled(True)
        self.btn_cancel.setEnabled(False)
        self.last_valid_result = res
        b, a = res["before"], res["after"]
        self.waveform_widget.set_peaks(b.waveform_peaks, a.waveform_peaks)
        self.spectrum_widget.set_spectra(b.spectrum_db, a.spectrum_db)
        self.vectorscope_widget.set_audio(res["audio"])
        eq_lufs = res["equal_lufs_gains_db"]
        self.export_status.setText(f"QC Onaylandı · Equal-LUFS: A {eq_lufs['original_db']} dB / B {eq_lufs['master_db']} dB")
        self.log.append(
            f"TAMAMLANDI | Tür: {b.genre} (%{b.genre_confidence}) · {b.bpm} BPM · {b.musical_key} | "
            f"LUFS: {b.integrated_lufs} -> {a.integrated_lufs} (LRA {a.loudness_range_lu} LU) | "
            f"4x TP: {b.true_peak_dbtp} -> {a.true_peak_dbtp} dBTP | Faz: {b.phase_correlation} -> {a.phase_correlation} | "
            f"Çıktı: {res['export_wav']}"
        )

    def on_cancelled(self, msg: str) -> None:
        self.btn_run.setEnabled(True)
        self.btn_cancel.setEnabled(False)
        self.log.append(f"İPTAL EDİLDİ: {msg} (Önceki başarılı master ve orijinal ses korundu.)")

    def on_failed(self, err: str) -> None:
        self.btn_run.setEnabled(True)
        self.btn_cancel.setEnabled(False)
        self.log.append(f"HATA: {err}")

    def stop_playback(self) -> None:
        if self.audio_sink is not None:
            try:
                self.audio_sink.stop()
            except Exception:
                pass
            self.audio_sink = None
        if self.audio_qbuf is not None:
            self.audio_qbuf.close()
            self.audio_qbuf = None

    def play_mode(self, mode: str) -> None:
        if not HAS_QT_AUDIO:
            self.log.append("QtMultimedia ses çıkışı bu ortamda bulunamadı.")
            return
        if not self.last_valid_result:
            self.log.append("Önce ANALYZE & IMPROVE çalıştırın.")
            return
        self.stop_playback()
        res = self.last_valid_result
        gains = compute_bidirectional_equal_lufs_gains(
            res["before"].integrated_lufs,
            res["after"].integrated_lufs,
            self.reference_lufs,
        )
        if mode == "A":
            buf = res["source_audio"]
            gain_db = gains["original_db"] if self.chk_equal_lufs.isChecked() else 0.0
        elif mode == "B":
            buf = res["audio"]
            gain_db = gains["master_db"] if self.chk_equal_lufs.isChecked() else 0.0
        else:
            if self.reference_audio is None:
                self.log.append("Önce Referans (C) ses dosyası yükleyin.")
                return
            buf = self.reference_audio
            gain_db = gains["reference_db"] if self.chk_equal_lufs.isChecked() else 0.0

        lin = np.float32(10.0 ** (gain_db / 20.0))
        pcm16 = np.clip(buf * lin, -1.0, 1.0)
        raw_bytes = (pcm16 * 32767.0).astype("<i2").tobytes()
        fmt = QAudioFormat()
        fmt.setSampleRate(int(res["sr"]))
        fmt.setChannelCount(2)
        fmt.setSampleFormat(QAudioFormat.SampleFormat.Int16)
        device = QMediaDevices.defaultAudioOutput()
        self.audio_sink = QAudioSink(device, fmt)
        self.audio_qbuf = QBuffer()
        self.audio_qbuf.setData(raw_bytes)
        self.audio_qbuf.open(QIODevice.OpenModeFlag.ReadOnly)
        self.audio_sink.start(self.audio_qbuf)
        self.log.append(f"Dinleme aktif: {mode} (Equal-LUFS Kazanç: {gain_db:+.2f} dB)")

    def export_format(self, fmt_id: str) -> None:
        if not self.last_valid_result or not self.selected_file:
            self.log.append("Önce QC onaylı bir master üretin.")
            return
        res = self.last_valid_result
        ws: ProjectWorkspace = res["workspace"]
        try:
            exp = export_and_verify_format(
                res["audio"],
                int(res["sr"]),
                res["before"],
                res["after"],
                ws.export_dir,
                self.selected_file.stem,
                fmt=fmt_id,
            )
            msg = f"DOĞRULANDI ({fmt_id.upper()}): {exp['path']} ({exp['bytes'] / 1024:.1f} KB · {exp['qc_message']})"
            self.export_status.setText(msg)
            self.log.append(msg)
        except Exception as exc:
            self.export_status.setText(f"Export Engellendi: {exc}")
            self.log.append(f"EXPORT HATASI ({fmt_id}): {exc}")


if __name__ == "__main__":
    app = QApplication(sys.argv)
    app.setStyleSheet("QWidget { background-color: #0B0D11; color: #E6EAF2; }")
    win = QuantuneMainWindow()
    win.show()
    sys.exit(app.exec())
