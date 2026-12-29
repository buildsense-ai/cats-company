import React,{useLayoutEffect,useRef,useState} from 'react';
import {Send,Square,Undo2,Check,RotateCcw,X,ArrowUpRight,ChevronDown,ChevronUp,ArrowRight,SlidersHorizontal} from 'lucide-react';
import {api,getAuthRevision} from '../../../api';
import {askCurator,references} from './curation-chat';
import {background} from './poster';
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

export function useCuratorChat({s,candidates,enabled,board,buffer,edit,pane,focus,scope}){
  const [thread,write]=useState([]),[text,type]=useState(''),[pending,waiting]=useState(false);
  const request=useRef(null),seq=useRef(0);
  const session=useRef(getAuthRevision());
  function stop(message='已停止，画布没有改动。'){
    const task=request.current;
    if(!task)return;
    request.current=null;task.controller.abort();clearTimeout(task.timer);
    waiting(false);type(task.direction?'':task.text);
    write(old=>[...old,{role:'assistant',text:message,error:true}]);
  }
  // Invalidate the old response even if the provider ignores cancellation.
  useLayoutEffect(()=>{
    if(request.current)stop('画布或编辑状态变了，已保留你的修改。可以重新发送。');
  },[board,buffer,enabled,scope?.layer,scope?.work]);
  useLayoutEffect(()=>()=>{const task=request.current;request.current=null;task?.controller.abort();clearTimeout(task?.timer)},[]);
  function clear(){stop();write([]);type('')}
  async function send(value=text,direction){
    const note=value.trim();
    if(!note||!enabled||request.current)return;
    const task={controller:new AbortController(),text:note,key:'curate:'+(++seq.current),direction};
    request.current=task;
    const root=pane.current?.getRootNode();
    const device=root?.querySelector('.poster')?.getBoundingClientRect().width<=500?'phone':'desktop';
    const check=()=>{
      if(request.current!==task||task.controller.signal.aborted)return false;
      if(session.current!==getAuthRevision()){
        stop('账号已切换，请重新打开策展页。');return false;
      }
      return true;
    };
    if(!check())return;
    waiting(direction?'exhibit':'chat');type('');
    write(old=>[...old.slice(-28),{role:'user',text:note}]);
    task.timer=setTimeout(()=>stop('这次等得有点久，画布未改动。请稍后再试。'),65000);
    try{
      const plan=await askCurator({
        getAgents:api.getAgents,
        previewBotPrompt:(...args)=>check()?api.previewBotPrompt(...args):Promise.reject(Error('账号已切换')),
      },s,candidates,device,thread,note,task.controller.signal,{
        frame:true,decorate:true,prefix:'晴间特展',photoScale:100,angle:7,...s,bg:background(s),focus,scope,direction,
      });
      if(!check())return;
      if(plan.next)edit(plan.next,task.key);
      write(old=>[...old,{role:'assistant',text:plan.reply,refs:plan.refs,changes:plan.changes,key:task.key,
        directions:plan.directions,version:plan.next,
        works:plan.changes.some(k=>['短评','参展作品','章节','前言','结语','展厅版式','重点作品'].includes(k))}]);
    }catch(error){
      if(!check())return;
      const reason=error.status===429?'模型繁忙或额度不足，请稍后再试。':
        error.status===401?'登录已过期，请重新登录。':error.message||'暂时没能和小巴连上。';
      write(old=>[...old,{role:'assistant',text:reason,error:true}]);
      type(direction?'':note);
    }finally{
      if(request.current===task){request.current=null;waiting(false)}
      clearTimeout(task.timer);
    }
  }
  return {thread,text,type,pending:!!pending,generating:pending==='exhibit',stop,clear,send};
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
  const {thread,text,type,pending,stop,clear,send}=chat;
  const log=useRef(null),input=useRef(null);
  const [folded,fold]=useState(false);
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
    '想办一场关于无聊的荒诞展，给我三个方向',
    '找找高级艺术展览参考，先不改画布',
    count?'直接做一期周末小杂志，挑作品、分章、写前言':'给这期展览想三个标题，先不改画布',
  ];
  return <section className={'talk'+(folded?' folded':'')} aria-label="和小巴一起策展">
    <div className="talk-head">
      <Buddy/><div><h3>小巴</h3><small>已选 {show.order.length} 件 · 候选 {count} 件</small></div>
      <button title="清空对话，保留画布" aria-label="清空对话，保留画布" disabled={pending||!thread.length} onClick={clear}><RotateCcw size={15}/></button>
      <button className="fold-chat" onClick={()=>fold(!folded)} aria-expanded={!folded} aria-label={folded?'展开对话':'收起对话'}>{folded?<ChevronUp size={18}/>:<ChevronDown size={18}/>}</button>
      <button onClick={close} title="返回手动编辑" aria-label="返回手动编辑"><X size={18}/></button>
    </div>
    <div ref={log} role="log" aria-live="polite" className="talk-log" tabIndex={0}>
      {!thread.length&&<>
        <h3>{scopeName?'这一处，想怎么改？':'这次，想办什么展？'}</h3>
        <p>{scopeName?'我会保留其他内容。点下方的 × 就能回到整场展览。':'先说一个想法，选个方向，我来布展。想改一处，点画布上的文字或作品就好。'}</p>
        {!!scopeName&&<div className="ideas"><button onClick={unselect}>回到整场展览<ArrowUpRight size={14}/></button></div>}
        {!scopeName&&<div className="ideas">{prompts.map(t=><button key={t} onClick={()=>{type(t);input.current?.focus()}}>{t}<ArrowUpRight size={14}/></button>)}</div>}
      </>}
      {thread.map((msg,i)=><div key={i} className={'turn '+msg.role+(msg.error?' error':'')}>
        <p>{msg.text}</p>
        {msg.directions&&<div className="directions">{msg.directions.map((d,n)=>
          <Direction key={d.layout} index={n} item={d} disabled={pending||disabled||!!scopeName||!!text.trim()}
            choose={()=>send('按《'+d.title+'》的'+layouts[d.layout]+'方向，直接生成整场展览。',d)}/>)}</div>}
        {!!msg.refs?.length&&<div className="art-refs">{msg.refs.map(id=>
          <a key={id} href={references[id].url} target="_blank" rel="noopener noreferrer">{references[id].name}<ArrowUpRight size={13}/></a>)}</div>}
        {!!msg.changes?.length&&<div className="changes">
          <Check size={14}/>{msg.changes.length>6?'整展已更新':msg.changes.join('、')}
          {lastKey!==msg.key&&msg.version&&<button disabled={pending||disabled} onClick={()=>restore(msg.version)}>恢复这版</button>}
          {lastKey===msg.key&&<div><button onClick={()=>locate(msg.works)}>{msg.works?'看作品':'看海报'}</button>
            <button onClick={undo} disabled={pending}><Undo2 size={14}/>撤销</button></div>}
        </div>}
      </div>)}
      {pending&&<p className="working">{chat.generating?'正在选作品、写前言、布置展厅':'正在看这期展览'}<span> · · ·</span></p>}
    </div>
    <div className="talk-bottom">
      {scopeName&&<div className="target-chip">
        <span>只改 · {scopeName}</span><button onClick={tune} aria-label="手动微调"><SlidersHorizontal size={13}/>微调</button>
        <button aria-label="取消局部选择" title="回到整展" onClick={unselect}><X size={15}/></button>
      </div>}
      <form onSubmit={e=>{e.preventDefault();send()}}>
        <textarea ref={input} disabled={pending||disabled} value={text} rows={2} maxLength={640}
          aria-label="对小巴说" placeholder={disabled?'重新载入后再聊':scopeName?'想怎么改这一处？':'说说你想怎么改…'} onChange={e=>type(e.target.value)}
          onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing&&e.keyCode!==229){e.preventDefault();send()}}}/>
        {pending?<button key="stop" type="button" aria-label="停止生成" title="停止生成" onClick={()=>stop()}><Square size={12} fill="currentColor"/></button>:
          <button key="send" type="submit" aria-label="发送给小巴" title="发送给小巴" disabled={!text.trim()||disabled}><Send size={16}/></button>}
      </form>
      <small>{local?'通过 AnyRouter 生成 · 仅修改本机画布':'使用账号模型额度 · 只改画布，发布由你确认'}</small>
    </div>
  </section>;
}
