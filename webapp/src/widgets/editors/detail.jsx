import React,{useEffect,useRef,useState} from 'react';
import {ArrowLeft,Bookmark,Check,ChevronLeft,ChevronRight,Download,FileText,Maximize,Minimize,
  Monitor,Smartphone,RotateCw,Undo2,X,ChevronDown,PenLine,History,Archive} from 'lucide-react';
import {WorkCover} from '../submission-cover';
import {dateOf,states,art} from './art';
import {reviewRequest as request} from '../../utils/creation-review';

export function Tool({name,children,...rest}){
  return <button type="button" className="ib-tool" title={name} aria-label={name} {...rest}>{children}</button>;
}

export function Preview({item}){
  const [phone,resize]=useState(false);
  const [serial,reload]=useState(0);
  const [wide,expand]=useState(false);

  const panel=useRef(null);
  const title=item.title;
  const [srcDoc,set]=useState(''), [busy,wait]=useState(false), [problem,fail]=useState('');
  async function load(){
    wait(true);fail('');
    try {
      const {text}=await request('source',{seq:item.seq,file:'index.html',preview:true});
      set(`<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; base-uri 'none'; form-action 'none'">`+text);
    }catch(e){fail(e.message)}finally{wait(false)}
}
  useEffect(()=>{
    if(!wide)return;
    const esc=e=>{if(e.key==='Escape'&&!document.fullscreenElement)expand(false)};
    document.addEventListener('keydown',esc);
    return ()=>document.removeEventListener('keydown',esc);
  },[wide]);
  useEffect(()=>{
    const change=()=>expand(document.fullscreenElement===panel.current);
    document.addEventListener('fullscreenchange',change);
    return ()=>document.removeEventListener('fullscreenchange',change);
  },[]);
  async function zoom(){
    if(document.fullscreenElement){await document.exitFullscreen();return}
    if(wide){expand(false);return}
    try{await panel.current.requestFullscreen()}catch{expand(true)}
  }
  return <section className="ib-stage" ref={panel} data-wide={wide} data-phone={phone} aria-label="作品预览">
    {!srcDoc?<div className="ed-start">
      <WorkCover item={item} fallback={art(item)?.cover}/>
      <div><small>送审快照　/　V{item.version}</small>
        {['static','public-html'].includes(item.mode)?<button className="ib-primary" disabled={busy} onClick={load}>{busy?'正在读取…':'预览送审版本'}</button>:
        <a href={item.url} target="_blank" rel="noreferrer">访问线上作品 ↗</a>}
        <small>{problem||(item.mode==='public-html'?'旧版应用仅保存公开入口 HTML，不含服务端代码和外链资源。':'仅运行独立单页，其他资源请对照代码包查看。')}</small>
      </div></div>:<><div className="ib-frame">
      <iframe title={title+' · 送审预览'} key={serial} sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={srcDoc}/>
    </div>
    <div className="ib-devices">
      <Tool name="桌面预览" aria-pressed={!phone} onClick={()=>resize(false)}><Monitor/></Tool>
      <Tool name="手机预览" aria-pressed={phone} onClick={()=>resize(true)}><Smartphone/></Tool>
      <i/><Tool name="刷新预览" onClick={()=>reload(n=>n+1)}><RotateCw/></Tool>
      <Tool name={wide?'退出全屏':'全屏预览'} onClick={zoom}>{wide?<Minimize/>:<Maximize/>}</Tool>
      <Tool name="关闭预览" onClick={()=>{set("");if(wide)zoom()}}><X/></Tool>
    </div></>}
  </section>;
}

function Code({item}){
  const [files,list]=useState([]),[name,select]=useState(''),[result,show]=useState(),[error,fail]=useState(''),[busy,wait]=useState(false);
  useEffect(()=>{
    let active=true;
    request('source',{seq:item.seq}).then(({files})=>{
      if(active){list(files);select((files.find(f=>f.name==='index.html')||files[0]).name)}
    },e=>{if(active)fail(e.message)});
    return ()=>{active=false};
  },[item.seq]);
  useEffect(()=>{
    if(!name)return;
    let active=true;
    show(null);fail('');
    request('source',{seq:item.seq,file:name}).then(data=>{if(active)show(data)},e=>{if(active)fail(e.message)});
    return ()=>{active=false};
  },[item.seq,name]);
  async function download(){
    wait(true);
    try{
      const {zip}=await request('source',{seq:item.seq,download:true});
      const a=document.createElement('a');
      a.href=URL.createObjectURL(new Blob([Uint8Array.from(atob(zip),c=>c.charCodeAt(0))],{type:'application/zip'}));
      a.download=item.id+'-v'+item.version+'.zip';a.click();
      setTimeout(()=>URL.revokeObjectURL(a.href),30000);
    }catch(e){fail(e.message)}finally{wait(false)}
  }
  return <div className="ib-code">
    <div className="ib-line"><label><FileText size={16}/>
      <select aria-label="选择文件" value={name} onChange={e=>select(e.target.value)}>
        {files.map(f=><option key={f.name}>{f.name}</option>)}
      </select></label>
      <button disabled={busy} onClick={download}><Download size={15}/>下载代码包</button>
    </div>
    <small>{item.mode==='public-html'?'入口 HTML':'提交'} {item.commit_id.slice(0,10)}　·　SHA-256 {item.digest.slice(0,16)}　{result?.truncated?'仅显示前 256 KiB':''}</small>
    {error?<p role="alert">{error}</p>:<pre tabIndex={0}>{result?.text||'正在读取…'}</pre>}
  </div>;
}

const actions={approve:'通过并上架',remove:'下架',return:'退回',select:'加入候选',unselect:'移出候选',replace:'已替换'};
function Log({entries}){
  return <ol className="ib-events">
    {entries.flatMap(r=>[
      ...(r.log.length?r.log:r.decided?[{action:r.state,actor:r.reviewer,at:r.decided,note:r.note}]:[]).map((l,i)=>
        <li key={r.seq+'d'+i}><strong>V{r.version} · {actions[l.action]||states[l.action]}</strong>
        <small>{l.actor==='editorial'?'晴间选送':'审核员 ' + l.actor}{l.actor===r.owner?' · 本人审核':''}　{dateOf(l.at)}</small>{l.note&&<p>{l.note}</p>}</li>),
      <li key={r.seq+'s'}><strong>投稿 · V{r.version}</strong><small>{r.author}　{dateOf(r.submitted)}</small></li>
    ])}
  </ol>;
}

function Decision({item,draft,edit,decide,toggle}){
  const [action,set]=useState('');
  const [error,warn]=useState(false);
  const field=useRef(null);
  const pending=item.state==='pending';
  const removing=action==='removed';
  const returning=action==='returned';
  const required=removing||returning;
  function submit(){
    if(required&&!draft.note?.trim()){warn(true);field.current?.focus();return}
    decide(item,required?action:'approved',draft);
  }
  function cancel(){set('');warn(false)}
  function write(mode){warn(false);set(mode)}
  return <footer className="ib-decision">
    {action&&<div className="ib-compose" onKeyDown={e=>{if(e.key==='Escape')cancel()}}>
      <div className="ib-line">
        <label htmlFor="ib-note">{removing?(item.exhibited?'下架原因（本期展览将同步撤展）':'下架原因'):returning?'退回原因':'给作者的审核意见'}</label>
        <small>{(draft.note||'').length} / 500</small>
        <Tool name="收起意见" onClick={cancel}><X/></Tool>
      </div>
      <textarea id="ib-note" aria-invalid={error} ref={field} autoFocus rows={3} maxLength={500}
        placeholder={required?'写下具体原因，作者会看到这段话。':'通过时可以留空。'}
        value={draft.note||''} onChange={e=>{warn(false);edit({note:e.target.value})}}/>
      {error&&<span role="alert">请填写{removing?'下架':'退回'}原因</span>}
    </div>}
    <div className="ib-line ib-actions">
    {required?<><span className="ib-minor">V{item.version} · {item.title}</span>
      <button className="ib-ghost" onClick={cancel}>取消</button>
      <button className="ib-danger" onClick={submit}>{removing?'确认下架':'确认退回'}</button></>:
     pending?<><button className="ib-write" onClick={()=>action?cancel():write('note')} aria-expanded={!!action}>
        <PenLine size={16}/>{draft.note?'已暂存意见':'审核意见'}<ChevronDown size={13}/></button>
      <label className="ib-candidate" title="通过后同时加入策展候选">
        <input type="checkbox" checked={!!draft.candidate} onChange={e=>edit({candidate:e.target.checked})}/>
        加入策展候选</label>
      <button className="ib-ghost" onClick={()=>write('returned')}><Undo2 size={16}/>退回修改</button>
      <button className="ib-primary" onClick={submit}><Check size={17}/>通过并上架</button></>:
      <><span className="ib-minor"><History size={16}/>{states[item.state]} · {dateOf(item.decided)}</span>
      {item.state==='approved'&&<>
        <button className="ib-plain" aria-pressed={!!item.candidate} onClick={()=>toggle(item)}><Bookmark fill={item.candidate?'currentColor':'none'} size={15}/>{item.candidate?'已加入候选':'加入策展候选'}</button>
        <button className="ib-ghost" onClick={()=>write('removed')}><Archive size={14}/>下架作品</button>
      </>}</>}
    </div>
  </footer>;
}

export function Inspector({item,entries,rows,select,back,...actions}){
  const [tab,view]=useState(0);
  const scroll=useRef(null);

  const index=rows.findIndex(r=>r.seq===item.seq);
  const versions=entries.filter(v=>v.id===item.id).sort((a,b)=>b.seq-a.seq);
  const previous=versions.find(r=>r.seq<item.seq&&r.state==='returned');
  const tabs=['作品介绍','代码文件','审核记录'];
  return <article className="ib-detail" aria-label="投稿详情">
    <header className="ib-title ib-line">
      <Tool name="返回投稿列表" onClick={back}><ArrowLeft/></Tool>
      <div className="ib-heading"><div><h1>{item.title}</h1><span>{item.category}</span></div>
        <div className="ib-credit">{item.author}{item.owner===actions.uid?' · 我的投稿':null}<i/> {dateOf(item.submitted)} 投稿 <i/> V{item.version}</div>
      </div>
      <div className="ib-turn">
        <small>{index+1}　/　{rows.length}</small>
        <Tool name="上一篇投稿" disabled={index===0} onClick={()=>select(rows[index-1])}><ChevronLeft/></Tool>
        <Tool name="下一篇投稿" disabled={index===rows.length-1} onClick={()=>select(rows[index+1])}><ChevronRight/></Tool>
      </div>
    </header>
    <div className="ib-scroll" data-tab={tab} ref={scroll}>
      <div hidden={tab!==0}><Preview item={item}/></div>
      <div className="ib-subtabs" role="group" aria-label="投稿资料">
        {tabs.map((name,i)=><button key={name} aria-pressed={i===tab} onClick={()=>{view(i);scroll.current.scrollTop=0}}>{name}</button>)}
      </div>
      {tab===0?<div className="ib-prose">
        {item.state==='pending'&&previous&&<div className="ib-reason">上次退回　{previous.note}</div>}
        {item.state!=='pending'&&item.note&&<div className="ib-reason">审核意见　{item.note}</div>}
        <p>{item.brief}</p>
        <p><strong>使用方法</strong>{item.instructions}</p><a rel="noreferrer" target="_blank" href={item.url}>查看线上作品 ↗</a>
      </div>:tab===1?<Code item={item}/>:<Log entries={versions}/>}
    </div>
    <fieldset disabled={actions.busy}><Decision key={item.state} item={item} {...actions}/></fieldset>
  </article>;
}
