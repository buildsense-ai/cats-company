import { realpathSync } from 'node:fs';
import { defineConfig, loadEnv, searchForWorkspaceRoot } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { onboardingPreviewPlugin } from './scripts/onboarding-preview-plugin.mjs';
import { artifactGatewayCatalogueProxy, artifactGatewayCatalogueRoute } from './scripts/artifact-gateway-proxy.mjs';
import { liquidSecondaryTheme } from './scripts/liquid-secondary-theme.mjs';

// Vite exposes .env files through loadEnv; reading process.env alone silently
// falls back to the retired local mock and produces a proxy 502 in the preview.
const localEnv = loadEnv('development', process.cwd(), '');
const backendTarget = process.env.VITE_BACKEND_TARGET
  || localEnv.VITE_BACKEND_TARGET
  || 'http://localhost:6061';
const localXiaobaTarget = 'http://127.0.0.1:3800';
const artifactGatewayTarget = process.env.VITE_ARTIFACT_GATEWAY_BASE
  || localEnv.VITE_ARTIFACT_GATEWAY_BASE
  || 'https://artifact.catsco.cc';

const proxy = {
  [artifactGatewayCatalogueRoute]: artifactGatewayCatalogueProxy(artifactGatewayTarget),
  '/local-xiaoba': {
    target: localXiaobaTarget,
    rewrite: (path) => path.replace(/^\/local-xiaoba/, ''),
  },
  '/api/stt/realtime': {
    target: backendTarget,
    changeOrigin: true,
    ws: true,
  },
  '/qingjian-review/api/': {
    target: backendTarget,
    changeOrigin: true,
  },
  '/api': {
    target: backendTarget,
    changeOrigin: true,
  },
  '/v1/images/': {
    target: localEnv.VITE_IMAGE_GATEWAY_TARGET || backendTarget,
    changeOrigin: true,
  },
  '/local': {
    target: backendTarget,
    changeOrigin: true,
  },
  '/uploads': {
    target: backendTarget,
    changeOrigin: true,
  },
  '/auth': {
    target: backendTarget,
    changeOrigin: true,
  },
  '/oauth': {
    target: backendTarget,
    changeOrigin: true,
  },
  '/v0': {
    target: backendTarget,
    changeOrigin: true,
    ws: true,
  },
};

export default defineConfig({
  css: { postcss: { plugins: [liquidSecondaryTheme()] } },
  plugins: [
    onboardingPreviewPlugin(),
    react(),
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.js',
      registerType: 'prompt',
      injectRegister: null,
      includeAssets: [
        'pwa-192x192.png',
        'pwa-512x512.png',
        'pwa-maskable-512x512.png',
        'pwa-notification-badge-96x96.png',
      ],
      manifest: {
        id: '/',
        name: 'CatsCo',
        short_name: 'CatsCo',
        description: '与 AI 员工协作、分派任务并接收结果。',
        lang: 'zh-CN',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        theme_color: '#0f0f0f',
        background_color: '#0f0f0f',
        categories: ['productivity', 'business'],
        icons: [
          {
            src: '/pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/pwa-maskable-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      injectManifest: {
        // Keep only hashed entry assets and the explicit offline page in the
        // precache. Navigation HTML must stay network-only so an old shell
        // cannot hide a live service failure or reference stale bundles.
        globPatterns: [
          'assets/index-*.{js,css}',
          'assets/workbox-window.*.js',
          'offline.html',
        ],
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
      },
      devOptions: {
        enabled: false,
      },
    }),
  ],
  build: {
    outDir: 'build',
  },
  server: {
    proxy,
    fs: {
      allow: [
        searchForWorkspaceRoot(process.cwd()),
        realpathSync('./node_modules'),
      ],
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: './src/test-setup.js',
  },
});
