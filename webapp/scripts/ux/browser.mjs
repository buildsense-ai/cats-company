import {existsSync} from 'node:fs';
import {readFile, realpath} from 'node:fs/promises';
import {createServer} from 'node:http';
import {once} from 'node:events';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {installFixture} from './fixture.mjs';

const types = {
  html:'text/html', js:'text/javascript', mjs:'text/javascript', css:'text/css',
  json:'application/json', webmanifest:'application/manifest+json', wasm:'application/wasm',
  png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', gif:'image/gif', webp:'image/webp',
  svg:'image/svg+xml', ico:'image/x-icon', woff2:'font/woff2', woff:'font/woff',
  ttf:'font/ttf', md:'text/markdown', txt:'text/plain', pdf:'application/pdf',
};

function browserPath() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  const windows = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA];
  const executable = [
    chromium.executablePath(), '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    ...windows.filter(Boolean).flatMap(dir => [
      path.join(dir, 'Google/Chrome/Application/chrome.exe'),
      path.join(dir, 'Microsoft/Edge/Application/msedge.exe'),
    ]),
  ].find(existsSync);
  if (!executable) throw new Error('Set CHROMIUM_PATH to a local Chrome, Chromium or Edge executable.');
  return executable;
}

export async function serve(buildDir, demoPort = 0, afterFixture = '') {
  const root = await realpath(buildDir);
  if (!existsSync(path.join(root, 'index.html'))) throw new Error('No index.html in ' + root);
  const server = createServer(async (req, res) => {
    if (req.headers.host !== '127.0.0.1:' + server.address().port) return res.writeHead(403).end();
    if (!['GET', 'HEAD'].includes(req.method)) return res.writeHead(405).end();
    try {
      const url = decodeURIComponent(req.url.split('?')[0]);
      if (!url.startsWith('/') || /[\\:\0]/.test(url) || url.split('/').includes('..')) {
        return res.writeHead(400).end();
      }
      const file = await realpath(path.join(root, url === '/' ? 'index.html' : url));
      const relative = path.relative(root, file);
      if (path.isAbsolute(relative) || relative.split(path.sep)[0] === '..') return res.writeHead(403).end();
      const body = await readFile(file);
      res.setHeader('Content-Type',types[path.extname(file).slice(1)] || 'application/octet-stream');
      if (demoPort && relative === 'index.html') {
        const setup = 'localStorage.setItem("catsco_tide_scene","night");(' + installFixture.toString() +
          ')({site:location.origin,theme:"tide",tasks:18,delay:40});' + afterFixture;
        res.setHeader('Cache-Control','no-store');
        res.setHeader('Content-Security-Policy',"connect-src 'self' blob: data:; worker-src blob:; frame-src 'none'");
        return res.end(body.toString().replace('<head>',()=>'<head><script>'+setup+'</script>'));
      }
      res.end(body);
    } catch (error) {
      if (error instanceof URIError) return res.writeHead(400).end();
      res.writeHead(['ENOENT', 'EISDIR', 'ENOTDIR'].includes(error.code) ? 404 : 500).end();
    }
  });
  server.listen(demoPort, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

export async function openBrowser({buildDir = fileURLToPath(new URL('../../build/', import.meta.url)), headless = true} = {}) {
  const server = await serve(buildDir);
  const site = 'http://127.0.0.1:' + server.address().port;
  let browser;
  async function close() {
    try {
      await browser?.close();
    } finally {
      if (server.listening) await new Promise(resolve => server.close(resolve));
    }
  }
  try {
    browser = await chromium.launch({
      executablePath:browserPath(), headless,
      args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
    });
  } catch (error) {
    await close();
    throw error;
  }
  async function prepare({tasks = 520, delay = 55, theme = 'light', width = 1343, height = 889} = {}) {
    const errors = [];
    const context = await browser.newContext({
      viewport:{width, height}, locale:'zh-CN', timezoneId:'Asia/Shanghai', serviceWorkers:'block',
    });
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === site) return route.continue();
      errors.push(['blocked', url.origin]);
      return route.abort('blockedbyclient');
    });
    // Playwright's WebSocket shim calls URL.parse even on Chrome < 126.
    await context.addInitScript(() => {
      URL.parse ??= (value, base) => {
        try { return new URL(value, base); } catch { return null; }
      };
    });
    // Accept a local socket without ever opening an upstream connection.
    await context.routeWebSocket('**/*', socket => {
      const url = new URL(socket.url());
      if (url.origin === site.replace('http:', 'ws:') && url.pathname === '/v0/channels') return;
      errors.push(['blocked socket', url.origin, url.pathname]);
      return socket.close();
    });
    context.on('response', response => {
      if (response.status() >= 400) errors.push([response.status(), new URL(response.url()).pathname]);
    });
    context.on('weberror', event => errors.push(event.error().message));
    await context.addInitScript(installFixture, {site, tasks, delay, theme});
    const page = await context.newPage();
    page.setDefaultTimeout(6500);
    return {
      page, context, errors, close:() => context.close(),
      btn:name => page.getByRole('button', {name, exact:true}).first(),
      txt:text => page.getByText(text, {exact:true}).first(),
    };
  }
  return {browser, site, prepare, close};
}
