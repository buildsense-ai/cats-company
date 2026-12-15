import { useEffect, useRef, useState } from 'react';
import { isValidEmailFormat } from './email-format';
import { formatSharedAuthError } from './auth-error';

export function emailError(email) {
  if (!email.trim()) return '请输入邮箱地址';
  if (!isValidEmailFormat(email)) return '请输入有效的邮箱地址（请检查域名拼写，如 qq.com）';
  return '';
}

export function credentialsError(email, code, password) {
  const error = emailError(email);
  if (error) return { field: 'email', message: error };
  if (!code.trim()) return { field: 'verificationCode', message: '请输入邮箱验证码' };
  if (password.trim().length < 6) return { field: 'newPassword', message: '密码至少 6 位' };
  return null;
}

export function localizedAuthError(message) {
  return formatSharedAuthError(message) || (/[\u4e00-\u9fff]/.test(message) ? message : '操作失败，请稍后再试');
}

export function useFormError() {
  const formRef = useRef(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (!error) return;
    const form = formRef.current;
    const input = form?.elements.namedItem(error.field);
    input?.focus({ preventScroll: true });
    (form?.querySelector('[role="alert"]') || input)?.scrollIntoView?.({ block: 'center' });
  }, [error]);
  return { formRef, error, setError };
}

// An in-flight send and its retry deadline belong to one address and purpose.
// Keep them in memory only, so navigating between forms does not reset a timer.
export function useVerificationCode(email, request, setError, cache) {
  const localCache = useRef(new Map());
  const entries = cache || localCache.current;
  const key = email.trim().toLowerCase();
  const [revision, refresh] = useState(0);
  const entry = entries.get(key);
  const countdown = Math.max(0, Math.ceil(((entry?.deadline || 0) - Date.now()) / 1000));
  useEffect(() => {
    if (!countdown && !entry?.pending) return;
    const timeout = setTimeout(() => refresh(value => value + 1), 1000);
    return () => clearTimeout(timeout);
  }, [countdown, revision, entry?.pending]);

  const send = async () => {
    const current = entries.get(key);
    if (current?.pending || current?.deadline > Date.now()) return;
    const message = emailError(email);
    if (message) {
      setError({ field: 'email', message });
      return;
    }
    setError(null);
    entries.set(key, { pending: true });
    refresh(value => value + 1);
    try {
      await request(email.trim());
      entries.set(key, { sent: true, deadline: Date.now() + 60000 });
    } catch (err) {
      const seconds = err.status === 429 ? Math.ceil(Number(err.data?.retry_after_seconds)) : 0;
      entries.set(key, {
        error: localizedAuthError(err.message),
        deadline: Date.now() + Math.min(Math.max(seconds || 0, 0), 600) * 1000,
      });
    } finally {
      refresh(value => value + 1);
    }
  };
  return { send, sending: !!entry?.pending, sent: !!entry?.sent, countdown, sendError: entry?.error };
}
