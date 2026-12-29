import React,{useEffect,useMemo,useRef,useState} from 'react';
import {ArrowUpRight,Check,FileUp,Play,X} from 'lucide-react';
import {entryRE,previewPage,reactFiles,parseProps} from './free-react-files';
import sample from './react-sample.tsx?raw';

export function ReactImport({compile,id,items,Stage,accept,close,initial,hasPage}){
  const upload=useRef(),task=useRef(),dialog=useRef();
  const [files,setFiles]=useState(initial?.sourceFiles||[{name:'Component.tsx',body:''}]);
  const [entry,setEntry]=useState(initial?.entry||'Component.tsx');
  const [view,show]=useState(initial?.entry||'Component.tsx');
  const [tw,style]=useState(initial?.tailwind??true);
  const [exportName,name]=useState(initial?.exportName||'');
  const [height,resize]=useState(initial?.height||'');
  const [props,parameters]=useState(JSON.stringify(initial?.props??{}));
  const [part,preview]=useState(null),[needs,requireDeps]=useState([]);
  const [error,warn]=useState(''),[state,status]=useState(''),[ready,confirm]=useState(false);
  const [placement,place]=useState(hasPage?'before':'solo');
  const [reading,read]=useState(false);
  const current=files.find(f=>f.name===view)||files[0];
  const busy=!!state||reading;
  const bundle=useMemo(()=>part?{page:previewPage(id),items,assets:[],parts:[{...part,preview:true}]}:null,[part,items,id]);
  const idle=useRef();
  useEffect(()=>{
    const modal=dialog.current;
    modal.showModal();
    return ()=>{task.current?.abort();clearTimeout(idle.current);modal.close()};
  },[]);
  function cancel(){task.current?.abort();task.current=null;clearTimeout(idle.current);status('');preview(null);confirm(false)}
  function reset(){cancel();warn('');requireDeps([])}
  function select(next){reset();setFiles(next.files);show(next.entry);setEntry(next.entry);name('');parameters('{}');resize('')}
  async function choose(e){
    const picked=Array.from(e.target.files);e.target.value='';
    if(!picked.length)return;
    read(true);
    try{select(await reactFiles(picked))}catch(err){warn(err.message)}finally{read(false)}
  }
  function rendered(fault){
    clearTimeout(idle.current);status('');
    if(fault){warn(fault);confirm(false)}
    else{warn('');confirm(true)}
  }
  async function build(allowed=[]){
    reset();
    const ctl=new AbortController();task.current=ctl;
    try{
      const json=parseProps(props);
      if(height&&(+height<80||+height>1800))throw Error('固定高度范围为 80 至 1800 像素。');
      status(allowed.length?'正在获取依赖并编译…':'正在本机编译…');
      const result=await compile({files,entry,allowed,tailwind:tw},ctl.signal);
      if(ctl.signal.aborted)return;
      if(result.needs){requireDeps(result.needs);status('');return}
      const label=exportName.trim()||entry.split('/').pop().replace(/\.[^.]+$/,'');
      status('正在打开预览…');
      idle.current=setTimeout(()=>rendered('组件预览未响应，请检查组件或依赖。'),10500);
      preview({id,kind:'react',label,js:result.js,css:result.css,props:json,exportName:exportName.trim(),
        height:Number(height)||0,sourceFiles:files,entry,tailwind:tw});
    }catch(err){
      if(!ctl.signal.aborted){warn(err.message||'编译未完成，请检查入口文件。');status('')}
    }
  }
  async function finish(mode){
    if(!ready||!part||busy)return;
    try{status('正在放入展览…');await accept(part,mode)}
    catch(err){warn(err.message);status('')}
  }
  return <dialog className="fr-modal" ref={dialog} aria-label="导入 React 组件" onCancel={e=>{e.preventDefault();if(!state.startsWith('正在放入'))close()}}>
    <div className="fr-top"><b>导入 React 组件</b><small>本机编译 · 独立预览</small>
      <button disabled={state.startsWith('正在放入')} onClick={close} aria-label="关闭导入"><X size={17}/></button></div>
    <div className="fr-content">
      <div className="fr-edit">
        <div className="fr-buttons">
          <button disabled={busy} onClick={()=>upload.current.click()}><FileUp size={15}/>选择文件或 ZIP</button>
          <button disabled={busy} onClick={()=>{select({entry:'ColorPress.tsx',files:[{name:'ColorPress.tsx',body:sample}]});style(true)}}>载入示例</button>
        </div>
        <input type="file" multiple ref={upload} hidden onChange={choose} accept=".tsx,.jsx,.ts,.js,.mjs,.css,.json,.zip,.png,.svg,.jpg,.jpeg,.webp,.woff2,.woff"/>
        <label>入口文件<select value={entry} disabled={busy} onChange={e=>{reset();setEntry(e.target.value);show(e.target.value)}}>
          {files.filter(f=>entryRE.test(f.name)).map(f=><option key={f.name}>{f.name}</option>)}
        </select></label>
        {files.length>1&&<label>查看文件<select value={view} onChange={e=>show(e.target.value)}>
          {files.map(f=><option key={f.name}>{f.name}</option>)}</select></label>}
        <textarea aria-label="React 组件源码" spellCheck={false} readOnly={busy||!/\.(tsx?|jsx?|mjs|css|json)$/i.test(current.name)}
          placeholder={'在这里粘贴 JSX 或 TSX\n\nexport default function Card() {\n  return <button>打开作品</button>\n}'}
          value={current.body} onChange={e=>{reset();setFiles(files.map(f=>f===current?{...f,body:e.target.value}:f))}}/>
        <div className="fr-fields">
          <label>导出名称<input disabled={busy} placeholder="自动选择" value={exportName} onChange={e=>{reset();name(e.target.value)}}/></label>
          <label>高度 px<input disabled={busy} type="number" min={80} max={1800} value={height} placeholder="自动" onChange={e=>{reset();resize(e.target.value)}}/></label>
        </div>
        <details><summary>组件参数 · JSON</summary><textarea aria-label="组件参数" disabled={busy} value={props} onChange={e=>{reset();parameters(e.target.value)}}/>
          <p>可直接使用 items、onWork(编号) 和 onTicket(寄语) 连接展品与纪念票。导出时参数也会写入网页，请勿填写密钥。</p></details>
        <div className="fr-build"><label><input type="checkbox" disabled={busy} checked={tw} onChange={e=>{reset();style(e.target.checked)}}/>Tailwind CSS</label>
          {state?<button disabled={state.startsWith('正在放入')} onClick={cancel}>停止</button>:<button className="fr-primary" disabled={busy||!files.find(f=>f.name===entry)?.body.trim()} onClick={()=>build()}><Play size={14}/>编译预览</button>}
        </div>
      </div>
      <div className="fr-preview">
        <div className="fr-meta"><b>现场预览</b><small role="status">{state||(ready?'可以交互':error?'待调整':'等待导入')}</small></div>
        <div className="fr-scene">
          {bundle&&<Stage bundle={bundle} report={rendered} select={()=>{}} pick={false}/>}
          {!bundle&&!needs.length&&!error&&<div className="fr-blank"><div aria-hidden="true">✳</div><b>{state||'先在这里试一试'}</b>
            <p>支持 JSX、TSX 和多文件组件。<br/>已配好 React 18、Motion 与 Lucide。<br/>只运行你信任的代码。</p></div>}
          {!!needs.length&&<div className="fr-needs"><b>需要从 npm 获取</b><pre>{needs.join('\n')}</pre>
            <p>仅发送包名和版本，不上传组件源码。会获取相关依赖，不运行安装脚本。</p>
            <button className="fr-primary" disabled={busy} onClick={()=>build(needs)}>获取并编译</button></div>}
        </div>
        {error&&<p className="fr-error" role="alert">{error}</p>}
        <p>源码保存在本机。导出会包含编译后的组件，预览不访问外部网站。</p>
        <div className="fr-place">
          <select aria-label="放置位置" value={placement} disabled={busy} onChange={e=>place(e.target.value)}>
            {hasPage&&<><option value="before">展览开头</option><option value="after">展览末尾</option></>}
            <option value="solo">独立成展</option>
          </select>
          <button className="fr-primary" disabled={!ready||busy} onClick={()=>finish(placement)}><Check size={15}/>放入画布</button>
          <button disabled={!ready||busy} onClick={()=>finish('chat')}>交给小巴<ArrowUpRight size={14}/></button>
        </div>
      </div>
    </div>
  </dialog>;
}
