# QUANTUNE AI Audio Engineer - Gercek Windows 11 x64 (Python 3.13 + PowerShell 5.1) & 8 GB RAM Dogrulama Betigi
# Mevcut Python 3.13 (64-bit) kurulumunuzu kullanir; mevcut basarili EXE dosyasini silmez veya uzerine yazmaz.
# Kullanim:
#   powershell -ExecutionPolicy Bypass -File .\verify_windows11_release.ps1
# Ayri test derlemesi (mevcut dist\QuantuneAudioEngineer\QuantuneAudioEngineer.exe korunur):
#   powershell -ExecutionPolicy Bypass -File .\verify_windows11_release.ps1 -TestBuild
# Gercek ses dosyasi ile:
#   powershell -ExecutionPolicy Bypass -File .\verify_windows11_release.ps1 -SampleAudioPath "C:\Muzik\FIRST LIGHT.mp3"
param(
  [string]$SampleAudioPath = "",
  [string]$PythonPath = "",
  [switch]$TestBuild
)

$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (Test-Path -LiteralPath (Join-Path $ScriptDir "app\main.py") -PathType Leaf) {
  $DesktopDir = $ScriptDir
  $RootDir = Split-Path -Parent $ScriptDir
} else {
  $RootDir = $ScriptDir
  $DesktopDir = Join-Path $RootDir "quantune-desktop-win11"
}
$ManifestPath = Join-Path $RootDir "SHA256_MANIFEST.txt"
if (-not (Test-Path -LiteralPath $ManifestPath -PathType Leaf)) {
  $ManifestPath = Join-Path $RootDir "SHA256_MANIFEST_v2.txt"
}

Write-Host "============================================================================="
Write-Host " QUANTUNE AI AUDIO ENGINEER - WINDOWS 11 x64 (PYTHON 3.13) & 8 GB RAM TESTI "
Write-Host "============================================================================="

# 1. OS ve Donanim Kontrolu
$os = Get-CimInstance Win32_OperatingSystem
$ramGb = [math]::Round($os.TotalVisibleMemorySize / 1MB, 2)
$is64 = [Environment]::Is64BitOperatingSystem
Write-Host ("[1/7] OS: {0} (Build {1}) | 64-bit: {2} | Toplam RAM: {3} GB" -f $os.Caption, $os.BuildNumber, $is64, $ramGb)
if (-not $is64) {
  throw "FAIL: 64-bit Windows 11 (x64) gereklidir."
}

# 2. Paket SHA-256 Manifest Butunluk Dogrulamasi (varsa)
Write-Host "[2/7] SHA-256 manifest dosya butunlugu kontrol ediliyor..."
if (Test-Path -LiteralPath $ManifestPath -PathType Leaf) {
  $checked = 0
  $mismatches = @()
  foreach ($line in Get-Content -LiteralPath $ManifestPath -Encoding UTF8) {
    if ([string]::IsNullOrWhiteSpace($line)) { continue }
    if ($line -match "^([a-fA-F0-9]{64})  (.+)$") {
      $expectedHash = $Matches[1].ToLower()
      $relPath = $Matches[2].Trim()
      $fullPath = Join-Path $RootDir ($relPath -replace "/", "\")
      if (-not (Test-Path -LiteralPath $fullPath -PathType Leaf)) {
        $mismatches += "EKSIK: $relPath"
        continue
      }
      $actualHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $fullPath).Hash.ToLower()
      if ($actualHash -ne $expectedHash) {
        $mismatches += "UYUSMAZ: $relPath (beklenen $expectedHash != gercek $actualHash)"
      }
      $checked++
    }
  }
  if ($mismatches.Count -gt 0) {
    $mismatches | ForEach-Object { Write-Error $_ }
    throw "FAIL: SHA-256 manifest dogrulamasi basarisiz ($($mismatches.Count) hata)."
  }
  Write-Host "PASS: $checked / $checked dosya SHA-256 manifest ile birebir eslesti."
} else {
  Write-Host "INFO: Harici SHA256_MANIFEST dosyasi bulunamadi (kaynak alt klasorunden calistirildi)."
}

# 3. FFmpeg ve FFprobe Kontrolu
Write-Host "[3/7] FFmpeg ve FFprobe PATH kontrolu..."
$hasFfmpeg = [bool](Get-Command ffmpeg -ErrorAction SilentlyContinue)
$hasFfprobe = [bool](Get-Command ffprobe -ErrorAction SilentlyContinue)
if (-not $hasFfmpeg -or -not $hasFfprobe) {
  throw "FAIL: FFmpeg veya FFprobe PATH uzerinde bulunamadi. Kurulum: winget install Gyan.FFmpeg"
}
ffmpeg -version | Select-Object -First 1
ffprobe -version | Select-Object -First 1

# 4. Windows 11 x64 EXE Kontrolu (mevcut basarili EXE korunur; silinmez/uzerine yazilmaz)
Write-Host "[4/7] Windows 11 x64 EXE durumu ve butunlugu kontrol ediliyor..."
$DesktopDirAbs = (Resolve-Path -LiteralPath $DesktopDir).Path
$ExePath = Join-Path $DesktopDirAbs "dist\QuantuneAudioEngineer\QuantuneAudioEngineer.exe"
$VenvPy = Join-Path $DesktopDirAbs ".venv\Scripts\python.exe"

if ((Test-Path -LiteralPath $ExePath -PathType Leaf) -and ((Get-Item -LiteralPath $ExePath).Length -gt 0)) {
  $ExeInfo = Get-Item -LiteralPath $ExePath
  $ExeHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $ExePath).Hash.ToLower()
  Write-Host ("PASS: Mevcut basarili EXE korundu (uzerine yazilmadi) -> {0} ({1:N2} MB | SHA-256: {2})" -f $ExePath, ($ExeInfo.Length / 1MB), $ExeHash)

  if ($TestBuild) {
    if (-not (Test-Path -LiteralPath $VenvPy -PathType Leaf)) {
      throw "FAIL: -TestBuild icin .venv bulunamadi: $VenvPy"
    }
    Write-Host "[4b/7] -TestBuild secildi: ayri test cikti dizinine (dist_verify_test) derleniyor..."
    Push-Location $DesktopDirAbs
    try {
      & $VenvPy -m PyInstaller --noconfirm --clean --windowed --name "QuantuneAudioEngineer" --distpath "dist_verify_test" --workpath "build_verify_test" --specpath "build_verify_test" --paths "." --add-data "app/engines/mastering_profiles.json;app/engines" --hidden-import "scipy.signal" --hidden-import "scipy.ndimage" --hidden-import "soundfile" --hidden-import "pyloudnorm" "app/main.py"
      if ($LASTEXITCODE -ne 0) {
        throw "FAIL: Ayri test EXE derlemesi basarisiz (ExitCode=$LASTEXITCODE)."
      }
      $TestExePath = Join-Path $DesktopDirAbs "dist_verify_test\QuantuneAudioEngineer\QuantuneAudioEngineer.exe"
      if (-not (Test-Path -LiteralPath $TestExePath -PathType Leaf)) {
        throw "FAIL: Ayri test EXE bulunamadi: $TestExePath"
      }
      $TestExeInfo = Get-Item -LiteralPath $TestExePath
      if ($TestExeInfo.Length -le 0) {
        throw "FAIL: Ayri test EXE 0 bayt: $TestExePath"
      }
      $TestExeHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $TestExePath).Hash.ToLower()
      $ExeHashAfter = (Get-FileHash -Algorithm SHA256 -LiteralPath $ExePath).Hash.ToLower()
      if ($ExeHashAfter -ne $ExeHash) {
        throw "FAIL: Mevcut basarili EXE degisti! ($ExeHash != $ExeHashAfter)"
      }
      Write-Host ("PASS: Ayri test EXE uretildi -> {0} ({1:N2} MB | SHA-256: {2})" -f $TestExePath, ($TestExeInfo.Length / 1MB), $TestExeHash)
    } finally {
      Pop-Location
    }
  }
} else {
  Write-Host "Mevcut EXE bulunamadi; build_windows_exe.ps1 ile ilk derleme baslatiliyor..."
  $buildArgs = @{}
  if (-not [string]::IsNullOrWhiteSpace($PythonPath)) {
    $buildArgs["PythonPath"] = $PythonPath
  }
  & (Join-Path $DesktopDirAbs "build_windows_exe.ps1") @buildArgs
  if (-not (Test-Path -LiteralPath $ExePath -PathType Leaf)) {
    throw "FAIL: QuantuneAudioEngineer.exe bulunamadi."
  }
  $ExeInfo = Get-Item -LiteralPath $ExePath
  if ($ExeInfo.Length -le 0) {
    throw "FAIL: QuantuneAudioEngineer.exe 0 bayt."
  }
  $ExeHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $ExePath).Hash.ToLower()
  Write-Host ("PASS: EXE uretildi -> {0} ({1:N2} MB | SHA-256: {2})" -f $ExePath, ($ExeInfo.Length / 1MB), $ExeHash)
}

if (-not (Test-Path -LiteralPath $VenvPy -PathType Leaf)) {
  throw "FAIL: Python .venv bulunamadi: $VenvPy (once build_windows_exe.ps1 calistirin)."
}

# 5. Python 3.13 app.main Import + GUI + 24-bit WAV DSP/QC Smoke Test ($DesktopDirAbs sys.path[0] + cwd)
Write-Host "[5/7] Python 3.13 app.main import + GUI + 24-bit WAV DSP/QC smoke testi calistiriliyor..."
$TempSmokeScript = Join-Path ([System.IO.Path]::GetTempPath()) ("quantune_verify_smoke_" + [System.Guid]::NewGuid().ToString("N") + ".py")
$SmokePyCode = @'
import gc
import os
import sys
import tempfile
import time
from pathlib import Path

desktop_dir = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else os.getcwd()
os.chdir(desktop_dir)
if desktop_dir not in sys.path:
    sys.path.insert(0, desktop_dir)

import numpy as np
import soundfile as sf
from PySide6.QtWidgets import QApplication
import app.main as app_main
from app.main import QuantuneMainWindow
from app.engines.analysis_engine import analyze_audio
from app.engines.dsp_pipeline import (
    independent_qc_check,
    run_one_click_pipeline,
    verify_post_export_wav_consistency,
)

assert hasattr(app_main, "QuantuneMainWindow"), "QuantuneMainWindow missing in app.main"
print("APP_IMPORT_OK:", os.path.abspath(app_main.__file__))

qt_app = QApplication.instance() or QApplication([])
win = QuantuneMainWindow()
title = win.windowTitle()
assert "QUANTUNE" in title, "Unexpected window title: {}".format(title)
win.close()
print("GUI_SMOKE_OK:", title)

sr = 48000
dur = 180
t = np.arange(sr * dur, dtype=np.float32) / sr
base = (0.22 * np.sin(2 * np.pi * 110 * t) + 0.14 * np.sin(2 * np.pi * 440 * t)).astype(np.float32)
stereo = np.stack([base, base], axis=1)
del t, base
gc.collect()

t0 = time.perf_counter()
res = run_one_click_pipeline(stereo, sr, genre="deep-house")
assert res["qc_approved"] is True, "QC FAIL: {}".format(res["qc_message"])
with tempfile.TemporaryDirectory(prefix="quantune_win_verify_") as td:
    out_wav = Path(td) / "verified_24bit.wav"
    sf.write(str(out_wav), res["audio"], sr, subtype="PCM_24")
    reopened, rsr = sf.read(str(out_wav), dtype="float32", always_2d=True)
    re_rep = analyze_audio(reopened, rsr)
    ok, msg = verify_post_export_wav_consistency(res["after"], re_rep)
    qc_ok, qc_msg = independent_qc_check(res["before"], re_rep)
    assert ok, "POST_EXPORT_WAV_MISMATCH: {}".format(msg)
    assert qc_ok, "INDEPENDENT_QC_FAIL: {}".format(qc_msg)

elapsed = time.perf_counter() - t0
print(
    "PASS: Python {} APP_IMPORT_OK + GUI_SMOKE_OK + 3 dk 48 kHz DSP + 24-bit WAV QC OK ({:.2f} sn, TP={} dBTP, LUFS={})".format(
        sys.version.split()[0], elapsed, re_rep.true_peak_dbtp, re_rep.integrated_lufs
    )
)
'@

Push-Location $DesktopDirAbs
try {
  [System.IO.File]::WriteAllText($TempSmokeScript, $SmokePyCode, (New-Object System.Text.UTF8Encoding($false)))
  & $VenvPy $TempSmokeScript $DesktopDirAbs
  if ($LASTEXITCODE -ne 0) {
    throw "FAIL: Python 3.13 app.main import / GUI / DSP / 24-bit WAV QC smoke testi basarisiz (ExitCode=$LASTEXITCODE)."
  }
} finally {
  if (Test-Path -LiteralPath $TempSmokeScript) {
    Remove-Item -LiteralPath $TempSmokeScript -Force -ErrorAction SilentlyContinue
  }
  Pop-Location
}

# 6. Opsiyonel: Kullanicinin gercek ses dosyasi SHA-256 on-kaydi
Write-Host "[6/7] Orijinal ses dosyasi SHA-256 butunluk kontrolu..."
if (-not [string]::IsNullOrWhiteSpace($SampleAudioPath)) {
  if (-not (Test-Path -LiteralPath $SampleAudioPath -PathType Leaf)) {
    throw "FAIL: SampleAudioPath bulunamadi: $SampleAudioPath"
  }
  $beforeSha = (Get-FileHash -Algorithm SHA256 -LiteralPath $SampleAudioPath).Hash.ToLower()
  Write-Host ("Orijinal dosya SHA-256 (islem oncesi): {0}" -f $beforeSha)
  Write-Host "Simdi $ExePath uygulamasinda bu dosyayi isleyin ve islem bitince tekrar Get-FileHash ile karsilastirin."
} else {
  Write-Host "SKIPPED: -SampleAudioPath verilmedi. Gercek muzik testi icin: .\verify_windows11_release.ps1 -SampleAudioPath 'C:\yol\FIRST LIGHT.mp3'"
}

# 7. Gecici dosya temizlik kontrolu
Write-Host "[7/7] %TEMP% gecici dosya artigi kontrolu..."
$leftovers = @(Get-ChildItem -Path $env:TEMP -Filter "quantune_*" -ErrorAction SilentlyContinue)
if ($leftovers.Count -gt 0) {
  Write-Warning ("TEMP icinde {0} adet quantune_* artigi goruldu." -f $leftovers.Count)
} else {
  Write-Host "PASS: %TEMP% icinde quantune_* gecici dosya artigi yok (0)."
}

Write-Host "============================================================================="
Write-Host " Otomatik Windows 11 x64 + Python 3.13 adimlari tamamlandi."
Write-Host " Gercek EXE calistirma ve 10 dk 8 GB RAM olcumu icin WINDOWS11_8GB_TEST_PROTOCOL.md dosyasini uygulayin."
Write-Host "============================================================================="
