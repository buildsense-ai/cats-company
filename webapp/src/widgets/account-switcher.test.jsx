import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { getToken, setToken, tokenMatchesAccount } from '../auth-session';
import { consumeAccountSwitch, otherAccounts, prepareAccountSwitch } from '../utils/account-sessions';
import { readStoredUserProfile, writeStoredUserProfile } from '../utils/user-profile';
import { api } from '../api';
import AccountSwitcher from './account-switcher';

vi.mock('../api', async () => ({
  ...await import('../auth-session'),
  api: { getMe: vi.fn() },
  resolveMediaURL: url => url,
}));

const one = { uid: 1, username: 'first', token: 'first-login' };
const two = { uid: 2, username: 'second', token: 'second-login' };
const beforeSwitch = vi.fn();
const navigate = vi.fn();
const close = vi.fn();
let root;
let container;
const button = label => container.querySelector('[aria-label="' + label + '"]');
const select = () => button('切换到 first').click();

beforeEach(async () => {
  vi.resetAllMocks();
  sessionStorage.clear();
  localStorage.clear();
  setToken(two.token);
  // Simulate the preceding page leaving one as the saved secondary account.
  sessionStorage.setItem('oc_token', one.token);
  writeStoredUserProfile(one);
  const stage = prepareAccountSwitch(one, one.token, two);
  history.replaceState(null, '', stage.url);
  expect(consumeAccountSwitch(one.token, tokenMatchesAccount)).toBe(two.token);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<AccountSwitcher user={two} beforeSwitch={beforeSwitch}
    onClose={close} navigate={navigate} />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  container.remove();
  setToken(null);
  sessionStorage.clear();
  localStorage.clear();
});

test('a double click validates only the intended account and waits for draft and notification cleanup', async () => {
  let release;
  beforeSwitch.mockImplementation(() => new Promise(resolve => { release = resolve; }));
  api.getMe.mockResolvedValue(one);
  await act(async () => { select(); select(); });
  expect(api.getMe).toHaveBeenCalledExactlyOnceWith({ authToken: one.token, signal: expect.any(AbortSignal) });
  expect(beforeSwitch).toHaveBeenCalledOnce();
  expect(navigate).not.toHaveBeenCalled();
  await act(async () => release());
  expect(navigate).toHaveBeenCalledOnce();
  expect(getToken()).toBe(two.token);
  expect(readStoredUserProfile().uid).toBe(two.uid);
});

test('failed verification keeps the account available and a mismatched identity cannot replace it', async () => {
  api.getMe.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ uid: 3 });
  await act(async () => select());
  expect(container.textContent).toContain('请检查网络');
  await act(async () => select());
  expect(container.textContent).toContain('不匹配');
  expect(otherAccounts(two.uid)).toHaveLength(1);
  expect(beforeSwitch).not.toHaveBeenCalled();
  expect(navigate).not.toHaveBeenCalled();
  expect(getToken()).toBe(two.token);
});

test('an expired secondary account opens its own login form and Escape returns to the account list', async () => {
  api.getMe.mockRejectedValueOnce({ status: 401 });
  await act(async () => select());
  expect(container.querySelector('h3').textContent).toBe('重新登录');
  expect(container.querySelector('[name=username]').value).toBe('first');
  expect(document.activeElement.name).toBe('password');
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
  expect(button('切换到 first')).toBeTruthy();
  expect(getToken()).toBe(two.token);
  expect(navigate).not.toHaveBeenCalled();
});

test('a stalled server cannot keep the dialog busy or commit after timeout', async () => {
  vi.useFakeTimers();
  let resolveProfile;
  api.getMe.mockImplementation(() => new Promise(resolve => { resolveProfile = resolve; }));
  await act(async () => select());
  await act(async () => vi.advanceTimersByTimeAsync(15000));
  expect(api.getMe.mock.calls[0][0].signal.aborted).toBe(true);
  expect(button('切换到 first').disabled).toBe(false);
  await act(async () => resolveProfile(one));
  expect(navigate).not.toHaveBeenCalled();
});

test('a cancelled navigation discards the handoff and lets the user switch again', async () => {
  api.getMe.mockResolvedValue(one);
  navigate.mockImplementationOnce((url, controller) => controller.abort());
  await act(async () => select());
  expect(readStoredUserProfile().uid).toBe(two.uid);
  expect(sessionStorage.getItem('cc.switchAccount.v1')).toBeNull();
  expect(beforeSwitch.mock.calls[0][1].aborted).toBe(true);
  expect(button('切换到 first').disabled).toBe(false);
  await act(async () => select());
  expect(navigate).toHaveBeenCalledTimes(2);
});

test('logout during verification invalidates the pending response', async () => {
  let resolveProfile;
  api.getMe.mockImplementation(() => new Promise(resolve => { resolveProfile = resolve; }));
  await act(async () => select());
  setToken(null);
  await act(async () => resolveProfile(one));
  expect(beforeSwitch).not.toHaveBeenCalled();
  expect(navigate).not.toHaveBeenCalled();
  expect(getToken()).toBeNull();
});
