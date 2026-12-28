# QUANTUNE AI AUDIO ENGINEER v3.0.0 — Windows 11 x64 & 8 GB RAM Gerçek Test Protokolü

Bu protokol, Linux konteynerinde çalıştırılamadığı için **`BLOCKED`** olarak işaretlenen gerçek Windows 11 x64 kabul adımlarını kendi makinenizde doğrulamak içindir.

## 1. Paket Bütünlüğü, 9/9 Pytest, Smoke Test & EXE Derleme

```powershell
cd C:\Quantune_v3\QUANTUNE_AI_Audio_Engineer_v3.0.0
powershell -ExecutionPolicy Bypass -File .\quantune-desktop-win11\verify_windows11_release.ps1 -TestBuild
```
**Beklenen Çıktılar:**
- `pip install --only-binary=:all:` tüm Python 3.13 wheel bağımlılıklarını C++ derleyicisi olmadan kurar.
- `pytest -v`: **9/9 PASS** (analiz, opt-in rezonans, vektörel limiter, iptal, 4 format export, çift yönlü Equal-LUFS).
- `APP_IMPORT_OK`, `GUI_SMOKE_OK` ve 3 dk 48 kHz 24-bit WAV post-export QC: **PASS**.
- `-TestBuild` kullanıldığı için varsa önceki başarılı EXE üzerine yazılmaz; yeni test EXE SHA-256 özetiyle raporlanır.

## 2. Gerçek Ses Dosyası (`FIRST LIGHT.mp3`) Kabul Testi

1. İşlem öncesi orijinal dosya özetini kaydedin:
   ```powershell
   Get-FileHash -Algorithm SHA256 "C:\Muzik\FIRST LIGHT.mp3"
   ```
2. Masaüstü uygulamasını başlatın (`QuantuneAudioEngineer.exe` veya `.\.venv\Scripts\python.exe -m app.main`).
3. `FIRST LIGHT.mp3` dosyasını yükleyip **ANALYZE & IMPROVE** başlatın.
4. Aşağıdaki noktaları doğrulayın:
   - Otomatik rezonans kesimi kullanıcı onayı olmadan **KAPALI**.
   - A/B/C Equal-LUFS oynatıcı yalnızca yüksek sesli kaynağı aşağı çekiyor (clipping yok).
   - `Waveform`, `Spectrum`, `Vectorscope` grafikleri sorunsuz çiziliyor.
   - İptal (`Cancel`) butonu çalışan işlemi güvenle durdurup önceki başarılı masterı koruyor.
   - WAV 24-bit, FLAC 24-bit, MP3 320 kbps ve M4A AAC export çıktıları oluşuyor ve diskten yeniden açma QC onaylıyor.
5. İşlem sonrasında orijinal `FIRST LIGHT.mp3` SHA-256 özetinin birebir aynı kaldığını doğrulayın.

## 3. 8 GB RAM Tepe Bellek & Sızıntı İzleme (3 dk / 6 dk / 10 dk · 48 kHz Stereo)

```powershell
$peak = 0
while ($p = Get-Process -Name "QuantuneAudioEngineer" -ErrorAction SilentlyContinue) {
  $wsMb = [math]::Round($p.WorkingSet64 / 1MB, 2)
  $pkMb = [math]::Round($p.PeakWorkingSet64 / 1MB, 2)
  if ($pkMb -gt $peak) { $peak = $pkMb }
  Write-Host ("Anlik: {0} MB | Tepe: {1} MB" -f $wsMb, $peak)
  Start-Sleep -Seconds 1
}
```
- **Kabul Kriteri:** 10 dk 48 kHz stereo işlenirken sistem donmamalı, DSP tepe bellek `< 1536 MB` / toplam GUI süreci `< 2500 MB` kalmalı ve `%TEMP%\quantune_*` artığı `0` olmalıdır.
