import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

function fileInfo(relPath) {
  const fullPath = path.join(projectRoot, relPath);
  if (!fs.existsSync(fullPath)) {
    return { path: relPath, exists: false, sizeBytes: 0, sha256: null };
  }
  const stat = fs.statSync(fullPath);
  if (!stat.isFile()) {
    return { path: relPath, exists: true, isDir: true, sizeBytes: 0, sha256: null };
  }
  const data = fs.readFileSync(fullPath);
  const sha256 = crypto.createHash('sha256').update(data).digest('hex');
  return { path: relPath, exists: true, sizeBytes: stat.size, sha256 };
}

export function evaluateWindowsPackagingReadiness() {
  const checks = [
    {
      id: 'web-dist',
      label: 'Web Studio Production Bundle (dist/index.html)',
      required: true,
      ...fileInfo('dist/index.html'),
    },
    {
      id: 'electron-main',
      label: 'Electron Main Bundle (dist-electron/main.cjs)',
      required: true,
      ...fileInfo('dist-electron/main.cjs'),
    },
    {
      id: 'electron-preload',
      label: 'Electron Preload Bridge (dist-electron/preload.cjs)',
      required: true,
      ...fileInfo('dist-electron/preload.cjs'),
    },
    {
      id: 'server-bundle',
      label: 'Embedded Local Express Backend (dist-server/server.cjs)',
      required: true,
      ...fileInfo('dist-server/server.cjs'),
    },
    {
      id: 'win-icon',
      label: 'Windows Multi-Resolution App Icon (electron/resources/icon.ico)',
      required: true,
      ...fileInfo('electron/resources/icon.ico'),
    },
    {
      id: 'win-ffmpeg',
      label: 'Windows x64 FFmpeg Binary (electron/resources/bin/ffmpeg.exe)',
      required: true,
      ...fileInfo('electron/resources/bin/ffmpeg.exe'),
    },
    {
      id: 'win-ffprobe',
      label: 'Windows x64 FFprobe Binary (electron/resources/bin/ffprobe.exe)',
      required: true,
      ...fileInfo('electron/resources/bin/ffprobe.exe'),
    },
  ];

  const missingRequired = checks.filter((c) => c.required && !c.exists);
  const isWindowsHost = process.platform === 'win32';

  return {
    platform: process.platform,
    arch: process.arch,
    isWindowsHost,
    readyForWindowsInstallerBuild: missingRequired.length === 0 && isWindowsHost,
    readyForWindowsHostOnceBinariesAdded: missingRequired.every(
      (m) => m.id === 'win-ffmpeg' || m.id === 'win-ffprobe'
    ),
    checks,
    missingRequired: missingRequired.map((m) => m.path),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const report = evaluateWindowsPackagingReadiness();
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log('QUANTUNE AI Audio Engineer — Windows 11 Installer Preflight');
    console.log(`Host: ${report.platform}/${report.arch}`);
    for (const c of report.checks) {
      const mark = c.exists ? '[OK]' : '[MISSING]';
      const detail = c.exists ? `${c.sizeBytes} B · SHA256 ${c.sha256?.slice(0, 12)}...` : 'eksik';
      console.log(`  ${mark} ${c.label} (${detail})`);
    }
    if (report.missingRequired.length > 0) {
      console.log('\nEksik zorunlu paketleme bileşenleri:');
      for (const m of report.missingRequired) {
        console.log(`  - ${m}`);
      }
    }
    if (!report.isWindowsHost) {
      console.log('\nNot: NSIS Setup.exe derlemesi ve gerçek Windows 11 kurulum testi Windows 11 x64 makinede çalıştırılmalıdır.');
    }
  }
}
