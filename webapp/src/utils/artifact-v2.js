export const DEFAULT_ARTIFACT_V2_APP_DOMAIN = 'app.catsco.fun';

const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function normalizeArtifactV2Domain(raw) {
  const cleaned = String(raw ?? '').trim().toLowerCase().replace(/^\.+|\.+$/g, '');
  return cleaned || DEFAULT_ARTIFACT_V2_APP_DOMAIN;
}

function trimURLToken(value) {
  let token = String(value || '');
  while (/[.,;:!?，。；：！？]$/.test(token)) {
    token = token.slice(0, -1);
  }
  const pairs = { ')': '(', ']': '[', '}': '{' };
  while (pairs[token.at(-1)]) {
    const closing = token.at(-1);
    const opening = pairs[closing];
    const openingCount = token.split(opening).length - 1;
    const closingCount = token.split(closing).length - 1;
    if (closingCount <= openingCount) break;
    token = token.slice(0, -1);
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
  for (const match of value.matchAll(/https?:\/\/[^\s<>"'`]+/gi)) {
    const previousCharacter = match.index > 0 ? value[match.index - 1] : '';
    if (/[A-Za-z0-9_]/.test(previousCharacter)) continue;
    const raw = trimURLToken(match[0]);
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
