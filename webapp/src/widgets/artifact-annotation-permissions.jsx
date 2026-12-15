import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link2, X } from 'lucide-react';
import { api, getAuthRevision } from '../api';
import { useFeedback } from '../components/feedback-system';
import useDialogBehavior from '../utils/use-dialog-behavior';

export function artifactReviewURL(id) {
  const url = new URL('/', window.location.origin);
  url.searchParams.set('app_review', id);
  return url.href;
}

// A modal can close before its write resolves. Reopening must join that
// operation, and must never reuse results from another login or application.
const pendingChanges = new Map();
const labels = { denied: '未通过', revoked: '已撤销' };

export default function ArtifactAnnotationPermissions({ app, onClose }) {
  const feedback = useFeedback();
  const dialog = useRef(null);
  const auth = useRef(getAuthRevision()).current;
  const key = JSON.stringify([auth, app.id]);
  const version = useRef(0);
  const mounted = useRef(false);
  const locked = useRef(false);
  const [people, setPeople] = useState(null);
  const [mode, setMode] = useState(null);
  const [uid, setUID] = useState('');
  const [busy, setBusy] = useState(() => pendingChanges.has(key));
  const [verified, setVerified] = useState(false);
  const [error, setError] = useState('');
  const [showLink, setShowLink] = useState(false);
  const link = artifactReviewURL(app.id);
  const title = app.title || app.id;
  const close = onClose;
  useDialogBehavior(dialog, { onClose: close, initialFocus: 'heading' });

  const refresh = useCallback(async () => {
    if (locked.current || !mounted.current || getAuthRevision() !== auth) return;
    const read = ++version.current;
    const current = () => mounted.current && read === version.current && getAuthRevision() === auth;
    try {
      const result = await api.getArtifactAnnotationMembers(app.id, { timeoutMs: 10000 });
      if (current()) {
        setPeople(result.members || []);
        setMode(result.mode === 'open' ? 'open' : 'approval');
        setVerified(true);
        setError('');
        return true;
      }
    } catch {
      if (current()) {
        setVerified(false);
        setError('暂时无法读取批注权限，请重试。');
      }
    }
    return false;
  }, [app.id, auth]);

  const followChange = useCallback(async operation => {
    locked.current = true;
    ++version.current;
    setBusy(true);
    setVerified(false);
    setShowLink(false);
    setError('');
    const { failure, action } = await operation;
    if (!mounted.current || getAuthRevision() !== auth) return;
    if (!failure && action === 'grant') setUID('');
    locked.current = false;
    setBusy(false);
    if (!await refresh() || !failure) return;
    if (failure.status === 409) setError('这条授权已有更新，请按当前状态操作。');
    else if (failure.data?.code === 'artifact_annotation_member_invalid') setError('找不到可授权的 CatsCo 用户，请检查 UID。');
    else setError('提交结果未确认，已重新读取权限，请核对后再操作。');
  }, [auth, refresh]);

  useEffect(() => {
    mounted.current = true;
    const operation = pendingChanges.get(key);
    if (operation) void followChange(operation);
    else void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      mounted.current = false;
      ++version.current;
      window.removeEventListener('focus', refresh);
    };
  }, [key, followChange, refresh]);

  async function change(action, data) {
    if (!mounted.current || getAuthRevision() !== auth || locked.current || !verified || pendingChanges.has(key)) return;
    const operation = (async () => {
      try {
        if (action === 'set_mode') await api.setArtifactAnnotationMode(app.id, data.mode);
        else await api.changeArtifactAnnotationAccess(app.id, { action, ...data });
        return { action };
      } catch (failure) {
        return { action, failure };
      }
    })();
    pendingChanges.set(key, operation);
    operation.then(() => pendingChanges.delete(key));
    await followChange(operation);
  }

  function grant(event) {
    event.preventDefault();
    const viewer = Number(uid.trim());
    if (!/^\d+$/.test(uid.trim()) || !Number.isSafeInteger(viewer) || viewer <= 0) {
      setError('请输入有效的用户 UID。');
      return;
    }
    void change('grant', { viewer_uid: viewer });
  }

  const pending = people?.filter(person => person.status === 'pending') || [];
  const approved = people?.filter(person => person.status === 'approved') || [];
  const history = people?.filter(person => labels[person.status]) || [];
  const open = mode === 'open';
  const linkLabel = !verified ? '链接' : open ? '批注链接' : '申请链接';
  const identity = person => <div className="cc-app-annotation-person">
    <strong>{person.name || `用户 ${person.viewer_uid}`}</strong>
    <small>UID {person.viewer_uid}</small>
    {person.note && <p>{person.note}</p>}
  </div>;
  return createPortal(<div className="cc-app-editor-backdrop" onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <section className="cc-app-editor cc-app-annotation-permissions" ref={dialog} role="dialog" aria-modal="true" aria-labelledby="cc-app-annotation-permissions-title">
      <header>
        <h2 id="cc-app-annotation-permissions-title" className="cc-dialog-reading-focus" tabIndex={-1}>批注权限 · {title}</h2>
        <button type="button" className="cc-app-editor-close" aria-label="关闭批注权限" onClick={close}><X size={18} /></button>
      </header>
      <div className="cc-app-annotation-access-mode">
        <div className="cc-app-annotation-actions" role="group" aria-label="批注方式">
          <button type="button" className="oc-btn oc-btn-default" aria-pressed={verified && !open} disabled={!verified}
            onClick={() => { if (open) void change('set_mode', { mode: 'approval' }); }}>需要审批</button>
          <button type="button" className="oc-btn oc-btn-default" aria-pressed={verified && open} disabled={!verified}
            onClick={() => { if (!open) void change('set_mode', { mode: 'open' }); }}>无需审批</button>
        </div>
        <p className="cc-app-editor-hint" role="status">{busy ? '正在提交权限变更，可关闭后回来查看。' : !verified ? (error ? '权限尚未确认' : '正在核对权限…') : open ? '任何登录并打开此应用的人都可以批注，并请助手修改这个应用的文件或 HTML。' : '收到申请后，你可以批准对方为这个应用提交批注。'}</p>
      </div>
      <div className="cc-app-annotation-link">
        <button type="button" className="oc-btn oc-btn-default" disabled={!verified} onClick={async () => {
          try { await navigator.clipboard.writeText(link); feedback.notify(`已复制${linkLabel}`, { tone: 'success' }); }
          catch { setShowLink(true); }
        }}><Link2 size={15} aria-hidden="true" />复制{linkLabel}</button>
        {verified && showLink && <input readOnly value={link} aria-label={`应用${linkLabel}`} onFocus={event => event.currentTarget.select()} />}
      </div>
      {error && <p className="cc-app-editor-error" role="alert">{error} <button type="button" onClick={() => refresh()} disabled={busy}>重试读取</button></p>}
      {verified && people && !open && <>
        <section aria-labelledby="cc-app-annotation-pending">
          <h3 id="cc-app-annotation-pending">待审批{pending.length > 0 && <small>{pending.length}</small>}</h3>
          {!pending.length ? <p className="cc-app-editor-hint">暂无待审批申请</p> : <ul>
            {pending.map(person => <li key={person.viewer_uid}>{identity(person)}
              <div className="cc-app-annotation-actions">
                <button type="button" className="oc-btn oc-btn-default" disabled={busy} onClick={() => change('deny', { viewer_uid: person.viewer_uid })} aria-label={`拒绝 ${person.name || person.viewer_uid}`}>拒绝</button>
                <button type="button" className="oc-btn oc-btn-primary" disabled={busy} onClick={() => change('approve', { viewer_uid: person.viewer_uid })} aria-label={`通过 ${person.name || person.viewer_uid}`}>通过</button>
              </div>
            </li>)}</ul>}
        </section>
        <section aria-labelledby="cc-app-annotation-approved">
          <h3 id="cc-app-annotation-approved">已授权{approved.length > 0 && <small>{approved.length}</small>}</h3>
          <form className="cc-app-annotation-link" onSubmit={grant}>
            <input aria-label="用户 UID" placeholder="输入用户 UID" inputMode="numeric" value={uid} onChange={event => setUID(event.target.value)} />
            <button type="submit" className="oc-btn oc-btn-default" disabled={busy || !uid.trim()}>添加成员</button>
          </form>
          {approved.length > 0 && <ul>{approved.map(person => <li key={person.viewer_uid}>{identity(person)}
            <button type="button" className="oc-btn oc-btn-default" disabled={busy} aria-label={`撤销 ${person.name || person.viewer_uid} 的批注权限`} onClick={async () => {
              const confirmed = await feedback.confirm({ title: '撤销批注权限？', message: `${person.name || person.viewer_uid} 将无法继续为「${title}」批注。`, confirmLabel: '撤销授权', tone: 'danger' });
              if (confirmed) await change('revoke', { viewer_uid: person.viewer_uid });
            }}>撤销</button>
          </li>)}</ul>}
        </section>
        {history.length > 0 && <details><summary>历史审批</summary><ul>{history.map(person => <li key={person.viewer_uid}>{identity(person)}<small>{labels[person.status]}</small></li>)}</ul></details>}
      </>}
    </section>
  </div>, document.body);
}
