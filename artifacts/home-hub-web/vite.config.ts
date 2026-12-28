import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'path';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

const rawPort = process.env.PORT;

if (!rawPort) {
  throw new Error(
    'PORT environment variable is required but was not provided.',
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

const basePath = process.env.BASE_PATH;

if (!basePath) {
  throw new Error(
    'BASE_PATH environment variable is required but was not provided.',
  );
}

// The deployed commit (Railway sets it during the build), so a wall screen's
// crash report says which build it was running. Empty locally.
const buildId = (process.env.RAILWAY_GIT_COMMIT_SHA ?? '').slice(0, 12);

// The wall screen's wake-listening files live in public/ under fixed names and
// are cached for a day, so a fix to one wouldn't reach the tablet until
// tomorrow. They're asked for with this (a hash of what's in them), which
// changes when any of them does. The big speech model files beside them never
// change, so they keep their plain, cached names.
const kioskWakeVersion = ['worker.js', 'voices.js', 'capture.js']
  .reduce(
    (hash, name) =>
      hash.update(
        fs.readFileSync(
          path.resolve(import.meta.dirname, 'public/kiosk-wake', name),
        ),
      ),
    createHash('sha256'),
  )
  .digest('hex')
  .slice(0, 12);

export default defineConfig({
  base: basePath,
  define: {
    'import.meta.env.VITE_BUILD_ID': JSON.stringify(buildId),
    'import.meta.env.VITE_KIOSK_WAKE_VERSION': JSON.stringify(kioskWakeVersion),
  },
  plugins: [
    react(),
    tailwindcss(),
    // Production serves watch.html at /watch (api-server lib/watchPage.ts); so does local dev.
    {
      name: 'homehub-watch-page',
      configureServer(server) {
        server.middlewares.use((req, _res, next) => {
          if (req.url === `${basePath}watch`) req.url = `${basePath}watch.html`;
          next();
        });
      },
    },
  ],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, 'src'),
      '@assets': path.resolve(
        import.meta.dirname,
        '..',
        '..',
        'attached_assets',
      ),
    },
    dedupe: ['react', 'react-dom'],
  },
  root: path.resolve(import.meta.dirname),
  build: {
    outDir: path.resolve(import.meta.dirname, 'dist/public'),
    emptyOutDir: true,
    rollupOptions: {
      // A shared show is a page of its own (src/watch.tsx), never the app.
      input: {
        main: path.resolve(import.meta.dirname, 'index.html'),
        watch: path.resolve(import.meta.dirname, 'watch.html'),
      },
    },
  },
  server: {
    port,
    strictPort: true,
    host: '0.0.0.0',
    allowedHosts: true,
    fs: {
      strict: true,
    },
    // Local dev only: in production the api-server serves the frontend, but
    // two separate local dev servers need /api bridged by hand. Point
    // API_PROXY_TARGET at wherever the api-server is running.
    proxy: process.env.API_PROXY_TARGET
      ? {
          '/api': {
            target: process.env.API_PROXY_TARGET,
            changeOrigin: true,
            // The wall screen's live transcription is a WebSocket (/api/kiosk/voice/live).
            ws: true,
          },
        }
      : undefined,
  },
  preview: {
    port,
    host: '0.0.0.0',
    allowedHosts: true,
  },
});
