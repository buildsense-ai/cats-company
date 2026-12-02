import base from './vite.config.js';
import { defineConfig } from 'vite';

export default defineConfig({
  ...base,
  mode: 'first-visit',
  define: {
    ...base.define,
    'import.meta.env.VITE_API_BASE': "''",
    'import.meta.env.VITE_WS_URL': "''",
    'import.meta.env.VITE_XIAOBA_LOCAL_API': "'/local-xiaoba'",
  },
  server: { ...base.server, proxy: {}, host: '127.0.0.1', port: 5197, strictPort: true },
  plugins: [...base.plugins, {
    name: 'first-visit-local-fixtures',
    apply: 'serve',
    transformIndexHtml: { order: 'pre', handler(html) {
      return html.replace('/src/index.jsx', '/src/dev/first-visit-entry.js');
    } },
  }],
});
