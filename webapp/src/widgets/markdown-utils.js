import { marked } from 'marked';

marked.setOptions({ breaks: false, gfm: true });

const MARKDOWN_INLINE_OR_BLOCK_PATTERN = /(\*\*|__|`|#{1,6}\s|^\s*[-*+]\s|^\s*\d+\.\s|^ {0,3}>+[ \t]+\S|\[.*\]\(.*\))/m;
const BLOCKQUOTE_PREFIX_PATTERN = /^(?:[ \t]*(?:(?:&gt;)+(?=[ \t\r]|$)|(?:[-*+]|\d+[.)])(?=[ \t])))+/gm;
const TEXT_TABLE_SEPARATOR_PATTERN = /(?:\t+| {2,}|\u3000+)/g;
const TEXT_TABLE_ALIGNMENT_PATTERN = /(?:\t+| {2,}|\u3000+)/;
const MARKDOWN_CACHE_MAX = 200;
const MARKDOWN_CACHE_MAX_LEN = 20000;
const MARKDOWN_CACHE_MAX_TOTAL_CHARS = 1_500_000;
const markdownRenderCache = new Map();
let markdownRenderCacheChars = 0;
let reusableSanitizeTemplate = null;

function markdownCacheEntryChars(key, value) {
  return key.length + value.length;
}

export function clearMarkdownRenderCache() {
  markdownRenderCache.clear();
  markdownRenderCacheChars = 0;
}

export function getMarkdownRenderCacheStats() {
  return {
    entries: markdownRenderCache.size,
    totalChars: markdownRenderCacheChars,
  };
}

export function hasMarkdownTable(text) {
  const value = String(text || '');
  if (!value.includes('|') || !value.includes('-')) return false;
  const lines = value.split(/\r?\n/);
  let fence = '';
  for (let i = 0; i < lines.length - 1; i += 1) {
    const marker = lines[i].match(/^ {0,3}(`{3,}|~{3,})/);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1].startsWith(fence) && lines[i].trim() === marker[1]) fence = '';
      continue;
    }
    if (fence || isIndentedCodeLine(lines[i])) continue;
    const header = lines[i].trim();
    const separator = lines[i + 1].trim();
    if (!header.includes('|') || !separator.includes('|')) continue;
    if (/^\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?$/.test(separator)) {
      return true;
    }
  }
  return false;
}

export function hasPlainTextTable(text) {
  return false;
}

export function hasRenderableTable(text) {
  return hasMarkdownTable(text);
}

export function hasPlainTextTableLikeBlock(text) {
  const value = String(text || '');
  if (!value.includes('\n')) return false;
  const lines = value.split(/\r?\n/);
  let inFence = false;
  let block = [];

  const flush = () => {
    const matched = isPlainTextTableLikeBlock(block);
    block = [];
    return matched;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s*(```|~~~)/.test(line)) {
      if (!inFence && flush()) return true;
      inFence = !inFence;
      continue;
    }
    if (inFence || isIndentedCodeLine(line)) {
      if (!inFence && flush()) return true;
      continue;
    }
    if (!line.trim()) {
      if (flush()) return true;
      continue;
    }
    block.push(line);
  }

  return flush();
}

export function shouldRenderMarkdown(text, options = {}) {
  const value = String(text || '');
  return MARKDOWN_INLINE_OR_BLOCK_PATTERN.test(value) ||
    hasMarkdownTable(value);
}

export function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// Preserve CommonMark blockquote container prefixes (`> `, nested `>> `, empty `>`, or
// list-nested `- > `) while keeping `<`, `&`, non-prefix `>`, and non-quote runs like `>_<`
// or `>100` escaped before `marked.parse`.
export function escapeMarkdownHtml(text) {
  return escapeHtml(text).replace(BLOCKQUOTE_PREFIX_PATTERN, (prefix) => (
    prefix.includes('&gt;') ? prefix.replace(/&gt;/g, '>') : prefix
  ));
}

export function renderSafeMarkdown(text, options = {}) {
  const source = String(text ?? '');
  const chatTables = options?.plainTextTables === true && source.includes('|');
  const cacheKey = (chatTables ? 'chat:' : 'doc:') + source;
  const canCache = options?.cache !== false
    && source.length <= MARKDOWN_CACHE_MAX_LEN
    && typeof document !== 'undefined';
  if (canCache) {
    const cached = markdownRenderCache.get(cacheKey);
    if (cached !== undefined) {
      markdownRenderCache.delete(cacheKey);
      markdownRenderCache.set(cacheKey, cached);
      return cached;
    }
  }
  const rendered = sanitizeHtml(marked.parse(escapeMarkdownHtml(source)), chatTables);
  if (canCache) {
    const entryChars = markdownCacheEntryChars(cacheKey, rendered);
    if (entryChars <= MARKDOWN_CACHE_MAX_TOTAL_CHARS) {
      while (
        markdownRenderCache.size >= MARKDOWN_CACHE_MAX ||
        (markdownRenderCache.size > 0 && markdownRenderCacheChars + entryChars > MARKDOWN_CACHE_MAX_TOTAL_CHARS)
      ) {
        const oldest = markdownRenderCache.entries().next().value;
        if (!oldest) break;
        const [oldestKey, oldestValue] = oldest;
        markdownRenderCache.delete(oldestKey);
        markdownRenderCacheChars = Math.max(0, markdownRenderCacheChars - markdownCacheEntryChars(oldestKey, oldestValue));
      }
      markdownRenderCache.set(cacheKey, rendered);
      markdownRenderCacheChars += entryChars;
    }
  }
  return rendered;
}

export function normalizePlainTextTables(text) {
  return String(text || '');
}

export function markdownPreviewDocument(text) {
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <base href="about:srcdoc" target="_blank" />
  <style>
    html { scroll-behavior: smooth; background: #111827; color-scheme: dark; }
    body {
      margin: 0;
      padding: 28px 34px;
      color: #e5e7eb;
      background: #111827;
      font-family: "Inter Variable", "Noto Sans SC Variable", Inter, "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif;
      font-size: 14px;
      font-weight: 400;
      line-height: 1.65;
    }
    a { color: #93c5fd; }
    h1, h2, h3, h4, h5, h6 { scroll-margin-top: 20px; }
    pre, code {
      font-family: "JetBrains Mono Variable", "JetBrains Mono", "SFMono-Regular", Consolas, "Liberation Mono", monospace;
      background: rgba(255,255,255,0.08);
      border-radius: 6px;
    }
    pre { padding: 14px; overflow: auto; }
    code { padding: 2px 5px; }
    table { border-collapse: collapse; width: 100%; }
    th, td { border: 1px solid rgba(255,255,255,0.14); padding: 8px; }
    blockquote {
      margin: 12px 0;
      padding-left: 14px;
      border-left: 3px solid rgba(255,255,255,0.24);
      color: #cbd5e1;
    }
    blockquote > :first-child { margin-top: 0; }
    blockquote > :last-child { margin-bottom: 0; }
  </style>
</head>
<body>${renderSafeMarkdown(text)}</body>
</html>`;
}

const NEEDS_DOM_SANITIZE_PATTERN = /<(?:a|h[1-6]|img|iframe|svg|math|script|style|object|embed|form|input|button|textarea|select|details|summary)\b|\s(?:on[a-z]+|style|href|src|xlink:href)\s*=/i;

// Internal helper — callers MUST pass HTML produced by marked.parse(escapeMarkdownHtml(text)),
// never raw untrusted HTML. The fast-path pattern relies on user HTML tags having already
// been escaped before markdown rendering.
function sanitizeHtml(html, chatTables) {
  const raw = String(html || '');
  const wrapTables = chatTables && raw.includes('<table>');
  // Fast path: marked.parse(escapeMarkdownHtml(text)) output that contains no links,
  // headings, media/interactive tags, or dangerous attributes needs no DOM round-trip.
  if (!wrapTables && !NEEDS_DOM_SANITIZE_PATTERN.test(raw)) {
    return raw;
  }
  if (typeof document === 'undefined') {
    return fallbackSanitizeHtml(raw);
  }

  if (!reusableSanitizeTemplate || reusableSanitizeTemplate.ownerDocument !== document) {
    reusableSanitizeTemplate = document.createElement('template');
  }
  const template = reusableSanitizeTemplate;
  template.innerHTML = raw;
  const nodes = template.content.querySelectorAll('*');

  nodes.forEach((node) => {
    Array.from(node.attributes).forEach((attr) => {
      const name = attr.name.toLowerCase();
      const value = attr.value || '';
      if (name.startsWith('on') || name === 'style') {
        node.removeAttribute(attr.name);
        return;
      }
      if ((name === 'href' || name === 'src' || name === 'xlink:href') && !isSafeUrl(value, name)) {
        node.removeAttribute(attr.name);
      }
    });

    if (node.tagName === 'IMG') {
      if (!node.getAttribute('loading')) node.setAttribute('loading', 'lazy');
      if (!node.getAttribute('decoding')) node.setAttribute('decoding', 'async');
    }

    if (node.tagName === 'A') {
      const href = node.getAttribute('href') || '';
      if (isHashLink(href)) {
        node.setAttribute('target', '_self');
        node.removeAttribute('rel');
      } else {
        node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noopener noreferrer');
      }
    }
  });

  addHeadingAnchors(template.content);

  // Preserve native table selection and keep horizontal scrolling local to
  // each table. Extra text here would change quote and streaming offsets.
  if (wrapTables) {
    template.content.querySelectorAll('table').forEach((table) => {
      const frame = document.createElement('div');
      frame.className = 'oc-table-frame';
      const scroller = document.createElement('div');
      scroller.className = 'oc-table-scroll';
      scroller.setAttribute('role', 'group');
      scroller.setAttribute('aria-label', '表格');
      table.replaceWith(frame);
      frame.appendChild(scroller);
      scroller.appendChild(table);
      table.querySelectorAll('thead th').forEach((th) => {
        th.setAttribute('scope', 'col');
        const label = document.createElement('span');
        label.className = 'oc-table-heading';
        label.append(...th.childNodes);
        th.appendChild(label);
      });
    });
  }

  const output = template.innerHTML;
  template.innerHTML = '';
  return output;
}

function fallbackSanitizeHtml(html) {
  return String(html)
    .replace(/\s+on[a-z]+\s*=\s*(['"]).*?\1/gi, '')
    .replace(/\s+(href|src|xlink:href)\s*=\s*(['"])\s*javascript:.*?\2/gi, '');
}

function isSafeUrl(value, attrName) {
  const trimmed = String(value || '').trim();
  if (!trimmed) return true;
  if (trimmed.startsWith('#') || trimmed.startsWith('/') || trimmed.startsWith('./') || trimmed.startsWith('../')) {
    return true;
  }

  try {
    const parsed = new URL(trimmed, window.location.origin);
    const protocol = parsed.protocol.toLowerCase();
    if (attrName === 'src') {
      return protocol === 'http:' || protocol === 'https:' || protocol === 'data:';
    }
    return ['http:', 'https:', 'mailto:', 'tel:'].includes(protocol);
  } catch (err) {
    return false;
  }
}

function isHashLink(value) {
  return /^#[^#]/.test(String(value || '').trim());
}

function addHeadingAnchors(root) {
  const usedIds = new Set(
    Array.from(root.querySelectorAll('[id]'))
      .map((node) => String(node.id || '').trim())
      .filter(Boolean),
  );

  root.querySelectorAll('h1, h2, h3, h4, h5, h6').forEach((heading) => {
    if (heading.id) {
      usedIds.add(heading.id);
      return;
    }
    heading.id = uniqueHeadingId(slugifyHeading(heading.textContent), usedIds);
  });
}

function uniqueHeadingId(baseId, usedIds) {
  const base = baseId || 'section';
  let nextId = base;
  let suffix = 2;
  while (usedIds.has(nextId)) {
    nextId = `${base}-${suffix}`;
    suffix += 1;
  }
  usedIds.add(nextId);
  return nextId;
}

function slugifyHeading(text) {
  const normalized = String(text || '')
    .trim()
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return normalized || 'section';
}

function splitAlignedColumns(line) {
  const value = String(line || '').replace(/\s+$/, '');
  if (!value.trim() || value.includes('|')) return null;

  const columns = [];
  let segmentStart = 0;
  let match;
  TEXT_TABLE_SEPARATOR_PATTERN.lastIndex = 0;

  while ((match = TEXT_TABLE_SEPARATOR_PATTERN.exec(value))) {
    addAlignedColumn(columns, value, segmentStart, match.index);
    segmentStart = match.index + match[0].length;
  }
  addAlignedColumn(columns, value, segmentStart, value.length);

  if (columns.length < 2) return null;
  return {
    cells: columns.map((column) => column.text),
  };
}

function addAlignedColumn(columns, line, start, end) {
  const rawSegment = line.slice(start, end);
  const text = rawSegment.trim();
  if (!text) return;
  const leading = rawSegment.match(/^\s*/)?.[0].length || 0;
  columns.push({ start: start + leading, text });
}

function isIndentedCodeLine(line) {
  return /^(?: {4,}|\t)/.test(String(line || ''));
}

function isLikelyNonTableLine(line) {
  const value = String(line || '').trim();
  return /^[-*+]\s{2,}/.test(value) ||
    /^\d+[.)]\s{2,}/.test(value) ||
    /^>+[ \t]/.test(value) ||
    /^[^:\s]{1,32}:\s{2,}/.test(value);
}

function isLikelyLogRow(cells) {
  const firstCell = String(cells?.[0] || '').trim().toUpperCase();
  return /^(TRACE|DEBUG|INFO|WARN|WARNING|ERROR|FATAL)$/.test(firstCell);
}

function isPlainTextTableLikeBlock(lines) {
  const rows = (lines || [])
    .map((line) => String(line || '').replace(/\s+$/, ''))
    .filter((line) => line.trim());
  if (rows.length < 3) return false;
  if (rows.some((line) => isLikelyNonTableLine(line))) return false;
  if (rows.filter((line) => isLikelyLogRow(splitAlignedColumns(line)?.cells || [line])).length >= 2) return false;

  const alignedRows = rows.filter((line) => (splitAlignedColumns(line)?.cells.length || 0) >= 3).length;
  if (alignedRows >= 2) return true;

  const firstLine = rows[0].trim();
  const hasTableHeader = firstLine.startsWith('#') ||
    /(序号|编号|名称|数量|状态|备注|说明|类型|负责人|部门|文件夹|文件|路径|目录|项目|页面|场景|典型|指标|结果|file|folder|path|project|page)/i.test(firstLine);
  if (!hasTableHeader) return false;

  const numberedRows = rows.slice(1).filter((line) => {
    const value = line.trim();
    if (!/^\d+/.test(value)) return false;
    if (/^\d+[.)]\s/.test(value)) return false;
    return /[-_./\\+]|[\p{Script=Han}]/u.test(value);
  }).length;

  return numberedRows >= 2;
}
