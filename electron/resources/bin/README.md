# Taşınabilir FFmpeg / FFprobe İkilileri (Faz 2 — Windows 11 Paketleme)

Windows 11 masaüstü kurulum paketi (`npm run electron:pack:win`) oluşturulmadan önce ücretsiz, açık kaynak Windows x64 FFmpeg ikilileri bu klasöre yerleştirilir:

- `electron/resources/bin/ffmpeg.exe`
- `electron/resources/bin/ffprobe.exe`

Önerilen ücretsiz kaynaklar:
- Gyan.dev FFmpeg Release Essentials (GPL/LGPL ücretsiz): `ffmpeg-release-essentials.zip`
- BtbN FFmpeg-Builds (`ffmpeg-master-latest-win64-gpl.zip` veya `lgpl`)

`electron/main.ts`, paketli sürümde `resources/bin/ffmpeg.exe` ve `resources/bin/ffprobe.exe` dosyalarını otomatik algılar ve `QUANTUNE_FFMPEG_PATH` / `QUANTUNE_FFPROBE_PATH` ortam değişkenleriyle gömülü Express sunucusuna iletir. Bu dosyalar mevcut değilse sunucu sistem `PATH` üzerindeki `ffmpeg` / `ffprobe` ikililerine güvenli biçimde geri döner.
