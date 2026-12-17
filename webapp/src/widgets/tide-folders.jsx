import React, { useState } from 'react';
import { FolderInput, Plus, Pencil } from 'lucide-react';
import { readStorageValue, writeStorageValue } from '../utils/storage-access';

export function useTideFolders(key, initial) {
  const [folders, setFolders] = useState(() => {
    try {
      const saved = key && JSON.parse(readStorageValue(key));
      if (Array.isArray(saved) && saved.every(f => typeof f?.name === 'string' && Array.isArray(f.ids))) return saved;
    } catch { /* Ignore damaged local preferences. */ }
    return initial || [];
  });
  const [storageError, setStorageError] = useState(false);
  const [active, select] = useState(-1);
  function save(next) {
    if (!writeStorageValue(key, JSON.stringify(next))) { setStorageError(true); return false; }
    setStorageError(false);
    setFolders(next);
    return true;
  }
  function move(ids, target) {
    save(folders.map((f,i) => ({
      name: f.name, ids: [...f.ids.filter(id => !ids.includes(id)), ...(i === target ? ids : [])],
    })));
  }
  return { folders, active, select, save, move, storageError };
}

export function TideFolders({ state, items, selected, onMoved }) {
  const { folders, active, select, save, move } = state;
  const [editing, edit] = useState(null);
  const [error, warn] = useState('');
  function begin(index) { edit(index); warn(''); }
  const visible = new Set(items.map(item => item.id));
  function drop(event, index) {
    event.preventDefault();
    const id = event.dataTransfer.getData('application/x-tide-item');
    if (!visible.has(id)) return;
    move(selected?.includes(id) ? selected : [id], index);
    onMoved();
  }
  return <section className="tide-folders" aria-label="文件夹">
    <header><strong>文件夹</strong><small>仅保存在此浏览器</small>
      <button type="button" onClick={() => begin(editing === -1 ? null : -1)}><Plus size={15}/>新建文件夹</button>
    </header>
    {state.storageError && <small role="alert">浏览器未能保存文件夹，请检查存储空间后重试。</small>}
    {editing !== null && <form key={editing} onKeyDown={e => {
      if (e.key === 'Escape' && !e.nativeEvent.isComposing) { e.stopPropagation(); begin(null); }
    }} onSubmit={event => {
      event.preventDefault();
      const name = event.currentTarget.elements.folder.value.trim();
      if (!name) return warn('请填写文件夹名称');
      if (folders.some((f,i) => i !== editing && f.name === name)) return warn('已有同名文件夹');
      if (!save(editing === -1 ? [...folders, {name, ids:[]}] :
        folders.map((f,i) => i === editing ? {...f,name} : f))) return;
      begin(null);
    }}>
      <input name="folder" placeholder="文件夹名称" aria-label="文件夹名称" autoFocus required maxLength={40}
        defaultValue={folders[editing]?.name || ''} onFocus={e=>e.target.select()} onChange={()=>warn('')}/>
      <button>{editing === -1 ? '创建' : '保存'}</button>
      <button type="button" onClick={() => begin(null)}>取消</button>
      {error && <small role="alert">{error}</small>}
    </form>}
    <div>{folders.map(({name,ids},i) => <div className="q-folder" key={i}
      onDragOver={e => e.preventDefault()} onDrop={e => drop(e,i)}>
      <button type="button" aria-pressed={active === i} onClick={() => select(active === i ? -1 : i)}
        onKeyDown={e => { if(e.key === 'F2') { e.preventDefault(); begin(i); } }}>
        <i/><span>{name}<small>{ids.filter(id => visible.has(id)).length} 项</small></span>
      </button>
      <button className="q-rename" type="button" onClick={() => begin(i)} aria-label={'重命名文件夹 ' + name} title="重命名"><Pencil size={15}/></button>
    </div>)}</div>
    {active >= 0 && <button type="button" onClick={() => select(-1)}>查看全部内容</button>}
  </section>;
}

export function TideMove({ item, state, selected, onMoved }) {
  const { folders, move } = state;
  if (!folders.length) return null;
  return <label className="tide-move" title="移动到文件夹"><FolderInput size={17}/>
    <select aria-label={'移动 ' + item.title} value={folders.findIndex(f => f.ids.includes(item.id))}
      onChange={e => { move(selected?.includes(item.id) ? selected : [item.id], +e.target.value); onMoved(); }}>
      <option value={-1}>未归档</option>
      {folders.map((f,i) => <option key={f.name} value={i}>{f.name}</option>)}
    </select>
  </label>;
}
