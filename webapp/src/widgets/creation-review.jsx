import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUpRight, RefreshCw, X, Globe, ChevronRight } from 'lucide-react';
import { reviewRequest as request } from '../utils/creation-review';
import '../css/creation-review.css';
import ReviewDesk from './review-desk';
import {art} from './editors/art';
export { ReviewDesk };

const categories = ['生活','趣味','学习','工作','创意','其他'];
const labels = {pending:'审核中',approved:'已上架',returned:'已退回',removed:'已下架',replaced:'已更新'};

function Sheet({name,close,children}) {
  const ref=useRef(null);
  useEffect(()=>{
    const el=ref.current;
    el.showModal();
    return ()=>el.close();
  },[]);
  return createPortal(<dialog ref={ref} aria-label={name} className="qp qp-sheet" onCancel={e=>{e.preventDefault();close()}}>
    <div className="qp-line"><h2>{name}</h2><button type="button" onClick={close} aria-label="关闭"><X size={18}/></button></div>
    {children}
  </dialog>,document.body);
}

function Loading({error,retry}) {
  return error ? <p role="alert">{error} <button onClick={retry}>重试</button></p> : <p role="status">正在读取造物…</p>;
}

function useList(action,trigger=0) {
  const [state,set]=useState({});
  const [revision,bump]=useState(0);
  useEffect(()=>{
    let active=true;
    if (action !== 'gallery') set({});
    request(action).then(data=>{if(active)set({data})},e=>{if(active)set({error:e.message})});
    return ()=>{active=false};
  },[action,revision,trigger]);
  return {...state,retry:()=>bump(n=>n+1)};
}

function PublicLink({url}) {
  return <a className="qp-link" href={url} target="_blank" rel="noreferrer"><Globe size={14}/>{new URL(url).host}<ArrowUpRight size={15}/></a>;
}

function Form({work,last,back,done}) {
  const [busy,setBusy]=useState(false);
  const [error,fail]=useState('');
  async function apply(e){
    e.preventDefault();
    const form=Object.fromEntries(new FormData(e.currentTarget));
    setBusy(true);fail('');
    try {
      await request('apply',{...form,consent:form.consent==='on',id:work.id,release:work.release});
      done();
    } catch(e) {fail(e.message);setBusy(false)}
  }
  return <form onSubmit={apply}>
    <div className="qp-paper"><div className="qp-line"><b className="ed-work-name">{art(work)&&<img alt="" src={art(work).cover}/>}{work.title}</b><button type="button" disabled={busy} onClick={back}>重新选择</button></div>
      <PublicLink url={work.url}/><small>送审版本 · {work.release.slice(0,12)}</small></div>
    {last?.note && <p>上次反馈　{last.note}</p>}
    <div className="qp-fields">
      <label>造物名称<input required maxLength={48} name="title" defaultValue={last?.title||work.title}/></label>
      <label>分类<select name="category" defaultValue={last?.category}>{categories.map(c=><option key={c}>{c}</option>)}</select></label>
    </div>
    <label>一句话介绍<input name="brief" required maxLength={160} placeholder="它能帮大家做什么？" defaultValue={last?.brief}/></label>
    <label>使用方法<textarea name="instructions" required rows="3" maxLength={600} placeholder="第一次打开，可以先试试…" defaultValue={last?.instructions}/></label>
    <label className="qp-consent"><input type="checkbox" name="consent" required/><span>我确认有权分享这件造物，同意将本版完整代码和资料交给审核员。通过后在造物库展示介绍和链接。公开造物的源码也可能经原平台访问。</span></label>
    {error&&<p role="alert">{error}</p>}
    <button type="submit" className="qp-main" disabled={busy}>{busy?'正在获取版本代码…':'提交审核'}</button>
  </form>;
}

function MyWorks({close}){
  const {data,error,retry}=useList('mine');
  const [work,select]=useState(null);
  const [sent,mark]=useState(false);
  const last=w=>data.history.find(r=>r.id===w.id);
  return <Sheet name={sent?'已经送审':work?'填写上架资料':'公开我的造物'} close={close}>
    {sent&&<p role="status">小巴已把这版代码和介绍送到审核台。通过后，大家就能在造物库看到它。</p>}
    {!data?<Loading error={error} retry={retry}/>:work?
      <Form work={work} last={last(work)} back={()=>{select(null);retry()}} done={()=>{select(null);mark(true);retry()}}/>:
      <>
        {!sent&&<p>选择一件已经有公网链接的造物。链接可以直接分享，造物库会在审核通过后收录。</p>}
        {!data.works.length&&<div className="qp-paper">还没有造物。和小巴说「把这个变成造物」，拿到链接后再回来。</div>}
        {data.works.map(w=>{
          const r=last(w);
          const pending=r?.state==='pending';
          const active=data.history.some(i=>i.id===w.id&&i.release===w.release&&i.state==='approved');
          const ready=w.visibility==='public'&&w.release;
          return <div key={w.id} className="qp-paper">
            <div className="qp-line"><b className="ed-work-name">{art(w)&&<img alt="" src={art(w).cover}/>}{w.title}</b>
              {pending||!ready||active?<small>{pending?'审核中':!ready?'需先公开部署':'已上架'}</small>:
              <button type="button" className="qp-main" onClick={()=>{mark(false);select(w)}}>{r?.state==='returned'?'修改重投':'选择这件'}<ChevronRight size={15}/></button>}</div>
            {ready?<PublicLink url={w.url}/>:<small>请先让小巴生成可公开访问的链接。</small>}
            {r&&<small>V{r.version} · {labels[r.state]}{r.note?' · '+r.note:''}{r.release!==w.release?' · 线上已有新版':''}</small>}
          </div>
        })}
        <button onClick={retry}><RefreshCw size={14}/>刷新我的造物</button>
        {data.history.length>0&&<details><summary>投稿记录</summary>{data.history.map(r=><p key={r.seq}>{r.title} · V{r.version} · {labels[r.state]}　{r.note}</p>)}</details>}
      </>}
  </Sheet>;
}

export function PublishButton(){
  const [opened,show]=useState(false);
  return <div className="qp qp-entry"><button className="qp-main" type="button" onClick={()=>show(true)}>公开我的造物<ArrowUpRight size={16}/></button>
    {opened&&<MyWorks close={()=>show(false)}/>}</div>;
}

export function Catalogue({children,tide}){
  const {data,error,retry}=useList('gallery');
  const [desk,show]=useState(false);
  const [item,select]=useState(null);
  const [message,fail]=useState('');
  useEffect(()=>{
    const refresh=()=>{if(!document.hidden&&!item&&!desk)retry()};
    document.addEventListener('visibilitychange',refresh);
    return ()=>document.removeEventListener('visibilitychange',refresh);
  },[desk,item]);
  async function open(r) {
    const tab=window.open('about:blank','_blank');
    if(tab)tab.opener=null;
    try {
      const {url}=await request('open',{seq:r.seq});
      if(tab)tab.location.replace(url);else location.assign(url);
    } catch(e){tab?.close();fail(e.message);retry()}
  }
  const works=(data?.items||[]).map(work=>({...work,cover:art(work)?.cover,description:work.brief,community:true}));
  const panel=desk ? <ReviewDesk tide={tide} changed={retry} exit={()=>{show(false);retry()}}/> :
    !data ? <div className="qp"><Loading error={error} retry={retry}/></div> : null;
  return <>
    {children({works,issue:data?.issue,admin:data?.admin,desk,panel,refresh:retry,
      toggleDesk:()=>show(!desk),select:work=>{fail('');select(work)}})}
    {item&&<Sheet name={item.title} close={()=>select(null)}>
      {item.cover&&<img className="ed-work-art" src={item.cover} alt=""/>}<small>{item.category} · {item.author} · V{item.version}</small>
      <p>{item.brief}</p><div className="qp-paper">{item.instructions}</div>
      {message&&<p role="alert">{message}</p>}
      <button className="qp-main" onClick={()=>open(item)}>打开造物<ArrowUpRight size={15}/></button>
    </Sheet>}
  </>;
}
