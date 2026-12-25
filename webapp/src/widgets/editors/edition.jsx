import React,{useEffect,useMemo,useRef,useState} from 'react';
import {reviewRequest as request} from '../../utils/creation-review';
import {art,designs} from './art';
import './edition.css';
import {ArrowUpRight} from 'lucide-react';
const Editor=React.lazy(()=>import('./canvas/curator').then(m=>({default:m.Curator})));
const Show=React.lazy(()=>import('./canvas/show'));

export function Thumb({item}){
  const info=art(item);
  return info?<img className="ed-thumb" style={{background:info.tone}} src={info.cover} alt=""/>:
    <span className="ed-letter">{item.title.slice(0,1)}</span>;
}
const slugMatch=rows=>rows.length===3&&rows.every((r,i)=>r.slug===designs[i].slug);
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
  if(issue.design)return <React.Suspense fallback={<p>正在打开展览…</p>}><Show {...{issue,entries,rows,open,preview}}/></React.Suspense>;
  if(issue.title==='再来一次'&&slugMatch(rows))return <Print issue={issue} records={rows} preview={preview} collection={collection} open={open}/>;
  return <div className="ed-public">
    <small>晴间造物库　 /　 专题展</small><h1>{issue.title}</h1><p>{issue.subtitle}</p>
    {rows.map((r,i)=><button key={r.seq} onClick={()=>open?.(r)} disabled={preview}>
      <em>{String(i+1).padStart(2,'0')}</em><Thumb item={r}/><span><b>{r.title}</b>{r.brief}<small>{r.author}</small></span><ArrowUpRight/></button>)}
  </div>;
}

export function Curator(props){
  return <React.Suspense fallback={<p>正在打开策展工作台…</p>}><Editor {...props}/></React.Suspense>;
}
