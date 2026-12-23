import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import { CircleAlert, Pencil, RotateCw } from 'lucide-react';
import ChatMessage from './chat-message';
import FloatingActionMenu from './floating-action-menu';
import './first-turn.css';

// Carry the start time across the switch to MessagesView. A fast response
// should neither restart the animation nor have to wait for it to finish.
export function firstTurnMotion(input) {
  const box = input?.closest('.v3-composer-box');
  const home = box?.closest('.cc-empty-task');
  const heading = home?.querySelector('.cc-empty-task-heading');
  if (!heading || !box.animate || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return null;
  return {
    top: box.getBoundingClientRect().top,
    headingTop: heading.getBoundingClientRect().top - home.getBoundingClientRect().top,
    start: performance.now(),
  };
}

export function animateFirstTurn(column, motion) {
  if (!motion || !column) return;
  const elapsed = performance.now() - motion.start;
  if (elapsed >= 220) return;
  const composer = column.querySelector('.v3-composer');
  const box = composer?.querySelector('.v3-composer-box');
  const row = column.querySelector('.cc-message-anchor');
  const animations = [];
  if (box && composer.animate) {
    const offset = motion.top - box.getBoundingClientRect().top;
    animations.push(composer.animate([{ transform: `translateY(${offset}px)` }, { transform: 'none' }],
      { duration: 220, delay: -elapsed, easing: 'cubic-bezier(.2,.72,.24,1)' }));
  }
  if (row?.animate && elapsed < 200) {
    animations.push(row.animate([{ opacity: 0, transform: 'translateY(5px)' }, { opacity: 1, transform: 'none' }],
      { duration: 160, delay: 40 - elapsed, fill: 'backwards', easing: 'ease-out' }));
  }
  return () => animations.forEach(animation => animation.cancel());
}

const failureMenuGap = 10;

function FirstSendFailure({ error, onRetry, onEdit }) {
  const triggerRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [align, setAlign] = useState('start');
  const menuId = useId();

  useLayoutEffect(() => {
    const trigger = triggerRef.current;
    const row = trigger.parentElement;
    const timeline = row.closest('.v3-timeline');
    // The invisible action footer can be wider than a short message. Anchor
    // to the bubble itself and stay beside its visible part for long drafts.
    const bubble = row.querySelector('.v3-message-bubble');
    if (!bubble || !timeline) return;
    const place = () => {
      const rect = bubble.getBoundingClientRect();
      const origin = row.getBoundingClientRect();
      const bounds = timeline.getBoundingClientRect();
      const top = Math.max(rect.top, bounds.top);
      const bottom = Math.min(rect.bottom, bounds.bottom);
      // Open on the empty side if the menu would overlap a tall bubble.
      setAlign(rect.height > trigger.offsetHeight + 2 * failureMenuGap ? 'end' : 'start');
      trigger.style.left = (rect.left - origin.left) + 'px';
      trigger.style.top = ((top + bottom) / 2 - origin.top) + 'px';
      trigger.hidden = bounds.height > 0 && bottom <= top;
    };
    const reposition = () => {
      place();
      setOpen(false);
    };
    place();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(place) : null;
    observer?.observe(bubble);
    observer?.observe(timeline);
    timeline.addEventListener('scroll', reposition);
    window.addEventListener('resize', reposition);
    return () => {
      observer?.disconnect();
      timeline.removeEventListener('scroll', reposition);
      window.removeEventListener('resize', reposition);
    };
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    const dismiss = event => {
      if (!triggerRef.current?.contains(event.target) &&
          !document.getElementById(menuId)?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismiss, true);
    document.addEventListener('focusin', dismiss, true);
    return () => {
      document.removeEventListener('pointerdown', dismiss, true);
      document.removeEventListener('focusin', dismiss, true);
    };
  }, [open, menuId]);

  return (
    <>
      <span className="oc-visually-hidden" role="alert">{error} 可重新发送或编辑。</span>
      <button ref={triggerRef} type="button" className="cc-first-send-warning"
        aria-label="发送遇到问题，查看操作" aria-haspopup="menu"
        aria-expanded={open} aria-controls={open ? menuId : undefined}
        onClick={() => setOpen(value => !value)}>
        <CircleAlert size={18} aria-hidden="true" />
      </button>
      {open && <FloatingActionMenu id={menuId} anchorRef={triggerRef} align={align} gap={failureMenuGap}
        offsetX={align === 'end' ? -failureMenuGap : 0}
        onClose={() => setOpen(false)} className="cc-first-send-menu" aria-label="消息发送操作"
        aria-orientation="horizontal" aria-describedby={menuId + '-reason'}>
        <div className="cc-first-send-reason" id={menuId + '-reason'}>{error}</div>
        <button type="button" role="menuitem" onClick={onRetry}>
          <RotateCw aria-hidden="true" />重新发送
        </button>
        <button type="button" role="menuitem" onClick={onEdit}>
          <Pencil aria-hidden="true" />编辑消息
        </button>
      </FloatingActionMenu>}
    </>
  );
}

export default function FirstTurn({ turn, error, onRetry, onEdit, tide }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    ref.current.scrollTop = ref.current.scrollHeight;
  }, [turn]);
  useLayoutEffect(() => animateFirstTurn(ref.current.closest('.v3-chat-column'), turn.motion), [turn]);

  return (
    <div className="v3-timeline cc-first-turn" ref={ref} role="region" aria-label="新任务" aria-busy={!error}>
      <div className="v3-timeline-inner">
        <div className="v3-date-divider"><span>聊天记录</span></div>
        <div className="cc-message-anchor" role="group" aria-label={turn.message.content}>
          <div inert=""><ChatMessage message={turn.message} isSelf isGroup tide={tide} /></div>
          {error && <FirstSendFailure error={error} onRetry={onRetry} onEdit={onEdit} />}
        </div>
      </div>
    </div>
  );
}
