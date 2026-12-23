import { registerSW } from 'virtual:pwa-register';
import { entryVersion } from './utils/pwa-version';
import { readStorageValue, writeStorageValue } from './utils/storage-access';

const NOTICE_KEY = 'catsco:pwa:last-notified';
let lastNotified = '';
let updateServiceWorker = null;
let refreshPending = false;
const refreshListeners = new Set();

function notifyRefreshListeners() {
  for (const listener of refreshListeners) listener();
}

function handleNeedRefresh() {
  refreshPending = true;
  notifyRefreshListeners();
}

export function registerPwaServiceWorker(reload = () => window.location.reload()) {
  if (updateServiceWorker) return updateServiceWorker;

  let approved = false;
  let activated = false;
  const applyUpdate = registerSW({
    immediate: true,
    onNeedRefresh() {
      activated = false;
      handleNeedRefresh();
    },
    // A controlling event is broadcast to every open page. Only the tab
    // whose user accepted the prompt may reload and discard its document.
    onNeedReload() {
      activated = true;
      if (approved) {
        approved = false;
        reload();
      }
    },
    onRegisterError: (error) => console.warn('PWA registration failed:', error),
  });
  updateServiceWorker = (reloadPage = true) => {
    if (activated && reloadPage) return reload();
    approved = reloadPage;
    return applyUpdate(reloadPage);
  };
  return updateServiceWorker;
}

export function subscribeToPwaRefresh(listener) {
  if (typeof listener !== 'function') return () => {};
  refreshListeners.add(listener);
  if (refreshPending) listener();
  return () => refreshListeners.delete(listener);
}

function waitingVersion(worker) {
  return new Promise(resolve => {
    if (typeof MessageChannel === 'undefined') return resolve('');
    const channel = new MessageChannel();
    const finish = version => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(version);
    };
    // Workers installed before the version handshake will not respond.
    const timer = setTimeout(() => finish(''), 1500);
    channel.port1.onmessage = event => finish(event.data);
    try {
      worker.postMessage({ type: 'CATSCO_ENTRY_VERSION' }, [channel.port2]);
    } catch {
      finish('');
    }
  });
}

// Only the transient banner is deduplicated. The workspace load-error screen
// must always retain its explicit update action, even after the banner expires.
export function subscribeToPwaUpdateNotice(show) {
  let generation = 0;
  let pending;
  const present = () => {
    if (!pending || document.hidden) return;
    const notice = pending;
    const claim = () => {
      if (pending !== notice || document.hidden) return;
      pending = null;
      const { registration, worker, version } = notice;
      if (registration.waiting !== worker || lastNotified === version) return;
      if (readStorageValue(NOTICE_KEY) === version
          || readStorageValue(NOTICE_KEY, 'sessionStorage') === version) return;
      lastNotified = version;
      if (!writeStorageValue(NOTICE_KEY, version)) {
        writeStorageValue(NOTICE_KEY, version, 'sessionStorage');
      }
      show();
    };
    // Serialize the check and write when multiple tabs receive the same event.
    if (navigator.locks?.request) navigator.locks.request(NOTICE_KEY, claim).catch(claim);
    else claim();
  };
  const unsubscribe = subscribeToPwaRefresh(async () => {
    const id = ++generation;
    pending = null;
    const registration = await navigator.serviceWorker?.getRegistration?.().catch(() => null);
    const worker = registration?.waiting;
    if (!worker || id !== generation) return;
    const target = await waitingVersion(worker);
    if (id !== generation || registration.waiting !== worker) return;
    const current = entryVersion(Array.from(
      document.querySelectorAll('script[type="module"][src], link[rel="stylesheet"][href]'),
      element => element.src || element.href,
    ));
    // Navigation loads fresh HTML from the network. A new tab can already be
    // running the waiting build while an older tab keeps its worker active.
    if (target && target === current) return;
    pending = { registration, worker, version: target || 'legacy:' + current };
    present();
  });
  document.addEventListener('visibilitychange', present);
  return () => {
    ++generation;
    pending = null;
    unsubscribe();
    document.removeEventListener('visibilitychange', present);
  };
}

export function isPwaRefreshPending() {
  return refreshPending;
}

export function getPwaUpdateServiceWorker() {
  return updateServiceWorker;
}
