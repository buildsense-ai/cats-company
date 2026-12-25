import React, { useLayoutEffect } from 'react';
import { applyDocumentTheme, THEME_STORAGE_KEY } from '../utils/theme-access';
import { readStorageValue } from '../utils/storage-access';
import { useTideScene } from '../utils/tide-scene';
import TideExhibition from '../widgets/tide-exhibition';
import '../css/catsco-ui-system.css';
import '../css/tide.css';

export default function PublicExhibition() {
  const tide = useTideScene(true);
  useLayoutEffect(() => {
    const title = document.title;
    document.title = '晴间造物库 · 小巴';
    applyDocumentTheme('tide');
    return () => {
      applyDocumentTheme(readStorageValue(THEME_STORAGE_KEY));
      document.title = title;
    };
  }, []);
  return <div style={{position:'fixed', inset:0, display:'flex'}}>
    <TideExhibition standalone tide={tide}/>
  </div>;
}
