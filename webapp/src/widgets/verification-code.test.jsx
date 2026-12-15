import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Simulate } from 'react-dom/test-utils';

vi.mock('../auth-session', () => ({
  authApi: { resetPassword: vi.fn(), sendVerificationCode: vi.fn(), sendPasswordResetCode: vi.fn() },
  getToken: vi.fn(),
  isTokenExpired: vi.fn(),
  setToken: vi.fn(),
}));
vi.mock('../components/auth-flow-background', () => ({ default: () => null }));

import { authApi } from '../auth-session';
import { AuthView } from '../views/auth-gateway';
import PasswordResetForm from './password-reset-form';

describe.each([
  ['registration', () => <AuthView mode="register" />, 'sendVerificationCode'],
  ['password reset', () => <PasswordResetForm />, 'sendPasswordResetCode'],
])('%s verification request', (_, renderForm, apiName) => {
  let root;
  let container;

  beforeEach(() => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
    authApi[apiName].mockReset();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it('keeps delayed confirmations and retry deadlines scoped to the recipient', async () => {
    let finish;
    authApi[apiName].mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await act(async () => root.render(renderForm()));
    const email = container.querySelector('input[type="email"]');
    const setEmail = value => act(async () => Simulate.change(email, { target: { value } }));
    await setEmail('first@example.com');
    const button = [...container.querySelectorAll('button')].find(node => node.textContent === '发送验证码');
    await act(async () => Simulate.click(button));
    await setEmail('second@example.com');
    await act(async () => finish({}));
    expect(button.disabled).toBe(false);
    expect(container.textContent).not.toContain('最新邮件');
    await setEmail('FIRST@example.com');
    expect(button.disabled).toBe(true);
    expect(container.textContent).toContain('最新邮件');
  });

  it('locks immediately, blocks repeat requests, and restores sending after an error', async () => {
    let reject;
    authApi[apiName].mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
    await act(async () => root.render(renderForm()));
    const email = container.querySelector('input[type="email"]');
    await act(async () => Simulate.change(email, { target: { value: 'review@example.com' } }));
    const button = [...container.querySelectorAll('button')].find((node) => node.textContent === '发送验证码');
    await act(async () => {
      Simulate.click(button);
      Simulate.click(button);
    });
    expect(authApi[apiName]).toHaveBeenCalledOnce();
    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe('发送中...');
    expect(button.getAttribute('aria-busy')).toBe('true');
    await act(async () => reject(new Error('请求暂时失败')));
    expect(container.textContent).toContain('请求暂时失败');
    expect(button.disabled).toBe(false);
    expect(button.textContent).toBe('发送验证码');
    authApi[apiName].mockResolvedValueOnce({});
    await act(async () => Simulate.click(button));
    expect(authApi[apiName]).toHaveBeenCalledTimes(2);
    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe('60秒');
    expect(container.textContent).not.toContain('请求暂时失败');
  });

  it('waits the server retry window instead of the default countdown after a 429', async () => {
    const limited = new Error('操作太频繁，请稍后再试');
    limited.status = 429;
    limited.data = { error: '操作太频繁，请稍后再试', retry_after_seconds: 200 };
    authApi[apiName].mockRejectedValueOnce(limited);
    await act(async () => root.render(renderForm()));
    const email = container.querySelector('input[type="email"]');
    await act(async () => Simulate.change(email, { target: { value: 'review@example.com' } }));
    const button = [...container.querySelectorAll('button')].find((node) => node.textContent === '发送验证码');
    await act(async () => {
      Simulate.click(button);
    });
    await act(async () => {});
    expect(container.textContent).toContain('操作太频繁');
    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe('200秒');
  });
});

it('returns from a successful password reset with just the verified email and focuses a blank password', async () => {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    const render = mode => act(async () => root.render(<AuthView mode={mode} onLogin={vi.fn().mockRejectedValue(new Error('password mismatch'))} />));
    const enter = (name, value) => act(async () => Simulate.change(container.querySelector('[name="' + name + '"]'), { target: { value } }));
    await render('login');
    await enter('password', 'wrongpassword');
    await act(async () => Simulate.submit(container.querySelector('form')));
    expect(container.textContent).toContain('密码错误');
    await render('reset');
    await enter('email', 'verified@example.com');
    await enter('verificationCode', '123456');
    await enter('newPassword', 'newpassword');
    await enter('confirmPassword', 'newpassword');
    await act(async () => Simulate.submit(container.querySelector('form')));
    await render('login');
    expect(container.querySelector('[name="username"]').value).toBe('verified@example.com');
    expect(document.activeElement.name).toBe('password');
    expect(document.activeElement.value).toBe('');
    expect(container.textContent).not.toContain('密码错误');
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
