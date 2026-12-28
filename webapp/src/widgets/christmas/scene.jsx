import React, { lazy, memo, Suspense, useEffect, useState, useSyncExternalStore } from 'react';
import { Snowflake, Play, X } from 'lucide-react';
import { RecoverableChunkErrorBoundary } from '../../components/chunk-error-boundary';
import './winter.css';

const HomeScene = lazy(() => import('./home-scene'));
const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)') ?? { matches: true };
const motionMode = () => document.hidden ? 'hidden' : reduced.matches ? 'still' : 'animate';
function watchMotion(notify) {
  reduced.addEventListener?.('change', notify);
  document.addEventListener('visibilitychange', notify);
  return () => {
    reduced.removeEventListener?.('change', notify);
    document.removeEventListener('visibilitychange', notify);
  };
}

// Wait for a quiet interval *and* an idle slot. Keep mounted artwork intact while
// typing or navigating so the next interaction doesn't have to rebuild the scene.
function useSceneIdle(home, blocked) {
  const [ready, setReady] = useState(false);
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    if (blocked) {
      setIdle(false);
      return;
    }
    let timer, pending;
    const cancel = () => {
      clearTimeout(timer);
      if (pending != null) window.cancelIdleCallback(pending);
      pending = null;
    };
    const resume = () => {
      pending = null;
      setReady(true);
      setIdle(true);
    };
    const settle = event => {
      if (event?.target.closest?.('.cc-winter')) return;
      // Navigation unmounts the scene on click. Pausing all the SVG animations
      // on pointerdown first forces a style pass between press and click.
      if (home && event?.type === 'pointerdown' && timer == null && pending == null) return;
      cancel();
      setIdle(false);
      timer = setTimeout(() => {
        timer = null;
        if (window.requestIdleCallback && window.cancelIdleCallback) {
          pending = window.requestIdleCallback(resume, {timeout: 900});
        } else {
          resume();
        }
      }, 700);
    };
    settle();
    const events = ['pointerdown', 'keydown', 'scroll'];
    for (const type of events) document.addEventListener(type, settle, {capture: true, passive: true});
    return () => {
      cancel();
      for (const type of events) document.removeEventListener(type, settle, true);
    };
  }, [home, blocked]);
  return {ready, running: idle && !blocked};
}

function ChristmasScene({home, lit, setLit, paused, pause, onChristmasChange, blocked, referrals}) {
  const mode = useSyncExternalStore(watchMotion, motionMode);
  const inviteOpen = useSyncExternalStore(referrals.subscribe, referrals.snapshot);
  const snow = mode === 'animate' && !paused;
  const {ready, running} = useSceneIdle(home, mode === 'hidden' || blocked || inviteOpen || (!home && !snow));

  // Conversations have no canvas, illustration imports, or per-frame JS.
  if (!home) return <div className="cc-winter is-chat" aria-hidden="true"
    data-ready={ready && snow} data-paused={!running || !snow}/>;

  return <div className="cc-winter is-home" data-lit={lit} data-paused={!running || !snow}>
    {ready && <RecoverableChunkErrorBoundary>
      <Suspense fallback={null}>
        <HomeScene lit={lit} setLit={setLit} snow={snow} running={running}/>
      </Suspense>
    </RecoverableChunkErrorBoundary>}
    <div className="cc-winter-controls" role="group" aria-label="圣诞模式">
      {!reduced.matches && <button type="button" className="cc-winter-toggle" onClick={() => pause(value => !value)}
        title={paused ? '继续飘雪' : '暂停飘雪'} aria-label={paused ? '继续飘雪' : '暂停飘雪'}>
        {paused ? <Play size={16}/> : <Snowflake size={17}/>}
      </button>}
      <button type="button" title="关闭圣诞模式" aria-label="关闭圣诞模式" onClick={() => onChristmasChange(false)}>
        <X size={17}/>
      </button>
    </div>
  </div>;
}

export default memo(ChristmasScene);
