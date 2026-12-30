import React, { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUpRight, RefreshCw, X, Globe, ChevronRight } from 'lucide-react';
import { getAuthRevision } from '../auth-session';
import { reviewRequest as request } from '../utils/creation-review';
import '../css/creation-review.css';
import ReviewDesk from './review-desk';
import { CoverInput, WorkCover } from './submission-cover';
import CreationLikes from './creation-likes';
import {referenceDraft,transferSelection} from '../utils/creation-reference';
import {art} from './editors/art';
export { ReviewDesk };

const categories = ['生活','趣味','学习','工作','创意','其他'];
const labels = {pending:'审核中',approved:'已上架',returned:'已退回',removed:'已下架',replaced:'已更新'};

function Sheet({name,close,children,busy}) {
  const ref=useRef(null);
  useEffect(() => { ref.current.scrollTop = 0; }, [name]);
  useEffect(()=>{
    const el=ref.current;
    el.showModal();
    return ()=>el.close();
  },[]);
  return createPortal(<dialog ref={ref} aria-label={name} className="qp qp-sheet" onCancel={e=>{e.preventDefault();if (!busy) close()}}>
    <div className="qp-line"><h2>{name}</h2><button disabled={busy} type="button" onClick={close} aria-label="关闭"><X size={18}/></button></div>
    {children}
  </dialog>,document.body);
}

function Loading({error,retry}) {
  return error ? <p role="alert">{error} <button onClick={retry}>重试</button></p> : <p role="status">正在读取造物…</p>;
}

function useList(action) {
  const [state,set]=useState({});
  const [revision,bump]=useState(0);
  const reading=useRef(false);
  const lastLoaded=useRef(0);
  const retry=useCallback(()=>bump(n=>n+1),[]);
  const refresh=useCallback(()=>{
    if (!reading.current && Date.now()-lastLoaded.current>=30000) retry();
  },[retry]);
  useEffect(()=>{
    const controller=new AbortController();
    const {signal}=controller;
    const session=getAuthRevision();
    reading.current=true;
    const current=()=>!signal.aborted && (action!=='gallery' || session===getAuthRevision());
    const onPreview=data=>{
      // A background refresh must not shrink an already visible collection.
      if(current())set(prev=>prev.data ? prev : {data});
    };
    if (action !== 'gallery') set({});
    else set(prev=>prev.error ? {data:prev.data} : prev);
    const result=action==='gallery' ? request(action,{}, {signal,onPreview}) : request(action);
    result.then(data=>{
      if(!current())return;
      lastLoaded.current=Date.now();
      set({data});
    },e=>{
      if(!current())return;
      const keep=action==='gallery' && ![401,403].includes(e?.status);
      set(prev=>({data:keep ? prev.data : undefined,error:e?.message || '暂时无法加载造物。'}));
    }).finally(()=>{if(!signal.aborted)reading.current=false});
    return ()=>controller.abort();
  },[action,revision]);
  function updateLikes(seq,{likes,liked}){
    set(prev=>prev.data?{...prev,data:{...prev.data,items:prev.data.items.map(row=>
      row.seq===seq?{...row,likes,liked}:row)}}:prev);
  }
  function invalidate(){
    // A known removal or moderation change must not survive a failed reload.
    set({});
    retry();
  }
  return {...state,retry,refresh,invalidate,updateLikes};
}

function PublicLink({url}) {
  return <a className="qp-link" href={url} target="_blank" rel="noreferrer"><Globe size={14}/>{url.replace(/^https?:\/\//, '').replace(/\/$/, '')}<ArrowUpRight size={15}/></a>;
}

const snapshotLabel = work => work.mode === 'public-html' ? '公开页面代码' : '已发布版本源码';

function SubmissionFields({ work, draft, update, error, note }) {
  const field = name => ({ value: draft[name], onChange: event => update(name, event.target.value) });
  return <fieldset className="qp-submission">
    <legend>{work.title}</legend>
    <PublicLink url={work.url}/>
    <small>{snapshotLabel(work)}　·　{work.release.slice(0, 10)}</small>
    {note && <p>上次反馈　{note}</p>}
    <CoverInput title={work.title} value={draft.cover} update={update}/>
    <div className="qp-fields">
      <label>造物名称<input required maxLength={48} {...field('title')}/></label>
      <label>分类<select {...field('category')}>{categories.map(c => <option key={c}>{c}</option>)}</select></label>
    </div>
    <label>一句话介绍<input required maxLength={160} placeholder="它能帮大家做什么？" {...field('brief')}/></label>
    <label>使用方法<textarea required rows="2" maxLength={600} placeholder="第一次打开，可以先试试…" {...field('instructions')}/></label>
    {error && <p role="alert">{error}</p>}
  </fieldset>;
}

function MyWorks({ close }) {
  const { data, error, retry } = useList('mine');
  const [picked, pick] = useState([]);
  const [drafts, setDrafts] = useState({});
  const [editing, edit] = useState(false);
  const [progress, report] = useState('');
  const [sent, mark] = useState([]);
  const [errors, fail] = useState({});
  const [session] = useState(getAuthRevision);
  const busy = Boolean(progress) || picked.some(id => drafts[id]?.cover === null);
  const history = data?.history || [];
  const works = (data?.works || []).filter(w => w.visibility === 'public' && w.release && w.url);
  const last = w => history.find(r => r.id === w.id);
  const selected = works.filter(w => picked.includes(w.id));
  const status = w => {
    if (sent.includes(w.id) || history.some(r => r.id === w.id && r.state === 'pending')) return '审核中';
    if (history.some(r => r.id === w.id && r.release === w.release && r.state === 'approved')) return '已上架';
    return '';
  };
  function toggle(work) {
    const { id } = work;
    if (picked.includes(id)) return pick(picked.filter(key => key !== id));
    const prev = last(work);
    if (!drafts[id]) setDrafts({ ...drafts, [id]: {
      title: (prev?.title || work.title).slice(0,48), category: prev?.category || categories[0],
      brief: (prev?.brief || work.description || '').slice(0,160), instructions: prev?.instructions || '',
    } });
    pick([...picked, id]);
  }
  async function apply(event) {
    event.preventDefault();
    if (busy || !selected.length) return;
    const done = [], failures = {};
    for (const [index, work] of selected.entries()) {
      if (session !== getAuthRevision()) {
        failures[work.id] = '账号已切换，请重新打开。';
        break;
      }
      report('正在送审 ' + (index + 1) + ' / ' + selected.length);
      try {
        await request('apply', { ...drafts[work.id], id: work.id, release: work.release, consent: true });
        done.push(work.id);
      } catch (e) { failures[work.id] = e.message; }
    }
    const remaining = picked.filter(id => !done.includes(id));
    mark([...sent, ...done]);
    pick(remaining);
    report('');
    fail(failures);
    if (!remaining.length) { edit(false); retry(); }
  }
  return <Sheet name={editing ? '填写上架资料' : '公开我的造物'} close={close} busy={busy}>
    {!!sent.length && <p role="status">已送审 {sent.length} 件造物，可在投稿记录查看进度。</p>}
    {!data ? <Loading error={error} retry={retry}/> : editing ?
      <form onSubmit={apply}>
        <fieldset className="qp-batch" disabled={busy}>
          {selected.map(work => <SubmissionFields key={work.id} work={work} draft={drafts[work.id]}
            note={last(work)?.note} error={errors[work.id]} update={(key, value) =>
              setDrafts(current => ({ ...current, [work.id]: { ...current[work.id], [key]: value } }))}/>)}
          <label className="qp-consent"><input type="checkbox" required name="consent"/>
            <span>我有权分享所选造物，同意将对应代码和资料交给审核员。审核通过后在造物库展示封面、介绍和公网链接。
              {selected.some(w => w.mode === 'public-html') && '旧版应用仅提交公开入口 HTML，不含外链资源和服务端代码。'}
            </span>
          </label>
        </fieldset>
        {Object.keys(errors).length > 0 && <p role="alert">未送审的造物已保留，请核对后重试。若版本已变化，请返回刷新。</p>}
        <div className="qp-line qp-submit-bar">
          <button type="button" disabled={busy} onClick={() => edit(false)}>返回选择</button>
          <button type="submit" className="qp-main" disabled={busy}>{progress || '提交审核 · ' + selected.length + ' 件'}</button>
        </div>
      </form> :
      <>
        <p>勾选个人仓库中已有公网链接的造物。提交时会自动读取代码。</p>
        {data.issues?.map(issue => <p key={issue} role="alert">{issue}</p>)}
        {!works.length && !data.issues?.length && <div className="qp-paper">还没有可公开的造物。和小巴说「把这个变成造物」，生成公网链接后再刷新。</div>}
        <div className="qp-vault-list">
          {works.map(w => {
            const r = last(w);
            const state = status(w);
            return <div key={w.id} className="qp-vault-item">
              <label>
                <input type="checkbox" aria-label={w.title} checked={picked.includes(w.id)} disabled={Boolean(state)}
                  onChange={() => toggle(w)}/>
                <b>{w.title}</b><small>{state || (r?.state === 'returned' ? '修改重投' : snapshotLabel(w))}</small>
              </label>
              <PublicLink url={w.url}/>
              {r && <small>V{r.version} · {labels[r.state]}{r.note ? ' · ' + r.note : ''}{r.release !== w.release ? ' · 线上已有新版' : ''}</small>}
            </div>;
          })}
        </div>
        {!!history.length && <details><summary>投稿记录</summary>{history.map(r =>
          <p key={r.seq}>{r.title} · V{r.version} · {labels[r.state]}　{r.note}</p>)}</details>}
        <div className="qp-line qp-submit-bar">
          <button type="button" onClick={() => { pick([]); mark([]); fail({}); retry(); }}><RefreshCw size={14}/>刷新仓库</button>
          <button type="button" className="qp-main" disabled={!selected.length} onClick={() => edit(true)}>
            填写资料{selected.length ? ' · ' + selected.length + ' 件' : ''}<ChevronRight size={15}/>
          </button>
        </div>
      </>}
  </Sheet>;
}

export function PublishButton(){
  const [opened,show]=useState(false);
  return <div className="qp qp-entry"><button className="qp-main" type="button" onClick={()=>show(true)}>公开我的造物<ArrowUpRight size={16}/></button>
    {opened&&<MyWorks close={()=>show(false)}/>}</div>;
}

export function Catalogue(props){
  const [session,change]=useState(getAuthRevision);
  useEffect(()=>{
    const reset=()=>change(getAuthRevision());
    window.addEventListener('cc:auth-changed',reset);
    return ()=>window.removeEventListener('cc:auth-changed',reset);
  },[]);
  return <SessionCatalogue key={session} {...props}/>;
}

function SessionCatalogue({children,tide,onIdea}){
  const {data,error,retry,refresh,invalidate,updateLikes}=useList('gallery');
  const [preparing,prepare]=useState(null);
  const [desk,show]=useState(false);
  const [item,select]=useState(null);
  const [message,fail]=useState('');
  useEffect(()=>{
    const resume=()=>{if(!document.hidden&&!item&&!desk)refresh()};
    document.addEventListener('visibilitychange',resume);
    return ()=>document.removeEventListener('visibilitychange',resume);
  },[desk,item,refresh]);
  async function open(r) {
    const tab=window.open('about:blank','_blank');
    if(tab)tab.opener=null;
    try {
      const {url}=await request('open',{seq:r.seq});
      if(tab)tab.location.replace(url);else location.assign(url);
    } catch(e){
      tab?.close();
      fail(e.message);
      if([403,404,409].includes(e.status)){
        select(null);
        invalidate();
      }else retry();
    }
  }
  async function remix(work) {
    if(preparing)return;
    prepare(work.seq);fail('');
    try {
      if(!onIdea) return transferSelection(work.seq,data?.uid);
      const idea=await referenceDraft(work.seq);
      select(null);
      await onIdea(idea);
    } catch(e){fail(e.message)}
    finally{prepare(null)}
  }
  const works=data?.items || [];
  const panel=desk ? <ReviewDesk tide={tide} changed={invalidate} exit={()=>{show(false);retry()}}/> :
    !data || error ? <div className="qp"><Loading error={error} retry={retry}/></div> :
    data.partial ? <div className="qp"><p role="status">正在加载其余造物…</p></div> :
    data.incomplete ? <div className="qp"><p role="status">部分造物暂时无法核对，已隐藏。<button onClick={retry}>重新检查</button></p></div> : null;
  return <>
    {children({works,viewer:data?.uid,remix,preparing,ready:!!data && (!data.incomplete || works.length>0),issue:data?.issue,admin:data?.admin,desk,panel,refresh,
      toggleDesk:()=>show(!desk),select:work=>{fail('');select(work)}})}
    {!item&&message&&<div className="qp qp-failure" role="alert">{message}<button onClick={()=>fail('')}>关闭</button></div>}
    {item&&<Sheet name={item.title} busy={!!preparing} close={()=>select(null)}>
      <WorkCover className="ed-work-art" item={item} fallback={art(item)?.cover}/><div className="qp-byline"><span>{item.author==='晴间选送'?item.author:'作者 · '+item.author}</span>
        <span>{item.category} · V{item.version}</span></div>
      <p>{item.brief}</p>
      {data?.issue?.order.includes(item.seq)&&data.issue.design?.notes?.[item.seq]&&<p className="qp-note">策展短评　{data.issue.design.notes[item.seq]}</p>}
      <div className="qp-paper"><strong>使用说明</strong>{item.instructions}</div>
      <CreationLikes key={item.seq} item={item} account={data?.uid} changed={updateLikes}/>
      {message&&<p role="alert">{message}</p>}
      <div className="qp-actions qp-work-actions">
        <button className="qp-main" onClick={()=>open(item)}>打开造物<ArrowUpRight size={15}/></button>
        <button disabled={!!preparing} onClick={()=>remix(item)}>{preparing?'正在准备…':'我也要做'}</button>
      </div>
    </Sheet>}
  </>;
}
