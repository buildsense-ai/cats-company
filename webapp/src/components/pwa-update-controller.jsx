import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  getPwaUpdateServiceWorker,
  subscribeToPwaUpdateNotice,
} from '../pwa-registration';
import './pwa-controller.css';

const NOTICE_DURATION_MS = 5000;

export default function PwaUpdateController() {
  const [needRefresh, setNeedRefresh] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const remaining = useRef(NOTICE_DURATION_MS);

  useEffect(() => subscribeToPwaUpdateNotice(() => setNeedRefresh(true)), []);

  // The toast portal and the workspace share this offset. Avoid body:has()
  // making every insert/remove in a conversation invalidate the whole page.
  useLayoutEffect(() => {
    if (!needRefresh) return;
    document.body.classList.add('cc-pwa-update-visible');
    return () => document.body.classList.remove('cc-pwa-update-visible');
  }, [needRefresh]);

  useEffect(() => {
    if (!needRefresh) {
      remaining.current = NOTICE_DURATION_MS;
      return;
    }
    if (hovered || focused) return;

    // Count only the time the user can see the prompt and isn't interacting with it.
    let timer;
    let startedAt;
    const pause = () => {
      if (timer === undefined) return;
      clearTimeout(timer);
      timer = undefined;
      remaining.current -= performance.now() - startedAt;
    };
    const syncVisibility = () => {
      if (document.hidden) return pause();
      if (timer !== undefined) return;
      startedAt = performance.now();
      timer = setTimeout(() => setNeedRefresh(false), remaining.current);
    };
    syncVisibility();
    document.addEventListener('visibilitychange', syncVisibility);
    return () => {
      pause();
      document.removeEventListener('visibilitychange', syncVisibility);
    };
  }, [needRefresh, hovered, focused]);

  if (!needRefresh) return null;

  return (
    <aside className="cc-pwa-update" aria-label="应用更新"
      onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}>
      <strong>发现新版本</strong>
      <button type="button" title="更新后将重新加载页面"
        onClick={() => getPwaUpdateServiceWorker()?.(true)}>立即更新</button>
    </aside>
  );
}
