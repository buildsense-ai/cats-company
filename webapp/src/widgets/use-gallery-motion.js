import { useCallback, useLayoutEffect, useRef } from 'react';

const full = { transform: 'none', clipPath: 'inset(0px)' };
const easing = 'cubic-bezier(.2,.78,.24,1)';

function thumbnailFor(trigger, id, initialId) {
  if (!trigger?.isConnected) return null;
  if (id === initialId) return trigger;
  // The same image can appear in several messages. Return to the precise
  // gallery entry in the originating conversation or workbench, never by URL.
  const scope = trigger.closest('.v3-timeline, .cc-personal-home');
  return [...(scope?.querySelectorAll('[data-gallery-item-id]') || [])]
    .find(button => button.dataset.galleryItemId === id);
}

function thumbnailFrame(button, scroller) {
  const thumb = button?.querySelector('img');
  const image = scroller?.querySelector('img');
  if (!thumb?.naturalWidth || !image?.naturalWidth || !scroller.hasAttribute('data-fit')
    || document.fullscreenElement) return null;
  const from = thumb.getBoundingClientRect();
  const to = image.getBoundingClientRect();
  if (!from.width || !from.height || !to.width || !to.height) return null;
  const x = from.left + from.width / 2, y = from.top + from.height / 2;
  if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) return null;
  // A thumbnail can be clipped by its own scroll container, even on screen.
  if (document.elementsFromPoint && !document.elementsFromPoint(x, y).some(node => button.contains(node))) return null;

  const cover = getComputedStyle(thumb).objectFit === 'cover';
  const scale = (cover ? Math.max : Math.min)(from.width / to.width, from.height / to.height);
  const dx = x - to.left - to.width / 2, dy = y - to.top - to.height / 2;
  const frame = { transform: `translate(${dx}px, ${dy}px) scale(${scale})`, clipPath: full.clipPath };
  if (cover) {
    // Workbench tiles crop the original. Reveal the edges instead of
    // distorting a landscape or portrait image to the tile's aspect ratio.
    const canvas = scroller.getBoundingClientRect();
    const top = Math.max(0, (canvas.height - from.height / scale) / 2);
    const left = Math.max(0, (canvas.width - from.width / scale) / 2);
    frame.clipPath = `inset(${top}px ${left}px)`;
  }
  return frame;
}

function motionEnabled(dialog) {
  return dialog?.animate && dialog.clientWidth && dialog.clientHeight
    && !window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
}

function stop(state) {
  state.pending = false;
  if (state.fade) state.fade.onfinish = state.fade.oncancel = null;
  state.fade?.cancel();
  state.move?.cancel();
  state.fade = state.move = null;
}

export default function useGalleryMotion(dialogRef, triggerRef, itemId, onClose) {
  const active = useRef({ initialId: itemId });
  const returnFocus = useRef(null);
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    const state = active.current;
    if (motionEnabled(dialog)) {
      state.pending = true;
      state.opened = performance.now();
      // Fade the backdrop independently so text underneath doesn't show
      // through the moving image for the whole transition.
      state.fade = dialog.animate([
        { opacity: 0, backgroundColor: 'transparent' },
        { opacity: 1, offset: .2 },
        { opacity: 1, backgroundColor: getComputedStyle(dialog).backgroundColor },
      ], { duration: 150, easing });
    }
    // A pan or wheel zoom takes over the live canvas immediately.
    const viewport = dialog.querySelector('.image-viewport');
    const interrupt = event => {
      if (!state.closing && event.detail?.reason !== 'resize') stop(state);
    };
    viewport?.addEventListener('pointerdown', interrupt);
    viewport?.addEventListener('file-annotation-viewchange', interrupt);
    window.addEventListener('resize', interrupt);
    return () => {
      stop(state);
      viewport?.removeEventListener('pointerdown', interrupt);
      viewport?.removeEventListener('file-annotation-viewchange', interrupt);
      window.removeEventListener('resize', interrupt);
    };
  }, [dialogRef]);

  useLayoutEffect(() => {
    const state = active.current;
    if (itemId !== state.initialId && !state.closing) stop(state);
  }, [itemId]);

  const ready = useCallback(image => {
    const state = active.current;
    if (!state.pending || state.closing) return;
    state.pending = false;
    // A slow download should simply replace its loading indicator.
    if (!motionEnabled(dialogRef.current) || performance.now() - state.opened > 200) return;
    const scroller = image.closest('.image-viewport-scroller');
    const from = thumbnailFrame(triggerRef?.current, scroller);
    if (from) state.move = scroller.animate([from, full], { duration: 220, easing });
  }, [dialogRef, triggerRef]);

  function close() {
    const state = active.current;
    if (state.closing) return;
    const dialog = dialogRef.current;
    const thumb = thumbnailFor(triggerRef?.current, itemId, state.initialId);
    returnFocus.current = thumb || triggerRef?.current;
    if (!motionEnabled(dialog)) return onClose();
    state.closing = true;
    const scroller = dialog.querySelector('.image-viewport-scroller');
    const { opacity, backgroundColor } = getComputedStyle(dialog);
    // Escape can interrupt the entrance. Start from the current frame.
    const current = state.move && scroller ? getComputedStyle(scroller) : null;
    const start = current?.transform && current.transform !== 'none'
      ? { transform: current.transform, clipPath: current.clipPath } : full;
    stop(state);
    const end = thumbnailFrame(thumb, scroller);
    const duration = end ? 165 : 100;
    const options = { duration, easing: 'cubic-bezier(.3,.1,.4,1)', fill: 'forwards' };
    if (end) state.move = scroller.animate([start, end], options);
    state.fade = dialog.animate(end ? [
      { opacity, backgroundColor },
      { opacity, offset: .87 },
      { opacity: 0, backgroundColor: 'transparent' },
    ] : [{ opacity }, { opacity: 0 }], options);
    state.fade.onfinish = state.fade.oncancel = onClose;
  }

  return { close, ready, returnFocus };
}
