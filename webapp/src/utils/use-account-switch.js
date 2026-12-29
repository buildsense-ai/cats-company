import { useLayoutEffect, useRef, useState } from 'react';
import { api, getAuthRevision, getToken, isCurrentAuthSession } from '../api';
import { tokenMatchesAccount } from '../auth-session';
import { normalizeUserProfile } from './user-profile';
import { prepareAccountSwitch, savedAccountToken } from './account-sessions';

function replacePage(url, controller) {
  if (!window.navigation?.navigate) {
    window.location.replace(url);
    return;
  }
  // A native "stay on page" decision cancels the navigation before commit.
  // Unlock the form immediately instead of waiting for the network timeout.
  const result = window.navigation.navigate(url, { history: 'replace' });
  Promise.all([result.committed, result.finished]).catch(() => controller.abort());
}

// The account list and the full sign-in dialog use the same validated handoff.
export default function useAccountSwitch({ user, beforeSwitch, onLogin, navigate = replacePage }) {
  const operation = useRef(null);
  const [session] = useState(() => ({ token: getToken(), revision: getAuthRevision() }));
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState('');
  useLayoutEffect(() => () => operation.current?.abort(), []);

  function reset() {
    operation.current?.abort();
    operation.current = null;
    setBusy(null);
    setError('');
  }

  async function switchTo(account, login = null) {
    if (operation.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    const current = () => !signal.aborted && isCurrentAuthSession(session.token, session.revision);
    operation.current = controller;
    setBusy({ uid: account.uid });
    setError('');
    let pending;
    const timer = setTimeout(() => controller.abort(), 15000);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      pending?.cancel();
      if (operation.current === controller) {
        operation.current = null;
        setBusy(null);
        setError('切换未完成，请重试。');
      }
    }, { once: true });
    try {
      const token = login ? account.token : savedAccountToken(user.uid, account.uid);
      let profile = normalizeUserProfile(account);
      if (!login) {
        if (!tokenMatchesAccount(token, account.uid)) {
          onLogin(account);
          return;
        }
        try {
          profile = normalizeUserProfile(await api.getMe({ authToken: token, signal }));
        } catch (err) {
          if (!current()) return;
          if ([401, 403, 404].includes(err.status)) onLogin(account);
          else setError('暂时无法验证账号，请检查网络后重试。');
          return;
        }
      }
      if (!current()) return;
      const expected = login ? login.uid : account.uid;
      if (!tokenMatchesAccount(token, profile?.uid) || (expected && String(profile.uid) !== String(expected))) {
        setError('账号信息不匹配，请重新登录。');
        return;
      }
      if (!tokenMatchesAccount(session.token, user.uid)) {
        setError('当前账号登录已失效，请重新登录。');
        return;
      }
      pending = prepareAccountSwitch(user, session.token, { ...profile, token });
      setBusy({ uid: profile.uid, leaving: true });
      await beforeSwitch(session, signal);
      if (!current()) {
        pending.cancel();
        return;
      }
      // The new document consumes the handoff. If navigation is cancelled,
      // keep the current account and let the user try again.
      navigate(pending.url, controller);
      return;
    } catch (err) {
      if (pending) controller.abort();
      else if (current()) setError(err.message || '切换失败，请稍后重试。');
      pending = null;
    } finally {
      if (!pending || !current()) {
        clearTimeout(timer);
        if (operation.current === controller) {
          operation.current = null;
          setBusy(null);
        }
      }
    }
  }

  return { busy, error, setError, switchTo, reset };
}
