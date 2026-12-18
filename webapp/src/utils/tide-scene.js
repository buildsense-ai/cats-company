import { useState, useLayoutEffect } from 'react';
import { readStorageValue, writeStorageValue } from './storage-access';

const ids = ['sun','clouds','overcast','fog','rain','shower','snow','dusk','night','quiet'];

export function useTideScene(enabled) {
  const [scene, setScene] = useState(() => {
    const saved = enabled && readStorageValue('catsco_tide_scene');
    return ids.includes(saved) ? saved : null;
  });
  useLayoutEffect(() => {
    if (!enabled) return;
    const saved = readStorageValue('catsco_tide_scene');
    if (!scene && ids.includes(saved)) {
      setScene(saved);
      return;
    }
    document.documentElement.dataset.tide = scene || 'sun';
    if (scene) writeStorageValue('catsco_tide_scene', scene);
    return () => { delete document.documentElement.dataset.tide; };
  }, [enabled, scene]);
  return [scene || 'sun', setScene];
}
