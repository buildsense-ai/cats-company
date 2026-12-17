import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bookmark, Pencil, Plus, Trash2, X } from 'lucide-react';
import useDialogBehavior from '../utils/use-dialog-behavior';
import './saved-prompts.css';

const storageKey = uid => 'catsco.saved-prompts.v1.' + uid;
export function readPrompts(uid) {
  if (!uid) return [];
  try {
    const rows = JSON.parse(localStorage.getItem(storageKey(uid)));
    return rows.filter(row => typeof row?.id === 'string' && typeof row.label === 'string' && typeof row.text === 'string')
      .map(({ id, label, text }) => ({ id, label, text, name: '/saved-' + id, description: text }));
  } catch { return []; }
}

export function useSavedPrompts(uid) {
  const [state, setState] = useState(() => ({ uid, rows: readPrompts(uid) }));
  useEffect(() => {
    const sync = () => setState({ uid, rows: readPrompts(uid) });
    const onStorage = event => { if (event.key === storageKey(uid) || !event.key) sync(); };
    if (state.uid !== uid) sync();
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [uid, state.uid]);

  return {
    rows: state.uid === uid ? state.rows : [],
    save: (entry, remove = false) => {
      const rows = readPrompts(uid).filter(row => row.id !== entry.id);
      if (!remove) rows.unshift(entry);
      localStorage.setItem(storageKey(uid), JSON.stringify(rows.map(({ id, label, text }) => ({ id, label, text }))));
      setState({ uid, rows: readPrompts(uid) });
    },
  };
}

function PromptDialog({ prompts, draft, onClose, onInsert, returnFocusRef }) {
  const dialog = useRef(null);
  const [editing, setEditing] = useState(!prompts.rows.length ? { label: '', text: draft } : null);
  const [removing, setRemoving] = useState('');
  const [error, setError] = useState('');
  useDialogBehavior(dialog, { onClose, returnFocusRef });
  const save = (row, remove) => {
    try {
      prompts.save(row, remove);
      setError('');
      setRemoving('');
      setEditing(null);
    } catch {
      setError('当前浏览器无法保存指令，请检查存储权限或剩余空间。');
    }
  };
  return createPortal(
    <div className="cc-prompts-shade" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <section className="cc-saved-prompts" ref={dialog} role="dialog" aria-modal="true" aria-label="常用指令">
        <header><strong>常用指令</strong>
          <button type="button" aria-label="关闭常用指令" onClick={onClose}><X size={17} /></button>
        </header>
        {editing ? <form onSubmit={e => {
          e.preventDefault();
          if (!editing.text.trim() || !editing.label.trim()) return;
          save({ id: editing.id || globalThis.crypto?.randomUUID?.() || String(Date.now()),
            label: editing.label.trim(), text: editing.text.trim() });
        }}>
          <label>名称<input autoFocus maxLength={32} placeholder="例如，整理成微信汇报"
            value={editing.label} onChange={e => setEditing({ ...editing, label: e.target.value })} /></label>
          <label>指令内容<textarea rows={5} value={editing.text} placeholder="输入常用的要求"
            onChange={e => setEditing({ ...editing, text: e.target.value })} /></label>
          <small>保存在当前浏览器的这个账号下，输入 / 即可调用。</small>
          <footer>
            <button type="button" onClick={() => prompts.rows.length ? setEditing(null) : onClose()}>取消</button>
            <button type="submit" disabled={!editing.label.trim() || !editing.text.trim()}>保存指令</button>
          </footer>
        </form> : <>
          <small>点击填入输入栏，或输入 / 查找。仅保存在本机当前账号下。</small>
          {prompts.rows.map(row => <div key={row.id} className="cc-saved-row">
            <button type="button" className="cc-saved-insert" onClick={() => { onInsert(row.text); onClose(); }}>
              <span>{row.label}</span><small>{row.text}</small>
            </button>
            {removing === row.id
              ? <><button type="button" onClick={() => setRemoving('')}>取消</button>
                <button type="button" onClick={() => save(row, true)}>确认删除</button></>
              : <><button type="button" aria-label={'编辑指令 ' + row.label} onClick={() => { setRemoving(''); setEditing(row); }}>
                <Pencil size={15} /></button>
                <button type="button" aria-label={'删除指令 ' + row.label} onClick={() => setRemoving(row.id)}>
                  <Trash2 size={15} /></button></>}
          </div>)}
          <button type="button" onClick={() => setEditing({ label: '', text: draft })}><Plus size={15} />新建指令</button>
        </>}
        {error && <p role="alert">{error}</p>}
      </section>
    </div>, document.body);
}

export function SavedPromptButton({ prompts, onOpen, draft, onInsert, returnFocusRef }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" onClick={() => { onOpen(); setOpen(true); }} aria-haspopup="dialog">
      <Bookmark size={16} /><span>常用指令</span>
    </button>
    {open && <PromptDialog prompts={prompts} onClose={() => setOpen(false)} returnFocusRef={returnFocusRef}
      draft={draft} onInsert={text => onInsert(draft.trim() ? draft + '\n' + text : text)} />}
  </>;
}
