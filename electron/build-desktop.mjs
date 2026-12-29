import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

async function buildDesktopBundles() {
  const distElectronDir = path.join(rootDir, 'dist-electron');
  const distServerDir = path.join(rootDir, 'dist-server');

  await fs.promises.mkdir(distElectronDir, { recursive: true });
  await fs.promises.mkdir(distServerDir, { recursive: true });

  // 1. Bundle embedded Express backend (without Vite dev server dependency)
  await build({
    entryPoints: [path.join(rootDir, 'server.ts')],
    outfile: path.join(distServerDir, 'server.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    sourcemap: false,
    external: ['vite'],
    logLevel: 'info',
  });

  // 2. Bundle Electron main process
  await build({
    entryPoints: [path.join(rootDir, 'electron', 'main.ts')],
    outfile: path.join(distElectronDir, 'main.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    sourcemap: false,
    external: ['electron'],
    logLevel: 'info',
  });

  // 3. Bundle sandboxed Electron preload script (must be CommonJS for sandbox: true)
  await build({
    entryPoints: [path.join(rootDir, 'electron', 'preload.ts')],
    outfile: path.join(distElectronDir, 'preload.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    sourcemap: false,
    external: ['electron'],
    logLevel: 'info',
  });

  const outputs = [
    path.join(distServerDir, 'server.cjs'),
    path.join(distElectronDir, 'main.cjs'),
    path.join(distElectronDir, 'preload.cjs'),
  ];

  for (const filePath of outputs) {
    const stat = await fs.promises.stat(filePath);
    const rel = path.relative(rootDir, filePath);
    console.log(`[electron:build] ${rel} (${(stat.size / 1024).toFixed(1)} KiB)`);
  }
}

buildDesktopBundles().catch((err) => {
  console.error('[electron:build] Failed:', err);
  process.exit(1);
});
