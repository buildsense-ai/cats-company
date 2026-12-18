import { useEffect, useRef } from 'react';

// Keep the pointer preview independent of list re-renders and native drag images.
export function useTaskPointer(enabled) {
  const pending = useRef(null);
  useEffect(() => () => pending.current?.(), [enabled]);

  function begin(event, { label, start, hover, finish }) {
    if (event.button !== 0 || !event.isPrimary || event.pointerType === 'touch' ||
      event.target.closest('.cc-sidebar-row-trailing,button:not(.cc-sidebar-row-main),input,a')) return;
    pending.current?.();
    const { clientX: x, clientY: y, pointerId, currentTarget: row } = event;
    const sidebar = row.closest('.v3-sidebar');
    const controller = new AbortController();
    const options = { capture:true, signal:controller.signal };
    let ghost, target, frame;
    let px = x, py = y;
    function hit() {
      const el = document.elementFromPoint(px, py);
      const dest = el?.closest('[data-tide-zone]');
      if (dest && sidebar.contains(dest)) return dest;
      const bin = sidebar.querySelector('.tide-recent[data-tide-zone]');
      const rect = bin?.getBoundingClientRect();
      if (rect && px >= rect.left - 10 && px <= rect.right + 10 &&
          py >= rect.top - 8 && py <= rect.bottom + 10) return bin;
      return null;
    }
    function track() {
      const dest = hit();
      if (dest !== target) {
        target = dest;
        hover(dest?.dataset.tideZone);
        ghost.dataset.over = dest?.dataset.tideZone ?? '';
      }
      const scroller = document.elementFromPoint(px, py)?.closest('.q-recent-scroll,.cc-project-contents');
      if (scroller && sidebar.contains(scroller)) {
        const rect = scroller.getBoundingClientRect();
        if (py < rect.top + 24) scroller.scrollTop -= 6;
        else if (py > rect.bottom - 24) scroller.scrollTop += 6;
      }
      frame = requestAnimationFrame(track);
    }
    function move(e) {
      if (e.pointerId !== pointerId) return;
      px = e.clientX;
      py = e.clientY;
      if (!ghost) {
        if (Math.hypot(px - x, py - y) < 5) return;
        start();
        ghost = document.createElement('div');
        ghost.className = 'q-task-flight';
        ghost.setAttribute('aria-hidden','true');
        const title = document.createElement('span');
        title.textContent = label;
        ghost.append(title);
        document.body.append(ghost);
        sidebar.dataset.carrying = 'true';
        frame = requestAnimationFrame(track);
      }
      ghost.style.transform = 'translate3d(' + Math.min(px + 12, innerWidth - ghost.offsetWidth - 6) +
        'px,' + (py > innerHeight - 95 ? py - 70 : py + 10) + 'px,0)';
    }
    function stop(e) {
      if (e?.pointerId != null && e.pointerId !== pointerId) return;
      controller.abort();
      pending.current = null;
      if (!ghost) return;
      cancelAnimationFrame(frame);
      delete sidebar.dataset.carrying;
      const released = e?.type === 'pointerup';
      if (released) {
        px = e.clientX;
        py = e.clientY;
      }
      const dest = released && hit();
      const rect = (dest || row).getBoundingClientRect();
      const blockClick = event => { event.preventDefault(); event.stopImmediatePropagation(); };
      window.addEventListener('click', blockClick, true);
      setTimeout(() => window.removeEventListener('click', blockClick, true), 0);
      if (ghost.animate && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        const dx = rect.left + (rect.width - ghost.offsetWidth) / 2;
        const dy = rect.top + (rect.height - ghost.offsetHeight) / 2;
        ghost.animate([{ transform:ghost.style.transform, opacity:1 },
          { transform:'translate(' + dx + 'px,' + dy + 'px) scale(' + (dest ? .25 : .95) + ')', opacity:0 }],
          {duration:190,easing:'ease-out',fill:'forwards'}).finished.then(() => ghost.remove(), () => ghost.remove());
      } else ghost.remove();
      finish(dest ? dest.dataset.tideZone : undefined);
    }
    pending.current = stop;
    window.addEventListener('pointermove', move, options);
    window.addEventListener('pointerup', stop, options);
    window.addEventListener('pointercancel', stop, options);
    window.addEventListener('blur', stop, options);
    window.addEventListener('keydown', e => { if (e.key === 'Escape') stop(); }, options);
  }
  return { begin, pending };
}
