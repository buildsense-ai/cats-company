import { dismissTideDialog } from '../../utils/tide-dismiss';
import { previewStorage } from '../tide-storage';
import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ArrowUpRight, Bookmark, Heart, NotebookPen, Play, Shuffle, X } from 'lucide-react';
import { collection, seasons, cats } from './collection';
import { doc, artFrame } from './frame';
import './gallery.css';

export const key = 'tide.gallery.v1';
export function read() {
  try { return JSON.parse(previewStorage.getItem(key)) || {}; } catch { return {}; }
}
const number = n => String(n).padStart(2,'0');
const byIndex = i => collection.find(item => item.index === i);

function Demo({item, used}) {
  const saved = 'tide.demo.' + item.id;
  return <iframe className="tc-frame" title={'直接操作造物 · ' + item.title} sandbox="allow-same-origin" srcDoc={doc}
    onLoad={event => {
      const frame = event.currentTarget.contentDocument;
      if (!frame?.querySelector('main')) return;
      frame.querySelector('img').src = item.cover;
      frame.addEventListener('keydown', e => {
        if (e.key === 'Escape') frame.defaultView.frameElement.closest('dialog').close();
      });
      let first = true;
      artFrame(frame, item.index, item.title, JSON.parse(previewStorage.getItem(saved) || '{}'), state => {
        previewStorage.setItem(saved, JSON.stringify(state));
        if (first) { first = false; used(); }
      });
    }}/>;
}

function Notes({data, update, onIdea}) {
  const [expanded, toggle] = useState(false);
  const text = data.memo || '';
  const notes = data.notes || [];
  return <div className="tc-notes" onKeyDown={e => { if (e.key === 'Escape') toggle(false); }}>
    {expanded ? <section>
      <header>灵感速记<button aria-label="收起灵感本" onClick={() => toggle(false)}><X size={17}/></button></header>
      <textarea autoFocus aria-label="记录灵感" placeholder="刚刚想到了什么？" maxLength={1200} value={text} onChange={e => update({memo:e.target.value})}/>
      <footer>
        <button disabled={!text.trim()} onClick={() => update({memo:'',notes:[text,...notes]})}>存入灵感本</button>
        <button className="tc-ink" aria-label="去工作台" disabled={!text.trim()} onClick={() => onIdea(text)}>去工作台 ↗</button>
      </footer>
      {notes.map((note,i) => <button className="tc-entry" key={i} onClick={() => onIdea(note)}>{note}</button>)}
    </section> : <button className="tc-ink" onClick={() => toggle(true)}><NotebookPen size={16}/>记灵感</button>}
  </div>;
}

export default function Gallery({embedded,initialCategory = "全部",hall,query,search,all,published,approved=[],open,onIdea}) {
  const [volume, setVolume] = useState(0);
  const [category, filter] = useState(initialCategory);
  const [sorted, sort] = useState(false);
  const [data, setData] = useState(read);
  const [detail, show] = useState(null);
  const [author, profile] = useState(false);
  const area = useRef(null);
  const shelf = useRef(null);
  const dialog = useRef(null);
  const latest = useRef(data);
  const [warning,warn] = useState('');
  function update(patch) {
    latest.current = {...latest.current, ...patch};
    setData(latest.current);
    try { previewStorage.setItem(key,JSON.stringify(latest.current)); }
    catch { warn('浏览器存储已满，当前更改仅在本页保留。'); }
  }
  function toggle(group,id) {
    const ids = data[group] || [];
    update({[group]:ids.includes(id) ? ids.filter(v => v !== id) : [...ids,id]});
  }
  const [title,en,desc,ids] = seasons[volume];
  const cover = byIndex(ids[0]);
  const exhibiting = hall && !query.trim();
  const items = published ? [published,...collection] : [...approved,...collection];
  const count = item => (item.calls || 0) + (data[item.id] || 0);
  const filtered = items.filter(item =>
    (category === '全部' || (category === '已收藏' ? data.saved?.includes(item.id) : item.category === category))
    && (item.title+item.author+item.description).toLowerCase().includes(query.trim().toLowerCase()));
  if (sorted) filtered.sort((a,b) => count(b)-count(a));
  const visible = exhibiting ? ids.map(byIndex) : filtered;
  const dismiss = () => dismissTideDialog(dialog.current, () => dialog.current?.close());
  function top() { area.current.closest('.tl').scrollTop = 0; }
  useEffect(() => { top(); }, [hall,query]);
  useEffect(() => { if (detail && !dialog.current.open) dialog.current.showModal(); }, [detail]);
  function change(n) { setVolume((n+seasons.length)%seasons.length); top(); }
  function select(item) { if (item.index == null) return open(item); profile(false); show(item); }
  function saveButton(item) {
    const saved = data.saved?.includes(item.id);
    return <button aria-label={'收藏'+item.title} aria-pressed={!!saved} onClick={() => toggle('saved',item.id)}>
      <Bookmark size={17} fill={saved?'currentColor':'none'}/></button>;
  }
  function stats(item) {
    if (item.community) return <small className="tc-stats">社区作品　·　V{item.version}</small>;
    return <small className="tc-stats">{approved.length ? "示例 · " : null}<Play size={12}/>{count(item).toLocaleString()} 次调用
      <Heart size={13} fill={data.likes?.includes(item.id)?'currentColor':'none'}/>
      {Math.round((item.calls || 0)*.065)+Number(!!data.likes?.includes(item.id))}</small>;
  }
  return <div className="tc" ref={area}>
    {exhibiting ? <>
      <article className="tc-hero">
        <img key={volume} src={cover.cover} alt=""/>
        <div key={title} aria-live="polite">
          <small>专题展　 /　 VOL. {number(volume+1)}　 ───　 {en}</small>
          <h1>{title}</h1><p>{desc}</p>
          <button onClick={() => shelf.current.scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'})}>走进展览 <ArrowRight size={16}/></button>
        </div>
        <footer><button onClick={() => select(cover)}>封面　{cover.title}　 /　{cover.author}</button>
          <button aria-label="上一展" onClick={() => change(volume-1)}><ArrowLeft size={16}/></button>
          {number(volume+1)}　/　04
          <button aria-label="下一展" onClick={() => change(volume+1)}><ArrowRight size={16}/></button></footer>
      </article>
      <header ref={shelf}><h2>参展作品</h2><small>03 件作品　 ·　 03 位创作者</small>
        <button onClick={() => { filter('全部'); all(); }}>全部造物 <ArrowUpRight size={16}/></button></header>
    </> : <>
      {!embedded && <><section className="tc-intro">
        <div><small>THE COLLECTION　 /　 {items.length} 件造物</small>
          <h1>灵感从这里，去往别处。</h1>
          <p>有人把远方做成一盏灯，有人把今天写成一张清单。挑一件试试，或从这里开始你的下一次创作。</p></div>
        <button className="tl-pill" disabled={!filtered.length} onClick={() => select(filtered[Math.floor(Math.random()*filtered.length)])}><Shuffle size={15}/>随便逛逛</button>
      </section>
      <nav>{[...new Set([...cats,...items.map(x=>x.category),'已收藏'])].map(cat =>
        <button key={cat} aria-pressed={cat===category} onClick={() => filter(cat)}>{cat}</button>)}</nav></>}
      <header><small>{filtered.length} 件作品</small>
        <button className="tl-pill" aria-pressed={sorted} onClick={() => sort(!sorted)}>{sorted ? '调用次数 ↓ · 切回综合' : '按调用次数排序'}</button></header>
      {!filtered.length && <button onClick={() => { if(embedded) return all(); filter('全部'); search(''); }}>这里还没有作品，查看全部造物 ↗</button>}
    </>}
    {warning && <p role="status">{warning}</p>}
    <div key={exhibiting ? "hall" : category + sorted} className="tc-plates" data-hall={exhibiting}>{visible.map(item =>
      <article key={item.id}>
        <button className="tc-piece" data-community={item.community||undefined} onClick={() => select(item)}><span>{item.community && !item.cover ?
          <span className="tc-community-print" data-kind={item.category}><em>{item.title}</em></span>
          : <img loading="lazy" src={item.cover} alt=""/>}</span>
          <b>{item.title}</b><small>{item.author}　 /　 {item.category}</small><p>{item.description}</p>{stats(item)}</button>
        {saveButton(item)}
      </article>)}</div>
    {exhibiting && <section className="tc-index">
      <header><h2>更多展览</h2><small>EXHIBITION INDEX</small></header>
      {seasons.map(([name,english,copy,list],i) => i !== volume && <button key={name} onClick={() => change(i)}>
        <i>{number(i+1)}</i><img src={byIndex(list[0]).cover} alt=""/><span><small>{english}</small><b>{name}</b></span>
        <p>{copy}</p><ArrowUpRight size={19}/></button>)}
    </section>}
    {!embedded && <Notes data={data} update={update} onIdea={onIdea}/>}
    {detail && <dialog ref={dialog} onCancel={event => { event.preventDefault(); dismiss(); }} onClose={() => show(null)} aria-label={detail.title}>
      <header><h2>{author ? detail.author : detail.title}</h2>
        <button aria-label="关闭作品" onClick={dismiss}><X size={19}/></button></header>
      {author ? <div className="tc-author"><img src={detail.cover} alt=""/><p>公开作品</p>
        <button onClick={() => profile(false)}>{detail.title} <ArrowUpRight size={16}/></button></div> :
        <><Demo key={detail.id} item={detail} used={() => update({[detail.id]:(latest.current[detail.id]||0)+1})}/>
          <p>{detail.description}</p>{stats(detail)}</>}
      <footer><button onClick={() => profile(!author)}>{author ? '返回作品' : detail.author+' ↗'}</button>
        <button aria-pressed={!!data.following?.includes(detail.author)} onClick={() => toggle('following',detail.author)}>
          {data.following?.includes(detail.author)?'已关注':'＋ 关注'}</button>
        <button aria-label="喜欢" aria-pressed={!!data.likes?.includes(detail.id)} onClick={() => toggle('likes',detail.id)}><Heart size={18}/></button>
        {saveButton(detail)}</footer>
    </dialog>}
  </div>;
}
