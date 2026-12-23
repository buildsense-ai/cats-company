import { existsSync, readdirSync, readFileSync } from 'node:fs';
import postcss from 'postcss';
import { entryVersion } from '../src/utils/pwa-version.js';

const BUILD_ROOT = new URL('../build/', import.meta.url);
const assetsRoot = new URL('./assets/', BUILD_ROOT);
const serviceWorkerPath = new URL('./sw.js', BUILD_ROOT);
const manifestPath = new URL('./manifest.webmanifest', BUILD_ROOT);

function fail(message) {
  throw new Error(`[webapp build] ${message}`);
}

for (const artifact of ['index.html', 'manifest.webmanifest', 'offline.html', 'sw.js']) {
  if (!existsSync(new URL(`./${artifact}`, BUILD_ROOT))) fail(`missing build/${artifact}`);
}
if (!existsSync(assetsRoot)) fail('missing build/assets directory');

const serviceWorker = readFileSync(serviceWorkerPath, 'utf8');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
if (manifest.id !== '/' || manifest.scope !== '/' || manifest.display !== 'standalone') {
  fail('manifest does not declare the required standalone app identity');
}
const requiredPrecacheEntries = [
  'manifest.webmanifest',
  'assets/index-',
  'assets/workbox-window',
  'offline.html',
];

for (const entry of requiredPrecacheEntries) {
  if (!serviceWorker.includes(`"url":"${entry}`)) {
    fail(`service worker does not precache ${entry}`);
  }
}

if (serviceWorker.includes('"url":"index.html')) {
  fail('service worker unexpectedly precaches navigation HTML');
}

// A mismatch makes even a freshly loaded tab look out of date.
const html = readFileSync(new URL('./index.html', BUILD_ROOT), 'utf8');
const pageVersion = entryVersion(Array.from(
  html.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="([^"]+)"/g), match => match[1],
));
const workerVersion = entryVersion(Array.from(
  serviceWorker.matchAll(/"url":"([^"]+)"/g), match => match[1],
));
if (!pageVersion || pageVersion !== workerVersion) {
  fail('page and service worker must identify the same entry files for update notices');
}

if (serviceWorker.includes('"url":"assets/tinode-web-')) {
  fail('service worker unexpectedly precaches the workspace chunk');
}

for (const forbiddenEntry of ['assets/pdf-', 'assets/pdf.worker.']) {
  if (serviceWorker.includes(forbiddenEntry)) {
    fail(`service worker unexpectedly precaches ${forbiddenEntry} chunk`);
  }
}

const assetNames = readdirSync(assetsRoot);
if (!assetNames.some((name) => /^tinode-web-.+\.js$/.test(name))) {
  fail('workspace chunk is missing from the production build');
}
if (!assetNames.some((name) => /^pdf-.+\.js$/.test(name))) {
  fail('PDF chunk is missing from the production build');
}

const dotSelector = '.cc-agent-reply-dots>span';
const animationTime = /(?:^|\s)(\d*\.?\d+)m?s(?=\s|$)/;
const hasReplyAnimation = assetNames.filter(name => name.endsWith('.css')).some(name => {
  const stylesheet = readFileSync(new URL(name, assetsRoot), 'utf8');
  if (!stylesheet.includes('cc-agent-reply-dots')) return false;
  let hasDuration = false;
  postcss.parse(stylesheet).walkRules(rule => {
    if (!rule.selectors.some(selector => selector.replace(/\s+/g, '') === dotSelector)) return;
    rule.walkDecls(/^animation(?:-duration)?$/, declaration => {
      if (Number(animationTime.exec(declaration.value)?.[1]) > 0) hasDuration = true;
    });
  });
  return hasDuration;
});
if (!hasReplyAnimation) fail('assistant thinking dots lost their animation duration during CSS optimization');

console.log('Webapp build split, precache and reply animation checks passed.');
