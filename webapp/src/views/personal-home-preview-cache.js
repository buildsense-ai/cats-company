import { getAuthRevision } from '../auth-session';

const maxBytes = 16 * 1024 * 1024;
const freshnessMs = 30_000;
const previews = new Map();
let bytesInCache = 0;

function remove(key) {
  bytesInCache -= previews.get(key)?.buffer.byteLength || 0;
  previews.delete(key);
}

if (typeof window !== 'undefined') {
  window.addEventListener('cc:auth-changed', () => {
    previews.clear();
    bytesInCache = 0;
  });
}

function cacheKey(descriptor) {
  const fileKey = descriptor?.payload?.file_key;
  return fileKey ? `${fileKey}|${descriptor.key}` : '';
}

export function rememberWorkbenchPreview(descriptor, buffer, auth) {
  const key = cacheKey(descriptor);
  if (!key || auth !== getAuthRevision() || !buffer.byteLength || buffer.byteLength > maxBytes) return;
  remove(key);
  while (bytesInCache + buffer.byteLength > maxBytes || previews.size >= 12) {
    remove(previews.keys().next().value);
  }
  previews.set(key, { buffer, auth, readyAt: Date.now() });
  bytesInCache += buffer.byteLength;
}

export function getWorkbenchPreview(descriptor) {
  const key = cacheKey(descriptor);
  const entry = previews.get(key);
  if (!entry) return undefined;
  remove(key);
  if (entry.auth !== getAuthRevision() || Date.now() - entry.readyAt >= freshnessMs) return undefined;
  previews.set(key, entry);
  bytesInCache += entry.buffer.byteLength;
  return entry.buffer;
}
