import { registerSW } from 'virtual:pwa-register';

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
    onNeedRefresh: handleNeedRefresh,
    // A controlling event is broadcast to every open page. Only the tab
    // whose user accepted the prompt may reload and discard its document.
    onNeedReload() {
      activated = true;
      if (approved) reload();
    },
    onRegisterError: (error) => console.warn('PWA registration failed:', error),
  });
  updateServiceWorker = (reloadPage = true) => {
    approved = reloadPage;
    if (activated && approved) return reload();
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

export function isPwaRefreshPending() {
  return refreshPending;
}

export function getPwaUpdateServiceWorker() {
  return updateServiceWorker;
}
