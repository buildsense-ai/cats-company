import React, { useState } from 'react';
import { FolderInput, Plus, Pencil, FolderTree } from 'lucide-react';
import { suggestedFolders } from '../utils/tide-folders';

export function TideFolders({ state, items, selected, onMoved, candidates = [] }) {
  const { folders, active, select, save, move } = state;
  const [editing, edit] = useState(null);
  const [error, warn] = useState('');
  function begin(index) { edit(index); warn(''); }
  const visible = new Set(items.map(item => item.id));
  const groups = active < 0 && !selected && editing === null ? suggestedFolders(candidates, folders) : [];
  function drop(event, index) {
    event.preventDefault();
    const id = event.dataTransfer.getData('application/x-tide-item');
    if (!visible.has(id)) return;
    if (move(selected?.includes(id) ? selected : [id], index)) onMoved();
  }
  return <section className="tide-folders" aria-label="文件夹">
    <header><strong>文件夹</strong><small>仅保存在此浏览器</small>
      {!!groups.length && <button type="button" className="tide-auto-file"
        title={'按项目、任务和类型整理已加载的未归档内容。将创建「' + groups.map(g => g.name).join('」「') + '」'}
        onClick={() => state.organize(groups)}><FolderTree size={15}/>一键整理</button>}
      <button type="button" onClick={() => begin(editing === -1 ? null : -1)}><Plus size={15}/>新建文件夹</button>
    </header>
    {state.notice && <aside role="status">{state.notice}<button type="button" onClick={() => { state.undo(); onMoved(); }}>撤销</button></aside>}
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
      <button type="button" aria-pressed={active === i} onClick={() => { select(active === i ? -1 : i); onMoved(); }}
        onKeyDown={e => { if(e.key === 'F2') { e.preventDefault(); begin(i); } }}>
        <i/><span>{name}<small>{ids.filter(id => visible.has(id)).length} 项</small></span>
      </button>
      <button className="q-rename" type="button" onClick={() => begin(i)} aria-label={'重命名文件夹 ' + name} title="重命名"><Pencil size={15}/></button>
    </div>)}</div>
    {active >= 0 && <button type="button" onClick={() => { select(-1); onMoved(); }}>查看全部内容</button>}
  </section>;
}

export function TideMove({ item, state, selected, onMoved }) {
  const { folders, move } = state;
  if (!folders.length) return null;
  return <label className="tide-move" title="移动到文件夹"><FolderInput size={17}/>
    <select aria-label={'移动 ' + item.title} value={folders.findIndex(f => f.ids.includes(item.id))}
      onChange={e => { if (move(selected?.includes(item.id) ? selected : [item.id], +e.target.value)) onMoved(); }}>
      <option value={-1}>未归档</option>
      {folders.map((f,i) => <option key={f.name} value={i}>{f.name}</option>)}
    </select>
  </label>;
}
