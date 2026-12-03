import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      strategies: 'generateSW',
      registerType: 'autoUpdate',
      injectRegister: 'script',
      includeManifestIcons: false,
      manifest: {
        name: 'Escola — Presença e Lanche',
        short_name: 'Presença Lanche',
        description:
          'Sistema escolar offline-first para registro de presença e controle completo do lanche por turno com reconhecimento facial no navegador.',
        lang: 'pt-BR',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        orientation: 'any',
        background_color: '#f8fafc',
        theme_color: '#0f766e',
        icons: [
          {
            src: '/icons/icon-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/icons/icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/icons/icon-maskable-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'maskable',
          },
          {
            src: '/icons/icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        maximumFileSizeToCacheInBytes: 12 * 1024 * 1024,
        globPatterns: ['**/*.{js,css,html,ico,png,svg,webmanifest,json,bin}'],
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [
          /^\/models\//,
          /^\/icons\//,
          /^\/\.netlify\//,
        ],
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: true,
      },
    }),
  ],
  resolve: {
    alias: {
      fs: path.resolve(__dirname, 'src/shims/empty-fs.ts'),
      'node:fs': path.resolve(__dirname, 'src/shims/empty-fs.ts'),
      path: path.resolve(__dirname, 'src/shims/empty-path.ts'),
      'node:path': path.resolve(__dirname, 'src/shims/empty-path.ts'),
      '@vladmandic/face-api': path.resolve(
        __dirname,
        'node_modules/@vladmandic/face-api/dist/face-api.esm.js',
      ),
    },
  },
  optimizeDeps: {
    include: ['@vladmandic/face-api'],
  },
  build: {
    chunkSizeWarningLimit: 2500,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('@vladmandic/face-api')) {
            return 'face-api';
          }
          if (
            id.includes('react-router') ||
            id.includes('react-dom') ||
            id.includes('/react/')
          ) {
            return 'react-vendor';
          }
        },
      },
    },
  },
});
