import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { recruitingPreview } from './scripts/recruiting-preview.mjs'

export default defineConfig({
  plugins: [
    react(),
    recruitingPreview(),
    {
      name: 'catsco-preview-identity',
      configureServer(server) {
        server.middlewares.use('/__catsco_preview', (_request, response) => {
          response.setHeader('Content-Type', 'application/json; charset=utf-8')
          response.end(JSON.stringify({ root: server.config.root }))
        })
      },
    },
  ],
  server: {
    strictPort: true,
  },
  preview: {
    strictPort: true,
  },
  build: {
    rollupOptions: {
      input: ['index.html', 'recruiting-admin/index.html'],
      output: {
        // Stable vendor chunks: framework code stays cached across site deploys.
        manualChunks: {
          'vendor-react': ['react', 'react-dom', 'react-dom/client'],
          'vendor-motion': ['framer-motion'],
        },
      },
    },
  },
})
