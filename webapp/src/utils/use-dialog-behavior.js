import { useLayoutEffect, useRef } from 'react';

const dialogStack = [];
const isolationOwners = { inert: new WeakMap(), 'aria-hidden': new WeakMap() };
const FOCUSABLE = 'a[href],button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex]:not([tabindex="-1"])';

function visible(element) {
  if (element.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
  for (let node = element; node instanceof HTMLElement; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
  }
  return true;
}

function containsFocus(dialog, target) {
  if (dialog.contains(target)) return true;
  // A select/menu can live in a body portal while still belonging to this dialog.
  return [...dialog.querySelectorAll('[aria-controls]')].some((control) => (
    control.getAttribute('aria-controls').split(/\s+/).some((id) => document.getElementById(id)?.contains(target))
  ));
}

export function restoreDialogFocus(opener, returnFocusRef) {
  // Nested dialogs return to their live opener. Account-menu items unmount
  // when selected, so fall back to the stable account trigger in that case.
  const target = [opener, returnFocusRef?.current].find((element) => (
    element instanceof HTMLElement && element !== document.body
    && element.isConnected && !element.matches(':disabled') && visible(element)
  ));
  target?.focus({ preventScroll: true });
}

function isolateBackground(dialog, attribute) {
  const isolated = [];
  const owners = isolationOwners[attribute];
  for (let branch = dialog; branch.parentElement; branch = branch.parentElement) {
    [...branch.parentElement.children].forEach((sibling) => {
      if (sibling === branch || !(sibling instanceof HTMLElement)
        || ['SCRIPT', 'STYLE', 'LINK'].includes(sibling.tagName)) return;
      const record = owners.get(sibling) || { count: 0, original: sibling.getAttribute(attribute) };
      record.count += 1;
      owners.set(sibling, record);
      sibling.setAttribute(attribute, attribute === 'inert' ? '' : 'true');
      isolated.push(sibling);
    });
    if (branch.parentElement === document.body) break;
  }
  return () => isolated.forEach((element) => {
    const record = owners.get(element);
    if (!record || --record.count > 0) return;
    if (record.original === null) element.removeAttribute(attribute);
    else element.setAttribute(attribute, record.original);
    owners.delete(element);
  });
}

// Shared behavior only: callers keep their existing dialog markup and visual styles.
export default function useDialogBehavior(dialogRef, {
  onClose, initialFocusRef, initialFocus = 'control', returnFocusRef, open = true, fullBackdrop = false,
} = {}) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return undefined;
    const opener = document.activeElement;
    const token = {};
    dialogStack.push(token);
    const isTopmost = () => dialogStack.at(-1) === token;
    const focusables = () => [...dialog.querySelectorAll(FOCUSABLE)].filter(visible).sort((left, right) => (
      left.compareDocumentPosition(right) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
    ));
    const focusFirst = () => (initialFocusRef?.current
      || (initialFocus === 'heading' ? dialog.querySelector('.cc-dialog-reading-focus') : null)
      || focusables()[0] || dialog).focus({ preventScroll: true });
    focusFirst();
    // A full-screen pointer shield plus the focus trap below already isolate
    // input. Hide siblings from AT after moving focus out of the opener, without
    // forcing an inert style recalculation across a long conversation.
    const releaseBackground = isolateBackground(dialog, fullBackdrop ? 'aria-hidden' : 'inert');

    const handleFocus = (event) => {
      if (isTopmost() && !containsFocus(dialog, event.target)) focusFirst();
    };
    const handleKey = (event) => {
      if (!isTopmost() || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        closeRef.current?.();
      } else if (event.key === 'Tab') {
        const nodes = focusables();
        const active = document.activeElement;
        if (!nodes.length) {
          event.preventDefault();
          dialog.focus();
        } else if (!containsFocus(dialog, active)
          || (initialFocus === 'heading' && active?.matches('.cc-dialog-reading-focus'))
          || (!event.shiftKey && active === nodes.at(-1))
          || (event.shiftKey && active === nodes[0])) {
          event.preventDefault();
          (event.shiftKey ? nodes.at(-1) : nodes[0]).focus();
        }
      }
    };
    document.addEventListener('focusin', handleFocus);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('focusin', handleFocus);
      document.removeEventListener('keydown', handleKey);
      dialogStack.splice(dialogStack.indexOf(token), 1);
      releaseBackground();
      restoreDialogFocus(opener, returnFocusRef);
    };
  }, [dialogRef, initialFocusRef, initialFocus, returnFocusRef, open, fullBackdrop]);
}
