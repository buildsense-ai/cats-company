import React, { useRef, useState } from 'react';
import { ArrowLeft, ArrowUpRight, BookOpen, Box, Check, Eye, Palette, X } from 'lucide-react';
import Avatar from './avatar';
import './tide-journal.css';

import { pictureStyle, covers, journalKey, useJournal, Signature, saveJournal } from './tide-journal';
export default function TideHome({privateWorks,user,onEdit,onLibrary,record,onOpen,onSubmit,section,choose,children,visitorView,onPreview}) {
  const name = user.display_name || user.username;
  const key = journalKey(user);
  const page = useJournal(key);
  const [draft, change] = useState(page);
  const [localView, setLocalView] = useState(false);
  const visitor = visitorView ?? localView;
  const preview = onPreview || setLocalView;
  const [error, warn] = useState('');
  const editor = useRef(null);
  const [localSection,setLocalSection] = useState('作品');
  const current = visitor ? '作品' : section || localSection;
  const sections = record ? ['作品','我的收藏','我的技能','个人仓库'] : ['作品','我的技能','个人仓库'];
  const switchSection = choose || setLocalSection;
  const shown = record && (record.status === 'published' || !visitor);
  const live = record?.status === 'published';
  const work = record?.form;
  function save() {
    const next = {...draft,title:draft.title.trim(),note:draft.note.trim()};
    try { saveJournal(key,next); }
    catch { warn('浏览器空间不足，修改未保存。'); return; }

    editor.current.close();
  }
  return <main className="tide-home tj" aria-label="我的主页">
    <header><button onClick={()=>onLibrary('apps')}><ArrowLeft size={16}/>造物库</button>
      <span> /　{visitor?'访客预览':'我的主页'}</span>
      <button onClick={()=>preview(!visitor)}><Eye size={16}/>{visitor?'退出预览':'访客视角'}</button>
      {!visitor && <button className="tj-dark" onClick={()=>{change(page);warn('');editor.current.showModal();}}><Palette size={16}/>装帧</button>}
    </header>
    <div className="tide-home-inner" data-compact={current!=='作品'}>
      <section className="tj-cover" style={pictureStyle(page,"cover")} data-tone={page.cover}>
        <small>PERSONAL JOURNAL　 /　 VOL. 01</small>
        <h1>{page.title}</h1><p>{page.note}</p>
      </section>
      <div className="tide-portrait">
        <Avatar name={name} src={page.images?.portrait || user.avatar_url} size={84} identityFallback />
        <div><h2>{name}</h2>{!page.intro && user.bio && <p>{user.bio}</p>}<Signature page={page}/></div>
        {!visitor && <button onClick={onEdit}>编辑个人资料 <ArrowUpRight size={14}/></button>}
      </div>
      <nav className="tj-sections" aria-label="我的内容">
        {!visitor ? sections.map(label=>
          <button key={label} aria-pressed={current===label} onClick={()=>switchSection(label)}>
            {label==='作品' && <BookOpen size={16}/>}{label==='个人仓库' && <Box size={16}/>}{label}</button>) :
          <strong><BookOpen size={16}/> 作品</strong>}
      </nav>
      {current!=='作品' ? (typeof children === 'function' ? children(current) : children) : privateWorks && !visitor ? privateWorks : shown ? <article className="tj-feature">
        <button className="tj-print" onClick={()=>onOpen(work)} aria-label="打开作品">
          {work.cover ? <img src={work.cover} alt=""/> : <span>{work.title || '未命名作品'}</span>}</button>
        <div><small>01　 /　 {live?'公开作品':'仅自己可见'}　 ·　 {work.category}</small>
          <h2>{work.title || '未命名作品'}</h2><p>{work.description}</p>
          <button className="tj-dark" onClick={()=>onOpen(work)}>打开作品 <ArrowUpRight size={15}/></button>
          {!visitor && <button onClick={onSubmit}>{live?'查看投稿':'管理投稿'}</button>}
        </div></article> : <section><h2>{record?'还没有公开作品':'公开作品'}</h2>
        <p>{record?'作品通过审核并上架后，会在这里展出。':'社区服务尚未连接，暂时无法读取公开作品。'}</p></section>}
    </div>
    <dialog ref={editor} aria-label="主页装帧"><button aria-label="取消装帧" onClick={()=>editor.current.close()}><X size={18}/></button>
      <h2>主页装帧</h2><div className="tj-cover" style={pictureStyle(draft,"cover")} data-tone={draft.cover}><h1>{draft.title}</h1><p>{draft.note}</p></div>
      <div className="tj-tones">{covers.map((c,i)=><button key={c} aria-pressed={draft.cover===i} onClick={()=>change({...draft,cover:i})}>{c}</button>)}</div>
      <label>刊名<input maxLength={12} value={draft.title} onChange={e=>change({...draft,title:e.target.value})}/></label>
      <label>卷首语<textarea maxLength={60} value={draft.note} onChange={e=>change({...draft,note:e.target.value})}/></label>
      <p role="status">{error || '装帧仅保存在当前浏览器，不会公开个人仓库。'}</p>
      <button className="tj-dark" disabled={!draft.title.trim()} onClick={save}><Check size={15}/>保存装帧</button>
    </dialog>
  </main>;
}
