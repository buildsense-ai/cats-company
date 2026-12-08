/**
 * Dynamic imports that fail are remembered by the browser and by React.lazy, so
 * a second click never retries the fetch: the view stays blank until the whole
 * page is reloaded. Reload automatically once, then fall back to a manual retry
 * so a genuinely missing chunk cannot loop the tab.
 */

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
    // Private mode or a full quota: the reload still happens, only the guard is lost.
  }
}

/**
 * Reload the workspace to recover from a stale chunk. Returns true when the
 * reload was started, false when the cooldown already used its one attempt and
 * the caller should show the manual retry instead.
 */
export function attemptChunkReload({
  store = globalThis.sessionStorage,
  now = Date.now(),
  reload = () => globalThis.location?.reload?.(),
} = {}) {
  if (!shouldReloadForChunkError({ now, lastReloadAt: readChunkReloadAt(store) })) return false;
  markChunkReload(store, now);
  reload();
  return true;
}
