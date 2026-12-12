import tailwindcss from '@tailwindcss/vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import viteReact from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Quill's web app is a single-page app: the Rust gateway serves the built
// files and owns every /api route. In development, Vite forwards /api to it.
export default defineConfig({
  resolve: { tsconfigPaths: true },
  server: {
    port: 3000,
    proxy: {
      '/api': { target: 'http://127.0.0.1:8787', changeOrigin: false },
    },
  },
  // The SPA shell is rendered at build time through a short-lived preview
  // server. Pin it to IPv4, or hosts where "localhost" means ::1 (Debian
  // containers) can't reach it.
  preview: { host: '127.0.0.1' },
  plugins: [tailwindcss(), tanstackStart({ spa: { enabled: true } }), viteReact()],
})
