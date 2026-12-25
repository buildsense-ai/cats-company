import { useCallback, useEffect, useState } from 'react';
import { readStorageValue, removeStorageValue, writeStorageValue } from '../../utils/storage-access';

const key = 'catsco_christmas';

// Share the theme's browser scope. Never write the default over a user's choice.
function readPreference() {
  return (readStorageValue(key, 'sessionStorage') ?? readStorageValue(key)) !== '0';
}

export function useChristmasPreference() {
  const [enabled, setEnabled] = useState(readPreference);
  useEffect(() => {
    function sync(event) {
      if (event.key !== key || (event.newValue !== '0' && event.newValue !== '1')) return;
      removeStorageValue(key, 'sessionStorage');
      setEnabled(readPreference());
    }
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);

  const change = useCallback(next => {
    const value = next ? '1' : '0';
    if (writeStorageValue(key, value)) {
      removeStorageValue(key, 'sessionStorage');
    } else {
      writeStorageValue(key, value, 'sessionStorage');
    }
    setEnabled(next);
  }, []);
  return [enabled, change];
}
