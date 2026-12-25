import React,{useEffect,useMemo,useRef,useState} from 'react';
import {reviewRequest as request} from '../../utils/creation-review';
import {art,designs} from './art';
import './edition.css';
import {ArrowUpRight,ArrowUp,ArrowDown,Check,Plus,Bookmark,Eye,X,ArrowLeft} from 'lucide-react';

export function Thumb({item}){
  const info=art(item);
  return info?<img className="ed-thumb" style={{background:info.tone}} src={info.cover} alt=""/>:
    <span className="ed-letter">{item.title.slice(0,1)}</span>;
}
const slugMatch=rows=>rows.length===3&&rows.every((r,i)=>r.slug===designs[i].slug);
const initial={title:'再来一次',subtitle:'说好只玩一局，怎么又按了重来？',order:[]};
const byOrder=(list,entries)=>list.map(n=>entries.find(r=>r.seq===n)).filter(Boolean);

function Print({issue,records,preview,collection,open}){
  const frame=useRef(null);
  const [source,set]=useState('');
  const [problem,error]=useState('');
  useEffect(()=>{
    let alive=true;
    import('./again/print').then(m=>{if(alive)set(m.print(issue.subtitle,records,preview))},
      ()=>{if(alive)error('暂时无法加载展览，请重新打开。')});
    return ()=>{alive=false};
  },[issue.subtitle,records,preview]);
  useEffect(()=>{
    const stage=frame.current;
    async function receive(event){
      if(!stage||event.source!==stage.contentWindow||!event.data)return;
      const {index,nonce}=event.data;
      if(!Number.isInteger(index)||!records[index])return;
      if(event.data.type==='work-details') {
        if(!preview) open?.(records[index]);
        return;
      }
      if(event.data.type!=='play-work')return;
      let result;
      try {
        result=await request('open',{seq:records[index].seq,...(preview||collection?{}:{show:issue.order})});
      } catch(e){result={error:e.message}}
      if(stage===frame.current)stage.contentWindow.postMessage({type:'work-url',...result,index,nonce},'*');
    }
    window.addEventListener('message',receive);
    return ()=>window.removeEventListener('message',receive);
  },[records,preview,collection,issue,source,open]);
  return <>{problem?<p role="alert">{problem}</p>:source&&<iframe ref={frame} className="ed-frame" sandbox="allow-scripts allow-downloads"
    allow="fullscreen" referrerPolicy="no-referrer" title="再来一次 · 晴间特展" srcDoc={source}/>}</>;
}

export function Edition({issue,entries,preview=false,open,collection=false}){
  const rows=useMemo(()=>byOrder(issue.order,entries),[issue,entries]);
  if(!rows.length||rows.length!==issue.order.length)return <p>部分作品已变更，请刷新后查看。</p>;
  if(issue.title==='再来一次'&&slugMatch(rows))return <Print issue={issue} records={rows} preview={preview} collection={collection} open={open}/>;
  return <div className="ed-public">
    <small>晴间造物库　 /　 专题展</small><h1>{issue.title}</h1><p>{issue.subtitle}</p>
    {rows.map((r,i)=><button key={r.seq} onClick={()=>open?.(r)} disabled={preview}>
      <em>{String(i+1).padStart(2,'0')}</em><Thumb item={r}/><span><b>{r.title}</b>{r.brief}<small>{r.author}</small></span><ArrowUpRight/></button>)}
  </div>;
}

export function Curator({entries,board,run,busy,details,buffer,update}){
  const [preview,setPreview]=useState(false);
  const [confirm,ask]=useState('');
  const ref=useRef(null);
  const choices=entries.filter(r=>r.candidate&&r.state==='approved');
  const draft=buffer||board.draft||initial;
  const rows=byOrder(draft.order,choices);
  const live=board.live;
  const matches=slugMatch(rows)&&draft.title==='再来一次';
  const dirty=!!buffer;
  const published=!!live&&live.title===draft.title&&live.subtitle===draft.subtitle&&String(live.order)===String(draft.order);
  function edit(patch){update({...draft,...patch,rev:draft.rev??board.rev})}
  function shift(i,by){
    const order=[...draft.order];
    [order[i],order[i+by]]=[order[i+by],order[i]];
    edit({order});
  }
  function toggle(seq){edit({order:draft.order.includes(seq)?draft.order.filter(k=>k!==seq):[...draft.order,seq]})}
  const ready=draft.title.trim()&&draft.subtitle.trim()&&rows.length&&rows.length===draft.order.length;
  async function send(op){
    if(await run(op,{...draft,rev:op==='withdraw'?board.rev:draft.rev??board.rev},op==='draft'?'草稿已保存':op==='withdraw'?'已撤展，作品仍在全部造物中':'展览已发布到造物库')){
      if(op!=='withdraw')update(null);
      ask('');
    }
  }
  useEffect(()=>{if(preview||confirm)ref.current?.showModal()},[preview,confirm]);
  return <section className="ed-page">
    <div className="ed-wrap">
      <header><div><h1>展厅策划</h1><p>{live?'展出中　《'+live.title+'》 · '+live.order.length+' 件':'当前展厅展示往期内容'}{dirty?'　·　草稿未保存':''}</p></div>
        <div>{live&&<button disabled={busy} onClick={()=>ask('withdraw')}>撤展</button>}
         {dirty&&<button onClick={()=>update(null)}>放弃修改</button>}
        <button disabled={busy||!dirty} className="ib-ghost" onClick={()=>send('draft')}>保存草稿</button>
        <button disabled={!ready} className="ib-ghost" onClick={()=>setPreview(true)}><Eye size={15}/>预览</button>
        <button className="ib-primary" disabled={busy||!ready||published} onClick={()=>ask('publish')}>{published?'已发布':live?'更新展览':'发布展览'}</button></div>
      </header>
      <div className="ed-columns">
        <section><div className="ed-poster">
          <div><small>晴间特展　 /　 {matches?'互动展':'专题展'}</small><h2>{draft.title||'展览标题'}<i>。</i></h2><p>{draft.subtitle}</p></div>
          <div className="ed-print"><span>↻</span>{(matches||!rows.length)?<img src={designs[0].cover} alt=""/>:<Thumb item={rows[0]}/>}</div>
        </div>
        <div className="ed-copy"><label>展览标题<input maxLength={32} value={draft.title} onChange={e=>edit({title:e.target.value})}/></label>
          <label>导语<input maxLength={90} value={draft.subtitle} onChange={e=>edit({subtitle:e.target.value})}/></label></div>
        <h3>参观顺序 <small>{rows.length} 件 · {matches?'互动展签与纪念票根':'标准展签'}</small></h3>
        {!rows.length&&<p>从策展候选中添加第一件作品。</p>}
        {rows.map((r,i)=><div className="ed-row" key={r.seq}>
          <em>{String(i+1).padStart(2,'0')}</em><Thumb item={r}/><button className="ed-name" onClick={()=>details(r)}>{r.title}</button>
          <button aria-label={'上移'+r.title} disabled={!i} onClick={()=>shift(i,-1)}><ArrowUp size={17}/></button>
          <button aria-label={'下移'+r.title} disabled={i===rows.length-1} onClick={()=>shift(i,1)}><ArrowDown size={17}/></button>
          <button aria-label={'移除'+r.title} onClick={()=>toggle(r.seq)}><X size={17}/></button></div>)}
        </section>
        <aside><h3><Bookmark size={17}/>策展候选 <small>{choices.length} 件</small></h3>
          {!choices.length?<p>在投稿审核里勾选「加入策展候选」，也可以从已上架作品中挑选。</p>:
          choices.map(r=><div className="ed-row" key={r.seq}>
            <Thumb item={r}/><button className="ed-name" onClick={()=>details(r)}>{r.title}<small>{r.author} · V{r.version}</small></button>
            <button className="ed-pick" aria-label={'选入'+r.title} aria-pressed={draft.order.includes(r.seq)} onClick={()=>toggle(r.seq)}>
              {draft.order.includes(r.seq)?<Check size={17}/>:<Plus size={17}/>}</button></div>)}
          <p>加入候选只在后台可见。发布后，读者从造物库首页就能进入展览。</p>
        </aside>
      </div>
    </div>
    {(preview||confirm)&&<dialog ref={ref} className={preview?'ed-preview':'ib-dialog'} onCancel={()=>{setPreview(false);ask('')}}>
      {preview?<><button className="ib-ghost" onClick={()=>setPreview(false)}><ArrowLeft size={15}/>返回策展</button>
        <Edition issue={draft} entries={choices} preview/></>:<>
        <h2>{confirm==='withdraw'?'撤下当前展览？':'发布《'+draft.title+'》？'}</h2>
        <p>{confirm==='withdraw'?'展厅将恢复往期展览，已上架的作品仍然可见。':'展厅首页将更新为这期专题，共 '+rows.length+' 件作品。'}</p>
        <form method="dialog"><button type="button" className="ib-ghost" onClick={()=>ask('')}>取消</button>
        <button type="button" className="ib-primary" disabled={busy} onClick={()=>{send(confirm);ask('')}}>{confirm==='withdraw'?'确认撤展':'确认发布'}</button></form></>}
    </dialog>}
  </section>;
}
