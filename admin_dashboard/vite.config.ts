import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from "node:path"
import tailwindcss from "@tailwindcss/vite"
import { VitePWA } from "vite-plugin-pwa"

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      // The app shows its own "Update available" strip (AppStatus) instead of reloading mid-form.
      registerType: 'prompt',
      manifest: {
        id: '/dashboard',
        description: 'Run jobs, attendance, rosters and materials for Modula installation teams.',
        categories: ['business', 'productivity'],
        dir: 'ltr',
        name: 'Modula Admin',
        short_name: 'Modula Admin',
        // ?source=pwa tells installed launches apart in server logs.
        start_url: '/dashboard?source=pwa',
        display: 'standalone',
        // Hex of the --background and --primary tokens in src/App.css; a manifest cannot read CSS variables.
        background_color: '#fdfaf4',
        theme_color: '#723d1c',
        icons: [
          { src: '/pwa/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/pwa/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          // Logo inside the 80% safe zone; regenerate all icons with scripts/pwa-icons.py.
          { src: '/pwa/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
        // Long-press menu on the home-screen icon.
        shortcuts: [
          { name: 'Attendance', url: '/dashboard/attendance', icons: [{ src: '/pwa/icon-192.png', sizes: '192x192' }] },
          { name: 'Jobs', url: '/dashboard/jobs', icons: [{ src: '/pwa/icon-192.png', sizes: '192x192' }] },
          { name: 'Weekly roster', url: '/dashboard/roster', icons: [{ src: '/pwa/icon-192.png', sizes: '192x192' }] },
          { name: 'Order materials', url: '/dashboard/site-requisite', icons: [{ src: '/pwa/icon-192.png', sizes: '192x192' }] },
        ],
      },
      workbox: {
        // Cache the app shell only. API responses are never served from the service worker.
        navigateFallbackDenylist: [/^\/api\//],
        globPatterns: ['**/*.{js,mjs,css,html,svg,woff2}', 'pwa/*.png', 'apple-touch-icon.png', 'hi.json'],
      },
    }),
  ],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  build: {
    rollupOptions: {
      output: {
        // Framework code changes rarely; separate chunks stay cached across app deploys.
        // Matched by path because React's CJS internals (react-dom/cjs, scheduler) escape name-based entries.
        manualChunks(id) {
          if (/node_modules\/(react|react-dom|scheduler)\//.test(id)) return 'react';
          if (/node_modules\/(react-router|react-router-dom)\//.test(id)) return 'router';
          if (/node_modules\/@tanstack\/(react-query|query-core)\//.test(id)) return 'query';
        },
      },
    },
  },
  server: {
    headers: {
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "frame-ancestors 'none'",
    },
  },
})