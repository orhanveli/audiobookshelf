/// <reference types="vitest/config" />
import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import { tanstackRouter } from '@tanstack/router-plugin/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type ProxyOptions } from 'vite'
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
  plugins: [tanstackRouter({ target: 'react', autoCodeSplitting: true, routeFileIgnorePattern: '\\.test\\.' }), react(), tailwindcss()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  define: { __ROUTER_BASE_PATH__: JSON.stringify(base) },
  server: { port: 3000, proxy },
  preview: { proxy },
  test: { environment: 'jsdom', setupFiles: ['src/test/setup.ts'], testTimeout: 20000 }
})
