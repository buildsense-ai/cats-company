import base from './vite.config.js';
import { defineConfig } from 'vite';
import { buildPptx, titleSlideXml } from './src/office/test-fixtures/build-pptx.js';
import { reportVersions, workbenchPreviewAssetRoot, workbenchReportMime, workbenchSupportingFiles } from './src/dev/personal-workbench-results-preview.js';

const reportAssets = new Map(reportVersions.map(version => [version.file, version]));
const supportingAssets = new Map(workbenchSupportingFiles.map(([file, title, summary]) => [`${file}.md`, `# ${title}\n\n${summary}\n`]));
const reportBytes = new Map();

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
    configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        const path = request.url?.split('?')[0];
        if (path === '/src/dev/artifact-annotation-preview/works') {
          request.url = '/src/dev/artifact-annotation-preview.html' + (request.url.slice(path.length) || '');
          return next();
        }
        if (path === '/_catsco/runtime/html2canvas-pro-1.6.7.min.js') {
          request.url = '/catsco-runtime/html2canvas-pro-1.6.7.min.js';
          return next();
        }
        if (!path?.startsWith(workbenchPreviewAssetRoot) || !['GET', 'HEAD'].includes(request.method)) return next();
        const file = path.slice(workbenchPreviewAssetRoot.length);
        const report = reportAssets.get(file);
        const supportingFile = supportingAssets.get(file);
        if (!report && !supportingFile) return next();
        try {
          if (report && !reportBytes.has(file)) reportBytes.set(file, buildPptx({ slides: [titleSlideXml(report)] }));
          const body = report ? Buffer.from(await reportBytes.get(file)) : Buffer.from(supportingFile);
          response.setHeader('Content-Type', report ? workbenchReportMime : 'text/markdown; charset=utf-8');
          response.setHeader('Content-Length', body.length);
          response.end(request.method === 'HEAD' ? undefined : body);
        } catch (error) {
          reportBytes.delete(file);
          next(error);
        }
      });
    },
    transformIndexHtml: { order: 'pre', handler(html) {
      return html.replace('/src/index.jsx', '/src/dev/first-visit-entry.js');
    } },
  }],
});
