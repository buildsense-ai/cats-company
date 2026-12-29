import React, { useLayoutEffect, useRef, useState } from 'react';
import { Check, Plus, X } from 'lucide-react';
import Avatar from './avatar';
import AddAccountForm from '../views/add-account-form';
import useAccountSwitch from '../utils/use-account-switch';
import { InlineFeedback } from '../components/feedback-system';
import useDialogBehavior from '../utils/use-dialog-behavior';
import { forgetAccount, otherAccounts } from '../utils/account-sessions';
import '../css/account-switcher.css';

const nameOf = account => account.display_name || account.username || '用户 ' + account.uid;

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

export default function AccountSwitcher({ user, returnFocusRef, onClose, beforeSwitch, navigate, initialLogin = null }) {
  const dialogRef = useRef(null);
  const [accounts, setAccounts] = useState(() => otherAccounts(user.uid));
  const [login, setLogin] = useState(initialLogin);
  const [removing, setRemoving] = useState(null);
  const { busy, error, setError, switchTo, reset: resetSwitch } = useAccountSwitch({ user, beforeSwitch, onLogin: setLogin, navigate });
  const title = removing ? '移除账号' : login ? (login.uid ? '重新登录' : '添加账号') : '切换账号';

  function reset() {
    resetSwitch();
    setLogin(null);
    setRemoving(null);
  }

  function close() {
    if (busy?.leaving) return;
    if (removing || (login && !initialLogin)) reset();
    else onClose();
  }

  useDialogBehavior(dialogRef, { onClose: close, returnFocusRef, initialFocus: 'heading' });
  useLayoutEffect(() => {
    if (!login) dialogRef.current?.querySelector('h3')?.focus({ preventScroll: true });
  }, [login, removing]);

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
            <AddAccountForm initialLogin={login.username} onAuthenticated={result => switchTo(result, login)}
              error={error} busy={Boolean(busy)} onCancel={initialLogin ? close : reset} />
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
                    title="移除账号" disabled={Boolean(busy)} onClick={() => { resetSwitch(); setRemoving(account); }}>
                    移除
                  </button>
                </div>
              ))}
              <button type="button" className="cc-account-add" disabled={Boolean(busy)}
                onClick={() => { resetSwitch(); setLogin({}); }}>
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
