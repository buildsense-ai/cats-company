import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, GripHorizontal } from 'lucide-react';
import PreviewComposerToolbar from './preview-composer-toolbar';

const INSET = 16;
const EDGE = { x: 1, y: 1 };
const clamp = value => Math.max(0, Math.min(1, value));
const TEXT_DRAG_HOLD = 140;

export default function ArtifactReviewDock({
  minimized, onMinimize, onRestore, historyOpen, onToggleHistory, history, replyStatus, latestMessage, children,
}) {
  const dockRef = useRef(null);
  const historyId = useId();
  const historyRef = useRef(null);
  const followHistory = useRef(true);
  const dragRef = useRef(null);
  const suppressClick = useRef(false);
  const [position, setPosition] = useState(EDGE);
  const [dragging, setDragging] = useState(false);
  const { x, y } = position;

  useLayoutEffect(() => {
    if (!historyOpen) followHistory.current = true;
    const panel = historyRef.current;
    if (historyOpen && followHistory.current && panel) panel.scrollTop = panel.scrollHeight;
  }, [historyOpen, latestMessage]);

  useLayoutEffect(() => {
    const dock = dockRef.current;
    if (minimized || !historyOpen) return undefined;
    const workspace = dock.parentElement;
    const measure = () => {
      const bounds = workspace.getBoundingClientRect();
      const panel = dock.getBoundingClientRect();
      const room = y > .5 ? panel.top - bounds.top : bounds.bottom - panel.bottom;
      dock.style.setProperty('--cc-app-review-history-room', `${Math.max(0, room - INSET)}px`);
    };
    measure();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    observer?.observe(workspace);
    observer?.observe(dock);
    return () => observer?.disconnect();
  }, [historyOpen, minimized, y]);

  const startDrag = event => {
    suppressClick.current = false;
    const target = event.target;
    const header = target.closest('.cc-app-composer-toolbar');
    const control = target.closest('button, input, textarea');
    if (event.button !== 0 || event.isPrimary === false
      || (!header && event.pointerType !== 'mouse')
      || target.closest('.cc-app-review-history')
      || (!minimized && control && !target.closest('textarea'))) return;
    const dock = dockRef.current;
    const bounds = dock.parentElement.getBoundingClientRect();
    const size = dock.getBoundingClientRect();
    dragRef.current = {
      id: event.pointerId, x: event.clientX, y: event.clientY, start: position,
      startedAt: performance.now(), textSelection: Boolean(target.closest('textarea')?.value),
      width: Math.max(1, bounds.width - size.width - 2 * INSET),
      height: Math.max(1, bounds.height - size.height - 2 * INSET),
    };
    const captureTarget = control || event.currentTarget;
    dragRef.current.captureTarget = captureTarget;
    captureTarget.setPointerCapture?.(event.pointerId);
  };
  const move = event => {
    const drag = dragRef.current;
    if (drag?.id !== event.pointerId) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 5) return;
    if (!drag.moved && drag.textSelection && performance.now() - drag.startedAt < TEXT_DRAG_HOLD) {
      dragRef.current = null;
      drag.captureTarget.releasePointerCapture?.(event.pointerId);
      return;
    }
    if (!drag.moved && historyOpen) onToggleHistory();
    if (!drag.moved) window.getSelection()?.removeAllRanges();
    if (event.cancelable) event.preventDefault();
    drag.moved = true;
    setDragging(true);
    setPosition({ x: clamp(drag.start.x + dx / drag.width), y: clamp(drag.start.y + dy / drag.height) });
  };
  const end = event => {
    const drag = dragRef.current;
    if (drag?.id !== event.pointerId) return;
    dragRef.current = null;
    suppressClick.current = Boolean(drag.moved);
    setDragging(false);
    if (event.type === 'pointercancel') setPosition(drag.start);
  };
  const moveWithKeys = event => {
    if (event.altKey || event.target.closest('button')) return;
    const { key } = event;
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(key)) return;
    event.preventDefault();
    setPosition(current => ({
      x: key === 'ArrowLeft' ? Math.max(0, Math.ceil(current.x * 2 - 1) / 2)
        : key === 'ArrowRight' ? Math.min(1, Math.floor(current.x * 2 + 1) / 2) : current.x,
      y: key === 'ArrowUp' ? 0 : key === 'ArrowDown' ? 1 : current.y,
    }));
  };
  return <section ref={dockRef} className="cc-app-review-dock" aria-label="应用批注输入栏"
    data-minimized={minimized || undefined} data-dragging={dragging || undefined} data-history-open={historyOpen || undefined}
    data-reply-status={replyStatus || undefined}
    data-status-placement={x > .5 ? 'left' : 'right'}
    data-history-placement={y > .5 ? 'above' : 'below'}
    onPointerDown={startDrag} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
    onClickCapture={event => {
      if (!event.detail || !suppressClick.current) return;
      event.stopPropagation();
      event.preventDefault();
      suppressClick.current = false;
    }}
    onKeyDown={event => {
      if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (!minimized && event.altKey && event.key === 'ArrowUp') {
        event.preventDefault();
        if (!historyOpen) onToggleHistory();
      } else if (event.key === 'Escape' && historyOpen) {
        event.preventDefault();
        onToggleHistory();
      }
    }}
    onDoubleClick={event => {
      if (!event.target.closest('button, a, .cc-app-review-history') && !minimized && !suppressClick.current) onToggleHistory();
    }}
    style={{
      left: `calc(${x * 100}% + ${(1 - 2 * x) * INSET}px)`,
      top: `calc(${y * 100}% + ${(1 - 2 * y) * INSET}px)`,
      transform: `translate(${-x * 100}%, ${-y * 100}%)`,
    }}>
    <PreviewComposerToolbar minimized={minimized} onMinimize={onMinimize} onRestore={() => {
      onRestore();
      requestAnimationFrame(() => dockRef.current?.querySelector('.v3-composer-input')?.focus({ preventScroll: true }));
    }}
      title="按住拖动 · 方向键切换停靠位置 · 双击查看批注记录"
      onKeyDown={moveWithKeys}>
      <span className="cc-app-composer-title"><GripHorizontal size={15} aria-hidden="true" />批注</span>
      <button type="button" className="cc-app-review-history-toggle" aria-expanded={historyOpen}
        aria-controls={historyId} onClick={onToggleHistory}>
        批注记录<ChevronDown size={14} aria-hidden="true" />
        {!minimized && <span className="cc-app-review-reply-status" role="status">{replyStatus}</span>}
      </button>
    </PreviewComposerToolbar>
    {minimized && replyStatus && <button type="button" className="cc-app-review-minimized-status" onClick={() => {
      onRestore();
      if (!historyOpen) onToggleHistory();
    }}>{replyStatus}</button>}
    <div hidden={minimized}>{children}</div>
    <div ref={historyRef} id={historyId} className="cc-app-review-history" hidden={minimized || !historyOpen}
      onScroll={event => {
        const panel = event.currentTarget;
        followHistory.current = panel.scrollHeight - panel.clientHeight - panel.scrollTop < 24;
      }}>
      {historyOpen && history}
    </div>
  </section>;
}
