import {loadScene,saveScene} from './free-storage';
import React,{useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {ArrowLeft,ArrowUp,ArrowUpRight,BookOpen,Blocks,Check,ChevronDown,Code2,Download,History,ImagePlus,Maximize,Minimize,Monitor,MousePointer2,Plus,RotateCcw,Save,Smartphone,Square,X} from 'lucide-react';
import mascot from '../mascot.svg?raw';
import {useCollection} from './collection';
import {references} from './curation-chat';
import {ReactImport} from './free-react-import';
import {insertComponent} from './free-react-files';
import {validPage} from './free-design';
import {components,readPart} from './free-parts';
import {generateScene,inspectScene} from './free-check';
import {readerDocument,exhibitionFile} from './free-reader';
import styles from './free-studio.css?inline';

const noParts=[];
const empty={title:'未命名展览',intro:'',order:[]};
const choices=[
 ['换个世界','重新创作整个场景。把作品变成漂在夜海上的三座发光小岛。鼠标经过时，海面跟着泛起涟漪，点灯塔进入作品。'],
 ['添个机关','保留构图和现有玩法。画一个可以拨动的老式开关，拨一下让整个展厅从深夜变成清晨，再拨一次恢复。'],
 ['聊聊设计','先不要改画面。从艺术展览中找两个具体参考，讲讲可以怎样改造现在的参观体验。'],
];
const storageKey=name=>'qingjian-free-v1-'+name;
const time=ms=>new Date(ms).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'});
const flatten=({seq,title,author,brief,instructions,cover})=>({seq,title,author,brief,instructions,cover:cover?.startsWith('data:image/')?cover:undefined});

function collect(state,seed,s,lookup){
  try{
    if(state?.versions?.length&&state.versions.every(v=>validPage(v.page)&&v.order.every(n=>lookup[n]))&&state.versions[state.index])return state;
  }catch{/* Preserve the original canvas if storage is unavailable. */}
  const versions=seed?.filter(v=>validPage(v.page)&&v.order.every(n=>lookup[n]))||[];
  return {versions:versions.map(({parts,...rest})=>rest),index:versions.length-1,assets:[],parts:versions.at(-1)?.parts||[],order:versions.at(-1)?.order||s.order};
}

function Stage({bundle,report,select,pick}){
  const channel=useRef();
  const frame=useRef();
  const doc=useMemo(()=>readerDocument(bundle.page),[bundle]);
  const callbacks=useRef();
  callbacks.current={report,select,pick};
  useEffect(()=>()=>channel.current?.close(),[]);
  useLayoutEffect(()=>{channel.current?.postMessage(pick)},[pick]);
  function start(){
    channel.current?.close();
    const {port1,port2}=new MessageChannel();
    channel.current=port1;
    port1.onmessage=({data})=>{
      if(channel.current!==port1)return;
      if(data.type==='error')callbacks.current.report(data.value);
      if(data.type==='ready'){callbacks.current.report(null);port1.postMessage(callbacks.current.pick)}
      if(data.type==='select')callbacks.current.select(data.value);
    };
    frame.current.contentWindow.postMessage(bundle,'*',[port2]);
  }
  return <iframe ref={frame} sandbox="allow-scripts allow-downloads" title="展览现场" referrerPolicy="no-referrer" srcDoc={doc} onLoad={start}/>;
}

function Tool({icon:Icon,title,active,onClick,disabled,children}){
  return <button type="button" aria-label={title} title={title} aria-pressed={active} disabled={disabled} onClick={onClick}><Icon size={16} strokeWidth={1.8}/>{children}</button>;
}
const phases={connect:'正在连接模型',connected:'已连接，等待第一段内容',answer:'正在构思',title:'拟定展名',css:'绘制样式',html:'搭建场景',js:'编写交互',patch:'局部改稿',end:'整理生成结果',check:'运行预览'};
function Progress({status}){
  const [start]=useState(Date.now),[seconds,tick]=useState(0);
  useEffect(()=>{const t=setInterval(()=>tick(Math.floor((Date.now()-start)/1000)),1000);return ()=>clearInterval(t)},[start]);
  const {phase='connect',attempt,repair,chars,width,title}=status;
  const step=phase==='check'?2:['connect','connected'].includes(phase)?0:1;
  return <div className="fd-progress">
    <div><i/>{attempt?'自动修复 · ':''}<strong role="status">{phases[phase]}{width?' · '+(width===360?'手机':'电脑'):''}</strong><time>{seconds} 秒</time></div>
    <div aria-hidden="true">{[0,1,2].map(i=><b key={i} className={i<step?'done':i===step?'active':''}/>)}</div>
    <small>{title||'当前画布仍可试玩'}{chars?'　已收到 '+chars.toLocaleString()+' 字符':''}</small>
    {repair&&<small>发现问题 · {repair}</small>}
  </div>;
}

function ComponentShelf({parts,selected,toggle,attach,close,example,reactImport}){
  const [snippet,edit]=useState(''),[error,warn]=useState(''),[pending,loading]=useState(false);
  async function add(){
    loading(true);warn('');
    try{
      const part=readPart(snippet,'part'+(parts.length+1));
      const page={title:'片段预览',css:'body{padding:8px}',html:'<div data-part="'+part.id+'"></div>',js:'function act(){}'};
      await inspectScene({page,items:[],assets:[],parts:[part]},360,new AbortController().signal);
      attach(part);edit('');
    }catch(err){warn(err.message)}finally{loading(false)}
  }
  return <div className="fd-shelf">
    <p>选好效果再发消息，也可以直接说想法，让小巴自己挑。</p>
    {reactImport&&<button className="fr-launch" disabled={pending||parts.length>=8} onClick={()=>reactImport({})}>
      <Code2 size={19}/><span><b>导入 React 组件</b><small>JSX · TSX · ZIP</small></span><Plus size={16}/></button>}
    {example&&<a className="fd-sample" href={example} target="_blank" rel="noopener">逛逛果汁铺 · 滑动画廊和彩纸 ↗</a>}
    {components.map(({id,name,lib,hint})=><button key={id} onClick={()=>toggle(id)} aria-pressed={selected.includes(id)} title={hint}>
      <span className={'fd-swatch '+id} aria-hidden="true"><i/><i/><i/></span>
      <span><b>{name}</b><small>{lib}</small></span>{selected.includes(id)?<Check size={17}/>:<Plus size={16}/>}
    </button>)}
    {parts.map(part=><div className="fr-row" key={part.id}><button onClick={()=>toggle(part.id)} aria-pressed={selected.includes(part.id)}>
      {part.kind==='react'?part.label:'本地片段'} · {part.id}{selected.includes(part.id)?<Check size={16}/>:<Plus size={16}/>}
    </button>{part.sourceFiles&&reactImport&&<button disabled={parts.length>=8} onClick={()=>reactImport(part)}>另改一版</button>}</div>)}
    <details>
      <summary>粘贴外部组件</summary>
      <p>支持 HTML、内联 SVG 和 &lt;style&gt;。脚本和远程链接无法运行。小巴只收到片段编号，样式和图形留在本机。</p>
      <textarea value={snippet} maxLength={18000} aria-label="组件代码" onChange={e=>edit(e.target.value)} placeholder="粘贴 HTML 或 SVG 片段…"/>
      {error&&<p role="alert">{error}</p>}
      <button disabled={pending||!snippet.trim()||parts.length>=8} onClick={add}>{pending?'检查片段…':parts.length>=8?'本地片段已满':'检查并加入'}</button>
    </details>
    <button className="fd-use" disabled={pending} onClick={close}>{selected.length?'使用选中的 '+selected.length+' 个组件':'让小巴自由选择'}<ArrowUpRight size={15}/></button>
  </div>
}
export function FreeStudio(props){
  const [saved,load]=useState(null);
  const key=storageKey(props.studio.key);
  useEffect(()=>{
    let live=true;
    loadScene(key).then(state=>{if(live)load({key,state})},()=>{if(live)load({key,failed:true})});
    return ()=>{live=false};
  },[key]);
  if(saved?.key!==key)return <div role="status">正在读取本机画布…</div>;
  if(saved.failed)return <section className="free-desk"><div className="fd-empty"><p>无法读取本机存档，已保留原数据。</p>
    <button onClick={props.onClose}>返回常规策展</button></div></section>;
  return <Workspace {...props} saved={saved.state}/>;
}
function Workspace({studio,show=empty,onClose,saved}){
  const {data,lookup}=useCollection();
  const [doc,set]=useState(()=>collect(saved,studio.seed,show,lookup));
  const {versions,index,order,assets,parts=noParts}=doc;
  const [importing,openImport]=useState(null);
  const previewItems=useMemo(()=>order.map(n=>lookup[n]).filter(Boolean).map(flatten),[order,lookup]);
  const [effects,setEffects]=useState([]),[progress,track]=useState({}),[autoFix,fix]=useState(true);
  const toggleEffect=id=>setEffects(prev=>prev.includes(id)?prev.filter(x=>x!==id):[...prev,id]);
  const describe=id=>components.find(c=>c.id===id)?.name||id;
  const useEffects=()=>{
    switchTo('chat');
    if(!text.trim()&&effects.length)type('用'+effects.map(describe).join('、')+(page?'重新设计当前展览。':'为已选作品做一场互动展。'));
    requestAnimationFrame(()=>field.current?.focus());
  };
  const current=versions[index];
  const page=current?.page;
  const [text,type]=useState(''),[log,write]=useState([]),[busy,wait]=useState(false);
  const [phone,size]=useState(false),[full,zoom]=useState(false),[tab,switchTo]=useState('chat');
  const [pick,picking]=useState(false),[focus,select]=useState(null),[fault,report]=useState(null);
  const [revision,restart]=useState(0),[message,notify]=useState(''),[reference,refer]=useState(null);
  const [dirty,change]=useState(false),[confirm,ask]=useState(false),[source,section]=useState('html');
  const field=useRef(),history=useRef(),job=useRef(),file=useRef(),timer=useRef();
  const bundle=useMemo(()=>page?{page,items:current.order.map(n=>lookup[n]).filter(Boolean).map(flatten),assets,parts}:null,[current,lookup,assets,parts]);
  const title=page?.title||show.title||'新展览';
  const tell=txt=>{notify(txt);clearTimeout(timer.current);timer.current=setTimeout(()=>notify(''),3300)};
  function update(next){set(next);change(true)}
  async function addReact(part,placement){
    const nextParts=[...parts,part];
    if(placement==='chat'){
      update({...doc,parts:nextParts});
      setEffects(prev=>[...prev,part.id]);switchTo('chat');
      type(prev=>prev||'把 React 组件 '+part.id+' 放在展览里，保留它的交互。');
      requestAnimationFrame(()=>field.current?.focus());
    }else{
      const scene=insertComponent(page,part,placement);
      if(!validPage(scene))throw Error('展览已达到大小上限，请选择独立成展。');
      const nextOrder=placement==='solo'||!current?order:current.order;
      const items=nextOrder.map(n=>lookup[n]).filter(Boolean).map(flatten);
      const controller=new AbortController();
      await inspectScene({page:scene,parts:nextParts,assets,items},940,controller.signal);
      await inspectScene({page:scene,parts:nextParts,assets,items},360,controller.signal);
      const snapshot={page:scene,order:nextOrder,label:'导入 React · '+part.label,at:Date.now()};
      const next=[...versions,snapshot].slice(-12);
      update({...doc,versions:next,parts:nextParts,index:next.length-1});report(null);
      select(null);setEffects([]);switchTo('chat');picking(false);
      tell('已放入画布 · 可从版本记录返回');
    }
    openImport(null);
  }
  function stop(){
    if(!job.current)return;
    job.current.abort();job.current=null;wait(false);
    write(old=>[...old,{role:'assistant',text:'已停止，上一版已保留。',error:true}]);
  }
  useEffect(()=>()=>{job.current?.abort();job.current=null;clearTimeout(timer.current)},[]);
  useEffect(()=>{
    const key=e=>{if(e.key==='Escape'&&!document.querySelector('dialog.fr-modal[open]')){if(confirm)ask(false);else if(full)zoom(false);else picking(false)}};
    const guard=e=>{if(dirty){e.preventDefault();e.returnValue=''}};
    window.addEventListener('keydown',key);window.addEventListener('beforeunload',guard);
    return ()=>{window.removeEventListener('keydown',key);window.removeEventListener('beforeunload',guard)};
  },[full,dirty,confirm]);
  useLayoutEffect(()=>{if(history.current)history.current.scrollTop=log.length?history.current.scrollHeight:0},[log,tab,busy,progress.phase,progress.attempt]);
  const latest=useRef(doc);latest.current=doc;
  async function save(){
    if(!page)return;
    try{await saveScene(storageKey(studio.key),doc);if(latest.current===doc)change(false);tell('已保存到本机，包含 '+versions.length+' 个版本')}
    catch{tell('本机存储空间不足，请先导出网页或减少图片。')}
  }
  function exportPage(){
    if(!bundle||fault)return;
    const file=new Blob([exhibitionFile(bundle)],{type:'text/html;charset=utf-8'});
    const href=URL.createObjectURL(file);
    const a=document.createElement('a');a.href=href;a.download=title.replace(/[^\p{L}\p{N}_ -]/gu,'')+'.html';a.click();
    setTimeout(()=>URL.revokeObjectURL(href),15000);
    tell('已导出可单独打开的展览网页');
  }
  function restore(i){
    if(busy||i===index)return;
    select(null);picking(false);report(null);
    update({...doc,index:i,order:versions[i].order});tell('当前版本 · '+(i+1));
  }
  function prompt(value){switchTo('chat');type(value);requestAnimationFrame(()=>field.current?.focus())}
  function target(value){select(value);picking(false);switchTo('chat');requestAnimationFrame(()=>field.current?.focus())}
  async function addImage(e){
    const img=e.target.files?.[0];e.target.value='';
    if(!img||busy)return;
    if(!['image/webp','image/png','image/jpeg'].includes(img.type)||img.size>8*1024*1024)return tell('请用 8 MB 以内的 PNG、WebP 或 JPG 图片。');
    if(assets.length>=5)return tell('每场展览最多五张本地素材');
    try{
      const bitmap=await createImageBitmap(img);
      const cv=document.createElement('canvas'),ratio=Math.min(1,1100/Math.max(bitmap.width,bitmap.height));
      cv.width=Math.max(1,Math.round(bitmap.width*ratio));cv.height=Math.max(1,Math.round(bitmap.height*ratio));
      cv.getContext('2d').drawImage(bitmap,0,0,cv.width,cv.height);bitmap.close();
      const src=cv.toDataURL('image/webp',.8);
      if(src.length>600000)throw Error();
      const id='pic'+(assets.length+1);
      update({...doc,assets:[...assets,{id,src}]});
      prompt('把我上传的图片 '+id+' 用作');
    }catch{tell('请换一张更小的图片。')}
  }
  async function send(){
    const textValue=text.trim();
    if(!textValue||job.current)return;
    const controller=new AbortController();
    job.current=controller;track({phase:'connect'});wait(true);picking(false);
    write(old=>[...old.slice(-22),{role:'user',text:textValue}]);type('');
    try{
      const works=order.map(k=>lookup[k]).filter(Boolean);
      const request={page,works,history:log,assets,parts,effects,focus,
        reference:reference&&references[reference],brief:page?undefined:{title:show.title,intro:show.intro,paper:show.paper,ink:show.ink},text:textValue};
      const plan=await generateScene({request,items:works.map(flatten),generate:studio.generate,
        signal:controller.signal,autoFix,progress:event=>{if(job.current===controller)track(event)}});
      if(job.current!==controller)return;
      if(plan.page){
        const snapshot={page:plan.page,order,label:textValue.slice(0,60),at:Date.now()};
        const next=[...versions,snapshot].slice(-12);
        report(null);update({...doc,index:next.length-1,versions:next});select(null);setEffects([]);
      }
      refer(null);
      write(old=>[...old,{role:'assistant',text:plan.reply,checked:!!plan.page,corrected:plan.corrected}]);
    }catch(err){
      if(job.current!==controller)return;
      write(old=>[...old,{role:'assistant',error:true,text:err.message||'生成中断，原版已保留。'}]);type(textValue);
    }finally{if(job.current===controller){wait(false);job.current=null}}
  }
  return <section className={'free-desk'+(full?' cinema':'')} aria-label="自由策展工作台">
    <style>{styles}</style>
    <span hidden dangerouslySetInnerHTML={{__html:mascot.replace('id="mascot"','id="free-mascot"')}}/>
    <div className="fd-top">
      <button className="fd-back" disabled={busy} onClick={()=>dirty?ask(true):onClose()}><ArrowLeft size={16}/><span>常规策展</span></button>
      <b>{title}</b><span className="fd-status">{dirty?'未保存':page?'本机版本':'新展览'}</span>
      <div className="fd-actions">
        <Tool icon={History} title="版本记录" disabled={busy} active={tab==='history'} onClick={()=>switchTo(tab==='history'?'chat':'history')}>{versions.length>0&&<small>{versions.length}</small>}</Tool>
        <Tool icon={Save} title="保存工作台" disabled={!page||busy} onClick={save}>保存</Tool>
        <Tool icon={Download} title="导出展览网页" disabled={!page||!!fault||busy} onClick={exportPage}>导出网页</Tool>
      </div>
    </div>
    <div className="fd-body">
      <div className="fd-left">
        <div className="fd-bar">
          <div className="fd-switch">
            <Tool icon={Monitor} title="电脑视图" active={!phone} onClick={()=>size(false)}/>
            <Tool icon={Smartphone} title="手机视图" active={phone} onClick={()=>size(true)}/>
          </div>
          <Tool icon={MousePointer2} title="点选画面" active={pick} disabled={busy||!page||full} onClick={()=>{picking(!pick);switchTo('chat')}}>点选修改</Tool>
          <Tool icon={RotateCcw} title="重新体验" disabled={!page} onClick={()=>{report(null);restart(v=>v+1)}}/>
          <Tool icon={Code2} title="查看页面代码" disabled={busy||!page||full} active={tab==='code'} onClick={()=>switchTo(tab==='code'?'chat':'code')}/>
          <Tool icon={full?Minimize:Maximize} title={full?'退出预览':'沉浸预览'} disabled={!page} onClick={()=>{picking(false);zoom(!full)}}>{full?'退出预览':''}</Tool>
        </div>
        <div className={'fd-stage'+(phone?' phone-stage':'')}>
          {bundle?<Stage key={revision} bundle={bundle} report={report} select={target} pick={pick}/>:
          <div className="fd-empty">
            <div className="fd-moon"/><small>QINGJIAN  /  OPEN STUDIO</small>
            <h2>{show.title||'一场新展'}</h2>
            <p>{show.intro||'从一句话开始，给作品造一个世界。'}</p>
            <button onClick={()=>prompt('直接用这 '+order.length+' 件作品生成一个可交互的展览。场景是')}><Plus size={16}/>描述第一幕</button>
          </div>}
          {pick&&<div className="fd-toast">点选想改的部分，再告诉小巴你的想法</div>}
          {fault&&<div role="alert" className="fd-fault">{fault}
            <button onClick={()=>prompt('请修复这次运行错误，保留视觉和原有功能。错误信息 '+fault)}>请小巴修复</button>
            {index>0&&<button disabled={busy} onClick={()=>restore(index-1)}>上一版</button>}</div>}
          {message&&<div role="status" className="fd-toast">{message}</div>}
        </div>
      </div>
      <div className="fd-side">
        <div className="fd-agent"><svg width="33" height="33" viewBox="0 0 50 50"><use href="#free-mascot"/></svg>
          <strong>小巴 <span>自由策展</span></strong>
          <button disabled={busy} onClick={()=>switchTo(tab==='works'?'chat':'works')}>{order.length} 件作品 <ChevronDown size={14}/></button>
        </div>
        {tab==='chat'?<>
          <div className="fd-log" ref={history} role="log">
            {!log.length&&<>
              <span className="fd-index">{page?'第 '+(index+1)+' 版  /  本机预览':'灵感起点'}</span>
              <h3>{page?'这次，想怎么玩？':'想让观众走进哪里？'}</h3>
              <p>{page?'直接试玩，或者点「点选修改」选中画面。场景、动线、操作方式都可以改。':'描述一个地方，或者从一个动作开始。小巴会用选中的作品搭出能玩的网页。'}</p>
              <div className="fd-ideas">{choices.map(([label,value])=><button key={label} onClick={()=>prompt(value)}>{label}<ArrowUpRight size={15}/></button>)}</div>
            </>}
            {log.map((m,i)=><p key={i} className={'fd-msg '+m.role+(m.error?' error':'')}>{m.text}
              {m.checked&&<small className="fd-checked"><Check size={13}/>{m.corrected?'已修复 · ':''}电脑和手机预览已启动</small>}</p>)}
            {busy&&<Progress status={progress}/>}
          </div>
          <div className="fd-compose">
            {focus&&<button className="fd-tag" onClick={()=>select(null)}><MousePointer2 size={13}/><span>{focus.label}</span><X size={14}/></button>}
            {reference&&<button className="fd-tag" onClick={()=>refer(null)}>{references[reference].name}<X size={14}/></button>}
            {!!effects.length&&<button className="fd-tag" disabled={busy} onClick={()=>setEffects([])} aria-label="取消指定组件"><Blocks size={13}/><span>{effects.map(describe).join(' · ')}</span><X size={14}/></button>}
            <div className="fd-field">
              <textarea ref={field} aria-label="描述自由策展想法" rows={3} value={text} maxLength={900} onChange={e=>type(e.target.value)}
                onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing&&e.keyCode!==229){e.preventDefault();send()}}}
                placeholder={focus?'想怎么改这一处？':'说说你想要的场景或玩法…'} disabled={busy}/>
              <div>
                <Tool icon={ImagePlus} title="加入本机图片" disabled={busy} onClick={()=>file.current.click()}/>
                <Tool icon={BookOpen} title="艺术参考" disabled={busy} onClick={()=>switchTo('references')}>参考</Tool>
                <Tool icon={Blocks} title="外部组件" disabled={busy} onClick={()=>switchTo('components')}>组件</Tool>
                {busy?<Tool icon={Square} title="停止创作" onClick={stop}/>:<Tool icon={ArrowUp} title="发送创作要求" disabled={!text.trim()} onClick={send}/>}
              </div>
            </div>
            <label className="fd-fix" title="仅在生成的展览没有通过检查时，额外调用一次模型。"><input type="checkbox" disabled={busy} checked={autoFix} onChange={e=>fix(e.target.checked)}/>自动修复一次 · 另用模型额度</label>
          </div>
        </>:<>
          <div className="fd-panel-title"><button onClick={()=>switchTo('chat')}><ArrowLeft size={16}/>对话</button>
            <strong>{{history:'版本记录',works:'参展作品',code:'页面代码',references:'艺术参考',components:'外部组件'}[tab]}</strong></div>
          <div className="fd-list">
          {tab==='components'&&<ComponentShelf selected={effects} parts={parts} toggle={toggleEffect} close={useEffects} example={studio.example} reactImport={studio.compilePart?openImport:null}
            attach={part=>{update({...doc,parts:[...parts,part]});toggleEffect(part.id)}}/>}
          {tab==='history'&&<>
            <p>保留最近 12 版。保存工作台后，重新打开仍可切换。</p>
            {versions.map((v,i)=><button key={i} disabled={busy} aria-pressed={index===i} onClick={()=>restore(i)}>
              <span><small>第 {i+1} 版　{v.at?time(v.at):'样展'}</small><b>{v.page.title}</b>{v.label}</span>{index===i&&<Check size={16}/>}</button>).reverse()}
          </>}
          {tab==='works'&&<>
            <p>选择下一版可用的作品，再回到对话告诉小巴如何布展。当前版本会保留。</p>
            {data.map(w=><button key={w.seq} disabled={busy} aria-pressed={order.includes(w.seq)} onClick={()=>{
              if(!order.includes(w.seq)&&order.length>=12)return tell('最多选择 12 件');
              update({...doc,order:order.includes(w.seq)?order.filter(n=>n!==w.seq):[...order,w.seq]});
            }}>{w.cover&&<img src={w.cover} alt=""/>}<b>{w.title}</b>{order.includes(w.seq)&&<Check size={16}/>}</button>)}
            {!!assets.length&&<><h3>本地素材</h3>{assets.map(a=><button key={a.id} onClick={()=>prompt('把图片 '+a.id+' 用作')}><img alt="" src={a.src}/>{a.id}</button>)}</>}
          </>}
          {tab==='references'&&<>
            <p>选一份展览资料随下一条要求发送。小巴可借鉴展览的空间、色彩和动线。</p>
            {Object.entries(references).map(([id,r])=><div key={id}><button onClick={()=>{refer(id);switchTo('chat')}}><span><b>{r.name}</b>{r.detail}</span><Plus size={18}/></button>
              <a href={r.url} target="_blank" rel="noreferrer">查看原展览 ↗</a></div>)}
          </>}
          {tab==='code'&&page&&<><div className="fd-switch">{['html','css','js'].map(key=><button key={key} aria-pressed={source===key} onClick={()=>section(key)}>{key.toUpperCase()}</button>)}</div>
            <pre>{page[source]}</pre></>}
          </div>
        </>}
      </div>
    </div>
    <input type="file" ref={file} hidden accept="image/jpeg,image/png,image/webp" onChange={addImage}/>
    {importing&&<ReactImport compile={studio.compilePart} id={'part'+(parts.length+1)} items={previewItems} Stage={Stage}
      accept={addReact} hasPage={!!page} initial={importing} close={()=>openImport(null)}/>}
    {confirm&&<div className="fd-confirm" role="dialog"><div><h3>离开自由策展？</h3><p>新改动还没保存。返回常规策展不会改动原画布。</p>
      <button onClick={()=>ask(false)}>继续编辑</button><button onClick={onClose}>放弃本次改动</button></div></div>}
  </section>;
}
