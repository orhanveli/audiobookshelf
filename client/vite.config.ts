/// <reference types="vitest/config" />
import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import { tanstackRouter } from '@tanstack/router-plugin/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type ProxyOptions } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'
import { normalizeBasePath } from './src/lib/base-path.ts'

const base = normalizeBasePath(process.env.ROUTER_BASE_PATH ?? '/audiobookshelf')
const target = process.env.ABS_SERVER_URL ?? 'http://localhost:3333'
const b = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Keys starting with `^` are RegExp sources tested against req.url (query included); other keys would be
// startsWith prefixes, which would send the app's own /login page to the legacy server.
const proxy: Record<string, ProxyOptions> = {
  [`^${b}/(api|public|hls|auth|feed)/`]: { target },
  [`^${b}/(status|logout|init)(\\?|$)`]: { target },
  // Legacy serves only POST /login; a GET is the SPA's login page, served by Vite's index.html fallback.
  [`^${b}/login(\\?|$)`]: { target, bypass: (req) => (req.method === 'GET' ? req.url : undefined) },
  [`^${b}/socket\\.io/`]: { target, ws: true }
}

export default defineConfig({
  base: base + '/',
  plugins: [
    tanstackRouter({ target: 'react', autoCodeSplitting: true, routeFileIgnorePattern: '\\.test\\.' }),
    react(),
    tailwindcss(),
    // Replaces legacy's @nuxtjs/pwa worker at the same URL (`${base}/sw.js`) and scope. No precache: src/sw.ts caches nothing.
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      injectManifest: { injectionPoint: undefined },
      scope: base + '/',
      injectRegister: 'script',
      // Legacy's generated manifest (nuxt.config.js `pwa.manifest` plus @nuxtjs/pwa's start_url, theme_color and lang).
      manifest: {
        name: 'Audiobookshelf',
        short_name: 'Audiobookshelf',
        start_url: base + '/?standalone=true',
        display: 'standalone',
        background_color: '#232323',
        theme_color: '#232323',
        lang: 'en',
        icons: [
          { src: base + '/icon.svg', sizes: 'any' },
          { src: base + '/icon192.png', type: 'image/png', sizes: 'any' }
        ]
      }
    })
  ],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  define: { __ROUTER_BASE_PATH__: JSON.stringify(base) },
  // The largest chunks (PDF reader, player) are loaded on demand.
  build: { chunkSizeWarningLimit: 700 },
  server: { port: 3000, proxy },
  preview: { proxy },
  // e2e/ holds the Playwright specs.
  test: { include: ['src/**/*.test.{ts,tsx}'], environment: 'jsdom', setupFiles: ['src/test/setup.ts'], testTimeout: 20000 }
})
