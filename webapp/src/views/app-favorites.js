import { useEffect, useState } from 'react';

export function appKey(app) {
  // Gateway IDs are global, even if several owner-scoped catalogues include the same app.
  return JSON.stringify(['app', String(app.id || app.url)]);
}

function readFavorites(storageKey) {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey) || '[]');
    if (!Array.isArray(value)) return [];
    const keys = new Set();
    for (const key of value) {
      try {
        const pair = JSON.parse(key);
        if (Array.isArray(pair) && pair.length === 2 && pair[1]) keys.add(appKey({ id: pair[1] }));
      } catch { /* Skip malformed legacy entries without losing valid ones. */ }
    }
    return [...keys];
  } catch {
    return [];
  }
}

export function useAppFavorites(uid) {
  const storageKey = `catsco.apps.favorites.${uid || 'guest'}`;
  const [state, setState] = useState(() => ({ storageKey, keys: readFavorites(storageKey) }));
  const favoriteKeys = state.storageKey === storageKey ? state.keys : readFavorites(storageKey);
  useEffect(() => {
    const sync = event => {
      if (event.key === storageKey || event.key === null) setState({ storageKey, keys: readFavorites(storageKey) });
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [storageKey]);
  const toggleFavorite = app => {
    const key = appKey(app);
    const keys = favoriteKeys.includes(key) ? favoriteKeys.filter(item => item !== key) : [...favoriteKeys, key];
    setState({ storageKey, keys });
    try { localStorage.setItem(storageKey, JSON.stringify(keys)); } catch { /* Keep the current view usable. */ }
  };
  return { favoriteKeys, toggleFavorite };
}
