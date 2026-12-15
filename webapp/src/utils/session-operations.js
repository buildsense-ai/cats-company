import { useSyncExternalStore } from 'react';

// A dialog can unmount while a write is pending. Keep the operation in this
// tab's authenticated session and discard late responses after account changes.
let operations = new Map();
const listeners = new Set();
function publish(next) {
  operations = next;
  listeners.forEach(listener => listener());
}

if (typeof window !== 'undefined') {
  window.addEventListener('cc:auth-changed', () => publish(new Map()));
}

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSessionOperations() {
  return useSyncExternalStore(subscribe, () => operations);
}

export function saveDraft(key, draft) {
  const next = new Map(operations);
  if (draft) next.set(key, draft);
  else next.delete(key);
  publish(next);
}

export function beginOperation(key, details = {}) {
  if (operations.get(key)?.pending || operations.get(key)?.reviewed) return null;
  const entry = { ...details, pending: true };
  publish(new Map(operations).set(key, entry));
  return (result) => {
    if (operations.get(key) !== entry) return false;
    const next = new Map(operations);
    if (result) next.set(key, result);
    else next.delete(key);
    publish(next);
    return true;
  };
}
