import { useLayoutEffect } from 'react';

// Keep the disclosure in the message for keyboard order and theme inheritance,
// but out of the timeline's scrollHeight while it follows the latest reply.
export function useExecutionPopover(open, triggerRef, detailsRef, setOpen) {
  const floating = typeof window !== 'undefined' && window.innerWidth > 768
    && typeof HTMLElement.prototype.showPopover === 'function';

  useLayoutEffect(() => {
    if (!open || !floating) return undefined;
    const trigger = triggerRef.current;
    const details = detailsRef.current;
    const column = trigger?.closest('.cc-execution-disclosure');
    const identity = trigger?.closest('.cc-execution-identity') ?? trigger;
    const timeline = column?.closest('.v3-timeline');
    if (!details || !column) return undefined;

    const place = () => {
      const anchor = trigger.getBoundingClientRect();
      const bounds = timeline?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight };
      if (window.innerWidth <= 768 || anchor.bottom <= bounds.top || anchor.top >= bounds.bottom) {
        setOpen(false);
        return;
      }
      const gap = 6;
      const below = bounds.bottom - anchor.bottom - gap * 2;
      // If the button is next to the composer, leave the name and avatar
      // visible too when opening above the row.
      const head = identity.getBoundingClientRect().top;
      const above = head - bounds.top - gap * 2;
      const flip = below < 140 && above > below;
      const width = Math.min(720, column.getBoundingClientRect().width, window.innerWidth - 16);
      Object.assign(details.style, {
        inlineSize: width + 'px',
        left: Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8)) + 'px',
        top: flip ? 'auto' : anchor.bottom + gap + 'px',
        bottom: flip ? window.innerHeight - head + gap + 'px' : 'auto',
        maxBlockSize: Math.max(0, Math.min(560, window.innerHeight * 0.58, flip ? above : below)) + 'px',
      });
    };
    const dismiss = (event) => {
      if (!trigger.contains(event.target) && !details.contains(event.target)) setOpen(false);
    };
    place();
    details.showPopover();
    const observer = new ResizeObserver(place);
    observer.observe(column);
    observer.observe(identity);
    if (timeline) observer.observe(timeline);
    timeline?.addEventListener('scroll', place);
    window.addEventListener('resize', place);
    document.addEventListener('pointerdown', dismiss, true);
    document.addEventListener('focusin', dismiss);
    return () => {
      observer.disconnect();
      timeline?.removeEventListener('scroll', place);
      window.removeEventListener('resize', place);
      document.removeEventListener('pointerdown', dismiss, true);
      document.removeEventListener('focusin', dismiss);
      if (details.matches(':popover-open')) details.hidePopover();
    };
  }, [open, floating, triggerRef, detailsRef, setOpen]);

  return floating;
}
