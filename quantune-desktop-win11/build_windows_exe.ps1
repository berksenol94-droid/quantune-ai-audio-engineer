# Build standalone Windows 11 x64 .EXE via PyInstaller (Python 3.11-3.13 64-bit, PowerShell 5.1 compatible)
param(
  [string]$PythonPath = "",
  [string]$DistDir = "dist"
)
$ErrorActionPreference = "Stop"

$DesktopDir = Split-Path -Parent $MyInvocation.MyCommand.Path

function Invoke-TempPythonScript {
  param(
    [Parameter(Mandatory = $true)][string]$Executable,
    [string[]]$PrefixArgs = @(),
    [Parameter(Mandatory = $true)][string]$Code,
    [switch]$SuppressStderr
  )
  $TempScript = Join-Path ([System.IO.Path]::GetTempPath()) ("quantune_ps_" + [System.Guid]::NewGuid().ToString("N") + ".py")
  $Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  $PrevEap = $ErrorActionPreference
  try {
    [System.IO.File]::WriteAllText($TempScript, $Code, $Utf8NoBom)
    $AllArgs = @()
    if ($PrefixArgs -and $PrefixArgs.Count -gt 0) {
      $AllArgs += $PrefixArgs
    }
    $AllArgs += $TempScript
    if ($SuppressStderr) {
      $ErrorActionPreference = "Continue"
      $outLines = & $Executable @AllArgs 2>$null
    } else {
      $outLines = & $Executable @AllArgs
    }
    $codeExit = $LASTEXITCODE
    return @{
      ExitCode = $codeExit
      Output   = ($outLines | Out-String).Trim()
    }
  } finally {
    $ErrorActionPreference = $PrevEap
    if (Test-Path -LiteralPath $TempScript) {
      Remove-Item -LiteralPath $TempScript -Force -ErrorAction SilentlyContinue
    }
  }
}

function Resolve-PythonExe {
  $Check313Code = @'
import platform
import sys

assert (3, 13) <= sys.version_info < (3, 14), sys.version
assert platform.architecture()[0] == "64bit", platform.architecture()
print(sys.executable)
'@
  $CheckDefaultCode = @'
import platform
import sys

assert (3, 11) <= sys.version_info < (3, 14), sys.version
assert platform.architecture()[0] == "64bit", platform.architecture()
print(sys.executable)
'@
  if (-not [string]::IsNullOrWhiteSpace($PythonPath)) {
    if (-not (Test-Path -LiteralPath $PythonPath -PathType Leaf)) {
      throw "Belirtilen PythonPath bulunamadi: $PythonPath"
    }
    $resolved = (Resolve-Path -LiteralPath $PythonPath).Path
    $resCustom = Invoke-TempPythonScript -Executable $resolved -Code $CheckDefaultCode
    if ($resCustom.ExitCode -ne 0 -or [string]::IsNullOrWhiteSpace($resCustom.Output)) {
      throw "Belirtilen Python 64-bit Python 3.11-3.13 degil: $resolved"
    }
    return $resCustom.Output
  }
  if (Get-Command py -ErrorAction SilentlyContinue) {
    $res313 = Invoke-TempPythonScript -Executable "py" -PrefixArgs @("-3.13") -Code $Check313Code -SuppressStderr
    if ($res313.ExitCode -eq 0 -and -not [string]::IsNullOrWhiteSpace($res313.Output)) {
      return $res313.Output
    }
  }
  if (Get-Command python -ErrorAction SilentlyContinue) {
    $resDef = Invoke-TempPythonScript -Executable "python" -Code $CheckDefaultCode
    if ($resDef.ExitCode -eq 0 -and -not [string]::IsNullOrWhiteSpace($resDef.Output)) {
      return $resDef.Output
    }
  }
  throw "64-bit Python 3.11-3.13 bulunamadi."
}

Write-Host "[1/6] Checking Python 3.11-3.13 (64-bit, prefers existing Python 3.13)..."
$BasePy = Resolve-PythonExe
$PyInfoCode = @'
import platform
import sys

print("Python {} ({}) -> {}".format(sys.version.split()[0], platform.architecture()[0], sys.executable))
'@
$pyInfoRes = Invoke-TempPythonScript -Executable $BasePy -Code $PyInfoCode
if ($pyInfoRes.ExitCode -ne 0) {
  throw "Python surum bilgisi okunamadi."
}
Write-Host $pyInfoRes.Output

Write-Host "[2/6] Checking FFmpeg on PATH..."
if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) {
  Write-Warning "FFmpeg not found on PATH. WAV/FLAC will work, but MP3 decoding/encoding requires FFmpeg."
} else {
  ffmpeg -version | Select-Object -First 1
}

Push-Location $DesktopDir
try {
  Write-Host "[3/6] Creating/updating isolated .venv with prebuilt wheels..."
  $VenvPy = Join-Path $DesktopDir ".venv\Scripts\python.exe"
  if (-not (Test-Path -LiteralPath $VenvPy -PathType Leaf)) {
    & $BasePy -m venv .venv
    if ($LASTEXITCODE -ne 0) {
      throw ".venv olusturulamadi (ExitCode=$LASTEXITCODE)."
    }
  }
  & $VenvPy -m pip install --upgrade pip
  if ($LASTEXITCODE -ne 0) {
    throw "pip guncellemesi basarisiz (ExitCode=$LASTEXITCODE)."
  }
  & $VenvPy -m pip install --only-binary=:all: -r requirements.txt
  if ($LASTEXITCODE -ne 0) {
    throw "requirements.txt kurulumu basarisiz (ExitCode=$LASTEXITCODE)."
  }

  Write-Host "[4/6] Verifying PySide6, DSP dependencies, profiles and versions..."
  $TempScript = Join-Path ([System.IO.Path]::GetTempPath()) ("quantune_verify_env_" + [System.Guid]::NewGuid().ToString("N") + ".py")
  $VerifyEnvCode = @'
import importlib.metadata as md
import json
import sys
import PySide6
import numpy
import scipy
import scipy.ndimage
import soundfile
import pyloudnorm
import pytest
import PyInstaller

with open("app/engines/mastering_profiles.json", "r", encoding="utf-8") as fh:
    data = json.load(fh)

profiles = data.get("profiles", {})
if not isinstance(profiles, dict) or len(profiles) == 0:
    raise SystemExit("ERROR: mastering_profiles.json has no valid profiles")

packages = [
    "PySide6",
    "numpy",
    "scipy",
    "soundfile",
    "cffi",
    "pyloudnorm",
    "pytest",
    "pyinstaller",
]
versions = {pkg: md.version(pkg) for pkg in packages}
print("Python:", sys.version.split()[0])
print("Profiles:", len(profiles))
print("Versions:", versions)
'@
  try {
    [System.IO.File]::WriteAllText($TempScript, $VerifyEnvCode, (New-Object System.Text.UTF8Encoding($false)))
    & $VenvPy $TempScript
    if ($LASTEXITCODE -ne 0) {
      throw "Bagimlilik ve profil dogrulamasi basarisiz (ExitCode=$LASTEXITCODE)."
    }
  } finally {
    if (Test-Path -LiteralPath $TempScript) {
      Remove-Item -LiteralPath $TempScript -Force -ErrorAction SilentlyContinue
    }
  }

  Write-Host "[5/6] Running automated pytest verification gate..."
  & $VenvPy -m pytest -v
  if ($LASTEXITCODE -ne 0) {
    throw "pytest dogrulama kapisi basarisiz (ExitCode=$LASTEXITCODE)."
  }

  Write-Host "[6/6] Building standalone Windows 11 x64 EXE with PyInstaller..."
  & $VenvPy -m PyInstaller --noconfirm --clean --windowed --name "QuantuneAudioEngineer" --distpath $DistDir --paths "." --add-data "app/engines/mastering_profiles.json;app/engines" --hidden-import "scipy.signal" --hidden-import "scipy.ndimage" --hidden-import "soundfile" --hidden-import "pyloudnorm" "app/main.py"
  if ($LASTEXITCODE -ne 0) {
    throw "PyInstaller derlemesi basarisiz (ExitCode=$LASTEXITCODE)."
  }

  $ExePath = Join-Path $DesktopDir (Join-Path $DistDir "QuantuneAudioEngineer\QuantuneAudioEngineer.exe")
  if (-not (Test-Path -LiteralPath $ExePath -PathType Leaf)) {
    throw "EXE olusturulamadi: $ExePath"
  }
  $ExeInfo = Get-Item -LiteralPath $ExePath
  if ($ExeInfo.Length -le 0) {
    throw "EXE dosyasi bos (0 bayt): $ExePath"
  }
  $ExeHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $ExePath).Hash.ToLower()
  Write-Host ("Build completed: {0}" -f $ExePath)
  Write-Host ("EXE Size       : {0:N2} MB ({1} bytes)" -f ($ExeInfo.Length / 1MB), $ExeInfo.Length)
  Write-Host ("EXE SHA-256    : {0}" -f $ExeHash)
} finally {
  Pop-Location
}
