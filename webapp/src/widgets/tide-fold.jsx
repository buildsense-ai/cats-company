import React, { useLayoutEffect, useRef, useState } from 'react';

// Keep the outgoing rows until the height animation ends. Only measure the
// visible box, since a scrollable history can contain hundreds of rows.
export function TideFold({ enabled = true, open, className = '', children }) {
  const box = useRef(null);
  const [retained, retain] = useState(open);
  const previous = useRef(open);
  const height = useRef(null);
  useLayoutEffect(() => {
    const el = box.current;
    const changed = previous.current !== open;
    previous.current = open;
    if (!enabled || !changed || !el?.animate || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      retain(open);
      height.current = null;
      return;
    }
    if (open) retain(true);
    const full = el.getBoundingClientRect().height;
    const start = height.current ?? (open ? 0 : full);
    height.current = null;
    const animation = el.animate([
      {height:start + 'px', opacity:full ? start / full : 0, overflow:'hidden'},
      {height:(open ? full : 0) + 'px', opacity:open ? 1 : 0, overflow:'hidden'},
    ], { duration:open ? 265 : 235, easing:open ? 'cubic-bezier(.24,.72,.28,1)' : 'cubic-bezier(.42,0,.3,1)', fill:'both' });
    animation.onfinish = () => {
      if (!open) retain(false);
      else animation.cancel();
    };
    return () => {
      if (animation.playState === 'running') height.current = el.getBoundingClientRect().height;
      animation.onfinish = null;
      animation.cancel();
    };
  }, [open, enabled]);
  if (!open && (!enabled || !retained)) return null;
  const content = typeof children === 'function' ? children() : children;
  return enabled ? <div ref={box} className={'q-fold ' + className}
    inert={open ? undefined : ''} aria-hidden={!open || undefined}>{content}</div> : content;
}

// Retain only the outgoing bar, never an interactive copy. The parent keys
// this component by topic or folder so navigation discards it immediately.
function BarContents({children}) {
  const last = useRef(null);
  useLayoutEffect(() => { if (children) last.current = children; }, [children]);
  return children || last.current;
}

export function TideBar({children}) {
  return <TideFold open={!!children} className="tide-inline-bar">
    <BarContents>{children}</BarContents>
  </TideFold>;
}
