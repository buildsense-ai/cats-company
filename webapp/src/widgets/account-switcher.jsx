import React, { useLayoutEffect, useRef, useState } from 'react';
import { Check, Plus, X } from 'lucide-react';
import Avatar from './avatar';
import AddAccountForm from '../views/add-account-form';
import { api, getAuthRevision, getToken, isCurrentAuthSession } from '../api';
import { tokenMatchesAccount } from '../auth-session';
import { InlineFeedback } from '../components/feedback-system';
import { normalizeUserProfile } from '../utils/user-profile';
import useDialogBehavior from '../utils/use-dialog-behavior';
import {
  forgetAccount, otherAccounts, prepareAccountSwitch, savedAccountToken,
} from '../utils/account-sessions';
import '../css/account-switcher.css';

const nameOf = account => account.display_name || account.username || '用户 ' + account.uid;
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

function Identity({ account }) {
  const name = nameOf(account);
  return (
    <>
      <Avatar name={name} src={account.avatar_url} size={36} identityFallback />
      <span className="cc-account-identity">
        <strong>{name}</strong>
        <span>{account.username ? '@' + account.username : 'ID ' + account.uid}</span>
      </span>
    </>
  );
}

export default function AccountSwitcher({ user, returnFocusRef, onClose, beforeSwitch, navigate = replacePage }) {
  const dialogRef = useRef(null);
  const operation = useRef(null);
  const [session] = useState(() => ({ token: getToken(), revision: getAuthRevision() }));
  const [accounts, setAccounts] = useState(() => otherAccounts(user.uid));
  const [login, setLogin] = useState(null);
  const [removing, setRemoving] = useState(null);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState('');
  const title = removing ? '移除账号' : login ? (login.uid ? '重新登录' : '添加账号') : '切换账号';

  function reset() {
    operation.current?.abort();
    operation.current = null;
    setBusy(null);
    setLogin(null);
    setRemoving(null);
    setError('');
  }

  function close() {
    if (busy?.leaving) return;
    if (removing || login) reset();
    else onClose();
  }

  useDialogBehavior(dialogRef, { onClose: close, returnFocusRef, initialFocus: 'heading' });
  useLayoutEffect(() => () => operation.current?.abort(), []);
  useLayoutEffect(() => {
    if (!login) dialogRef.current?.querySelector('h3')?.focus({ preventScroll: true });
  }, [login, removing]);

  async function switchTo(account, fromLogin = false) {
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
      const token = fromLogin ? account.token : savedAccountToken(user.uid, account.uid);
      let profile = normalizeUserProfile(account);
      if (!fromLogin) {
        if (!tokenMatchesAccount(token, account.uid)) {
          setLogin(account);
          return;
        }
        try {
          profile = normalizeUserProfile(await api.getMe({ authToken: token, signal }));
        } catch (err) {
          if (!current()) return;
          if ([401, 403, 404].includes(err.status)) setLogin(account);
          else setError('暂时无法验证账号，请检查网络后重试。');
          return;
        }
      }
      if (!current()) return;
      const expected = fromLogin ? login?.uid : account.uid;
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

  function remove() {
    try {
      forgetAccount(user.uid, removing.uid);
      setAccounts(otherAccounts(user.uid));
      reset();
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div className="oc-modal-overlay" onClick={close}>
      <section className="oc-modal cc-account-switcher cc-settings-secondary-surface" ref={dialogRef}
        tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="cc-switch-title"
        onClick={event => event.stopPropagation()}>
        <header className="oc-modal-header cc-settings-secondary-header">
          <h3 id="cc-switch-title" className="cc-dialog-reading-focus" tabIndex={-1}>{title}</h3>
          <button type="button" aria-label="关闭" disabled={busy?.leaving} onClick={onClose}><X aria-hidden="true" /></button>
        </header>
        <div className="oc-modal-body">
          {login ? (
            <AddAccountForm initialLogin={login.username} onAuthenticated={result => switchTo(result, true)}
              error={error} busy={Boolean(busy)} onCancel={reset} />
          ) : removing ? (
            <>
              <div className="cc-account-row"><Identity account={removing} /></div>
              <p>移除后需重新登录，账号和数据都会保留。</p>
              <div className="cc-confirm-actions">
                <button type="button" className="oc-btn oc-btn-default" onClick={reset}>取消</button>
                <button type="button" className="oc-btn oc-btn-primary" onClick={remove}>移除</button>
              </div>
            </>
          ) : (
            <>
              <div className="cc-account-row">
                <Identity account={user} />
                <span className="cc-account-current"><Check size={15} aria-hidden="true" />当前账号</span>
              </div>
              {accounts.map(account => (
                <div className="cc-account-row" key={account.uid}>
                  <button type="button" className="cc-account-select" aria-label={'切换到 ' + nameOf(account)}
                    disabled={Boolean(busy)} onClick={() => switchTo(account)}>
                    <Identity account={account} />
                    {busy?.uid === account.uid
                      ? <span role="status">切换中…</span>
                      : <span className="cc-account-action">切换</span>}
                  </button>
                  <button type="button" className="cc-account-forget" aria-label={'移除 ' + nameOf(account)}
                    title="移除账号" disabled={Boolean(busy)} onClick={() => { setError(''); setRemoving(account); }}>
                    移除
                  </button>
                </div>
              ))}
              <button type="button" className="cc-account-add" disabled={Boolean(busy)}
                onClick={() => { setError(''); setLogin({}); }}>
                <Plus size={18} aria-hidden="true" />添加账号
              </button>
              <p>其他账号仅保留在当前标签页，退出登录后清除。</p>
            </>
          )}
          {!login && error && <InlineFeedback tone="error">{error}</InlineFeedback>}
        </div>
      </section>
    </div>
  );
}
