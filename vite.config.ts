import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const pkgPath = resolve(process.cwd(), 'package.json')
const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8')) as { version?: string }
if (!pkg.version) {
  throw new Error('package.json must define a non-empty "version" field')
}
const appVersion = pkg.version

// Normalize optional VITE_BASE_PATH (used automatically by GitHub Pages deploys; defaults to '/')
const rawBase = (process.env.VITE_BASE_PATH ?? '/').trim().replace(/\/+$/, '')
const base = rawBase ? `${rawBase}/` : '/'

// Canonical public origin + path for Open Graph, Twitter Card, and JSON-LD absolute URLs
const rawSiteUrl = (process.env.VITE_SITE_URL ?? '').trim().replace(/\/+$/, '')
const siteUrl = /^https?:\/\//i.test(rawSiteUrl)
  ? rawSiteUrl
  : 'https://evansneath.github.io/free-the-sun'

export default defineConfig({
  base,
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'inject-site-meta',
      configureServer(server) {
        // Restart Vite automatically when package.json changes so __APP_VERSION__ never goes stale
        server.watcher.on('change', (file) => {
          if (resolve(file) === pkgPath) {
            void server.restart()
          }
        })
      },
      transformIndexHtml(html) {
        return html
          .replaceAll('__SITE_URL__', siteUrl)
          .replaceAll('__APP_VERSION__', appVersion)
      },
    },
  ],
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('/src/data/utilities/')) return 'utility-catalog'
          if (!id.includes('node_modules')) return undefined
          if (id.includes('leaflet')) return 'vendor-leaflet'
          if (id.includes('recharts') || id.includes('d3-') || id.includes('victory-vendor')) {
            return 'vendor-recharts'
          }
          if (id.includes('lucide-react')) return 'vendor-icons'
          if (id.includes('react-dom') || id.includes('/react/') || id.includes('scheduler')) {
            return 'vendor-react'
          }
          return 'vendor-misc'
        },
      },
    },
  },
  server: {
    port: 5173,
    host: true,
  },
})
