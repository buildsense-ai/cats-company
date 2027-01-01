import React,{useEffect,useRef,useState} from 'react';
import {ArrowDown,ArrowUp,ArrowLeft,CheckCheck,ChevronDown,Eye,Image,Type,LayoutGrid,Undo2,Redo2,Save,Plus,GripVertical,ArrowLeftRight,X,Monitor,Smartphone,Palette,PanelsTopLeft} from 'lucide-react';
import {CanvasScope,Thumb,useCollection} from './collection';
import {Poster,background,toShow} from './poster';
import {Modal,TextFields,PhotoFields,BackgroundFields,Library} from './inspector';
import {ChatButton,CuratorChat,useCuratorChat} from './curator-chat';
import {Venue,Exhibition} from './exhibition-view';
import {ChapterFields,ExhibitFields} from './exhibition-fields';
import {selectedExhibit,focusNames} from './exhibition';
import {PanelRightClose,PanelRightOpen} from 'lucide-react';

const initial={title:'再来一次',subtitle:'说好只玩一局，怎么又按了重来？',order:[]};

function encodeImage(bitmap){
  const canvas=document.createElement('canvas');
  let scale=Math.min(1,1800/Math.max(bitmap.width,bitmap.height));
  for(let attempt=0;attempt<9;attempt++){
    canvas.width=Math.max(1,Math.round(bitmap.width*scale));
    canvas.height=Math.max(1,Math.round(bitmap.height*scale));
    const ctx=canvas.getContext('2d');
    ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
    const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data;
    let alpha=false;
    for(let i=3;i<pixels.length;i+=4)if(pixels[i]<255){alpha=true;break}
    const url=canvas.toDataURL(alpha?'image/png':'image/jpeg',.84);
    if(url.length<255*1024&&url.startsWith('data:image/'))return url;
    scale*=.79;
  }
  throw Error('图片太大，请更换图片');
}

export function Curator(props){
  const entries=props.entries.filter(r=>r.state==='approved');
  return <CanvasScope entries={entries}><Editor {...props}/></CanvasScope>;
}

function Editor({board,run,busy,details,buffer,update,studio,owner}){
  const [free,switchStudio]=useState(studio?.initial||null);
  const {data,lookup}=useCollection();
  const draft=board.draft||board.live||initial;
  const model=buffer?.show||toShow(draft);
  const order=model.order.filter(seq=>lookup[seq]);
  const s={...model,order};
  const stale=buffer!=null&&buffer.rev!==board.rev;
  const full=order.length>=12||order.length===data.length;
  const {title,intro,order:chosen,...design}=s;
  const issue={title,subtitle:intro,order:chosen,design};
  const additions=order.filter(n=>!lookup[n].candidate);
  if(additions.length)issue.add_candidates=additions;
  design.notes=Object.fromEntries(order.filter(seq=>s.notes[seq]).map(seq=>[seq,s.notes[seq]]));
  if(s.exhibit)design.exhibit=selectedExhibit(s.exhibit,order);
  const ready=title.trim()&&intro.trim()&&order.length>0&&!stale;
  const published=board.live?.design&&!buffer&&JSON.stringify(board.live)===JSON.stringify(draft);
  const dirty=!!buffer;
  const set=value=>update({show:value,rev:buffer?.rev??board.rev});
  const [layer,setLayer]=useState('title'),[stat,report]=useState({}),[crop,setCrop]=useState(false);
  const control=useRef(null),imageTarget=useRef(false);
  const [tab,setTab]=useState(4), [preview,showPage]=useState(false), [phone,small]=useState(false);
  const [targetPart,aim]=useState(null);
  useEffect(()=>{
    if(targetPart?.layer==='photo'&&s.fit==='hidden')aim(null);
  },[targetPart,s.fit]);
  const [wide,expand]=useState(false);
  const [modal,open]=useState(null),[selected,select]=useState(0),[text,tell]=useState('');
  const [undo,past]=useState([]),[redo,future]=useState([]);
  const [dropTarget,target]=useState(null);
  const [fileBusy,processing]=useState(false);
  const last=useRef({}),timer=useRef(),file=useRef(),pane=useRef(),list=useRef(),drag=useRef(null);
  const id=selected&&s.order.includes(selected)?selected:s.order[0];
  const notify=msg=>{clearTimeout(timer.current);tell(msg);timer.current=setTimeout(()=>tell(''),2900)};
  function edit(patch,k,replace=false){
    if(!k||last.current.key!==k||(!k.startsWith('drag:')&&Date.now()-last.current.time>750))past([...undo.slice(-29),s]);
    future([]);last.current={time:Date.now(),key:k};set(replace?patch:{...s,...patch});
  }
  const manual=useRef(5);
  const talking=tab===4;
  const focus=manual.current===2?{work:id}:manual.current===1?{layer}:manual.current===5?undefined:{layer:manual.current===0?'photo':'bg'};
  const scope=targetPart?.work&&!order.includes(targetPart.work)?null:targetPart;
  const chat=useCuratorChat({s,candidates:data,board,buffer,edit,pane,focus:scope||focus,scope,local:studio?.local,owner,
    enabled:!free&&talking&&!busy&&!fileBusy&&!preview&&!modal&&!stale});
  function selectLayer(key){
    expand(false);
    if(talking)aim({layer:key});
    setLayer(key);
  }
  function direct(n,scroll){
    expand(false);
    if(!talking)return toTab(n,scroll);
    if(n===0||n===3)aim({layer:n===0?'photo':'bg'});
  }
  function manualPart(part){
    if(part.work)return chooseWork(part.work);
    const k=part.layer;
    if(k==='photo'||k==='bg')return toTab(k==='photo'?0:3);
    if(k==='story'||k==='closing'){
      toTab(5);
      requestAnimationFrame(()=>pane.current?.getRootNode().getElementById('field-'+k)?.focus({preventScroll:true}));
    }else focusField(k);
  }
  function toggleChat(){
    expand(false);
    if(wide&&talking&&window.innerWidth>=900)return;
    if(!talking)manual.current=tab;
    toTab(talking?manual.current:4,false);
  }
  function rewind(forward=false){
    const stack=forward?redo:undo;
    if(!stack.length)return;
    if(forward){past([...undo,s]);future(stack.slice(0,-1))}else{future([...redo,s]);past(stack.slice(0,-1))}
    last.current={};set(stack.at(-1));
  }

  async function save(op='draft'){
    if(busy||fileBusy||stale)return;
    if(op!=='withdraw'&&(!title.trim()||!intro.trim())){
      focusField(title.trim()?'intro':'title');notify('请填写展览标题和导语');return;
    }
    const payload=op==='withdraw'?{rev:board.rev}:{...issue,rev:buffer?.rev??board.rev};
    const label={publish:'展览已发布到造物库',draft:'草稿已保存',withdraw:'已撤展，作品仍在造物库中'};
    open(null);
    if(await run(op,payload,label[op])){
      if(op!=='withdraw')update(null);
      past([]);future([]);last.current={};
    }
  }
  function reset(){
    chat.clear();aim(null);update(null);past([]);future([]);last.current={};open(null);select(0);setTab(4);
  }
  useEffect(()=>()=>clearTimeout(timer.current),[]);
  function toTab(n,scroll=true){
    expand(false);
    aim(null);
    if(tab!==n&&pane.current)pane.current.scrollTop=0;
    if(tab!==n&&n===0)setCrop(false);
    setTab(n);
    if(scroll&&window.innerWidth<900)requestAnimationFrame(()=>pane.current?.scrollIntoView({behavior:'smooth',block:'start'}));
  }
  function focusField(k){
    setLayer(k);toTab(1);requestAnimationFrame(()=>{const el=pane.current?.getRootNode().getElementById('field-'+k);el?.focus({preventScroll:true});el?.select()});
  }
  function chooseWork(seq){select(seq);toTab(2)}
  function pick(photo){edit({photo,fit:'card',upload:'',zoom:100,x:50,y:50});open(null)}
  function useEntry(seq){
    if(modal==='cover')return pick(seq);
    if(modal==='background'){edit({bg:{...background(s),kind:'image',photo:seq,upload:'',zoom:100,x:50,y:50}});open(null);return}
    if(s.order.includes(seq))return;
    const order=modal==='add'?[...s.order,seq]:s.order.map(v=>v===modal?seq:v);
    edit({order});select(seq);open(null);setTab(2);
  }
  function reorder(from,to){
    if(from==null||from===to||from<0||to<0||to>=s.order.length)return;
    const order=[...s.order];order.splice(to,0,order.splice(from,1)[0]);edit({order});select(s.order[from]);
  }
  const dragging=i=>preview?{}:{
    draggable:true,
    onDragStart:e=>{drag.current=i;e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',String(i))},
    onDragOver:e=>{if(drag.current!==null){e.preventDefault();target(i)}},
    onDragEnd:()=>{drag.current=null;target(null)},
    onDrop:e=>{e.preventDefault();reorder(drag.current,i);drag.current=null;target(null)},
  };
  async function loadFile(f,isBg=false){
    if(!f||busy||fileBusy)return;
    open(null);
    if(!['image/jpeg','image/webp','image/png'].includes(f.type)||f.size>12*1024*1024){notify('请选择 12 MB 以内的 JPG、PNG 或 WebP 图片。');return}
    processing(true);
    let bitmap;
    try{
      bitmap=await createImageBitmap(f);
      const upload=encodeImage(bitmap);
      if(isBg)edit({bg:{...background(s),kind:'image',upload,zoom:100,x:50,y:50}});
      else edit({upload,zoom:100,x:50,y:50,fit:'card'});
      toTab(isBg?3:0,false);notify(isBg?'背景已更换':'配图已更换');
    }catch{notify('无法读取这张图片，请重新选择。')}finally{bitmap?.close();processing(false)}
  }
  function togglePreview(flag){showPage(flag);list.current?.getRootNode().host.scrollTo({top:0});}
  useEffect(()=>{
    const handler=e=>{
      if(free||modal||busy||fileBusy)return;
      if(e.key==='Escape'&&preview){togglePreview(false);return}
      if(!(e.ctrlKey||e.metaKey))return;
      if(e.key.toLowerCase()==='s'){e.preventDefault();if(!preview)save()}
      if(preview||e.composedPath()[0]?.matches?.('input,textarea'))return;
      if(e.key.toLowerCase()==='z'){e.preventDefault();rewind(e.shiftKey)}
    };
    const protect=e=>{if(dirty){e.preventDefault();e.returnValue=''}};
    window.addEventListener('keydown',handler);window.addEventListener('beforeunload',protect);
    return()=>{window.removeEventListener('keydown',handler);window.removeEventListener('beforeunload',protect)};
  });
  const chooseFile=isBackground=>{imageTarget.current=isBackground;file.current.click()};
  const upload=()=>chooseFile(false);
  const uploadBackground=()=>chooseFile(true);
  const controls={s,edit,layer,setLayer,control,stat,crop,setCrop};
  const sizeButtons=<div className="screens segment">
    <button aria-label="电脑预览" title="电脑预览" aria-pressed={!phone} onClick={()=>small(false)}><Monitor size={16}/></button>
    <button aria-label="手机预览" title="手机预览" aria-pressed={phone} onClick={()=>small(true)}><Smartphone size={16}/></button>
  </div>;
  if(free&&studio)return studio.render(free,s,()=>switchStudio(null));
  return <div inert={busy||fileBusy?'':undefined} className={preview?'preview':''}>
    <header className="bar"><div className="barinner"><div className="brand">
      <b>{preview?'观众预览':'展厅策划'}</b>
    </div>
    {preview?<><div className="preview-tools">{sizeButtons}</div><button className="solid" onClick={()=>togglePreview(false)}><ArrowLeft size={17}/>返回编辑</button></>:<div className="commands">
      <span className="state">{dirty?<><i/>有未保存的修改</>:<><CheckCheck size={16}/>{board.live?'展出中 · '+board.live.title:'未发布'}</>}</span>
      <button className="icon" aria-label="撤销" title="撤销" disabled={!undo.length} onClick={()=>rewind()}><Undo2/></button>
      <button className="icon" aria-label="重做" title="重做" disabled={!redo.length} onClick={()=>rewind(true)}><Redo2/></button>
      <i className="divide"/>
      <button className="icon panel-toggle" aria-label={wide?'展开侧栏':'收起侧栏'} title={wide?'展开侧栏':'收起侧栏'} aria-expanded={!wide} onClick={()=>expand(!wide)}>
        {wide?<PanelRightOpen/>:<PanelRightClose/>}
      </button>
      <button className="ghost" onClick={()=>togglePreview(true)}><Eye size={17}/>预览</button>
      {!!additions.length&&<span className="candidate-count" title="保存草稿或发布时才会加入策展候选">保存时加入候选 {additions.length} 件</span>}
      <button className="ghost save" disabled={!dirty||stale} onClick={()=>save()}><Save size={16}/>保存草稿</button>
      {!studio?.local&&<button className="solid" disabled={!ready||published} onClick={()=>open('publish')}>{published?'已发布':board.live?'更新展览':'发布展览'}</button>}
    </div>}</div></header>
    {stale&&<p role="alert" className="conflict">服务器上的策展内容已经更新。<button className="link" onClick={()=>open('discard')}>重新载入</button></p>}
    <main className={[(talking&&!preview?'with-chat':''),wide&&!preview?'wide':''].join(' ')}>
      <div className="stage">
        {!preview&&<div className="stagehead line"><button className="name" onClick={()=>open('shows')} title="切换展览">
          <span>{s.title||'未命名展览'}</span><ChevronDown size={19}/></button>
          <ChatButton open={talking&&!wide} toggle={toggleChat}/>{studio&&<button className="open-studio" onClick={()=>switchStudio('draft')}>自由策展<ArrowUp size={14}/></button>}{sizeButtons}</div>}
        <Venue show={s} phone={phone}>
          <Poster {...{layer,control,report,crop,phone,loadFile}} setLayer={selectLayer} show={s} preview={preview} tab={tab} toTab={direct} edit={edit} focus={talking?selectLayer:focusField} scope={talking?scope:null}
            enter={()=>preview?list.current.scrollIntoView({behavior:'smooth',block:'start'}):togglePreview(true)}/>
          <Exhibition show={s} rows={order.map(key=>lookup[key])} list={list}
            open={({seq})=>{expand(false);if(preview)open('info'+seq);else if(talking)aim({work:seq});else chooseWork(seq)}}
            tools={preview?null:{count:data.length,full,add:()=>open('add'),drag:dragging,drop:dropTarget,
              picked:talking?scope?.work:tab===2?id:null,manual:chooseWork,
              copy:key=>{expand(false);if(talking)aim({layer:key});else manualPart({layer:key})}}}/>
        </Venue>
      </div>
      {!preview&&<aside ref={pane}>
        {talking?<CuratorChat local={studio?.local} chat={chat} show={s} count={data.length} close={toggleChat} undo={()=>rewind()} lastKey={last.current.key} disabled={stale}
          scopeName={scope?.work?lookup[scope.work].title:focusNames[scope?.layer]} unselect={()=>aim(null)} tune={()=>manualPart(scope)}
          restore={state=>{if(state.order.some(key=>!lookup[key]))return notify('部分作品已下架，无法恢复这一版');aim(null);edit(state,null,true);notify('已恢复到画布，可撤销')}}/>:<>
        <nav>{[[PanelsTopLeft,'展厅',5],[Palette,'背景',3],[Image,'配图',0],[Type,'文字',1],[LayoutGrid,'作品',2]].map(([Icon,name,i])=><button key={i} aria-pressed={tab===i} onClick={()=>toTab(i,false)}><Icon size={17}/>{name}</button>)}</nav>
        <button className="resume-chat" onClick={toggleChat}><ArrowLeft size={14}/>回到策展对话</button>
        <div className="settings" key={tab}>
          {tab===5?<ExhibitFields s={s} edit={edit}/>:tab===3?<BackgroundFields {...{s,edit,open,loadFile}} upload={uploadBackground}/>:tab===0?<PhotoFields {...controls} {...{open,upload,loadFile,pick}}/>:tab===1?<TextFields {...controls}/>:<>
          <div className="line"><h3>参观顺序</h3><button className="link" disabled={full} onClick={()=>open('add')}><Plus size={15}/>添加作品</button></div>
          <div className="roster">{s.order.map((seq,i)=><div className={'row '+(id===seq?'active ':'')+(dropTarget===i?'over':'')} key={seq} {...dragging(i)}>
            <button className="pick" onClick={()=>select(seq)}><GripVertical size={16}/><Thumb id={seq}/><span>{lookup[seq].title}</span></button>
            <button title="替换作品" aria-label={'替换'+lookup[seq].title} className="icon" disabled={s.order.length===data.length} onClick={()=>open(seq)}><ArrowLeftRight/></button>
            <button title="移出展览" aria-label={'移出'+lookup[seq].title} className="icon" onClick={()=>{edit({order:s.order.filter(j=>j!==seq)});select(0)}}><X/></button>
          </div>)}</div>
          {id&&<>
            <div className="line"><button className="link" onClick={()=>reorder(s.order.indexOf(id),s.order.indexOf(id)-1)} disabled={id===s.order[0]}><ArrowUp size={15}/>上移</button><small>拖动也可排序</small>
              <button className="link" onClick={()=>reorder(s.order.indexOf(id),s.order.indexOf(id)+1)} disabled={id===s.order.at(-1)}><ArrowDown size={15}/>下移</button></div>
            <hr/><h3>{lookup[id].title}</h3>
            <label className="field">策展短评<textarea value={s.notes[id]||''} rows={3} maxLength={120} placeholder={lookup[id].brief} onChange={e=>edit({notes:{...s.notes,[id]:e.target.value}},'note'+id)}/></label>
            <ChapterFields {...{s,id,edit}}/>
            <button className="link" onClick={()=>details(lookup[id])}>查看作品详情</button>
            <button className="link" disabled={!lookup[id].cover} onClick={()=>{pick(id);setTab(0)}}><Image size={15}/>用这件作品作封面</button></>}
          <p className="hint">最多选 12 件已上架作品。保存或发布时，参展作品会加入候选。</p>
          </>}
        </div>
        </>}
      </aside>}
    </main>
    <input type="file" hidden ref={file} accept="image/jpeg,image/webp,image/png" onChange={e=>{loadFile(e.target.files[0],imageTarget.current);e.target.value=''}}/>
    {modal==='shows'&&<Modal title="展厅策划" close={()=>open(null)}>
      <p>{board.live?'展出中 · '+board.live.title:'当前没有发布中的专题展'}</p>
      {dirty&&<button className="exhibit" onClick={()=>open('discard')}>放弃本次修改</button>}
      {board.live&&!dirty&&<button className="exhibit" onClick={()=>open('withdraw')}>撤展</button>}
      <button className="exhibit" onClick={()=>{chat.clear();aim(null);edit(toShow({title:'新展览',subtitle:'',order:[]}));open(null);setTab(4)}}><Plus size={16}/>新建展览</button>
      <p className="hint">展厅保留一份共享草稿。新建后保存将替换原草稿，发布前不会影响当前展览。</p>
    </Modal>}
    {['publish','withdraw','discard'].includes(modal)&&<Modal title={{publish:'发布《'+title+'》？',withdraw:'撤下当前展览？',discard:'放弃本次修改？'}[modal]} close={()=>open(null)}>
      <p>{modal==='publish'?'造物库首页将更新为这期展览，共 '+order.length+' 件作品。':modal==='withdraw'?'造物库恢复常设内容，已上架作品保留。':'未保存的修改将丢失。'}</p>
      <div className="line"><button className="ghost" onClick={()=>open(null)}>取消</button>
      <button className="solid" onClick={()=>modal==='discard'?reset():save(modal)}>{{publish:'确认发布',withdraw:'确认撤展',discard:'确认放弃'}[modal]}</button></div>
    </Modal>}
    {(modal==='add'||typeof modal==='number'||modal==='cover'||modal==='background')&&<Library mode={modal} show={s} select={useEntry} close={()=>open(null)} upload={modal==='background'?uploadBackground:upload}/>}

    {String(modal).startsWith('info')&&(()=>{const item=lookup[Number(modal.slice(4))];return item&&<Modal title={item.title} close={()=>open(null)}><Thumb id={item.seq}/><p>{item.author}</p><p>{item.instructions}</p></Modal>})()}
    {fileBusy&&<div className="busy" role="status">正在处理图片…</div>}
    {text&&<div role="status" className="toast">{text}</div>}
  </div>;
}
