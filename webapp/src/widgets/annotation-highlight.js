import { useSyncExternalStore } from 'react';

// One link per preview. Hovering a card or a marker updates only the two ends,
// without publishing new draft summaries through the full conversation view.
export function createAnnotationHighlight() {
  const listeners = new Set();
  const active = { hover: null, focus: null };
  let latest;
  const snapshot = () => active[latest]?.id ?? active.focus?.id ?? active.hover?.id;
  const change = (key, owner, id) => {
    if (id == null && active[key]?.owner !== owner) return;
    const before = snapshot();
    active[key] = id == null ? null : { owner, id };
    if (id != null) latest = key;
    if (snapshot() !== before) listeners.forEach(listener => listener());
  };
  return {
    snapshot,
    hover: (owner, id) => change('hover', owner, id),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    handlers(id, owner) {
      return {
        onMouseEnter: event => change('hover', owner ?? event.currentTarget, id),
        onMouseLeave: event => change('hover', owner ?? event.currentTarget),
        onFocus: event => change('focus', owner ?? event.currentTarget, id),
        onBlur: event => change('focus', owner ?? event.currentTarget),
      };
    },
    clear(owner) {
      change('focus', owner);
      change('hover', owner);
    },
  };
}

const noop = () => undefined;
const noSubscription = () => noop;

export function useAnnotationHighlight(link) {
  return useSyncExternalStore(link?.subscribe || noSubscription, link?.snapshot || noop);
}
