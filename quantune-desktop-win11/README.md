# QUANTUNE AI AUDIO ENGINEER — Windows 11 Desktop Source Package (Python / PySide6)

> NOT: Bu arşiv hazır derlenmiş bir `.exe` ikili dosyası içermez. Kendi Windows 11 bilgisayarınızda
> çalıştırabileceğiniz tam Python kaynak kodunu ve yerel PyInstaller derleme betiğini içerir.

## Masaüstü & Web Studio Eşitliği (Faz 3 Tam Sürüm)
- **Gerçek Analiz Motoru**: Otomatik BPM (onset autocorrelation), Müzikal Ton & Hijaz Makam tespiti (Krumhansl-Schmuckler), 6 boyutlu çok-özellikli Tür sınıflandırma, 8-bant spektrum, EBU R128 3 sn LRA (-20 LU kapılı), chunked 4x polyphase FIR True Peak, <140 Hz faz korelasyonu ve Kick/Bas çakışma ölçümü.
- **Vektörel NumPy/SciPy DSP Motoru**:
  - **Repair**: DC Offset, Faz Polarite, De-Hum, Soft De-Clip, De-Click, Seviye-Adaptif De-Esser, <115 Hz Mono Maker ve **kullanıcı onayına bağlı Rezonans politikası** (otomatik kesim varsayılan olarak kapalı).
  - **Mixing**: Parametrik EQ, gerçek zarf-takipli dinamik Kick→Sub sidechain ducking, faz-uyumlu Linkwitz-Riley LR4 (24 dB/oct) 3-bant Multiband Compressor, M/S dengeleme ve kazanç-kompanzasyonlu harmonik sıcaklık (`tanh(x*d)/d`).
  - **Mastering**: Tür-farkındalıklı adaptif EQ (250–500 Hz kümülatif gövde koruması), vektörel O(n) lookahead + yerel 4x True Peak limiter (`scipy.ndimage.maximum_filter1d`, <= -1.2 dBTP), seçici modül rollback ve kooperatif iptal (`threading.Event`).
- **Etkileşimli PySide6 Stüdyo Arayüzü**:
  - Yerleşik `QPainter` Waveform, 64-bant FFT Spektrum (Önce/Sonra) ve Stereo Vectorscope göstergeleri.
  - Mixing & Mastering kontrol rafları, Çift-Yönlü Equal-LUFS A/B/C dinleme, İptal butonu ve 4 formatlı FFmpeg/SoundFile dışa aktarım (WAV 24-bit, WAV 16-bit, FLAC 24-bit, MP3 320 kbps) + diskten yeniden açma bağımsız QC.

## Ortak Mastering & Kalite Politikası (Ana Motorla Birebir Eşit)
- Tüm tür profilleri (Deep House, Afro House, Arabic Deep House, Melodic House, Organic House, Unknown / Hybrid)
  `app/engines/mastering_profiles.json` tek kaynağından okunur.
- Ortak nominal hedef: -14.0 LUFS (adaptif) · 4x Oversampled True Peak tavanı: -1.2 dBTP.
- Sabit/kör EQ uygulanmaz; başarısız QC durumunda dışa aktarım engellenir ve yarım/hatalı çıktı silinir.

## Sistem Gereksinimleri (Optimize Edilmiş Hedef Donanım)
- Windows 11 (64-bit / x64)
- 8 GB RAM (Chunk-based akışlı işleme + isteğe bağlı bellek serbest bırakma)
- Intel CPU + NVIDIA RTX 3050 Laptop uyumlu
- Python 3.11 – 3.13 (64-bit, mevcut Python 3.13 kurulumunuzla tam uyumlu) ve PATH üzerinde FFmpeg

## Kurulum & Çalıştırma (Mevcut Python 3.13 ile)
```powershell
py -3.13 -m venv .venv
.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
pip install -r requirements.txt
python app/main.py
```

## Testleri Çalıştırma
```powershell
pytest -v
```

## Standalone Windows .EXE Derleme (PyInstaller — Windows 11 x64 + Python 3.13 Üzerinde)
```powershell
powershell -ExecutionPolicy Bypass -File .\build_windows_exe.ps1
```
