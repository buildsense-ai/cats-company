import React, { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

// Position outside scroll containers so showing the menu never grows the content.
export default function FloatingActionMenu({
  anchorRef, onClose, align = 'end', gap = 4, offsetX = 0, className = '', children, ...props
}) {
  const menuRef = useRef(null);
  const initialFocusAppliedRef = useRef(false);
  const [position, setPosition] = useState(null);
  useLayoutEffect(() => {
    const trigger = anchorRef.current;
    const menu = menuRef.current;
    if (!trigger || !menu) return undefined;
    const updatePosition = () => {
      const rect = trigger.getBoundingClientRect();
      const menuRect = menu.getBoundingClientRect();
      const gutter = 8;
      const width = Math.min(Math.max(172, menuRect.width), window.innerWidth - gutter * 2);
      const height = Math.max(44, menu.scrollHeight || menuRect.height);
      const below = window.innerHeight - rect.bottom - gutter - gap;
      const above = rect.top - gutter - gap;
      const opensAbove = height > below && above > below;
      const maxHeight = Math.min(window.innerHeight - gutter * 2,
        Math.max(44, Math.floor(opensAbove ? above : below)));
      const renderedHeight = Math.min(height, maxHeight);
      const preferredTop = opensAbove ? rect.top - gap - renderedHeight : rect.bottom + gap;
      const preferredLeft = (align === 'start' ? rect.left : rect.right - width) + offsetX;
      setPosition({
        position: 'fixed', width, maxHeight, overflowY: 'auto', visibility: 'visible',
        left: Math.max(gutter, Math.min(preferredLeft, window.innerWidth - width - gutter)),
        top: Math.max(gutter, Math.min(preferredTop, window.innerHeight - gutter - renderedHeight)),
      });
      menu.dataset.placement = opensAbove ? 'top' : 'bottom';
    };
    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [anchorRef, align, gap, offsetX]);

  useLayoutEffect(() => {
    // A hidden positioning pass cannot receive focus in real browsers. Wait for
    // the visible style to commit, and never re-focus when scrolling repositions it.
    if (!position || initialFocusAppliedRef.current) return;
    initialFocusAppliedRef.current = true;
    menuRef.current?.querySelector('[role="menuitem"]:not(:disabled)')?.focus({ preventScroll: true });
  }, [position]);

  return createPortal(
    <div
      {...props}
      className={`v3-friend-action-menu cc-sidebar-floating-menu ${className}`}
      role="menu"
      ref={menuRef}
      style={position || { position: 'fixed', top: 0, left: 0, width: 172, visibility: 'hidden' }}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        const horizontal = props['aria-orientation'] === 'horizontal';
        const previous = event.key === 'ArrowUp' || (horizontal && event.key === 'ArrowLeft');
        const forward = event.key === 'ArrowDown' || (horizontal && event.key === 'ArrowRight');
        if (!previous && !forward && !['Home', 'End', 'Escape', 'Tab'].includes(event.key)) return;
        event.stopPropagation();
        if (event.key === 'Escape' || event.key === 'Tab') {
          event.preventDefault();
          onClose();
          anchorRef.current?.focus({ preventScroll: true });
          return;
        }
        event.preventDefault();
        const items = Array.from(menuRef.current?.querySelectorAll('[role="menuitem"]:not(:disabled)') || []);
        const current = items.indexOf(document.activeElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
          : previous ? (current <= 0 ? items.length - 1 : current - 1)
            : (current + 1) % items.length;
        items[next]?.focus();
      }}
    >
      {children}
    </div>, document.body,
  );
}
