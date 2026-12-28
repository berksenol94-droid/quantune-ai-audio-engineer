"""Non-destructive project workspace with full-file streaming SHA-256 verification and 8 GB RAM safety."""
from __future__ import annotations
import hashlib
import json
import shutil
from pathlib import Path
from datetime import datetime

MAX_SAFE_TRACK_RAM_MB = 1536.0  # Safe single-track ceiling for 8 GB RAM Windows 11 laptops


def compute_sha256(file_path: Path, chunk_size: int = 1024 * 1024) -> str:
    """Computes full-file FIPS 180-4 SHA-256 in 1 MB chunks (O(1) RAM)."""
    h = hashlib.sha256()
    with file_path.open("rb") as f:
        while chunk := f.read(chunk_size):
            h.update(chunk)
    return h.hexdigest()


def check_ffmpeg_available() -> str | None:
    """Returns FFmpeg executable path if installed on PATH, else None."""
    return shutil.which("ffmpeg")


def check_ffprobe_available() -> str | None:
    """Returns FFprobe executable path if installed on PATH, else None."""
    return shutil.which("ffprobe")


def estimate_pcm_ram_mb(num_frames: int, channels: int = 2) -> float:
    """Estimates peak float32 working set (~3x buffer overhead for repair/mastering)."""
    bytes_single = num_frames * max(2, channels) * 4
    return (bytes_single * 3.0) / (1024.0 * 1024.0)


class ProjectWorkspace:
    def __init__(self, root: Path, source_file: Path) -> None:
        self.source_file = source_file.resolve()
        self.sha256 = compute_sha256(self.source_file)
        stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        self.dir = root / f"{self.source_file.stem}_{stamp}_{self.sha256[:8]}"
        self.temp_dir = self.dir / "temp"
        self.export_dir = self.dir / "exports"
        self.temp_dir.mkdir(parents=True, exist_ok=True)
        self.export_dir.mkdir(parents=True, exist_ok=True)
        # Never mutate original file; work on isolated temp copy
        self.source_copy = self.temp_dir / f"source_readonly{self.source_file.suffix}"
        shutil.copy2(self.source_file, self.source_copy)

    def verify_source_integrity(self) -> tuple[bool, str]:
        """Re-hashes 100% of original source file before export to guarantee zero mutation."""
        current_sha = compute_sha256(self.source_file)
        return (current_sha == self.sha256, current_sha)

    def cleanup_temp(self) -> None:
        """Safely removes temporary intermediate decode/transcode files without touching exports or source."""
        if self.temp_dir.exists():
            for child in self.temp_dir.iterdir():
                try:
                    if child.is_file():
                        child.unlink(missing_ok=True)
                    elif child.is_dir():
                        shutil.rmtree(child, ignore_errors=True)
                except OSError:
                    pass

    def save_manifest(self, report: dict) -> Path:
        manifest_path = self.dir / "project_manifest.json"
        manifest_path.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
        return manifest_path
