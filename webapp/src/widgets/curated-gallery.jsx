import React, { useRef, useState } from 'react';
import { ArrowRight, ArrowUpRight, Bookmark, NotebookPen, X, Ticket, Heart } from 'lucide-react';
import { readStorageValue, writeStorageValue } from '../utils/storage-access';
import { art, designs } from './editors/art';
import '../dev/exhibits/gallery.css';
import '../css/curated-gallery.css';

const CollectionPoster = React.lazy(() => import('./editors/canvas/show').then(m=>({default:m.CollectionPoster})));

const shows = [
  { name: '说给你听', label: '双人日常', slugs: ['qmark-sticker', 'calorie-battle'],
    intro: '午饭的照片发到一半，朋友回了个表情。一个人替心情挑一张脸，两个人给同一顿饭记两份账。' },
  { name: '机器会忘记吗？', label: '阅读室', slugs: ['phil-skills', 'harness-technical-blog'],
    intro: '先坐进哲学课堂，问问计算和思考有什么区别。再去工程师的桌前，看一个智能体如何学会遗忘。' },
  { name: '答题的人', label: '悬疑短篇', slugs: ['persona-test'],
    intro: '你以为自己在做问卷。到第几题，你开始在意是谁在看答案？含闪屏、模拟摄像头和被注视的情节。' },
];

function Notes({data, update, onIdea}) {
  const [expanded, toggle] = useState(false);
  const text = data.memo || '';
  const notes = Array.isArray(data.notes) ? data.notes : [];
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

function readNotes(key) {
  try { return JSON.parse(readStorageValue(key)) || {}; } catch { return {}; }
}

function Piece({ work, open, saved, toggle, remix, preparing, note }) {
  const picture = art(work);
  return <article className="qc-piece">
    <button className="qc-open" onClick={() => open(work)} aria-label={work.title}>
      <span className="qc-print" data-work={work.cover ? 'custom' : work.slug} style={{backgroundColor: picture?.tone}}>
        {picture ? <img src={picture.cover} loading="lazy" alt=""/> : <strong>{work.title.slice(0, 12)}</strong>}
      </span>
      <span className="qc-caption">{work.category}　/　{work.author==='晴间选送'?work.author:'作者 · '+work.author}</span>
      <b>{work.title} <ArrowUpRight size={17}/></b>
      <span className="qc-description">{note||work.brief}</span>
    </button>
    <div className="qc-actions">
      <button type="button" onClick={()=>open(work)} title="查看喜欢的人和作品详情">
        <Heart size={15} fill={work.liked?'currentColor':'none'} aria-hidden="true"/>
        <span>{work.likes||0} 人喜欢</span><span className="qc-detail">更多信息</span>
      </button>
      <button type="button" className="qc-make" disabled={!!preparing} onClick={()=>remix(work)}>
        {preparing===work.seq?'正在准备…':'我也要做'}<ArrowUpRight size={14}/>
      </button>
    </div>
    <button type="button" className="qc-save" onClick={toggle} aria-label={'收藏 ' + work.title} aria-pressed={saved}>
      <Bookmark size={16} fill={saved ? 'currentColor' : 'none'}/>
    </button>
  </article>;
}

function Poster({ enter, entries }) {
  return <button className="qc-poster" onClick={enter} aria-label="进入特展 再来一次">
    <span className="qc-lead">
      <span className="qc-eyebrow"><Ticket size={20}/> 互动特展　 /　 三款小游戏</span>
      <strong>再来一次<span>！</span></strong>
      <span>猜错了一个谐音，刮漏了最后一格，<br/>在终点前踩空了半步。</span>
      <span className="qc-enter">领取入场券 <ArrowRight size={17}/></span>
    </span>
    <span className="qc-collage" aria-hidden="true">
      {entries.map((work, i) => <span key={work.seq} className={'qc-photo qc-shot-' + i}>
        <img src={art(work).cover} alt=""/><span>0{i+1}　/　{designs[i].caption}</span>
      </span>)}
      <span className="qc-stamp">再玩<br/>一局</span>
    </span>
  </button>;
}

export function gameWorks(works) {
  return designs.map(({slug}) => works.find(work => work.id === 'app:' + slug)).filter(Boolean);
}

export default function CuratedGallery({ uid, hall, query, works, open, enter, onIdea, all, issue, remix, preparing }) {
  const feature = useRef(null);
  const [category, filter] = useState('全部');
  const key = 'qingjian.gallery.v1.' + uid;
  const [data, setData] = useState(() => readNotes(key));
  function update(patch) {
    const next = { ...data, ...patch };
    setData(next);
    writeStorageValue(key, JSON.stringify(next));
  }
  const saved = Array.isArray(data.saved) ? data.saved : [];
  function pieces(rows) {
    return <div className="qc-pieces" key={hall ? 'collection' : selected}>{rows.map(work => {
      const active = saved.includes(work.id);
      return <Piece key={work.seq} work={work} open={open} saved={active} remix={remix} preparing={preparing}
        note={hall&&issue?.order.includes(work.seq)?issue.design?.notes?.[work.seq]:null}
        toggle={() => update({saved: active ? saved.filter(id => id !== work.id) : [...saved, work.id]})}/>;
    })}</div>;
  }
  const games = gameWorks(works);
  const published = issue?.order.map(seq=>works.find(item=>item.seq===seq)).filter(Boolean) || [];
  const custom = published.length>0 && (issue.design || issue.template!=='again' || games.length!==3);
  const lead = custom ? published : games.length===3 ? games : [];
  const assigned = new Set(lead);
  const programme = shows.map(show => ({
    ...show, entries: show.slugs.map(slug => works.find(w => w.id === 'app:' + slug)).filter(Boolean),
  })).filter(show => show.entries.length===show.slugs.length && !show.entries.some(w=>assigned.has(w)));
  programme.forEach(show=>show.entries.forEach(w=>assigned.add(w)));
  const recent = works.filter(work => !assigned.has(work));
  const search = query.trim().toLowerCase();
  const options = ['全部', '收藏', ...new Set(works.map(w => w.category))];
  const selected = options.includes(category) && !search ? category : '全部';
  const results = works.filter(w => (selected === '全部' || (selected === '收藏' ? saved.includes(w.id) : selected === w.category))
    && [w.title, w.author, w.category, w.brief, w.slug].some(text => text?.toLowerCase().includes(search)));
  if (!works.length) return <div className="qp-empty">目前没有可浏览的造物。</div>;
  return <div className="qc">
    {hall && !search ? <>
      {custom ? issue.design ?
        <React.Suspense fallback={<p>正在打开展览…</p>}>
          <CollectionPoster issue={issue} entries={works}
            enter={()=>feature.current?.scrollIntoView({behavior:'smooth',block:'start'})}/>
        </React.Suspense> :
        <div className="qc-wall"><h2>{issue.title}</h2><p>{issue.subtitle}</p></div> :
        games.length===3&&<Poster entries={games} enter={enter}/>}
      {!!lead.length&&<section className="qc-new qc-feature" ref={feature}>
        <div><h2>参展作品</h2><small>{lead.length} 件</small></div>
        {pieces(lead)}
      </section>}
      {!!recent.length && <section className="qc-new">
        <div><h2>新上架</h2><button onClick={all}>全部造物 <ArrowRight size={16}/></button></div>
        {pieces(recent.slice(0, 3))}
      </section>}
      {programme.map((show, i) => <section className="qc-room" key={show.name}>
        <div className="qc-wall">
          <small>0{i + 1}　/　{show.label}</small>
          <h2>{show.name}</h2>
          <p>{show.intro}</p>
        </div>
        {pieces(show.entries)}
      </section>)}
      <button className="qc-more" onClick={all}>浏览全部 {works.length} 件造物 <ArrowRight size={17}/></button>
    </> : <>
      <div className="qc-filters">
        {search ? <span>找到 {results.length} 件作品</span> : options.map(name => <button key={name}
          onClick={() => filter(name)} aria-pressed={selected === name}>{name}</button>)}
      </div>
      {pieces(results)}
      {!results.length && <p className="qp-empty">{search ? '没有找到相关作品，换个词试试。' : '点击作品上的书签，就能在这台设备上收藏。'}</p>}
    </>}
    {uid && onIdea && <Notes data={data} update={update} onIdea={onIdea}/>}
  </div>;
}
