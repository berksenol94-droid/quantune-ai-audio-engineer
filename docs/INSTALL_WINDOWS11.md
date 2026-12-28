# QUANTUNE AI AUDIO ENGINEER v3.0.0 — Windows 11 x64 Kurulum Kılavuzu (Python 3.13 + PowerShell 5.1)

> Ücretsiz, açık kaynaklı ve tamamen yerel çalışır. Ücretli servis, bulut API veya abonelik gerektirmez.

## 1. Ön Koşullar (Windows 11 64-bit)

- **Python 3.13 (64-bit / `win_amd64`):**
  ```powershell
  py -3.13 --version
  # Kurulu değilse (ücretsiz):
  winget install Python.Python.3.13
  ```
- **FFmpeg & FFprobe (MP3 / FLAC / M4A export için ücretsiz; WAV 24-bit FFmpeg olmadan da çalışır):**
  ```powershell
  ffmpeg -version | Select-Object -First 1
  # Kurulu değilse:
  winget install --id Gyan.FFmpeg -e --source winget
  ```
- **Node.js 18+ (yalnızca Web Studio için opsiyonel, ücretsiz):**
  ```powershell
  winget install OpenJS.NodeJS.LTS
  ```

## 2. Python 3.13 Bağımlılık Matrisi (`quantune-desktop-win11/requirements.txt`)

| Paket | Sürüm Aralığı | Görev |
|---|---|---|
| `PySide6` | `>=6.8.1,<7.0` | Yerel Qt6 GUI, QPainter grafikler, QtMultimedia oynatıcı |
| `numpy` | `>=2.1.3,<3.0` | Vektörel DSP motoru (`cp313-win_amd64`) |
| `scipy` | `>=1.14.1,<2.0` | Butterworth/LR4 SOS filtreler + `scipy.ndimage.maximum_filter1d` |
| `soundfile` | `>=0.13.1,<1.0` | 24-bit WAV / FLAC doğrudan disk okuma & yazma |
| `cffi` | `>=1.17.1,<3.0` | SoundFile CFFI bağlayıcısı (`cp313-win_amd64`) |
| `pyloudnorm` | `>=0.2.0,<1.0` | ITU-R BS.1770-4 LUFS (`future` bağımlılığı yok) |
| `pytest` | `>=8.3.5,<10.0` | 9/9 otomatik DSP, QC ve iptal test paketi |
| `pyinstaller` | `>=6.11.1,<7.0` | Windows 11 x64 EXE derleyici (`--hidden-import scipy.ndimage`) |

## 3. Arşivi Doğrulama ve Açma

```powershell
Get-FileHash -Algorithm SHA256 .\QUANTUNE_AI_Audio_Engineer_Full_Source_v3.0.0.zip
Expand-Archive -Path .\QUANTUNE_AI_Audio_Engineer_Full_Source_v3.0.0.zip -DestinationPath C:\Quantune_v3 -Force
cd C:\Quantune_v3\QUANTUNE_AI_Audio_Engineer_v3.0.0
```

## 4. Masaüstü Uygulamasını Doğrulama & EXE Derleme (Mevcut EXE Korunur)

```powershell
powershell -ExecutionPolicy Bypass -File .\quantune-desktop-win11\verify_windows11_release.ps1 -TestBuild
```
Doğrudan `.venv` üzerinden PySide6 GUI başlatmak için:
```powershell
cd .\quantune-desktop-win11
$env:PYTHONPATH = (Get-Location).Path
.\.venv\Scripts\python.exe -m app.main
```

## 5. Web Studio (React + Express + 12 Aşamalı TypeScript DSP)

```powershell
cd C:\Quantune_v3\QUANTUNE_AI_Audio_Engineer_v3.0.0\web-studio
npm install
npm test
npx tsx --test src/dsp/remediation.test.ts
npm run test:stage5
npm run test:stage6
npm run dev
```
Tarayıcıda `http://localhost:3000` adresini açın.
