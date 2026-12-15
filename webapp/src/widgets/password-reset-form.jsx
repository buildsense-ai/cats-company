import React, { useEffect, useState } from 'react';
import { authApi } from '../auth-session';
import { credentialsError, localizedAuthError, useFormError, useVerificationCode } from '../utils/use-verification-code';

function formatResetError(message) {
  const text = String(message || '').toLowerCase();
  if (text.includes('email required')) return '请输入邮箱地址';
  if (text.includes('email and code required')) return '请输入邮箱和验证码';
  return localizedAuthError(message);
}

export default function PasswordResetForm({ defaultEmail = '', onDone, codeRequests }) {
  const [email, setEmail] = useState(defaultEmail);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [status, setStatus] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const { formRef, error, setError } = useFormError();
  const { send, sending, countdown, sent, sendError } = useVerificationCode(
    email, authApi.sendPasswordResetCode, setError, codeRequests,
  );

  useEffect(() => {
    setEmail(defaultEmail);
    setCode('');
  }, [defaultEmail]);

  const handleSubmit = async (event) => {
    event.preventDefault();
    const trimmedEmail = email.trim();
    if (submitting) return;
    setStatus('');
    const invalid = credentialsError(email, code, password);
    if (invalid) return setError(invalid);
    if (password !== confirmPassword) return setError({ field: 'confirmPassword', message: '两次输入的密码不一致' });
    setError(null);

    setSubmitting(true);
    try {
      await authApi.resetPassword({
        email: trimmedEmail,
        code: code.trim(),
        password,
      });
      setStatus('密码已重置，请使用新密码登录。');
      setCode('');
      setPassword('');
      setConfirmPassword('');
      if (onDone) onDone(trimmedEmail);
    } catch (err) {
      setError({ field: 'verificationCode', message: formatResetError(err.message) });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form ref={formRef} noValidate onSubmit={handleSubmit}>
      {(error || sendError) && <div className="oc-form-error" role="alert">{error?.message || sendError}</div>}
      <input
        className="oc-auth-input"
        type="email" name="email"
        placeholder="邮箱地址"
        aria-label="邮箱地址"
        autoComplete="email"
        value={email}
        onChange={(e) => { setEmail(e.target.value); setCode(''); setStatus(''); setError(null); }}
      />
      <div className="oc-password-reset-code-row">
        <input
          className="oc-auth-input"
          placeholder="邮箱验证码"
          aria-label="邮箱验证码"
          autoComplete="one-time-code" name="verificationCode"
          value={code}
          onChange={(e) => setCode(e.target.value)}
        />
        <button
          type="button"
          className="oc-auth-btn"
          onClick={() => { setStatus(''); send(); }}
          disabled={sending || countdown > 0}
          aria-busy={sending}
        >
          {sending ? '发送中...' : countdown > 0 ? `${countdown}秒` : (sent ? '重新发送' : '发送验证码')}
        </button>
      </div>
      <input
        className="oc-auth-input"
        type="password"
        name="newPassword" placeholder="新密码（至少6位）"
        aria-label="新密码（至少6位）"
        autoComplete="new-password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      <input
        className="oc-auth-input"
        type="password"
        name="confirmPassword" placeholder="确认新密码"
        aria-label="确认新密码"
        autoComplete="new-password"
        value={confirmPassword}
        onChange={(e) => setConfirmPassword(e.target.value)}
      />
      {!status && sent && <div className="oc-settings-secondary" role="status">如果该邮箱已注册，验证码会发送到对应邮箱。请使用最新邮件中的验证码（旧验证码将失效）。</div>}
      {status && <div className="oc-settings-secondary" role="status" style={{ marginTop: -4, marginBottom: 12 }}>{status}</div>}
      <button className="oc-auth-btn" type="submit" disabled={submitting}>
        {submitting ? '处理中...' : '重置密码'}
      </button>
    </form>
  );
}
