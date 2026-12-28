# QUANTUNE AI AUDIO ENGINEER — v3.0.0 (Web Studio + Windows 11 Desktop)

Tamamen yerel (offline), ücretli servis/API içermeyen, non-destructive SHA-256 kaynak korumalı profesyonel ses analizi, onarım (Repair), miksaj (Mixing), mastering ve bağımsız kalite kontrol (QC) platformu.

## Depo Yapısı (Tek Kaynak Ağacı)

- **`src/` + `server.ts` — Web Studio (React 19 + TypeScript + Express + FFmpeg):**
  - `src/dsp/`: 24 noktalı analiz (EBU R128 3s LRA, ITU-R BS.1770-4 48-tap 4x polifaz FIR True Peak, BPM/Ton/Hicaz/6 boyutlu tür, tam parça dağıtılmış `%12/%45/%74` Kick/Bass çakışma taraması), 14 modüllü Repair (opt-in rezonans politikası, seviye-adaptif De-Esser), 9 modüllü Mixing (dinamik Kick->Sub sidechain, LR4 24 dB/oct 3-bant crossover), 6 modüllü Genre-Aware Mastering (O(n) lookahead + bölgesel 4x TP limiter, `decisionPlan.dspOverrides`), modül-bazlı `moduleGuard`, bağımsız QC, 12 aşamalı Orchestrator, Stem/Referans eşleştirme, çift yönlü Equal-LUFS A/B/C oynatıcı ve 6. derece Butterworth anti-aliasing resampler.
  - `server.ts`: FFmpeg/FFprobe diskten yeniden açma doğrulamalı 4 format (WAV 24-bit / FLAC 24-bit / MP3 320 kbps / M4A AAC) export, eşzamanlılık (`max: 2`) ve sunucu RSS (`1600 MiB`) koruması.
- **`quantune-desktop-win11/` — Windows 11 Yerel Masaüstü Uygulaması (Python 3.13 + PySide6 + NumPy + SciPy):**
  - `app/main.py`: Yerel Qt6 GUI, `QPainter` Waveform / Spectrum / Vectorscope grafikleri, Mixing/Mastering kontrol rafları, güvenli İptal (`threading.Event`) ve çift yönlü Equal-LUFS A/B/C oynatım.
  - `app/engines/analysis_engine.py`: Gerçek BPM, Ton, Hicaz/Makam, 6 boyutlu tür, 8-bant spektrum, EBU R128 3s LRA, `<140 Hz` faz ve 4x True Peak analizi.
  - `app/engines/dsp_pipeline.py`: Tamamen vektörel NumPy/SciPy (`scipy.ndimage.maximum_filter1d`) DSP zinciri, opt-in rezonans politikası, dinamik Kick->Sub sidechain, LR4 multiband, 4 format disk QC export ve bağımsız QC rollback.
  - `app/engines/mastering_profiles.json`: Web Studio `src/dsp/masteringProfiles.ts` ile ortak Mastering & QC politika profili.
  - `app/core/workspace.py`: Non-destructive SHA-256 çalışma alanı (`%USERPROFILE%\QuantuneProjects`), geçici dosya temizliği ve FFmpeg/FFprobe kontrolü.
  - `tests/test_dsp_pipeline.py`: 9 testlik `pytest` doğrulama paketi.
  - `build_windows_exe.ps1` & `verify_windows11_release.ps1`: PowerShell 5.1 ve Python 3.13 uyumlu derleme & doğrulama betikleri (mevcut başarılı EXE'yi korur).
- **`docs/`:** Windows 11 kurulum kılavuzu, 8 GB RAM gerçek test protokolü ve v3.0.0 sürüm notları.

## Hızlı Başlangıç

### 1. Web Studio (Windows / Linux / macOS)
```bash
npm install
npm test
npx tsx --test src/dsp/remediation.test.ts
npm run test:stage5
npm run test:stage6
npm run dev
```

### 2. Windows 11 Masaüstü Uygulaması (Python 3.13 x64 + PowerShell 5.1)
```powershell
cd quantune-desktop-win11
powershell -ExecutionPolicy Bypass -File .\verify_windows11_release.ps1 -TestBuild
```
*(Detaylı kurulum ve gerçek makine test adımları için `docs/INSTALL_WINDOWS11.md` ve `docs/WINDOWS11_8GB_TEST_PROTOCOL.md` dosyalarına bakın.)*
