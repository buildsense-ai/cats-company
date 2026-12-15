import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Simulate } from 'react-dom/test-utils';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { authApi, setToken } from '../auth-session';
import AddAccountForm from './add-account-form';

vi.mock('../auth-session', () => ({ authApi: { login: vi.fn() }, setToken: vi.fn(), AUTH_REQUEST_TIMEOUT_MS: 15000 }));

describe('AddAccountForm', () => {
  const result = { token: 'new', uid: 2, username: 'second', display_name: '另一个账号' };
  const onAuthenticated = vi.fn();
  const onCancel = vi.fn();
  let root;
  let container;
  const render = (props) => act(async () => {
    root.render(<AddAccountForm onAuthenticated={onAuthenticated} onCancel={onCancel} {...props} />);
  });
  const find = (selector) => container.querySelector(selector);
  const enter = (name, value) => act(async () => Simulate.change(find('[name=' + name + ']'), { target: { value } }));
  const submit = () => act(async () => find('button[type=submit]').click());

  beforeEach(() => {
    vi.resetAllMocks();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    vi.useRealTimers();
    await act(async () => root.unmount());
    container.remove();
  });

  test('logs in separately and hands the full response to the switcher without establishing a session', async () => {
    authApi.login.mockResolvedValueOnce(result);
    await render();
    expect(document.activeElement.name).toBe('username');
    expect(find('a')).toBeNull();
    await enter('username', ' second@example.com ');
    await enter('password', ' secret ');
    await act(async () => find('[aria-label="显示密码"]').click());
    expect(find('[name=password]').type).toBe('text');
    await submit();
    expect(authApi.login).toHaveBeenCalledWith(
      { account: 'second@example.com', password: ' secret ' },
      { authToken: null, signal: expect.any(AbortSignal) },
    );
    expect(onAuthenticated).toHaveBeenCalledWith(result);
    expect(setToken).not.toHaveBeenCalled();
  });

  test('focuses the missing or rejected password and allows a retry without losing the account', async () => {
    authApi.login.mockRejectedValueOnce(new Error('password mismatch')).mockResolvedValueOnce(result);
    await render({ initialLogin: 'second' });
    expect(document.activeElement.name).toBe('password');
    await submit();
    expect(find('[role=alert]').textContent).toContain('请输入密码');
    expect(authApi.login).not.toHaveBeenCalled();
    await enter('password', 'wrong');
    await submit();
    expect(find('[role=alert]').textContent).toContain('密码错误');
    expect(document.activeElement.name).toBe('password');
    expect(find('[name=username]').value).toBe('second');
    await enter('password', 'correct');
    expect(find('[role=alert]')).toBeNull();
    await submit();
    expect(onAuthenticated).toHaveBeenCalledOnce();
  });

  test('rejects a login response without an account identity before handing it off', async () => {
    authApi.login.mockResolvedValueOnce({ token: 'incomplete' });
    await render({ initialLogin: 'second' });
    await enter('password', 'secret');
    await submit();
    expect(find('[role=alert]').textContent).toContain('登录响应缺少有效的用户资料');
    expect(onAuthenticated).not.toHaveBeenCalled();
  });

  test.each(['cancel', 'unmount'])('aborts pending login on %s and ignores a late response', async (action) => {
    let finish;
    authApi.login.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await render({ initialLogin: 'second' });
    await enter('password', 'secret');
    await act(async () => {
      Simulate.submit(find('form'));
      Simulate.submit(find('form'));
    });
    expect(authApi.login).toHaveBeenCalledOnce();
    expect(find('button[type=submit]').disabled).toBe(true);
    if (action === 'cancel') {
      await act(async () => find('.oc-btn-default').click());
      expect(onCancel).toHaveBeenCalledOnce();
    } else {
      await act(async () => root.render(null));
    }
    expect(authApi.login.mock.calls[0][1].signal.aborted).toBe(true);
    await act(async () => finish(result));
    expect(onAuthenticated).not.toHaveBeenCalled();
  });

  test('a stalled login unlocks the form and ignores a late successful response', async () => {
    vi.useFakeTimers();
    let finish;
    authApi.login.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await render({ initialLogin: 'second' });
    await enter('password', 'secret');
    await submit();
    await act(async () => vi.advanceTimersByTimeAsync(15000));
    expect(find('[role=alert]').textContent).toContain('登录超时');
    expect(find('button[type=submit]').disabled).toBe(false);
    await act(async () => finish(result));
    expect(onAuthenticated).not.toHaveBeenCalled();
  });

  test('locks the form during the switch and displays a failure reported by the parent', async () => {
    await render({ busy: true });
    expect(find('button[type=submit]').disabled).toBe(true);
    expect(find('.oc-btn-default').disabled).toBe(true);
    await render({ error: '切换失败，请重试' });
    expect(find('[role=alert]').textContent).toBe('切换失败，请重试');
    expect(find('button[type=submit]').disabled).toBe(false);
  });
});
