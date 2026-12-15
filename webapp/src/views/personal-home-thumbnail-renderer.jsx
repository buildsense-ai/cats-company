import React from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { loadRenderer } from '../utils/file-preview-dom-screenshots';
import { markdownPreviewDocument } from '../widgets/markdown-utils';
import { getAuthRevision } from '../auth-session';
import { getWorkbenchPreview, rememberWorkbenchPreview } from './personal-home-preview-cache';

const width = 480;
const height = 270;
const thumbnailFileLimit = 8 * 1024 * 1024;
const htmlLimit = 512 * 1024;
const textLimit = 8192;
const maxInflatedOfficeBytes = 32 * 1024 * 1024;
const lanes = {
  // Keep at most four downloads and their pending buffers (4 × 8 MiB)
  // alive, while expensive DOM rendering still runs one preview at a time.
  download: { limit: 4, active: 0, pending: [] },
  document: { limit: 2, active: 0, pending: [] },
  markup: { limit: 1, active: 0, pending: [] },
  video: { limit: 1, active: 0, pending: [] },
};

function runPending(lane) {
  while (lane.active < lane.limit && lane.pending.length) {
    const { job, signal, resolve, reject } = lane.pending.shift();
    if (signal.aborted) { resolve(null); continue; }
    lane.active += 1;
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(12000)]);
    Promise.resolve().then(() => job(deadline)).then(resolve, reject).finally(() => {
      lane.active -= 1;
      runPending(lane);
    });
  }
}

function enqueue(lane, signal, job) {
  return new Promise((resolve, reject) => {
    lane.pending.push({ job, signal, resolve, reject });
    runPending(lane);
  });
}

export function queueFileThumbnail(descriptor, signal) {
  const auth = getAuthRevision();
  if (descriptor.isVideo) {
    return enqueue(lanes.video, signal, async deadline => {
      const { fetchableMediaURL } = await import('../widgets/chat-message');
      return auth === getAuthRevision() ? captureVideo(fetchableMediaURL(descriptor.url), deadline) : null;
    });
  }
  const lane = (descriptor.isHtml || descriptor.isMarkdown || descriptor.isOffice) ? lanes.markup : lanes.document;
  return enqueue(lanes.download, signal, async deadline => {
    if (auth !== getAuthRevision()) return null;
    const bytes = await downloadThumbnailSource(descriptor, deadline, auth);
    if (!bytes || auth !== getAuthRevision()) return null;
    return enqueue(lane, signal, drawSignal =>
      auth === getAuthRevision() ? renderFileThumbnail(descriptor, bytes, drawSignal) : null);
  });
}

async function readBytes(url, limit, signal, prefixOnly) {
  const response = await fetch(url, {
    signal, referrerPolicy: 'no-referrer',
    headers: prefixOnly ? { Range: `bytes=0-${limit - 1}` } : undefined,
  });
  if (!response.ok || !response.body
    || (!prefixOnly && (response.status === 206 || Number(response.headers.get('content-length')) > limit))) {
    void response.body?.cancel().catch(() => {});
    return null;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (!prefixOnly || size < limit) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!prefixOnly && size + value.length > limit) return null;
      const bytes = value.subarray(0, limit - size);
      chunks.push(bytes);
      size += bytes.length;
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
  if (!size) return null;
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

function encode(canvas) {
  return canvas.toDataURL('image/jpeg', 0.86);
}

function startBitmap() {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { alpha: false });
  context.fillStyle = '#fff';
  context.fillRect(0, 0, width, height);
  context.fillStyle = '#1c2026';
  context.textBaseline = 'middle';
  return { canvas, context };
}

function waitForMedia(element, event, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const cleanup = () => {
      element.removeEventListener(event, ready);
      element.removeEventListener('error', failed);
      signal.removeEventListener('abort', failed);
    };
    const ready = () => { cleanup(); resolve(); };
    const failed = () => { cleanup(); reject(signal.reason || new Error('Thumbnail media unavailable')); };
    element.addEventListener(event, ready, { once: true });
    element.addEventListener('error', failed, { once: true });
    signal.addEventListener('abort', failed, { once: true });
  });
}

function stage(element) {
  element.setAttribute('aria-hidden', 'true');
  Object.assign(element.style, {
    position: 'fixed', pointerEvents: 'none', left: '-10000px', top: '0', width: `${width}px`,
    height: `${height}px`, overflow: 'hidden', border: '0',
  });
  document.body.appendChild(element);
}

async function rasterize(element, signal) {
  const renderer = await loadRenderer();
  signal.throwIfAborted();
  const canvas = await renderer(element, {
    width, height, windowWidth: width, windowHeight: height, scale: 1, backgroundColor: '#fff',
    logging: false, allowTaint: false, useCORS: false, imageTimeout: 2000, removeContainer: true,
  });
  signal.throwIfAborted();
  return encode(canvas);
}

async function inPreviewFrame(source, signal, render) {
  signal.throwIfAborted();
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-same-origin');
  frame.referrerPolicy = 'no-referrer';
  frame.tabIndex = -1;
  const ready = waitForMedia(frame, 'load', signal);
  frame.srcdoc = source;
  stage(frame);
  try {
    await ready;
    return await render(frame.contentDocument);
  } finally {
    frame.remove();
  }
}

async function captureMarkup(content, signal) {
  // Clone a small preview document instead of cloning the workbench for every file.
  return inPreviewFrame('<!doctype html><body style="margin:0;background:#fff"></body>', signal, async preview => {
    const root = createRoot(preview.body);
    try {
      flushSync(() => root.render(content));
      return await rasterize(preview.documentElement, signal);
    } finally {
      root.unmount();
    }
  });
}

function removeStylesheetResources(style) {
  for (const name of [...style]) {
    const value = style.getPropertyValue(name).replace(/\\(?:([\da-f]{1,6})\s?|([^\r\n]))/gi, (_, hex, letter) =>
      hex ? String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff)) : letter);
    if (/\b(?:url|src|image-set)\s*\(/i.test(value)) style.removeProperty(name);
  }
}

function cleanStyleRules(rules) {
  for (const rule of rules) {
    if (rule.style) removeStylesheetResources(rule.style);
    if (rule.cssRules) cleanStyleRules(rule.cssRules);
  }
}

// A thumbnail only needs the document's static appearance. Parse in an inert
// document, then render without scripts, navigation, or external resources.
async function captureHtml(html, signal) {
  const parsed = document.implementation.createHTMLDocument('');
  parsed.documentElement.innerHTML = html;
  parsed.querySelectorAll('script, iframe, frame, frameset, object, embed, portal, link, base, meta, audio, video, source, track, template, foreignObject, animate, animateMotion, animateTransform, set, image, use, mpath, feImage')
    .forEach(node => node.remove());
  for (const style of parsed.querySelectorAll('style')) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(style.textContent);
    cleanStyleRules(sheet.cssRules);
    style.textContent = [...sheet.cssRules].map(rule => rule.cssText).join('\n');
  }
  for (const element of parsed.querySelectorAll('*')) {
    for (const { name, value } of [...element.attributes]) {
      if (/^on|(^|:)href$|^(srcset|action|formaction|poster|background|autofocus)$/i.test(name)
        || (name === 'src' && !/^data:image\/(png|jpe?g|webp|gif|avif);base64,/i.test(value))) {
        element.removeAttribute(name);
      }
    }
    if (element.hasAttribute('style') && element.style) removeStylesheetResources(element.style);
  }
  if (!parsed.body.textContent.trim() && !parsed.body.children.length) return null;
  const policy = parsed.createElement('meta');
  policy.httpEquiv = 'Content-Security-Policy';
  policy.content = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'";
  parsed.head.prepend(policy);
  const charset = parsed.createElement('meta');
  charset.setAttribute('charset', 'utf-8');
  parsed.head.prepend(charset);
  return inPreviewFrame(`<!doctype html>${parsed.documentElement.outerHTML}`, signal,
    preview => rasterize(preview.documentElement, signal));
}

async function capturePdf(bytes, signal) {
  const { loadPdfJs } = await import('../widgets/mobile-pdf-preview');
  const pdfjs = await loadPdfJs();
  signal.throwIfAborted();
  const task = pdfjs.getDocument({ data: bytes, isEvalSupported: false, maxImageSize: 8_000_000 });
  const abort = () => { void task.destroy().catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  try {
    const document = await task.promise;
    const page = await document.getPage(1);
    signal.throwIfAborted();
    const base = page.getViewport({ scale: 1 });
    if (!(base.width > 0 && base.height > 0)) return null;
    const viewport = page.getViewport({ scale: Math.min(width / base.width, 900 / base.height) });
    const canvas = window.document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvasContext: canvas.getContext('2d', { alpha: false }), viewport }).promise;
    signal.throwIfAborted();
    return encode(canvas);
  } finally {
    signal.removeEventListener('abort', abort);
    if (!signal.aborted) await task.destroy();
  }
}

async function captureVideo(url, signal) {
  const video = document.createElement('video');
  video.preload = 'metadata';
  video.muted = true;
  video.playsInline = true;
  try {
    const loaded = waitForMedia(video, 'loadeddata', signal);
    video.preload = 'auto';
    video.src = url;
    await loaded;
    if (!video.videoWidth || !video.videoHeight) return null;
    const scale = Math.min(width / video.videoWidth, height / video.videoHeight);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
    return encode(canvas);
  } finally {
    video.removeAttribute('src');
    video.load();
  }
}

async function boundedOfficePackage(bytes) {
  const { default: JSZip } = await import('jszip');
  const pkg = await JSZip.loadAsync(bytes);
  // Check the stored ZIP directory sizes before inflating office XML and media.
  const entries = Object.values(pkg.files).filter(entry => !entry.dir);
  let total = 0;
  return entries.length <= 4096 && entries.every(entry => {
    const size = entry._data?.uncompressedSize;
    if (!Number.isSafeInteger(size) || size < 0) return false;
    total += size;
    return total <= maxInflatedOfficeBytes;
  });
}

async function captureOffice(bytes, family, signal) {
  if (!await boundedOfficePackage(bytes)) return null;
  signal.throwIfAborted();
  if (family === 'docx') {
    const [{ parseDocx }, { default: DocxCanvas }] = await Promise.all([
      import('../office/docx/parse'), import('../office/docx/render'),
    ]);
    const model = await parseDocx(bytes);
    return captureMarkup(<DocxCanvas model={{ ...model, blocks: model.blocks.slice(0, 30) }} />, signal);
  }
  const [{ parsePptx }, { default: SlideCanvas }, { resolveMediaUrls }] = await Promise.all([
    import('../office/pptx/parse'), import('../office/pptx/render'), import('../office/ui/OfficePreview'),
  ]);
  const model = await parsePptx(bytes, { maxSlides: 1 });
  if (!model.slides.length) return null;
  const imageUrls = await resolveMediaUrls(model);
  try {
    return await captureMarkup(<SlideCanvas slide={model.slides[0]} slideSize={model.slideSize}
      themeColors={model.themeColors} imageUrls={imageUrls} />, signal);
  } finally {
    Object.values(imageUrls).forEach(url => URL.revokeObjectURL(url));
  }
}

async function captureSheet(bytes, kind, signal) {
  if (kind === 'xlsx' && !await boundedOfficePackage(bytes)) return null;
  const { readSpreadsheetSheets } = await import('../widgets/spreadsheet-preview');
  const [sheet] = await readSpreadsheetSheets(bytes.buffer, kind, 1);
  if (!sheet?.rows.length) return null;
  signal.throwIfAborted();
  const { canvas, context } = startBitmap();
  const columns = Math.min(sheet.columnCount, 6);
  const cellWidth = width / columns;
  const rowHeight = 24;
  const rows = [
    Array.from({ length: columns }, (_, column) => String.fromCharCode(65 + column)),
    ...sheet.rows.slice(0, 10),
  ];
  context.fillStyle = '#e7efe9';
  context.fillRect(0, 0, width, rowHeight);
  context.fillStyle = '#1c2026';
  context.strokeStyle = '#d8e1da';
  context.font = '14px system-ui, sans-serif';
  rows.forEach((row, index) => {
    for (let column = 0; column < columns; column += 1) {
      const x = column * cellWidth;
      const y = index * rowHeight;
      context.strokeRect(x, y, cellWidth, rowHeight);
      context.save();
      context.beginPath();
      context.rect(x + 10, y, cellWidth - 20, rowHeight);
      context.clip();
      context.fillText(row[column] || '', x + 10, y + rowHeight / 2);
      context.restore();
    }
  });
  return encode(canvas);
}

function captureText(text) {
  const { canvas, context } = startBitmap();
  context.font = '15px monospace';
  const lineWidth = width - 48;
  let y = 30;
  for (const line of text.split(/\r?\n/)) {
    let fragment = '';
    for (const character of line) {
      if (fragment && context.measureText(fragment + character).width > lineWidth) {
        context.fillText(fragment, 24, y);
        y += 22;
        if (y >= height - 14) return encode(canvas);
        fragment = '';
      }
      fragment += character;
    }
    context.fillText(fragment, 24, y);
    y += 22;
    if (y >= height - 14) break;
  }
  return encode(canvas);
}

async function downloadThumbnailSource(descriptor, signal, auth) {
  const { fetchableMediaURL } = await import('../widgets/chat-message');
  const { url, isHtml, isOffice, isPdf, isMarkdown, spreadsheetKind } = descriptor;
  const source = fetchableMediaURL(url);
  const prefixOnly = !isHtml && !isOffice && !isPdf && spreadsheetKind !== 'xlsx';
  const limit = isHtml ? htmlLimit : prefixOnly ? textLimit : thumbnailFileLimit;
  if (!prefixOnly && descriptor.payload?.size > limit) return null;
  if (isHtml || isMarkdown || isOffice) void loadRenderer().catch(() => {});
  const reusable = !prefixOnly && !isPdf;
  const buffered = reusable && getWorkbenchPreview(descriptor);
  const bytes = buffered ? new Uint8Array(buffered) : await readBytes(source, limit, signal, prefixOnly);
  if (!bytes) return null;
  if (reusable && !buffered && !signal.aborted) rememberWorkbenchPreview(descriptor, bytes.buffer, auth);
  return bytes;
}

async function renderFileThumbnail(descriptor, bytes, signal) {
  const { isPdf, isOffice, isHtml, isMarkdown, spreadsheetKind, officeFamily } = descriptor;
  if (isPdf) return capturePdf(bytes, signal);
  if (isOffice) return captureOffice(bytes, officeFamily, signal);
  if (spreadsheetKind) return captureSheet(bytes, spreadsheetKind, signal);
  const text = new TextDecoder().decode(bytes).trim();
  if (!text || text.includes('\0')) return null;
  if (isHtml || isMarkdown) return captureHtml(isMarkdown ? markdownPreviewDocument(text) : text, signal);
  return captureText(text);
}
