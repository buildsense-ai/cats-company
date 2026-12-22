import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FileCode2, FileText, Image, PanelsTopLeft, Search, X } from 'lucide-react';
import { getApiBaseURL, resolveMediaURL } from '../api';
import { getAuthRevision, getToken, tokenMatchesAccount } from '../auth-session';
import { attachmentFromContentBlock, attachmentIdentity } from '../chat-attachment-drag';
import { readComposerDraftRevision } from '../utils/composer-draft-storage';
import useDialogBehavior from '../utils/use-dialog-behavior';
import { invalidateWorkbenchFiles, loadWorkbenchFiles } from '../views/personal-home-content';
import './workbench-attachment-button.css';

const pageSize = 32;
const normalize = value => String(value || '').normalize('NFKC').toLowerCase();
const dateFormat = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'numeric', day: 'numeric' });

// Workbench URLs may already point to the configured CDN. Forward only the
// upload path, never a preview token, external URL, or untrusted thumbnail.
function asAttachment(item) {
  try {
    const url = new URL(item.url);
    const media = new URL(resolveMediaURL('/uploads/'), window.location.origin);
    if (url.username || url.password || (url.origin !== media.origin && url.origin !== new URL(getApiBaseURL()).origin)) return null;
    const match = url.pathname.match(/^\/uploads\/(images|files)\/([^/]+)$/);
    if (!match) return null;
    return attachmentFromContentBlock({
      type: match[1] === 'images' ? 'image' : 'file',
      payload: {
        url: url.pathname, name: item.title, mime_type: item.mimeType, size: item.size,
        // Legacy records can omit the key, as in canonicalFileAnnotationSource.
        file_key: item.fileKey || decodeURIComponent(match[2]),
      },
    });
  } catch {
    return null;
  }
}

function fileRow(item) {
  const attachment = asAttachment(item);
  const time = Date.parse(item.updatedAt);
  const unavailable = !attachment ? '此文件无法转发，请从本地上传'
    : attachment.size > 2 * 1024 ** 3 ? '超过聊天附件的 2 GiB 限制' : '';
  return {
    item, attachment, identity: attachmentIdentity(attachment), unavailable,
    time: time || 0, date: Number.isFinite(time) ? dateFormat.format(time) : '',
    search: normalize(`${item.title} ${item.source}`),
  };
}

function WorkbenchAttachmentDialog({ userId, draftKey, draftStore, attachments, onAdd, onBrowse, onClose, returnFocusRef }) {
  const dialogRef = useRef(null);
  const searchRef = useRef(null);
  const titleId = useId();
  const [auth] = useState(getAuthRevision);
  const [revision] = useState(() => readComposerDraftRevision(draftStore, draftKey));
  const [files, setFiles] = useState({ items: [], loading: true });
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(pageSize);
  const [selected, setSelected] = useState([]);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const request = useRef(null);
  const latest = useRef(null);
  useLayoutEffect(() => { latest.current = { attachments, onAdd }; });
  // Avoid immediately covering the list with a software keyboard on touchscreens.
  const touch = window.matchMedia?.('(pointer: coarse)')?.matches;
  useDialogBehavior(dialogRef, {
    onClose, returnFocusRef, initialFocus: touch ? 'heading' : 'control', initialFocusRef: touch ? undefined : searchRef,
  });

  const sessionValid = () => auth === getAuthRevision() && tokenMatchesAccount(getToken(), userId);
  const requestOptions = () => ({ signal: request.current.signal, timeoutMs: 12000 });
  const sessionExpired = () => {
    setSelected([]);
    setFiles({ items: [], loading: false, incomplete: true });
    setError('登录状态已变化，请重新登录后再试。');
  };

  async function load(action) {
    if (!sessionValid()) return sessionExpired();
    const options = requestOptions();
    setFiles(current => ({ ...current, loading: true }));
    setError('');
    const publish = result => {
      if (options.signal.aborted) return;
      if (!sessionValid()) return sessionExpired();
      setFiles(result);
    };
    try {
      const result = await loadWorkbenchFiles({ ...options, userId }, {
        previous: action ? files : undefined, action,
        onFiles: partial => publish({ ...partial, loading: true }),
      });
      publish(result);
    } catch (failure) {
      if (options.signal.aborted) return;
      const denied = [401, 403, 404].includes(failure?.status);
      if (denied) setSelected([]);
      publish({ ...(denied ? { items: [] } : files), loading: false, incomplete: true });
    }
  }

  useLayoutEffect(() => {
    request.current = new AbortController();
    const close = () => { request.current?.abort(); onClose(); };
    window.addEventListener('cc:auth-changed', close);
    void load();
    return () => {
      request.current?.abort();
      window.removeEventListener('cc:auth-changed', close);
    };
  }, []);

  const rows = useMemo(() => files.items.map(fileRow)
    .sort((a, b) => b.time - a.time || b.item.messageId - a.item.messageId), [files.items]);
  const words = normalize(query).trim().split(/\s+/).filter(Boolean);
  const results = words.length ? rows.filter(row => words.every(word => row.search.includes(word))) : rows;
  const pending = new Set(attachments.map(attachmentIdentity).filter(Boolean));
  const chosen = new Map(selected.map(row => [row.identity, row.item.id]));
  const more = Boolean(files.pending?.length);
  const offerUpload = onBrowse && !selected.length && !files.loading && !checking
    && results.length > 0 && results.every(row => !row.attachment);
  const scan = more && !error && !files.incomplete && words.length > 0 && results.length < limit;
  const [settledQuery, setSettledQuery] = useState('');
  useEffect(() => {
    const timer = window.setTimeout(() => setSettledQuery(query), 180);
    return () => window.clearTimeout(timer);
  }, [query]);
  useEffect(() => {
    if (scan && !files.loading && !checking && settledQuery === query) void load('more');
  }, [files, scan, settledQuery, query, checking]);

  function toggle(row) {
    setError('');
    setSelected(current => current.some(entry => entry.identity === row.identity)
      ? current.filter(entry => entry.identity !== row.identity) : [...current, row]);
  }

  async function confirm() {
    if (!sessionValid()) return sessionExpired();
    if (checking || !selected.length) return;
    const options = requestOptions();
    setChecking(true);
    setError('');
    try {
      const verified = await loadWorkbenchFiles(options, { verify: selected.map(row => row.item) });
      if (options.signal.aborted) return;
      if (!sessionValid()) return sessionExpired();
      const byId = new Map(verified.items.map(item => [item.id, fileRow(item)]));
      const changed = selected.find(row => {
        const fresh = byId.get(row.item.id);
        return !fresh || fresh.unavailable || fresh.identity !== row.identity || fresh.item.title !== row.item.title;
      });
      if (changed || verified.incomplete) {
        invalidateWorkbenchFiles();
        setError(changed ? `无法确认「${changed.item.title}」的访问权限或文件已变更，请重试或取消勾选。`
          : '暂时无法核对文件权限，请重试。');
        return;
      }
      const existing = new Set(latest.current.attachments.map(attachmentIdentity));
      const additions = selected.filter(row => !existing.has(row.identity)).map(row => byId.get(row.item.id).attachment);
      if (additions.length && latest.current.onAdd(additions, revision) === false) {
        setError('草稿已变化，请重新打开工作台选择。');
        return;
      }
      onClose();
    } catch {
      if (!options.signal.aborted) setError('暂时无法添加附件，请重试。');
    } finally {
      if (!options.signal.aborted) setChecking(false);
    }
  }

  return createPortal(
    <div className="cc-workbench-picker-backdrop" onClick={event => { if (event.target === event.currentTarget) onClose(); }}
      onDragOver={event => { event.stopPropagation(); event.preventDefault(); }}
      onDrop={event => { event.stopPropagation(); event.preventDefault(); }}>
      <section className="cc-workbench-picker" ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <h2 className="cc-dialog-reading-focus" tabIndex={-1} id={titleId}>从工作台选择</h2>
        <label className="cc-workbench-search">
          <Search size={16} aria-hidden="true" />
          <input type="search" ref={searchRef} value={query} data-cc-input-feedback="off" data-cc-focus-group="true"
            aria-label="搜索文件名或会话" placeholder="搜索文件名或会话"
            onChange={event => { setQuery(event.target.value); setLimit(pageSize); }} />
        </label>
        <div className="cc-workbench-options" aria-label="工作台文件" role="group">
          {results.slice(0, limit).map(row => {
            const { item, identity, date } = row;
            const checked = chosen.get(identity) === item.id;
            const reason = row.unavailable || (pending.has(identity) ? '已在待发送附件中'
              : !checked && chosen.has(identity) ? '已选同一附件' : '');
            const Icon = item.section === 'image' ? Image : /\.html?$/i.test(item.title) ? FileCode2 : FileText;
            return <label key={item.id} className="cc-workbench-option" data-selected={checked} aria-disabled={Boolean(reason)}>
              <input type="checkbox" checked={checked} disabled={checking || Boolean(reason)}
                onChange={() => toggle(row)} />
              <Icon size={19} aria-hidden="true" />
              <span><strong title={item.title}>{item.title}</strong>
                <small>{[item.source, date].filter(Boolean).join(' · ')}</small>
                {reason && <small>{offerUpload ? '此文件无法转发' : reason}</small>}
              </span>
            </label>;
          })}
          {results.length > limit && <button type="button" onClick={() => setLimit(limit + pageSize)}>显示更多</button>}
          {files.loading || scan ? <p role="status">正在读取工作台文件…</p>
            : !results.length && !more && !files.incomplete && <p role="status">{words.length ? '没有匹配的文件' : '工作台里还没有文件或图片'}</p>}
          {!files.loading && !files.incomplete && !scan && more && results.length <= limit &&
            <button type="button" disabled={checking} onClick={() => load('more')}>加载更多</button>}
          {!files.loading && files.incomplete && !error && <p role="alert">
            {rows.length ? '部分会话的文件加载失败。' : '工作台文件加载失败。'}
            <button type="button" disabled={checking} onClick={() => load('retry')}>重试</button>
          </p>}
        </div>
        {selected.length > 0 && <div className="cc-workbench-chosen" aria-label="已选附件" role="group">
          {selected.map(row => <button type="button" key={row.identity} title={row.item.title}
            aria-label={`取消选择：${row.item.title}`} disabled={checking} onClick={() => toggle(row)}>
            <span>{row.item.title}</span><X size={13} aria-hidden="true" />
          </button>)}
        </div>}
        {error && <p role="alert">{error}</p>}
        <footer>
          <button type="button" onClick={onClose}>取消</button>
          {offerUpload ? (
            <button type="button" className="cc-workbench-add" onClick={() => {
              if (!sessionValid()) return sessionExpired();
              onClose();
              onBrowse();
            }}>从本地上传</button>
          ) : (
            <button type="button" className="cc-workbench-add" disabled={checking || !selected.length}
              onClick={confirm}>{checking ? '正在核对…' : selected.length ? `添加（${selected.length}）` : '添加'}</button>
          )}
        </footer>
      </section>
    </div>, document.body,
  );
}

export default function WorkbenchAttachmentButton({ onOpen, ...props }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" aria-haspopup="dialog" onClick={() => { onOpen(); setOpen(true); }}>
      <PanelsTopLeft size={16} aria-hidden="true" /><span>从工作台选择</span>
    </button>
    {open && <WorkbenchAttachmentDialog {...props} onClose={() => setOpen(false)} />}
  </>;
}
