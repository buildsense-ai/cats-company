import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { authApi, AUTH_REQUEST_TIMEOUT_MS } from '../auth-session';
import { InlineFeedback } from '../components/feedback-system';
import t from '../i18n';
import { useFormError } from '../utils/use-verification-code';
import { normalizeUserProfile } from '../utils/user-profile';
import { formatAuthError, PasswordField } from './auth-gateway';

export default function AddAccountForm({ onAuthenticated, onCancel, busy = false, error, initialLogin = '' }) {
  const [username, setUsername] = useState(initialLogin);
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const request = useRef(null);
  const { formRef, error: fieldError, setError } = useFormError();
  const pending = busy || submitting;
  const message = fieldError?.message || (!pending && (error?.message || error));

  useEffect(() => {
    const fields = formRef.current.elements;
    (fields.username.value ? fields.password : fields.username).focus({ preventScroll: true });
  }, [formRef]);

  useLayoutEffect(() => () => request.current?.abort(), []);

  function cancel() {
    request.current?.abort();
    request.current = null;
    setSubmitting(false);
    onCancel();
  }

  async function handleSubmit(event) {
    event.preventDefault();
    if (pending || request.current) return;
    const account = username.trim();
    if (!account) return setError({ field: 'username', message: '请输入用户名或邮箱' });
    if (!password) return setError({ field: 'password', message: '请输入密码' });

    const controller = new AbortController();
    request.current = controller;
    // Cover a stalled response body as well as the initial fetch.
    const deadline = setTimeout(() => {
      if (request.current !== controller) return;
      controller.abort();
      request.current = null;
      setSubmitting(false);
      setError({ field: 'password', message: '登录超时，请重试。' });
    }, AUTH_REQUEST_TIMEOUT_MS);
    controller.signal.addEventListener('abort', () => clearTimeout(deadline), { once: true });
    setError(null);
    setSubmitting(true);
    try {
      const result = await authApi.login({ account, password }, { authToken: null, signal: controller.signal });
      clearTimeout(deadline);
      if (controller.signal.aborted) return;
      if (!result?.token || !normalizeUserProfile(result)) throw new Error('登录响应缺少有效的用户资料');
      await onAuthenticated(result);
    } catch (err) {
      if (controller.signal.aborted) return;
      const message = formatAuthError(err.message);
      setError({ field: /密码/.test(message) ? 'password' : 'username', message });
    } finally {
      clearTimeout(deadline);
      if (!controller.signal.aborted) {
        request.current = null;
        setSubmitting(false);
      }
    }
  }

  return (
    <form ref={formRef} className="cc-add-account-form" noValidate onSubmit={handleSubmit} onChange={() => setError(null)}>
      {message && <InlineFeedback tone="error" className="oc-auth-feedback">{message}</InlineFeedback>}
      <fieldset disabled={pending} style={{ minWidth: 0, margin: 0, padding: 0, border: 0 }}>
        <input
          className="oc-auth-input"
          type="text"
          name="username"
          placeholder="用户名或邮箱"
          aria-label="用户名或邮箱"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          value={username}
          onChange={(event) => setUsername(event.target.value)}
        />
        <PasswordField
          name="password"
          placeholder={t('password')}
          autoComplete="current-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
      </fieldset>
      <div className="cc-confirm-actions">
        <button type="button" className="oc-btn oc-btn-default" disabled={busy} onClick={cancel}>{t('cancel')}</button>
        <button type="submit" className="oc-btn oc-btn-primary" disabled={pending} aria-busy={pending}>
          {busy ? '切换中…' : submitting ? '登录中…' : '登录并切换'}
        </button>
      </div>
    </form>
  );
}
