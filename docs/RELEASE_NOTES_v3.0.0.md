# QUANTUNE AI AUDIO ENGINEER — Sürüm Notları (`v3.0.0`)

## v3.0.0 Değişiklik Özeti

1. **Eksik Bağımsız Windows Masaüstü Kaynak Ağacı Tamamlandı:**
   - Daha önce yalnızca `src/dsp/exportEngine.ts` içinde gömülü şablon ve `*.zip` arşivi (`.gitignore` tarafından hariç tutulan) olarak bulunan `quantune-desktop-win11/` kaynak dosyalarının tamamı (13 dosya: `app/`, `tests/`, `requirements.txt`, `build_windows_exe.ps1`, `verify_windows11_release.ps1`, `README.md`) depo kök dizinine bağımsız kaynak ağaç olarak eklendi ve `buildWindowsDesktopPackageZip()` çıktısıyla %100 senkronize edildi.
2. **Kök Dizin Temizliği & `.gitignore` Düzeltmesi:**
   - Kök dizindeki 8 adet 0-baytlık geçici shell artık dosyası temizlendi; `.gitignore` dosyasına Python `.venv/`, `__pycache__/`, `*.pyc`, `.pytest_cache/` kuralları eklendi.
3. **Faz 1–3 Düzeltmeleri Tamamı Kaynak Kodda Aktif:**
   - **Web Studio (`src/` + `server.ts`):** Opt-in rezonans kesimi, çift yönlü Equal-LUFS A/B/C, 6. derece Butterworth anti-aliasing resampler, Stem/Referans bellek & NaN koruması, `decisionPlan.dspOverrides` mastering bağlantısı, `/api/transcode` tam QC kapısı + FFmpeg eşzamanlılık (`max: 2`) ve sunucu RSS (`1600 MiB`) koruması, EBU R128 3s LRA, ITU-R BS.1770-4 48-tap 4x polifaz FIR True Peak, O(n) lookahead + bölgesel 4x TP limiter, LR4 3-bant crossover, dinamik Kick->Sub sidechain, tam parça dağıtılmış `%12/%45/%74` Kick/Bass taraması, gerçek `chunkSizeFrames` & `fastPreScanMode` bağlantısı, `@google/genai` kaldırıldı.
   - **Windows 11 Masaüstü (`quantune-desktop-win11/`):** Gerçek BPM/Ton/Hicaz/6 boyutlu Tür/8-bant/EBU R128 3s LRA/`<140 Hz` faz/4x True Peak analizi, vektörel NumPy/SciPy (`scipy.ndimage.maximum_filter1d`) DSP zinciri, opt-in rezonans, dinamik sidechain, LR4 multiband, `threading.Event` güvenli iptal, 4 format disk QC export, `QPainter` Waveform/Spectrum/Vectorscope, A/B/C Equal-LUFS oynatım, 9/9 `pytest` paketi, PowerShell 5.1 uyumlu `build_windows_exe.ps1` ve `verify_windows11_release.ps1`.
4. **Dürüst Doğrulama Durumu:**
   - Linux ortamında: `tsc --noEmit`, `vite build`, 96/96 `npm test`, 12/12 `remediation.test.ts`, 16/16 `test:stage5`, 7/7 `test:stage6`, 8/8 `python3 -m py_compile` ve `v3.0.0` ZIP `sha256sum -c` doğrulandı.
   - Windows 11 ortamı (`BLOCKED`): `pytest` 9/9 canlı çalıştırma, PyInstaller `.exe` derleme, GUI çalıştırma, `FIRST LIGHT.mp3` ve 8 GB RAM 10 dk testi gerçek Windows 11 makinenizde doğrulama beklemektedir.
