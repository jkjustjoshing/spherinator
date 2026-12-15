import { defineConfig } from 'vitest/config';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { VitePWA } from 'vite-plugin-pwa';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  version: string;
};

// HTTPS (self-signed) only for LAN testing on a phone: `pnpm dev:lan`.
// Plain `pnpm dev` stays on http://localhost, which is already a secure context.
const useSsl = process.argv.includes('--host');

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  plugins: [
    ...(useSsl ? [basicSsl()] : []),
    VitePWA({
      registerType: 'prompt',
      includeAssets: ['icon.svg', 'apple-touch-icon-180x180.png'],
      manifest: {
        name: 'Spherinator',
        short_name: 'Spherinator',
        description: 'Capture and stitch photo spheres on your phone.',
        display: 'standalone',
        orientation: 'portrait',
        background_color: '#e9f1ec',
        theme_color: '#e9f1ec',
        icons: [
          { src: 'pwa-64x64.png', sizes: '64x64', type: 'image/png' },
          { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png' },
          {
            src: 'maskable-icon-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,webmanifest}'],
        // OpenCV.js (~11MB) is only needed for refinement: fetch on first use,
        // then serve cache-first (filename is content-hashed). The share card
        // is only fetched by social-media crawlers; iOS fetches its launch
        // screens itself when the app is added to the home screen.
        globIgnores: ['**/opencv-*.js', 'og-image.png', 'splash/**'],
        runtimeCaching: [
          {
            urlPattern: /\/assets\/opencv-[^/]+\.js$/,
            handler: 'CacheFirst',
            options: { cacheName: 'opencv', expiration: { maxEntries: 2 } },
          },
        ],
      },
    }),
  ],
  worker: {
    format: 'es',
  },
  test: {
    include: ['src/**/*.test.ts', 'harness/**/*.test.ts'],
  },
});
