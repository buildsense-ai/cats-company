import { useEffect, useRef } from 'react';
import { API_BASE, getAuthRevision, getToken, isCurrentAuthSession } from '../auth-session';

const MAX_EVENTS = 12;
const ACTION = 'button:not([disabled]), a[href], [role="button"], [role="tab"]';
let pending = [];
let timer;
let unavailableUntil = 0;

async function sendBatch(events, session, retry = true) {
  if (!isCurrentAuthSession(session.token, session.revision)) return;
  let retryable = false;
  try {
    const response = await fetch(`${API_BASE}/api/beta-ops/page-events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.token}` },
      body: JSON.stringify({ events }),
      keepalive: true,
      redirect: 'error',
      signal: AbortSignal.timeout(4000),
    });
    if (response.status === 204 || response.status === 404) unavailableUntil = Date.now() + 60_000;
    retryable = response.status === 503;
  } catch {
    retryable = true;
  }
  if (retryable && retry) window.setTimeout(() => void sendBatch(events, session, false), 2500);
}

function flush() {
  window.clearTimeout(timer);
  timer = undefined;
  const batch = pending;
  pending = [];
  if (!batch.length) return;
  const session = batch[0].session;
  void sendBatch(batch.map(({ event }) => event), session);
}

function track(kind, surface) {
  const token = getToken();
  if (!surface || !token || document.visibilityState === 'hidden' || Date.now() < unavailableUntil) return;
  const bytes = globalThis.crypto?.getRandomValues(new Uint8Array(16));
  if (!bytes) return;
  const id = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  const session = { token, revision: getAuthRevision() };
  const first = pending[0]?.session;
  if (first && (first.token !== session.token || first.revision !== session.revision)) flush();
  pending.push({ event: { id, kind, surface, occurred_at: new Date().toISOString() }, session });
  if (pending.length >= MAX_EVENTS) flush();
  else if (timer === undefined) timer = window.setTimeout(flush, 350);
}

if (typeof window !== 'undefined') window.addEventListener('pagehide', flush);

// A background tab opening a surface counts only when the surface becomes
// visible. Returning to the same open surface does not create another view.
export function useBetaOpsPage(surface, viewer) {
  const observed = useRef(null);
  useEffect(() => {
    if (!surface || !viewer) {
      observed.current = null;
      return undefined;
    }
    const observe = () => {
      if (document.visibilityState === 'hidden' ||
        (observed.current?.surface === surface && observed.current.viewer === viewer)) return;
      observed.current = { surface, viewer };
      track('view', surface);
    };
    observe();
    document.addEventListener('visibilitychange', observe);
    return () => document.removeEventListener('visibilitychange', observe);
  }, [surface, viewer]);
}

export function trackBetaOpsClick(event, surface) {
  const action = event.target.closest?.(ACTION);
  if (!action || !event.currentTarget.contains(action) || action.getAttribute('aria-disabled') === 'true') return;
  track('click', surface);
}
