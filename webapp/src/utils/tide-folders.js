import { useState } from 'react';
import { readStorageValue, writeStorageValue } from '../utils/storage-access';

export function useTideFolders(key, initial) {
  const [folders, setFolders] = useState(() => {
    try {
      const saved = key && JSON.parse(readStorageValue(key));
      if (Array.isArray(saved) && saved.every(f => typeof f?.name === 'string' && Array.isArray(f.ids))) return saved;
    } catch { /* Ignore damaged local preferences. */ }
    return initial || [];
  });
  const [storageError, setStorageError] = useState(false);
  const [active, select] = useState(-1);
  function save(next) {
    if (!writeStorageValue(key, JSON.stringify(next))) { setStorageError(true); return false; }
    setStorageError(false);
    setFolders(next);
    return true;
  }
  function move(ids, target) {
    save(folders.map((f,i) => ({
      name: f.name, ids: [...f.ids.filter(id => !ids.includes(id)), ...(i === target ? ids : [])],
    })));
  }
  return { folders, active, select, save, move, storageError };
}
