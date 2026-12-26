import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  const rootDir = import.meta.dirname ?? path.resolve('.');
  const devPort = Number(process.env.PORT) || 3000;
  const hmrDisabled = process.env.DISABLE_HMR === 'true';
  const hmrHost = process.env.VITE_HMR_HOST || undefined;
  const hmrProtocol = process.env.VITE_HMR_PROTOCOL || undefined;
  const hmrClientPort = process.env.VITE_HMR_CLIENT_PORT
    ? Number(process.env.VITE_HMR_CLIENT_PORT)
    : undefined;

  return {
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build' as const,
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(rootDir, 'dist');
          const srcAssets = path.resolve(rootDir, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    // Pre-bundle pre-installed React hook libraries at boot so lazy discovery
    // with HMR disabled cannot split React across mismatched .vite/deps hashes.
    optimizeDeps: {
      include: ['react', 'react-dom', 'react-dom/client', 'lucide-react'],
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: {
        '@': rootDir,
      },
    },
    server: {
      host: '0.0.0.0',
      port: devPort,
      strictPort: false,
      allowedHosts: true as const,
      // Dedicated API proxy when Vite is ever run standalone separated from Express
      proxy: {
        '/api': {
          target: `http://127.0.0.1:${devPort}`,
          changeOrigin: true,
        },
      },
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // When enabled, route WebSocket over dedicated /__vite_hmr path matching reverse proxy.
      hmr: hmrDisabled
        ? false
        : {
            path: '/__vite_hmr',
            ...(hmrHost ? {host: hmrHost} : {}),
            ...(hmrProtocol ? {protocol: hmrProtocol} : {}),
            ...(hmrClientPort ? {clientPort: hmrClientPort} : {}),
          },
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: hmrDisabled ? null : {},
    },
  };
});
