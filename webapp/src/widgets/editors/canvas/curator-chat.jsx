import React,{useLayoutEffect,useRef,useState} from 'react';
import {Globe,Image,Send,Square,Undo2,Check,RotateCcw,X,ArrowUpRight,ChevronDown,ChevronUp,ArrowRight,SlidersHorizontal} from 'lucide-react';
import {api,getAuthRevision} from '../../../api';
import {askCurator,references,suggestedQuery,wantsSearch} from './curation-chat';
import {background} from './poster';
import {posterJPEG} from './poster-preview';
import {useCuratorWorkbench,WorkbenchControls} from './curator-workbench';
import {layouts} from './exhibition';
import {Mark} from './exhibition-view';
import styles from './curator-chat.css?inline';
import mascot from '../mascot.svg?raw';

// The curator mascot is an existing local SVG symbol, scoped to this shadow root.
const art=mascot.replace('id="mascot"','id="curator-buddy"');
function Buddy(){
  return <svg width="30" height="30" viewBox="0 0 50 50" aria-hidden="true"><use href="#curator-buddy"/></svg>;
}
export function ChatButton({open,toggle}){
  return <>
    <style>{styles}</style><span hidden dangerouslySetInnerHTML={{__html:art}}/>
    <button className="talk-to" aria-expanded={open} onClick={toggle}><Buddy/>小巴策展</button>
  </>;
}

export function useCuratorChat({s,candidates,enabled,board,buffer,edit,pane,focus,scope,local,owner}){
  const bench=useCuratorWorkbench(!local&&owner,enabled,s.title);
  const [locked,lock]=useState(false);
  useLayoutEffect(()=>lock(false),[scope?.layer,scope?.work]);
  const [attach,setAttach]=useState(true);
  const [withCovers,setCovers]=useState(false);
  const [thread,write]=useState([]),[text,type]=useState(''),[pending,waiting]=useState(false);
  const request=useRef(null),seq=useRef(0);
  const session=useRef(getAuthRevision());
  function stop(message){
    const task=request.current;
    if(!task)return;
    message||=task.real?'已停止等待。工作台任务可能仍在运行，画布未改动。':'已停止，画布没有改动。';
    request.current=null;task.controller.abort();clearTimeout(task.timer);
    waiting(false);type(task.direction?'':task.text);
    write(old=>[...old,{role:'assistant',text:message,error:true}]);
  }
  // Invalidate the old response even if the provider ignores cancellation.
  useLayoutEffect(()=>{
    if(request.current)stop('画布或编辑状态变了，已保留你的修改。可以重新发送。');
  },[board,buffer,enabled,scope?.layer,scope?.work,locked]);
  useLayoutEffect(()=>()=>{const task=request.current;request.current=null;task?.controller.abort();clearTimeout(task?.timer)},[]);
  function clear(){stop();write([]);type('');setCovers(false);bench.reset()}
  function switchAgent(id){stop();write([]);setCovers(false);bench.select(id)}
  async function send(value=text,direction,searchQuery=''){
    const note=value.trim();
    if(!note||!enabled||request.current||bench.loading||bench.busy)return;
    const real=bench.active&&!searchQuery;
    const task={controller:new AbortController(),text:note,key:'curate:'+(++seq.current),direction,real};
    request.current=task;
    const root=pane.current?.getRootNode();
    const poster=root?.querySelector('.poster');
    const device=poster?.getBoundingClientRect().width<=500?'phone':'desktop';
    const check=()=>{
      if(request.current!==task||task.controller.signal.aborted)return false;
      if(session.current!==getAuthRevision()){
        stop('账号已切换，请重新打开策展页。');return false;
      }
      return true;
    };
    if(!check())return;
    waiting(searchQuery?'search':direction?'exhibit':'chat');type('');
    write(old=>[...old.slice(-28),{role:'user',text:note}]);
    task.timer=setTimeout(()=>stop(real?'还没收到这轮工作台的完整答复。原任务可能还在运行，画布未改动。':'这次等得有点久，画布未改动。请稍后再试。'),real?120000:65000);
    try{
      const context={frame:true,decorate:true,prefix:'晴间特展',photoScale:100,angle:7,...s,bg:background(s),
        focus,scope:locked?scope:undefined,direction};
      const capture=attach&&!local&&poster?context=>posterJPEG(poster,context):null;
      const plan=real?await bench.run({show:s,candidates,device,thread,text:note,signal:task.controller.signal,context,capture,withCovers,check}):
        await askCurator({
          getAgents:(...args)=>check()?(bench.agents?.length ? Promise.resolve({agents:bench.agents}) : api.getAgents(...args))
            :Promise.reject(Error('账号已切换')),
          previewBotPrompt:(uid,prompt,question,signal,options)=>check()
            ?api.previewBotPrompt(uid,prompt,question,signal,{curation:true,...options})
            :Promise.reject(Error('账号已切换')),
        },s,candidates,device,thread,note,task.controller.signal,context,searchQuery,capture);
      if(!check())return;
      if(real){bench.setSkill('');setCovers(false)}
      if(plan.next)edit(plan.next,task.key);
      write(old=>[...old,{role:'assistant',text:plan.reply,refs:plan.refs,sources:plan.sources,changes:plan.changes,key:task.key,
        directions:plan.directions,version:plan.next,notice:plan.notice,
        canApply:!plan.next&&!plan.directions&&!plan.sources?.length&&!plan.refs?.length&&!searchQuery&&!direction&&!locked,
        works:plan.changes.some(k=>['短评','参展作品','章节','策展手记','结语','展厅版式','重点作品'].includes(k))}]);
    }catch(error){
      if(!check())return;
      const reason=error.message||'暂时没能和小巴连上。';
      write(old=>[...old,{role:'assistant',text:reason,error:true,sources:error.sources}]);
      type(direction?'':note);
    }finally{
      if(request.current===task){request.current=null;waiting(false)}
      clearTimeout(task.timer);
    }
  }
  return {bench,locked,lock,switchAgent,thread,text,type,attach,setAttach,withCovers,setCovers,hasCovers:candidates.some(r=>r.state==='approved'&&r.cover),pending:!!pending,searching:pending==='search',generating:pending==='exhibit',stop,clear,send};
}

function Direction({item,index,choose,disabled}){
  const {title,concept,layout,paper,ink,accent}=item;
  return <button className="direction" onClick={choose} disabled={disabled}
    aria-label={'按'+title+'生成整展'} style={{'--sheet':paper,'--type':ink,'--accent':accent}}>
    <span className="mini-print"><span>{'ABC'[index]}</span><Mark layout={layout}/><i/></span>
    <span className="idea"><strong>{title}</strong><span>{concept}</span>
      <em>{layouts[layout]} · 生成整展 <ArrowRight size={13}/></em></span>
  </button>;
}

export function CuratorChat({local,chat,show,count,close,undo,lastKey,disabled,scopeName,unselect,tune,restore}){
  const {thread,text,type,pending,stop,clear,send,bench,locked}=chat;
  const log=useRef(null),input=useRef(null);
  const [folded,fold]=useState(false);
  const [override,setOverride]=useState(null),[customQuery,setQuery]=useState(null);
  const online=!local&&(override??wantsSearch(text));
  const query=online?(customQuery??suggestedQuery(text)).trim():'';
  const ready=!!text.trim()&&!pending&&!disabled&&!bench?.busy&&!bench?.loading&&(!online||!!query);
  function resetSearch(){setOverride(null);setQuery(null)}
  function submit(){
    if(ready)send(text,undefined,query);
  }
  useLayoutEffect(()=>{
    if(!pending&&!text)resetSearch();
  },[pending,text]);
  useLayoutEffect(()=>{if(scopeName)fold(false)},[scopeName]);
  useLayoutEffect(()=>{
    const el=log.current;
    const last=el.lastElementChild;
    if(!thread.length)el.scrollTop=0;
    else if(last&&last.offsetHeight>el.clientHeight-32){
      el.scrollTop+=last.getBoundingClientRect().top-el.getBoundingClientRect().top-12;
    }else el.scrollTop=el.scrollHeight;
  },[thread,pending,folded]);
  function locate(works){
    if(window.innerWidth<900)fold(true);
    const root=log.current.getRootNode();
    requestAnimationFrame(()=>{
      const target=root.querySelector(works?'.work-top':'.hero-wrap');
      target?.scrollIntoView({block:'start',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
    });
  }
  const prompts=[
    show.fit!=='hidden'?'把右边那张方图去掉，标题往中间挪一点':'想办一场关于无聊的荒诞展，给我三个方向',
    '找找高级艺术展览参考，先不改画布',
    count?'从已上架的作品里挑几件，串成一期周末小杂志':'给这期展览想三个标题，先不改画布',
  ];
  return <section className={'talk'+(folded?' folded':'')} aria-label="和小巴一起策展">
    <div className="talk-head">
      <Buddy/><div><h3>{bench?.active&&!online?'小巴工作台':'小巴策展'}</h3><small>已选 {show.order.length} 件 · 可选 {count} 件</small></div>
      <button title="清空对话，保留画布" aria-label="清空对话，保留画布" disabled={pending||bench?.busy||(!thread.length&&!bench?.task)} onClick={clear}><RotateCcw size={15}/></button>
      <button className="fold-chat" onClick={()=>fold(!folded)} aria-expanded={!folded} aria-label={folded?'展开对话':'收起对话'}>{folded?<ChevronUp size={18}/>:<ChevronDown size={18}/>}</button>
      <button onClick={close} title="返回手动编辑" aria-label="返回手动编辑"><X size={18}/></button>
    </div>
    {bench?.owner&&<WorkbenchControls bench={bench} disabled={disabled||pending||bench.busy} online={online} change={chat.switchAgent}/>}
    <div ref={log} role="log" aria-live="polite" className="talk-log" tabIndex={0}>
      {!thread.length&&<>
        <h3>{scopeName?'这一处，想怎么改？':'这次，想办什么展？'}</h3>
        <p>{locked?'只调整选中的内容。':scopeName?'你可以说「这个」，也可以一起调整其他地方。':'点一下画布上的图片、文字或作品，再告诉我想怎么改。'}</p>
        {!!scopeName&&<div className="ideas"><button onClick={unselect}>回到整场展览<ArrowUpRight size={14}/></button></div>}
        {!scopeName&&<div className="ideas">{prompts.map(t=><button key={t} onClick={()=>{type(t);input.current?.focus()}}>{t}<ArrowUpRight size={14}/></button>)}</div>}
      </>}
      {thread.map((msg,i)=><div key={i} className={'turn '+msg.role+(msg.error?' error':'')}>
        <p>{msg.text}</p>
        {msg.notice&&<p className="plan-note">{msg.notice}</p>}
        {msg.directions&&<div className="directions">{msg.directions.map((d,n)=>
          <Direction key={d.layout} index={n} item={d} disabled={pending||disabled||bench?.busy||!!scopeName||!!text.trim()}
            choose={()=>send('按《'+d.title+'》的'+layouts[d.layout]+'方向，直接生成整场展览。',d)}/>)}</div>}
        {!!msg.sources?.length&&<div className="art-refs web-results">
          <span><Globe size={13}/>联网找到 {msg.sources.length} 条来源</span>
          {msg.sources.map(s=><a key={s.n} href={s.url} title={s.title} target="_blank" rel="noopener noreferrer">
            <b>{s.n}</b><span>{s.title}<small>{s.host}</small></span><ArrowUpRight size={14}/>
          </a>)}
        </div>}
        {!!msg.refs?.length&&<div className="art-refs">{msg.refs.map(id=>
          <a key={id} href={references[id].url} target="_blank" rel="noopener noreferrer">{references[id].name}<ArrowUpRight size={13}/></a>)}</div>}
        {msg.canApply&&i===thread.length-1&&!text.trim()&&!scopeName&&<div className="changes">
          <button disabled={pending||disabled||bench?.busy} onClick={()=>send('按上一条建议直接修改当前画布，保留没提到的内容。')}>按这个方案排版 <ArrowRight size={13}/></button>
        </div>}
        {!!msg.changes?.length&&<div className="changes">
          <Check size={14}/>{msg.changes.length>6?'整展已更新':msg.changes.join('、')}
          {lastKey!==msg.key&&msg.version&&<button disabled={pending||disabled} onClick={()=>restore(msg.version)}>恢复这版</button>}
          {lastKey===msg.key&&<div><button onClick={()=>locate(msg.works)}>{msg.changes.includes('策展手记')?'看手记':msg.works?'看作品':'看海报'}</button>
            <button onClick={undo} disabled={pending}><Undo2 size={14}/>撤销</button></div>}
        </div>}
      </div>)}
      {pending&&<p className="working">{chat.searching?'正在联网查找并整理参考':chat.generating?'正在选作品、写前言、布置展厅':'正在看这期展览'}<span> · · ·</span></p>}
    </div>
    <div className="talk-bottom">
      {scopeName&&<div className="target-chip">
        <span>{scopeName}</span>
        <button aria-pressed={locked} disabled={pending} onClick={()=>chat.lock(!locked)}>只改这里</button>
        <button onClick={tune} aria-label="手动微调"><SlidersHorizontal size={13}/>微调</button>
        <button aria-label="取消局部选择" title="回到整展" onClick={unselect}><X size={15}/></button>
      </div>}
      <form onSubmit={e=>{e.preventDefault();submit()}}>
        <textarea ref={input} disabled={pending||disabled} value={text} rows={2} maxLength={640}
          aria-label="对小巴说" placeholder={disabled?'重新载入后再聊':scopeName?'想怎么改这一处？':'说说你想怎么改…'} onChange={e=>type(e.target.value)}
          onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing&&e.keyCode!==229){e.preventDefault();submit()}}}/>
        {pending?<button key="stop" type="button" aria-label={bench?.active&&!chat.searching?'停止等待':'停止生成'} title={bench?.active&&!chat.searching?'停止等待':'停止生成'} onClick={()=>stop()}><Square size={12} fill="currentColor"/></button>:
          <button key="send" type="submit" aria-label="发送给小巴" title="发送给小巴" disabled={!ready}><Send size={16}/></button>}
      </form>
      {local?<small>通过 AnyRouter 生成 · 仅修改本机画布</small>:<div className="web-search-row">
        <button type="button" aria-pressed={chat.searching||online} disabled={pending||disabled}
          title="联网搜索只发送旁边的搜索词，使用账号额度" onClick={()=>{setOverride(!online);setQuery(null)}}>
          <Globe size={14}/>联网搜索
        </button>
        <button type="button" aria-pressed={chat.attach} disabled={pending||disabled} onClick={()=>chat.setAttach(!chat.attach)}
          title="修改时把海报和背景缩略图发给小巴，可能增加额度消耗。只找参考时不附图">
          <Image size={14}/>附海报
        </button>
        {bench?.active&&!online&&chat.hasCovers&&<button type="button" aria-pressed={chat.withCovers}
          disabled={pending||disabled} onClick={()=>chat.setCovers(!chat.withCovers)}
          title="仅本轮附上最多 12 件已上架作品的封面缩略图，需要模型支持看图">看封面</button>}
        {online&&!pending?<input aria-label="联网搜索词" placeholder="填写搜索词" maxLength={128}
          title="仅将这些词发送给搜索服务，可修改" value={customQuery??suggestedQuery(text)} onChange={e=>setQuery(e.target.value)}/>:
          <small>{bench?.active?(bench.task?'个人任务 · 手动发布':'发送后创建个人任务'):'使用账号额度 · 手动发布'}</small>}
      </div>}
      {bench?.active&&!online&&chat.withCovers&&<small>本轮附上最多 12 件已上架作品的封面缩略图，需要模型支持看图</small>}
      {bench?.active&&online&&<small>联网使用直接对话，本轮不使用所选模型和技能</small>}
    </div>
  </section>;
}
