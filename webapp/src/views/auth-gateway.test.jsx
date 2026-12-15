import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  login: vi.fn(),
  register: vi.fn(),
  request: vi.fn(),
  notify: vi.fn(),
  getToken: vi.fn(() => ''),
  isTokenExpired: vi.fn(() => false),
  setToken: vi.fn(),
  navigateBrowserPath: vi.fn(),
}));

vi.mock('../auth-session', () => ({
  authApi: {
    login: mocks.login,
    register: mocks.register,
    sendVerificationCode: vi.fn(),
  },
  getToken: mocks.getToken,
  isTokenExpired: mocks.isTokenExpired,
  request: mocks.request,
  setToken: mocks.setToken,
}));

vi.mock('../utils/auth-routes', async (importOriginal) => ({
  ...await importOriginal(),
  navigateBrowserPath: mocks.navigateBrowserPath,
}));

vi.mock('../components/auth-flow-background', () => ({
  default: () => null,
}));

vi.mock('../components/feedback-system', () => ({
  InlineFeedback: ({ children }) => <div role="alert">{children}</div>,
  useFeedback: () => ({ notify: mocks.notify }),
}));

vi.mock('../widgets/password-reset-form', () => ({
  default: () => null,
}));

import AuthGateway from './auth-gateway';

describe('AuthGateway login', () => {
  let container;
  let root;
  let storageWrite;

  beforeEach(() => {
    mocks.login.mockReset();
    mocks.register.mockReset();
    mocks.request.mockReset().mockResolvedValue({ ok: true });
    mocks.notify.mockReset();
    mocks.getToken.mockReturnValue('');
    mocks.isTokenExpired.mockReturnValue(false);
    mocks.setToken.mockReset();
    mocks.navigateBrowserPath.mockReset();
    storageWrite = null;
    sessionStorage.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    storageWrite?.mockRestore();
    sessionStorage.clear();
  });

  const setInputValue = (label, value) => {
    const input = container.querySelector(`[aria-label="${label}"]`);
    const valueSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    valueSetter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };

  const fillRegistration = () => act(async () => {
    setInputValue('邮箱地址', 'new@example.com');
    setInputValue('邮箱验证码', '123456');
    setInputValue('设置密码（至少6位）', 'secret123');
  });

  test('rejects blank signup locally and focuses the invalid field', async () => {
    await act(async () => root.render(<AuthGateway location={{ pathname: '/register' }} />));
    await act(async () => container.querySelector('button[type=submit]').click());
    expect(mocks.register).not.toHaveBeenCalled();
    expect(document.activeElement.name).toBe('email');
    expect(container.textContent).toContain('请输入邮箱地址');
  });

  test('continues a registered account through a failed automatic login without repeating registration', async () => {
    const renderPath = (pathname, transitioning) => act(async () => {
      root.render(<AuthGateway location={{ pathname }} transitioning={transitioning} />);
    });
    mocks.register.mockResolvedValue({});
    mocks.login.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ token: 'token', uid: 100, username: 'new' });
    await renderPath('/register');
    await fillRegistration();
    await act(async () => setInputValue('套餐邀请码（可选）', 'plan'));
    await act(async () => container.querySelector('button[type=submit]').click());
    expect(mocks.navigateBrowserPath).toHaveBeenCalledWith('/login', { replace: true });
    await renderPath('/login');
    expect(container.textContent).toContain('注册成功');
    expect(container.querySelector('[name=username]').value).toBe('new@example.com');
    expect(document.activeElement.name).toBe('password');
    expect(document.activeElement.value).toBe('');
    await act(async () => setInputValue('密码', 'secret123'));
    await act(async () => container.querySelector('button[type=submit]').click());
    expect(mocks.register).toHaveBeenCalledTimes(1);
    expect(mocks.request).toHaveBeenCalledTimes(1);
    expect(mocks.navigateBrowserPath).toHaveBeenLastCalledWith('/onboarding/name', { replace: true });
    await renderPath('/onboarding/name', true);
    expect(container.querySelector('form')).toBeNull();
  });

  test('establishes a valid session when the profile cache cannot be written', async () => {
    storageWrite = vi.spyOn(globalThis.sessionStorage, 'setItem')
      .mockImplementation((key) => {
        if (key === 'oc_user') throw new Error('storage quota exceeded');
      });
    mocks.login.mockResolvedValue({ token: 'session-token', uid: 42, username: 'cats' });

    await act(async () => {
      root.render(<AuthGateway location={{ pathname: '/login', search: '', hash: '' }} />);
    });

    await act(async () => {
      container.querySelector('form')?.dispatchEvent(new Event('submit', {
        bubbles: true,
        cancelable: true,
      }));
      await Promise.resolve();
    });

    expect(storageWrite).toHaveBeenCalledWith('oc_user', expect.any(String));
    expect(mocks.setToken).toHaveBeenCalledWith('session-token');
    expect(mocks.navigateBrowserPath).toHaveBeenCalledWith('/', { replace: true });
    expect(container.querySelector('[role="alert"]')).toBeFalsy();
  });

  test.each([
    ['', null],
    ['  Plan-123  ', 'success'],
    ['expired-code', 'error'],
  ])('enters name onboarding after signup with package code %j (%s)', async (invite, result) => {
    mocks.register.mockResolvedValue({});
    if (result === 'error') mocks.request.mockRejectedValueOnce(new Error('invite code could not be redeemed'));
    mocks.login.mockResolvedValue({
      token: 'session-token',
      uid: 42,
      username: 'new-user',
      email: 'new@example.com',
      created_at: '2026-09-20T08:30:00Z',
    });

    await act(async () => {
      root.render(<AuthGateway location={{ pathname: '/register', search: '', hash: '' }} />);
    });

    await act(async () => {
      setInputValue('邮箱地址', 'new@example.com');
      setInputValue('邮箱验证码', '123456');
      setInputValue('设置密码（至少6位）', 'secret123');
      setInputValue('套餐邀请码（可选）', invite);
    });
    await act(async () => {
      container.querySelector('form').dispatchEvent(new Event('submit', {
        bubbles: true,
        cancelable: true,
      }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.register).toHaveBeenCalledWith({
      email: 'new@example.com',
      password: 'secret123',
      code: '123456',
    });
    if (invite) {
      expect(mocks.request).toHaveBeenCalledExactlyOnceWith(
        'POST',
        '/api/relay/invite/redeem',
        { code: invite.trim() },
        expect.objectContaining({ authToken: 'session-token' }),
      );
      expect(mocks.request.mock.invocationCallOrder[0]).toBeGreaterThan(mocks.login.mock.invocationCallOrder[0]);
      expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ tone: result }));
    } else {
      expect(mocks.request).not.toHaveBeenCalled();
    }
    if (result === 'error') {
      expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({
        title: '账号已注册，套餐兑换失败',
        message: expect.stringContaining('可在「套餐与权益」中重试'),
      }));
    }
    expect(mocks.setToken).toHaveBeenCalledWith('session-token');
    expect(mocks.navigateBrowserPath).toHaveBeenCalledWith('/onboarding/name', { replace: true });
    expect(JSON.parse(sessionStorage.getItem('oc_user'))).toMatchObject({
      uid: 42,
      created_at: '2026-09-20T08:30:00Z',
    });
  });

  test.each([
    ['?referral=FRIEND%2B123', undefined, 'FRIEND+123'],
    ['', '  Manual-123  ', 'Manual-123'],
    ['?referral=FRIEND%2B123', '  ', undefined],
  ])('sends the optional referral from %j and an editable input %j', async (search, edit, code) => {
    mocks.register.mockResolvedValue({});
    mocks.login.mockResolvedValue({ token: 'session-token', uid: 42, username: 'new-user' });
    const renderPath = (pathname) => act(async () => {
      root.render(<AuthGateway location={{ pathname, search, hash: '' }} />);
    });

    await renderPath(search ? '/' : '/register');
    const referralInput = () => container.querySelector('input[name="referralCode"]');
    expect(referralInput().value).toBe(search ? 'FRIEND+123' : '');
    const benefits = container.querySelector('#registration-referral-benefits');
    expect(benefits.textContent).toBe(search
      ? '好友邀请你试用 CatsCo，享 3 天 DeepSeek Flash 和 400 积分。'
      : '使用好友邀请码注册，可获得 3 天 DeepSeek Flash 试用，含 400 试用积分。');
    expect(Boolean(benefits.compareDocumentPosition(referralInput()) & Node.DOCUMENT_POSITION_FOLLOWING))
      .toBe(Boolean(search));
    expect(container.textContent).not.toContain('再领取 400 积分');
    if (search) expect(mocks.navigateBrowserPath).toHaveBeenCalledWith(`/register${search}`, { replace: true });
    if (edit !== undefined) {
      await act(async () => setInputValue('好友邀请码（可选）', edit));
    }

    const loginLink = container.querySelector('a[href^="/login"]');
    expect(loginLink.getAttribute('href')).toBe(`/login${search}`);
    await act(async () => loginLink.click());
    expect(mocks.navigateBrowserPath).toHaveBeenCalledWith(`/login${search}`);
    await renderPath('/login');
    expect(referralInput()).toBeNull();
    expect(container.querySelector('a[href^="/register"]').getAttribute('href')).toBe(`/register${search}`);
    expect(container.querySelector('a[href^="/reset-password"]').getAttribute('href')).toBe(`/reset-password${search}`);
    await renderPath('/reset-password');
    expect(container.querySelector('a[href^="/login"]').getAttribute('href')).toBe(`/login${search}`);
    await renderPath('/register');
    expect(referralInput().value).toBe(edit ?? 'FRIEND+123');
    await fillRegistration();

    await act(async () => {
      container.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(mocks.register).toHaveBeenCalledExactlyOnceWith({
      email: 'new@example.com', password: 'secret123', code: '123456', ...(code ? { referral_code: code } : {}),
    });
    expect(mocks.request).not.toHaveBeenCalled();
    expect(mocks.navigateBrowserPath).toHaveBeenLastCalledWith('/onboarding/name', { replace: true });
  });

  test('lets the visitor clear an unavailable referral and retry signup', async () => {
    mocks.register.mockRejectedValueOnce(new Error('invalid or unavailable referral code')).mockResolvedValueOnce({});
    mocks.login.mockResolvedValue({ token: 'session-token', uid: 42, username: 'new-user' });
    await act(async () => {
      root.render(<AuthGateway location={{ pathname: '/register', search: '?referral=USED' }} />);
    });
    const submit = () => act(async () => {
      container.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await fillRegistration();
    await submit();
    expect(container.querySelector('[role="alert"]').textContent).toContain('好友邀请码无效或已使用');
    expect(mocks.login).not.toHaveBeenCalled();
    await act(async () => setInputValue('好友邀请码（可选）', ''));
    await submit();
    expect(mocks.register).toHaveBeenLastCalledWith({ email: 'new@example.com', password: 'secret123', code: '123456' });
    expect(mocks.navigateBrowserPath).toHaveBeenCalledWith('/onboarding/name', { replace: true });
  });
});
