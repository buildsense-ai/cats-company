import React,{useEffect,useRef,useState} from 'react';
import {Search,SlidersHorizontal,LogOut,Inbox,ChevronRight,Bookmark,RotateCcw,PenLine,Check,X} from 'lucide-react';
import {TideSky,useTideScene} from './tide-sky';
import {states,shortTime} from './editors/art';
import {Curator,Thumb} from './editors/edition';
import {Inspector} from './editors/detail';
import {reviewRequest as request} from '../utils/creation-review';

import '../css/review-desk.css';

const nav=['策展','投稿审核','造物管理','作者','数据'];
const categories=['全部分类','生活','趣味','学习','工作','创意','其他'];
const feedback=['全部状态','已上架','已退回','已下架','已替换'];
const initial={group:'pending',query:'',category:categories[0],status:feedback[0]};
function Badge(){return <svg style={{position:"absolute",width:0,height:0}} aria-hidden="true"><symbol id="ib-cat" viewBox="0 0 50 50"><path d="M24 18Q25 12 20 10Q13 5 23 2" fill="none" stroke="#302724" strokeWidth="3" strokeLinecap="round"/><path fill="#302724" d="M6 25Q2 4 16 15L24 19L34 15Q49 4 44 25L49 32L44 33L48 39Q25 52 2 39L6 34L1 32Z"/><path fill="#ffbd55" d="M13 29h8v4a4 4 0 0 1-8 0zm16 0h8v4a4 4 0 0 1-8 0z"/><path d="M15 19l12-8 8 5-13 8Z" fill="#ec6b36" stroke="#302724" strokeWidth="2"/><path d="M21 16l1 5m4-8 1 5" stroke="#fff0cc" strokeWidth="1.4"/></symbol></svg>}
function Brand(){return <strong className="ib-brand"><svg aria-hidden="true"><use href="#ib-cat"/></svg>造物库</strong>}
function Queue({entries,rows,item,select,filters,filter,drafts,reset}){
  const {query,group,category,status}=filters;
  const pending=entries.filter(r=>r.state==='pending').length;
  const active=useRef(null);
  useEffect(()=>{active.current?.scrollIntoView({block:'nearest'})},[item?.seq]);
  return <aside className="ib-list" aria-label="投稿列表">
    <div className="ib-folders">
      {['pending','history'].map((name,i)=><button key={name} aria-pressed={group===name} onClick={()=>filter({...initial,group:name})}>
        {i?'已处理':'待审核'}<small>{i?entries.length-pending:pending}</small></button>)}
    </div>
    <div className="ib-filters">
      <label className="ib-search"><Search size={16}/>
        <input aria-label="搜索作品或作者" type="search" value={query} onChange={e=>filter({query:e.target.value})} placeholder="搜索作品或作者"/>
      </label>
      <label className="ib-filter" aria-label="分类筛选" title="筛选分类" data-active={category!==categories[0]}>
        <SlidersHorizontal size={16}/>
        <select aria-label="按分类筛选" value={category} onChange={e=>filter({category:e.target.value})}>
          {categories.map(c=><option key={c}>{c}</option>)}
        </select>
      </label>
    </div>
    {(group==='history'||category!==categories[0])&&<div className="ib-filtered">
      {group==='history'&&<select aria-label="按处理结果筛选" value={status} onChange={e=>filter({status:e.target.value})}>
        {feedback.map(s=><option key={s}>{s}</option>)}</select>}
      {category!==categories[0]&&<button onClick={()=>filter({category:categories[0]})}>{category}<X size={12}/></button>}
    </div>}
    <div className="ib-rows">
      {rows.map(r=><button key={r.seq} ref={item===r?active:null} className="ib-row" aria-current={item===r?'true':undefined} onClick={()=>select(r)}>
        <Thumb item={r}/>
        <span className="ib-summary">
          <span><strong>{r.title}</strong>{drafts[r.seq]?.note&&<PenLine size={12} aria-label="有暂存意见"/>}
            <time>{shortTime(group==='pending'?r.submitted:r.decided)}</time></span>
          <span>{r.author}<i/>{r.category}
          {r.state!=='pending'?<em>{r.candidate&&<Bookmark size={11} fill="currentColor"/>}{states[r.state]}</em>:
            entries.some(prev=>prev.id===r.id&&prev.seq<r.seq)?<em>重投 · V{r.version}</em>:null}</span>
        </span>
      </button>)}
      {!rows.length&&<div className="ib-zero"><Inbox size={25}/>{query||category!==categories[0]||status!==feedback[0]?
        <><span>没有找到投稿</span><button onClick={()=>filter({...initial,group})}>清除筛选</button></>:group==='history'?'还没有处理记录':'暂时没有待审作品'}</div>}
    </div>
    <div className="ib-footnote"><span>{rows.length} 条记录</span><button onClick={reset}><RotateCcw size={13}/>刷新列表</button></div>
  </aside>;
}

function Collection({page,entries,open}){
  const selected=entries.filter(r=>page==='策展'?r.candidate&&r.state==='approved':r.state==='approved'||r.state==='removed');
  const authors=[...new Set(entries.map(r=>r.author))];
  return <section className="ib-overview">
    <h1>{page==='策展'?'策展候选':page}</h1>
    {page==='数据'?Object.entries(states).map(([key,value])=>
      <p key={key}>{value} <b>{entries.filter(r=>r.state===key).length} 件</b></p>):
    page==='作者'?authors.map(name=><button key={name} onClick={()=>open(entries.find(r=>r.author===name),name)}>
      {name}<small>{entries.filter(r=>r.author===name).length} 次投稿</small><ChevronRight size={15}/></button>):
    selected.length?selected.map(r=><button onClick={()=>open(r)} key={r.seq}><Thumb item={r}/>
      {r.title}<small>{r.author} · {states[r.state]}</small><ChevronRight size={15}/></button>):<p>还没有收录作品</p>}
  </section>;
}

export default function ReviewDesk({changed,exit,tide:parentScene}){
  const ownScene=useTideScene(!parentScene);
  const tide=parentScene||ownScene;
  const [snapshot,save]=useState(null),[drafts,store]=useState({}),[buffer,update]=useState(null);
  const [busy,wait]=useState(false),[error,fail]=useState('');
  const [page,navigate]=useState(nav[1]),[filters,change]=useState(initial);
  const [seq,mark]=useState(null),[detail,show]=useState(false),[message,tell]=useState('');
  const lock=useRef(false);
  async function run(op,payload={},label=''){
    if(lock.current)return false;
    lock.current=true;wait(true);fail('');tell('');
    try{
      if(op!=='queue')await request(op,payload);
      const next=await request('queue');
      save(next);tell(label);
      if(op!=='queue')changed?.();
      return true;
    }catch(e){fail(e.message);return false}
    finally{lock.current=false;wait(false)}
  }
  useEffect(()=>{run('queue')},[]);
  useEffect(()=>{if(!message)return;const id=setTimeout(()=>tell(''),3200);return()=>clearTimeout(id)},[message]);
  const {items:entries=[],board,uid}=snapshot||{};

  const {group,query,category,status}=filters;
  const pending=entries.filter(r=>r.state==='pending').length;
  const rows=entries.filter(r=>(group==='pending')===(r.state==='pending')&&
    (category===categories[0]||r.category===category)&&(status===feedback[0]||states[r.state]===status)&&
    (r.title+' '+r.author+' '+r.category).toLowerCase().includes(query.trim().toLowerCase()));
  if(group==='history')rows.sort((a,b)=>b.decided.localeCompare(a.decided)||b.seq-a.seq);
  const item=rows.find(r=>r.seq===seq)||rows[0];
  function select(r){mark(r.seq);show(true);tell('')}
  function filter(next){change({...filters,...next});mark(null);show(false)}
  function edit(patch){store({...drafts,[item.seq]:{...drafts[item.seq],...patch}})}
  function toggle(r){return run('candidate',{seq:r.seq,enabled:!r.candidate},r.candidate?'已移出候选':'已加入策展候选')}
  function details(r,q=''){navigate(nav[1]);change({...initial,group:r.state==='pending'?'pending':'history',query:q});select(r)}
  async function decide(r,state,draft){
    const next=rows[rows.indexOf(r)+1]||rows.find(x=>x!==r);
    const candidate=state==='approved'&&!!draft.candidate;
    const op={approved:'approve',returned:'return',removed:'remove'}[state];
    if(!await run(op,{seq:r.seq,note:draft.note?.trim()||'',candidate},'《'+r.title+'》'+states[state]+(candidate?'，已加入候选':'')))return;
    store(old=>{const copy={...old};delete copy[r.seq];return copy});
    if(state==='removed'){change({...initial,group:'history'});mark(r.seq)}
    else if(next)mark(next.seq);
    else{show(false);change(initial);mark(null)}
  }
  return <main className="ib-shell" data-show={detail&&!!item} aria-busy={busy}>
    <Badge/>

      <header className="ib-header"><Brand/>
        <nav aria-label="管理导航">{nav.map(label=><button key={label} aria-current={page===label?'page':undefined}
          onClick={()=>{navigate(label);show(false)}}>{label}{label===nav[1]&&pending>0&&<small>{pending}</small>}</button>)}</nav>
        <div className="ib-tools">
          <small>UID {uid}</small><TideSky scene={tide[0]} onChange={tide[1]}/>
          <button className="ib-leave" onClick={exit}><LogOut size={15}/>退出管理</button>
        </div>
      </header>
      {error&&<div className="ed-warning" role="alert">{error} <button onClick={()=>run('queue')}>刷新列表</button><button onClick={()=>fail('')}>关闭</button></div>}
      {!snapshot?<div className="ib-empty">{!error&&'正在加载投稿…'}</div>:page===nav[0]?
        <Curator key={uid} owner={uid} {...{entries,board,busy,run,details,buffer,update}}/>:page===nav[1]?<div className="ib-inbox">
        <Queue {...{entries,item,rows,filters,filter,select,drafts}} reset={()=>run('queue')}/>
        {item?<Inspector key={item.seq} {...{entries,rows,select,edit,decide,toggle,uid,busy}} item={{...item,exhibited:board.live?.order.includes(item.seq)}}
          draft={drafts[item.seq]||{}} back={()=>show(false)}/>:
          <div className="ib-empty"><svg><use href="#ib-cat"/></svg>
          {pending===0&&group==='pending'?'投稿都处理完了':'没有匹配的投稿'}
          <button onClick={()=>filter(pending?initial:{...initial,group:'history'})}>{pending?'查看全部待审':'查看已处理'}</button></div>}
      </div>:<Collection page={page} entries={entries} open={details}/>}
      {message&&<div role="status" className="ib-toast"><Check size={17}/>{message}</div>}
    </main>;
}
