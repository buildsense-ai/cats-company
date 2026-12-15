import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight } from 'lucide-react';
import './guide-loupe.css';

export function centeredLoupe(cx, cy, textWidth = 0) {
  const diameter = innerHeight < 500 ? 44 : innerWidth <= 768 ? 52 : 58;
  const edge = Math.min(cx, innerWidth - cx, cy, innerHeight - cy);
  // At a viewport edge, shrink the rim rather than shifting its centre off the target.
  const size = Math.max(0, Math.min(diameter, 2 * (edge - 2)));
  const height = textWidth > 0 ? Math.min(size, 42) : size;
  const width = textWidth > 0 ? Math.max(height, Math.min(textWidth + 22, 2 * (Math.min(cx, innerWidth - cx) - 2))) : size;
  return { size: height, width, x: cx - width / 2, y: cy - height / 2, pointingRight: cx < innerWidth / 2 };
}

export function GuideLoupe({ geometry, step, inOverlay = false, moving = true }) {
  if (!geometry || geometry.size < 20) return null;
  const { size, width, x, y, pointingRight } = geometry;
  return <div aria-hidden="true" className="cc-tour-loupe" data-stop={step}
    data-right={pointingRight || undefined} data-moving={moving || undefined}
    style={{ position: inOverlay ? 'absolute' : 'fixed', width, height: size, '--cc-lens-size': size + 'px', transform: `translate3d(${x}px,${y}px,0)` }}>
    <div className="cc-tour-handle" />
    <div className="cc-tour-glass" />
  </div>;
}

// Both the lens and the measured bubble are in viewport coordinates here.
export function placeGuideBubble({ x, y, size, width: lensWidth = size }, width, height, viewportWidth, viewportHeight, keepVisible = []) {
  const margin = 10, gap = 12;
  const clamp = (n, low, high) => Math.max(low, Math.min(n, high));
  const cx = x + lensWidth / 2, cy = y + size / 2;
  const left = clamp(cx - width / 2, margin, viewportWidth - width - margin);
  const top = clamp(cy - height / 2, margin, viewportHeight - height - margin);
  const arrowX = clamp(cx - left, 12, width - 12);
  const candidates = [];
  if (y - height - gap >= margin) candidates.push({ left, top: y - height - gap, side: 'above', arrow: arrowX });
  if (x + lensWidth + gap + width <= viewportWidth - margin) {
    candidates.push({ left: x + lensWidth + gap, top, side: 'right', arrow: clamp(cy - top, 12, height - 12) });
  }
  if (!candidates.length || y + size + gap + height <= viewportHeight - margin) {
    candidates.push({ left, top: clamp(y + size + gap, margin, viewportHeight - height - margin), side: 'below', arrow: arrowX });
  }
  const overlap = candidate => keepVisible.reduce((sum, rect) => {
    const w = Math.min(candidate.left + width, rect.right) - Math.max(candidate.left, rect.left);
    const h = Math.min(candidate.top + height, rect.bottom) - Math.max(candidate.top, rect.top);
    return sum + Math.max(0, w) * Math.max(0, h);
  }, 0);
  return candidates.reduce((best, candidate) => overlap(candidate) < overlap(best) ? candidate : best);
}

function GuideBubble({ position, description, onNext, onDismiss }) {
  const bubble = useRef(null);
  const id = useId();
  const [layout, setLayout] = useState(null);
  const dialog = position.anchor.closest('[role="dialog"]');
  const usePopover = !!dialog && typeof HTMLElement.prototype.showPopover === 'function';
  useLayoutEffect(() => {
    const element = bubble.current;
    if (usePopover) element.showPopover();
    const measure = () => {
      const rect = element.getBoundingClientRect();
      const keepVisible = dialog ? Array.from(dialog.querySelectorAll('h2, h3, [role="tablist"], .cc-device-refresh, .cc-device-confirm-actions'),
        node => node.getBoundingClientRect()) : [];
      const next = placeGuideBubble({ x: position.viewportX, y: position.viewportY, size: position.size },
        rect.width, rect.height, innerWidth, innerHeight, keepVisible);
      if (dialog && !usePopover && element.offsetParent) {
        const parent = element.offsetParent;
        const origin = parent.getBoundingClientRect();
        next.left += parent.scrollLeft - origin.left - parent.clientLeft;
        next.top += parent.scrollTop - origin.top - parent.clientTop;
      }
      setLayout(next);
    };
    measure();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    observer?.observe(bubble.current);
    window.addEventListener('resize', measure);
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure); };
  }, [position, description, dialog, usePopover]);
  useLayoutEffect(() => {
    const control = position.anchor.closest('button, input, [tabindex]') || position.anchor;
    const ids = () => (control.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
    control.setAttribute('aria-describedby', [...ids(), id].join(' '));
    return () => {
      const others = ids().filter(value => value !== id);
      if (others.length) control.setAttribute('aria-describedby', others.join(' '));
      else control.removeAttribute('aria-describedby');
    };
  }, [id, position.anchor]);
  const activate = action => {
    position.anchor.closest('button, input, [tabindex]')?.focus({ preventScroll: true });
    action();
  };
  return createPortal(<div ref={bubble} role="group" aria-label="功能引导" className="cc-guide-bubble" data-side={layout?.side}
    popover={usePopover ? 'manual' : undefined}
    onClick={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()}
    onKeyDown={event => { if (event.key !== 'Tab' && event.key !== 'Escape') event.stopPropagation(); }}
    data-stop={position.step} style={{ position: dialog && !usePopover ? 'absolute' : 'fixed',
      visibility: layout ? undefined : 'hidden', left: layout?.left, top: layout?.top, '--cc-guide-arrow': (layout?.arrow || 0) + 'px' }}>
    <span id={id}>{description}</span>
    <div className="cc-guide-bubble-actions">
      {onNext && <button type="button" className="cc-guide-skip" onClick={() => activate(onDismiss)}>跳过引导</button>}
      <button type="button" className="cc-guide-primary" onClick={() => activate(onNext || onDismiss)}>
        {onNext ? <>下一步<ArrowRight size={13} aria-hidden="true" /></> : '知道了'}
      </button>
    </div>
  </div>, dialog || position.host);
}

export function AnchoredGuideLoupe({ anchorRef, target, layoutRef, selector, step, description, onNext, onDismiss }) {
  const [position, setPosition] = useState(null);
  const previousStop = useRef(step);
  useLayoutEffect(() => {
    const root = target || anchorRef?.current;
    const anchor = selector ? root?.querySelector(selector) : root;
    if (!anchor) { setPosition(null); return; }
    const overlay = anchor.closest('[role="dialog"]')?.parentElement;
    const host = overlay || document.body;
    const moving = previousStop.current !== step;
    previousStop.current = step;
    let frame = 0;
    const measure = (travel = false) => {
      const rect = anchor.getBoundingClientRect();
      const cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
      const hit = document.elementFromPoint?.(cx, cy);
      if (!rect.width || !rect.height || anchor.closest('button[aria-expanded="true"]') || cx < 0 || cy < 0 || cx >= innerWidth || cy >= innerHeight
          || (hit && hit.closest('.cc-guide-bubble')?.dataset.stop !== step && !anchor.contains(hit) && !hit.contains(anchor))) { setPosition(null); return; }
      const geometry = centeredLoupe(cx, cy);
      const viewportX = geometry.x, viewportY = geometry.y;
      if (overlay) {
        const origin = overlay.getBoundingClientRect();
        geometry.x += overlay.scrollLeft - origin.left - overlay.clientLeft;
        geometry.y += overlay.scrollTop - origin.top - overlay.clientTop;
      }
      setPosition(last => last && last.x === geometry.x && last.y === geometry.y && last.size === geometry.size
        && last.viewportX === viewportX && last.viewportY === viewportY && last.anchor === anchor
        && last.host === host && last.step === step && last.pointingRight === geometry.pointingRight
        ? last : { ...geometry, viewportX, viewportY, anchor, host, step, travel });
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; measure(); });
    };
    measure(moving);
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null;
    resize?.observe(anchor);
    if (anchor.parentElement) resize?.observe(anchor.parentElement);
    const control = anchor.closest('button, label, [role="group"]');
    if (control) resize?.observe(control);
    // A notice above the anchor can move it without resizing the control.
    const layout = layoutRef?.current;
    const changes = layout && typeof MutationObserver === 'function' ? new MutationObserver(schedule) : null;
    changes?.observe(layout, { childList: true });
    window.addEventListener('resize', schedule);
    window.addEventListener('scroll', schedule, true);
    document.addEventListener('transitionend', schedule, true);
    document.addEventListener('animationend', schedule, true);
    document.addEventListener('click', schedule, true);
    document.addEventListener('keyup', schedule, true);
    return () => {
      cancelAnimationFrame(frame);
      resize?.disconnect();
      changes?.disconnect();
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', schedule, true);
      document.removeEventListener('transitionend', schedule, true);
      document.removeEventListener('animationend', schedule, true);
      document.removeEventListener('click', schedule, true);
      document.removeEventListener('keyup', schedule, true);
    };
  }, [anchorRef, target, layoutRef, selector, step]);

  const active = position?.step === step && position.size >= 20 ? position : null;
  const anchor = active?.anchor;
  const diameter = active?.size;
  useLayoutEffect(() => {
    const icon = anchor?.matches('svg') ? anchor : anchor?.querySelector(':scope > svg:only-child');
    if (!icon) return;
    const rect = icon.getBoundingClientRect();
    const extent = Math.max(rect.width, rect.height);
    if (!extent || extent > 24) return;
    const scale = Math.min(1.5, (diameter - 4) / extent);
    if (scale <= 1) return;
    icon.style.setProperty('--cc-guide-icon-scale', String(scale));
    icon.classList.add('cc-guide-magnified-icon');
    return () => {
      icon.classList.remove('cc-guide-magnified-icon');
      icon.style.removeProperty('--cc-guide-icon-scale');
    };
  }, [anchor, diameter]);
  return active && createPortal(<>
    <GuideLoupe geometry={position} step={step} moving={position.travel} inOverlay={position.host !== document.body} />
    {description && <GuideBubble key={step} position={position} description={description} onNext={onNext} onDismiss={onDismiss} />}
  </>, position.host);
}
