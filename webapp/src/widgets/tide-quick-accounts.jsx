import React, { useEffect, useId, useState } from 'react';
import { ArrowRightLeft, Check, Plus } from 'lucide-react';
import { api, getAuthRevision, getToken, isCurrentAuthSession } from '../api';
import { tokenMatchesAccount } from '../auth-session';
import { otherAccounts, savedAccountToken } from '../utils/account-sessions';
import { excludedTasks } from '../utils/task-visibility';
import useAccountSwitch from '../utils/use-account-switch';
import Avatar from './avatar';

const validCount = n => Number.isSafeInteger(n) && n >= 0;

function Counts({ running, completed }) {
  return <span className="tide-task-counts" data-running={running > 0}>
    <span>执行中 <b>{running}</b></span><span>已完成 <b>{completed}</b></span>
  </span>;
}

// The active account already receives live status updates from the sidebar.
function LiveCounts({ activity }) {
  const [now, setNow] = useState(Date.now);
  const live = activity.running.filter(expiry => !expiry || expiry > Math.max(now, Date.now()));
  const next = live.reduce((min, expiry) => Math.min(min, expiry || Infinity), Infinity);
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(2147483647, Math.max(0, next - Date.now()) + 25));
    return () => clearTimeout(timer);
  }, [next, now]);
  return <Counts running={live.length} completed={activity.tasks.length}/>;
}

function RemoteCounts({ owner, uid }) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const session = getToken();
    const revision = getAuthRevision();
    const accountToken = () => uid === owner ? session : savedAccountToken(owner, uid);
    const authToken = accountToken();
    const current = () => !signal.aborted && isCurrentAuthSession(session, revision) && accountToken() === authToken;
    let timer;
    async function refresh() {
      if (!current()) return;
      if (!tokenMatchesAccount(authToken, uid)) {
        setResult('需重新登录');
        return;
      }
      if (!document.hidden) {
        try {
          const data = await api.getTaskCounts(excludedTasks(uid), { authToken, signal, timeoutMs: 8000 });
          if (!current()) return;
          if (String(data?.uid) !== String(uid) || !validCount(data.running) || !validCount(data.completed)) {
            setResult('任务数暂不可用');
            return;
          }
          setResult({ running: data.running, completed: data.completed });
        } catch (error) {
          if (!current()) return;
          if ([401, 403].includes(error.status)) {
            setResult('需重新登录');
            return;
          }
          setResult('任务数暂不可用');
        }
      }
      timer = setTimeout(refresh, 30000);
    }
    refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [owner, uid]);
  return result && typeof result === 'object' ? <Counts {...result}/> :
    <span className="tide-task-counts">{result || '正在读取任务…'}</span>;
}

export function AccountTaskCounts({ owner, account, activity }) {
  return account.uid === owner && activity?.uid === owner
    ? <LiveCounts activity={activity}/>
    : <RemoteCounts owner={owner} uid={account.uid}/>;
}

export function TideQuickAccounts({ user, activity, beforeSwitch, onLogin, onManage, close, compact, disabled, dirty }) {
  const [accounts] = useState(() => otherAccounts(user.uid));
  const listId = useId();
  const login = account => { close(); onLogin(account); };
  const { busy, error, switchTo } = useAccountSwitch({ user, beforeSwitch, onLogin: login });
  const locked = disabled || Boolean(busy);
  return <div className="tide-quick-accounts" role="group" aria-label="切换账号">
    <div className="tide-quick-heading">
      <strong>{accounts.length ? '切换账号' : '我的账号'}</strong>
      <button type="button" disabled={locked} onClick={() => login({})}><Plus size={14}/>添加账号</button>
      {!compact && accounts.length > 0 && <button type="button" disabled={locked}
        onClick={() => { close(); onManage(); }}>管理</button>}
    </div>
    <div className="tide-quick-list">
      {(compact ? [user, ...accounts] : accounts).map(account => {
        const current = account.uid === user.uid;
        const name = account.display_name || account.username || '用户';
        const Row = current ? 'div' : 'button';
        return <Row key={account.uid} className="tide-quick-row" aria-current={current || undefined}
          {...(!current && { type: 'button', disabled: locked, onClick: () => switchTo(account),
            'aria-label': '切换到 ' + name + '，UID ' + account.uid,
            'aria-describedby': listId + '-' + account.uid })}>
          <Avatar name={name} src={account.avatar_url} size={compact ? 32 : 38} identityFallback/>
          <span className="tide-quick-identity">
            <span className="tide-quick-name"><strong title={name}>{name}</strong><span>UID {account.uid}</span></span>
            <span id={listId + '-' + account.uid}><AccountTaskCounts account={account} owner={user.uid} activity={activity}/></span>
          </span>
          {current ? <Check size={16} aria-label="当前账号"/> : busy?.uid === account.uid
            ? <span role="status">切换中…</span> : <ArrowRightLeft size={15} aria-hidden="true"/>}
        </Row>;
      })}
    </div>
    {dirty && <p>请先保存或撤销资料修改，再切换账号。</p>}
    {!compact && !dirty && <p>其他账号仅在当前标签页保留，退出登录后清除。</p>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
