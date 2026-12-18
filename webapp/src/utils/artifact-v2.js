export const DEFAULT_ARTIFACT_V2_APP_DOMAIN = 'app.catsco.fun';

const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function normalizeArtifactV2Domain(raw) {
  const cleaned = String(raw ?? '').trim().toLowerCase().replace(/^\.+|\.+$/g, '');
  return cleaned || DEFAULT_ARTIFACT_V2_APP_DOMAIN;
}

const URL_HARD_STOP = /[\s<>"'`*[\]~（）【】「」《》，。；：！？、]/;
const TRAILING_PUNCTUATION = /[.,;:!?，。；：！？*_~]$/;
const UNDERSCORE_FOLLOW_STOP = /[\s<>"'`*[\])~.,;:!?（）【】「」《》，。；：！？、]/;

function scanURLToken(value, startIndex) {
  const schemeEnd = value.indexOf('://', startIndex);
  let i = schemeEnd >= startIndex ? schemeEnd + 3 : startIndex;
  let inAuthority = true;
  let parenDepth = 0;

  while (i < value.length) {
    const ch = value[i];
    if (URL_HARD_STOP.test(ch)) break;
    if (ch === '(') {
      parenDepth += 1;
      i += 1;
      continue;
    }
    if (ch === ')') {
      if (parenDepth === 0) break;
      parenDepth -= 1;
      i += 1;
      continue;
    }
    if (ch === '_') {
      if (inAuthority) break;
      let next = i + 1;
      while (next < value.length && value[next] === '_') next += 1;
      if (next >= value.length || UNDERSCORE_FOLLOW_STOP.test(value[next])) break;
    }
    if (inAuthority && (ch === '/' || ch === '?' || ch === '#')) {
      inAuthority = false;
    }
    i += 1;
  }

  return value.slice(startIndex, i);
}

function trimURLToken(value) {
  let token = String(value || '');
  const pairs = { ')': '(', ']': '[', '}': '{' };
  let changed = true;
  while (changed && token.length > 0) {
    changed = false;
    while (TRAILING_PUNCTUATION.test(token)) {
      token = token.slice(0, -1);
      changed = true;
    }
    while (pairs[token.at(-1)]) {
      const closing = token.at(-1);
      const opening = pairs[closing];
      const openingCount = token.split(opening).length - 1;
      const closingCount = token.split(closing).length - 1;
      if (closingCount <= openingCount) break;
      token = token.slice(0, -1);
      changed = true;
    }
  }
  return token;
}

export function parseArtifactV2URL(rawURL, appDomain = DEFAULT_ARTIFACT_V2_APP_DOMAIN) {
  const trimmed = String(rawURL ?? '').trim();
  if (!trimmed) return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) return null;
  if (parsed.username || parsed.password) return null;

  const domain = normalizeArtifactV2Domain(appDomain);
  const suffix = `.${domain}`;
  const hostname = parsed.hostname.toLowerCase();
  if (!hostname.endsWith(suffix)) return null;
  const slug = hostname.slice(0, -suffix.length);
  if (!slug || slug.includes('.') || !SLUG_PATTERN.test(slug)) return null;

  return {
    slug,
    url: parsed.toString(),
    origin: parsed.origin,
    hostname,
  };
}

export function findArtifactV2LinksInText(text, { appDomain = DEFAULT_ARTIFACT_V2_APP_DOMAIN, apps = [] } = {}) {
  const value = String(text || '');
  if (!value) return [];

  const appsBySlug = new Map();
  for (const app of Array.isArray(apps) ? apps : []) {
    const slug = String(app?.slug || '').trim().toLowerCase();
    if (slug && !appsBySlug.has(slug)) {
      appsBySlug.set(slug, app);
    }
  }

  const seen = new Set();
  const results = [];
  for (const match of value.matchAll(/https?:\/\//gi)) {
    const previousCharacter = match.index > 0 ? value[match.index - 1] : '';
    if (/[A-Za-z0-9]/.test(previousCharacter)) continue;
    if (previousCharacter === '_' && match.index > 1 && /[A-Za-z0-9]/.test(value[match.index - 2])) continue;
    const raw = trimURLToken(scanURLToken(value, match.index));
    const parsed = parseArtifactV2URL(raw, appDomain);
    if (!parsed || seen.has(parsed.url)) continue;
    seen.add(parsed.url);

    const known = appsBySlug.get(parsed.slug);
    results.push({
      id: String(known?.id || parsed.slug).trim(),
      slug: parsed.slug,
      title: String(known?.title || parsed.slug).trim(),
      url: parsed.url,
      hostname: parsed.hostname,
      visibility: String(known?.visibility || '').trim(),
    });
  }
  return results;
}

export function buildArtifactV2HandoffURL(targetURL) {
  const trimmed = String(targetURL ?? '').trim();
  if (!trimmed) return '';
  return `/auth/artifact-handoff?redirect=${encodeURIComponent(trimmed)}`;
}

const CLI_AUTH_ALLOWED_HOSTS = new Set([
  'artifacts.catsco.cc',
  'artifacts.catsco.cn',
  'localhost',
  '127.0.0.1',
]);

const CLI_AUTH_CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]{2,31}$/;

function alignControlPlaneHostname(hostname, currentHostname) {
  const lower = String(hostname || '').trim().toLowerCase();
  const current = String(currentHostname || '').trim().toLowerCase();
  if (!current) return lower;
  if (lower === 'artifacts.catsco.cc' && (current === 'catsco.cn' || current.endsWith('.catsco.cn'))) {
    return 'artifacts.catsco.cn';
  }
  if (lower === 'artifacts.catsco.cn' && (current === 'catsco.cc' || current.endsWith('.catsco.cc'))) {
    return 'artifacts.catsco.cc';
  }
  return lower;
}

export function parseArtifactV2AuthURL(rawURL, { currentHostname } = {}) {
  const trimmed = String(rawURL ?? '').trim();
  if (!trimmed) return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) return null;
  if (parsed.username || parsed.password) return null;

  const rawHost = parsed.hostname.toLowerCase();
  if (!CLI_AUTH_ALLOWED_HOSTS.has(rawHost)) return null;

  const pathname = parsed.pathname.replace(/\/+$/, '');
  if (pathname !== '/cli-auth') return null;

  const code = String(parsed.searchParams.get('code') || '').trim();
  if (!CLI_AUTH_CODE_PATTERN.test(code)) return null;

  const resolvedHost = alignControlPlaneHostname(
    rawHost,
    currentHostname ?? (typeof window !== 'undefined' ? window.location?.hostname : ''),
  );
  parsed.hostname = resolvedHost;

  return {
    code,
    hostname: resolvedHost,
    url: parsed.toString(),
  };
}

export function findArtifactV2AuthLinksInText(text, { currentHostname } = {}) {
  const value = String(text || '');
  if (!value) return [];

  const seen = new Set();
  const results = [];
  for (const match of value.matchAll(/https?:\/\//gi)) {
    const previousCharacter = match.index > 0 ? value[match.index - 1] : '';
    if (/[A-Za-z0-9]/.test(previousCharacter)) continue;
    if (previousCharacter === '_' && match.index > 1 && /[A-Za-z0-9]/.test(value[match.index - 2])) continue;
    const raw = trimURLToken(scanURLToken(value, match.index));
    const parsed = parseArtifactV2AuthURL(raw, { currentHostname });
    if (!parsed) continue;
    const dedupKey = `${parsed.hostname}|${parsed.code.toUpperCase()}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    results.push(parsed);
  }
  return results;
}
