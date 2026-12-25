import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { useChristmasPreference } from './preference';

const key = 'catsco_christmas';
const container = document.createElement('div');
let root;

function Control() {
  const [enabled, change] = useChristmasPreference();
  return <button onClick={() => change(!enabled)}>{enabled ? 'on' : 'off'}</button>;
}

async function mount() {
  if (root) await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(<Control />));
}

afterEach(async () => {
  await act(async () => root.unmount());
  root = null;
  vi.restoreAllMocks();
  localStorage.removeItem(key);
  sessionStorage.removeItem(key);
});

it('defaults on without writing, then keeps an explicit opt-out until manually re-enabled', async () => {
  await mount();
  expect(container.textContent).toBe('on');
  expect(localStorage.getItem(key)).toBeNull();
  await act(async () => container.firstChild.click());
  expect(localStorage.getItem(key)).toBe('0');
  await mount();
  expect(container.textContent).toBe('off');
  await act(async () => container.firstChild.click());
  expect(localStorage.getItem(key)).toBe('1');
  await mount();
  expect(container.textContent).toBe('on');
});

it('respects existing opt-outs and syncs only explicit changes from other tabs', async () => {
  localStorage.setItem(key, '0');
  await mount();
  expect(container.textContent).toBe('off');
  for (const [name, value, expected] of [['catsco_theme', '1', 'off'], [key, '1', 'on'], [key, '0', 'off']]) {
    await act(async () => {
      if (name === key) localStorage.setItem(name, value);
      window.dispatchEvent(new StorageEvent('storage', {key: name, newValue: value, storageArea: localStorage}));
    });
    expect(container.textContent).toBe(expected);
  }
});

it('remembers the choice in the session when local storage writes fail', async () => {
  await mount();
  const original = Storage.prototype.setItem;
  const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (name, value) {
    if (this === localStorage) throw new Error('Storage full');
    return original.call(this, name, value);
  });
  await act(async () => container.firstChild.click());
  await mount();
  expect(container.textContent).toBe('off');
  spy.mockRestore();
  await act(async () => container.firstChild.click());
  expect(localStorage.getItem(key)).toBe('1');
  expect(sessionStorage.getItem(key)).toBeNull();
});
