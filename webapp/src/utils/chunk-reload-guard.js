/**
 * Dynamic imports that fail are remembered by the browser and by React.lazy, so
 * a second click never retries the fetch: the view stays blank until the whole
 * page is reloaded. Reload automatically once, then fall back to a manual retry
 * so a genuinely missing chunk cannot loop the tab.
 */

export function isWorkspaceChunkLoadError(error) {
  return /(?:chunkloaderror|loading chunk|failed to fetch dynamically imported module|importing a module script failed|dynamically imported module|unable to preload css)/i.test(String(error?.message || error || ''));
}

export const CHUNK_RELOAD_STORAGE_KEY = 'cc_workspace_chunk_reload_at';
export const CHUNK_RELOAD_COOLDOWN_MS = 30000;

/** Allow one automatic reload per cooldown window. */
export function shouldReloadForChunkError({ now, lastReloadAt }) {
  const last = Number(lastReloadAt) || 0;
  if (!last) return true;
  return Number(now) - last >= CHUNK_RELOAD_COOLDOWN_MS;
}

export function readChunkReloadAt(store) {
  try {
    return Number(store?.getItem?.(CHUNK_RELOAD_STORAGE_KEY)) || 0;
  } catch {
    return 0;
  }
}

export function markChunkReload(store, now) {
  try {
    store?.setItem?.(CHUNK_RELOAD_STORAGE_KEY, String(now));
  } catch {
    // Without a durable guard the caller must offer a manual retry.
  }
}

/**
 * Reload the workspace to recover from a stale chunk. Returns true when the
 * reload was started, false when the cooldown already used its one attempt and
 * the caller should show the manual retry instead.
 */
export function attemptChunkReload({
  store,
  now = Date.now(),
  reload = () => globalThis.location?.reload?.(),
} = {}) {
  try {
    if (store === undefined) store = globalThis.sessionStorage;
  } catch { return false; }
  if (!shouldReloadForChunkError({ now, lastReloadAt: readChunkReloadAt(store) })) return false;
  markChunkReload(store, now);
  if (readChunkReloadAt(store) !== now) return false;
  reload();
  return true;
}
