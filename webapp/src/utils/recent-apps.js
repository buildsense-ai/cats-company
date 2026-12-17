// Viewer URLs and capabilities must never enter the recent list.
const key = uid => 'catsco.recent-apps.v1.' + uid;
export function recentApps(uid) {
  if (!uid) return [];
  try {
    return JSON.parse(sessionStorage.getItem(key(uid)))
      .filter(row => typeof row?.id === 'string' && row.id && typeof row.title === 'string')
      .slice(0, 5).map(({ id, title }) => ({ id, title }));
  } catch { return []; }
}
export function rememberApp(uid, id, title) {
  if (!uid || !id) return;
  const item = { id: String(id), title: String(title || id).slice(0, 120) };
  try {
    sessionStorage.setItem(key(uid), JSON.stringify([item, ...recentApps(uid).filter(row => row.id !== item.id)].slice(0, 5)));
  } catch { /* Browsers can disable storage. */ }
}
