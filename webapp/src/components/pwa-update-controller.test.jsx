import React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const pwaRegistrationMocks = vi.hoisted(() => {
  const state = {
    refreshListener: null,
    updateServiceWorker: vi.fn(),
  };
  return {
    state,
    getPwaUpdateServiceWorker: vi.fn(() => state.updateServiceWorker),
    subscribeToPwaUpdateNotice: vi.fn((listener) => {
      state.refreshListener = listener;
      return () => {
        if (state.refreshListener === listener) state.refreshListener = null;
      };
    }),
  };
});

vi.mock('../pwa-registration', () => ({
  getPwaUpdateServiceWorker: pwaRegistrationMocks.getPwaUpdateServiceWorker,
  subscribeToPwaUpdateNotice: pwaRegistrationMocks.subscribeToPwaUpdateNotice,
}));

import PwaUpdateController from './pwa-update-controller';

let container;
let root;

beforeEach(() => {
  pwaRegistrationMocks.state.refreshListener = null;
  pwaRegistrationMocks.state.updateServiceWorker.mockClear();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

test('offers every app entry a user-controlled service worker update', () => {
  act(() => {
    root.render(<PwaUpdateController />);
  });

  expect(container.textContent).toBe('');
  act(() => pwaRegistrationMocks.state.refreshListener());
  const notice = container.querySelector('[aria-label="应用更新"]');
  expect(notice.querySelector('strong').textContent).toBe('发现新版本');
  act(() => notice.click());
  expect(pwaRegistrationMocks.state.updateServiceWorker).not.toHaveBeenCalled();

  expect(notice.querySelectorAll('button')).toHaveLength(1);
  const updateButton = notice.querySelector('button');
  expect(updateButton.textContent).toBe('立即更新');
  expect(updateButton.title).toContain('重新加载页面');

  act(() => {
    updateButton.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });

  expect(pwaRegistrationMocks.state.updateServiceWorker).toHaveBeenCalledWith(true);
});

function showTimedNotice() {
  vi.useFakeTimers();
  act(() => root.render(<PwaUpdateController />));
  act(() => pwaRegistrationMocks.state.refreshListener());
  return container.querySelector('[aria-label="应用更新"]');
}

function advance(ms) {
  act(() => vi.advanceTimersByTime(ms));
}

test('dismisses the prompt after five seconds without applying the update', () => {
  expect(document.body.classList.contains('cc-pwa-update-visible')).toBe(false);
  const notice = showTimedNotice();
  expect(document.body.classList.contains('cc-pwa-update-visible')).toBe(true);
  advance(4999);
  expect(notice.isConnected).toBe(true);
  advance(1);
  expect(container.textContent).toBe('');
  expect(document.body.classList.contains('cc-pwa-update-visible')).toBe(false);
  expect(pwaRegistrationMocks.state.updateServiceWorker).not.toHaveBeenCalled();

  act(() => pwaRegistrationMocks.state.refreshListener());
  advance(4999);
  expect(container.querySelectorAll('[aria-label="应用更新"]')).toHaveLength(1);
  act(() => root.render(null));
  expect(document.body.classList.contains('cc-pwa-update-visible')).toBe(false);
});

test('only resumes the remaining time once both hover and keyboard focus leave', () => {
  const notice = showTimedNotice();
  const button = notice.querySelector('button');
  advance(3000);
  act(() => notice.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
  advance(6000);
  expect(notice.isConnected).toBe(true);
  act(() => button.focus());
  act(() => notice.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })));
  advance(6000);
  expect(notice.isConnected).toBe(true);
  act(() => button.blur());
  advance(1999);
  expect(notice.isConnected).toBe(true);
  advance(1);
  expect(notice.isConnected).toBe(false);
});

test('does not use up the prompt time while the tab is hidden', () => {
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  const notice = showTimedNotice();
  advance(6000);
  hidden.mockReturnValue(false);
  act(() => document.dispatchEvent(new Event('visibilitychange')));
  advance(4999);
  expect(notice.isConnected).toBe(true);
  advance(1);
  expect(notice.isConnected).toBe(false);
});
