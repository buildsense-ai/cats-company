import React,{useLayoutEffect,useRef,useState} from 'react';
import {AlignHorizontalJustifyStart, AlignHorizontalJustifyCenter, AlignHorizontalJustifyEnd, AlignVerticalJustifyStart, AlignVerticalJustifyCenter, AlignVerticalJustifyEnd,RotateCcw,Move} from 'lucide-react';

const keys=['tagline','title','intro','button'];
const names={tagline:'短签',title:'标题',intro:'导语',button:'按钮',all:'整组',photo:'配图'};
const clamp=(n,a,b)=>Math.max(a,Math.min(n,b));
const round=n=>Math.round(n*100)/100;
const alignments=[
  [AlignHorizontalJustifyStart,'靠左','x',0],[AlignHorizontalJustifyCenter,'水平居中','x',.5],[AlignHorizontalJustifyEnd,'靠右','x',1],
  [AlignVerticalJustifyStart,'靠上','y',0],[AlignVerticalJustifyCenter,'垂直居中','y',.5],[AlignVerticalJustifyEnd,'靠下','y',1]
];
function bounds(items){
  const x=Math.min(...items.map(r=>r.x)), y=Math.min(...items.map(r=>r.y));
  return {x,y,w:Math.max(...items.map(r=>r.x+r.w))-x,h:Math.max(...items.map(r=>r.y+r.h))-y};
}
function axisDelta(axis,rect,delta,canvas,siblings,snap){
  const horizontal=axis==='x',dim=horizontal?'w':'h';
  const size=rect[dim],limit=canvas[dim],start=rect[axis];
  let pos=start+delta,guide=null;
  if(snap){
    const pad=limit*.056;
    let min=6;
    function tryLine(line,anchor){
      const d=line-size*anchor;
      if(d>=0&&d+size<=limit+.001&&Math.abs(d-pos)<min){
        min=Math.abs(d-pos);guide={line,pos:d};
      }
    }
    tryLine(limit/2,.5);tryLine(pad,0);tryLine(limit-pad,1);
    for(const item of siblings)for(const anchor of [0,.5,1])tryLine(item[axis]+item[dim]*anchor,anchor);
    if(guide)pos=guide.pos;
  }
  return {delta:clamp(pos,0,limit-size)-start,line:guide?.line};
}

// Text keeps its natural wrapping. Lay out translated layers after measuring the
// actual font, card size and crop, never writing size-dependent pixels to drafts.
export function useCanvas({s,edit,preview,tab,layer,setLayer,toTab,control,report,focus,crop,phone,scope}){
  const root=useRef(null),layout=useRef(null),drag=useRef(null),skipClick=useRef(false);
  const [guides,setGuides]=useState({});
  const selected=tab===0?'photo':layer;
  const targets=(key)=>key==='all'?keys:[key];
  useLayoutEffect(()=>{
    const node=root.current;
    let previous='';
    function measure(){
      const frame=node.getBoundingClientRect();
      if(!frame.width||!frame.height)return;
      const device=frame.width<=500?'phone':'desktop';
      const positions=s.positions?.[device]||{};
      const all=Array.from(node.querySelectorAll('[data-layer]'));
      const parts={};
      // Subtract the previous translate so repeated changes never accumulate error.
      const boxes=all.map(el=>{
        const rect=el.getBoundingClientRect();
        const [tx,ty]=el.style.translate.split(' ').map(parseFloat);
        return {el,key:el.dataset.layer,x:rect.left-frame.left-(tx||0),y:rect.top-frame.top-(ty||0),w:rect.width,h:rect.height};
      });
      for(const {el,key,x,y,w,h} of boxes){
        const p=positions[key];
        const left=clamp(p?.x!=null?p.x*frame.width/100-(p.ax||0)*w:x,0,frame.width-w);
        const top=clamp(p?.y!=null?p.y*frame.height/100-(p.ay||0)*h:y,0,frame.height-h);
        if(key==='title'||key==='intro')el.style.textAlign=p?.ax===.5?'center':p?.ax===1?'right':'left';
        el.style.translate=(left-x)+'px '+(top-y)+'px';
        parts[key]={x:left,y:top,w,h};
      }
      const canvas={w:frame.width,h:frame.height};
      layout.current={parts,canvas,positions,device};
      if(preview||!report||![0,1].includes(tab))return;
      const items=targets(selected).map(k=>parts[k]).filter(Boolean);
      if(!items.length)return;
      const rect=bounds(items);
      const values={device,x:round(100*rect.x/frame.width),y:round(100*rect.y/frame.height),maxX:round(100*(1-rect.w/frame.width)),maxY:round(100*(1-rect.h/frame.height))};
      const signature=JSON.stringify(values);
      if(signature!==previous){previous=signature;report(old=>JSON.stringify(old)===signature?old:values)}
    }
    measure();
    const observer=new ResizeObserver(measure);
    observer.observe(node);
    node.querySelectorAll('[data-layer]').forEach(el=>observer.observe(el));
    return ()=>observer.disconnect();
  },[s,tab,selected,preview,report,phone]);

  function snapshot(key){
    const current=layout.current;
    if(!current)return;
    const chosen=targets(key).filter(k=>current.parts[k]);
    if(!chosen.length)return;
    return {...current,chosen,rect:bounds(chosen.map(k=>current.parts[k])),siblings:Object.entries(current.parts).filter(([k])=>!chosen.includes(k)).map(([,v])=>v)};
  }
  function move(start,dx,dy,snap=false,group,alignAxis,anchor){
    const {canvas,rect,siblings,parts,positions,device,chosen}=start;
    const x=axisDelta('x',rect,dx,canvas,siblings,snap),y=axisDelta('y',rect,dy,canvas,siblings,snap);
    if(drag.current)setGuides({x:x.line,y:y.line});
    const next={...positions};
    for(const key of chosen){
      const ax=alignAxis==='x'&&chosen.length===1?anchor:positions[key]?.ax??0;
      const ay=alignAxis==='y'&&chosen.length===1?anchor:positions[key]?.ay??0;
      next[key]={ax,ay,x:round(100*(parts[key].x+x.delta+ax*parts[key].w)/canvas.w),y:round(100*(parts[key].y+y.delta+ay*parts[key].h)/canvas.h)};
    }
    edit({positions:{...s.positions,[device]:next}},group);
  }
  control.current=(action,axis,value,key=selected)=>{
    const start=snapshot(key);
    if(!start)return;
    const {device,rect,canvas,positions}=start;
    if(action==='lines'){
      const next={...positions};
      for(const item of start.chosen)next[item]={...positions[item],x:5.6+value*88.8,ax:value};
      edit({positions:{...s.positions,[device]:next}});
      return;
    }
    if(action==='reset'){
      const next={...positions};
      for(const item of start.chosen)delete next[item];
      edit({positions:{...s.positions,[device]:next}});return;
    }
    const dim=axis==='x'?'w':'h';
    let delta=value;
    if(action==='align'){
      const margin=Math.min(canvas[dim]*.056,Math.max(0,(canvas[dim]-rect[dim])/2));
      delta=margin+(canvas[dim]-rect[dim]-margin*2)*value-rect[axis];
    }else if(action==='absolute')delta=value*canvas[dim]/100-rect[axis];
    move(start,axis==='x'?delta:0,axis==='y'?delta:0,false,action==='align'?null:action+key+axis,action==='align'?axis:null,value);
  };
  const bind=(key)=>{
    const photo=key==='photo';
    const active=photo?'photo':tab===1&&layer==='all'?'all':key;
    const attr={'data-layer':key};
    if(preview)return attr;
    return {...attr,'data-picked':(tab===4?scope?.layer===key:photo?tab===0&&!crop:tab===1&&layer===active)||undefined,
      onPointerDown:e=>{
        if(e.button!==0||drag.current)return;
        skipClick.current=false;
        const start=snapshot(active);
        if(!start)return;
        drag.current={start,x:e.clientX,y:e.clientY,id:e.pointerId,token:'drag:'+performance.now()};
        e.currentTarget.setPointerCapture(e.pointerId);
        if(!photo)setLayer(active);
        toTab(photo?0:1,false);
      },
      onPointerMove:e=>{
        const d=drag.current;
        if(!d||e.pointerId!==d.id)return;
        const dx=e.clientX-d.x,dy=e.clientY-d.y;
        if(!skipClick.current&&Math.hypot(dx,dy)<3)return;
        skipClick.current=true;
        move(d.start,dx,dy,!e.altKey,d.token);
      },
      onLostPointerCapture:e=>{if(drag.current?.id===e.pointerId){drag.current=null;setGuides({})}},
      onClick:e=>{
        if(skipClick.current&&e.detail>0){skipClick.current=false;return}
        if(photo)toTab(0);
        else if(active!=='all')focus(key);
        else toTab(1);
      },
      onKeyDown:e=>{
        const dir={ArrowLeft:['x',-1],ArrowRight:['x',1],ArrowUp:['y',-1],ArrowDown:['y',1]}[e.key];
        if(!dir)return;
        e.preventDefault();
        if(!photo)setLayer(active);
        toTab(photo?0:1,false);
        control.current('nudge',dir[0],dir[1]*(e.shiftKey?10:1),active);
      }
    }
  };
  const lines=!preview&&<>
    {guides.x!=null&&<i className="guide vertical" style={{left:guides.x}}/>}
    {guides.y!=null&&<i className="guide horizontal" style={{top:guides.y}}/>}
  </>;
  return {root,bind,lines};
}

function Coordinate({axis,stat,command}){
  const value=stat[axis]||0,max=Math.max(0,stat['max'+axis.toUpperCase()]??100);
  const [pending,set]=useState(null);
  return <label className="coordinate"><span>{axis==='x'?'X':'Y'}</span>
    <input type="number" min={0} max={max} step=".1" aria-label={axis==='x'?'横坐标':'纵坐标'}
      value={pending??Number(value.toFixed(1))} onChange={e=>set(e.target.value)}
      onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();e.target.blur()}}}
      onBlur={()=>{if(pending!=null&&pending!=='')command('absolute',axis,clamp(Number(pending),0,max));set(null)}}/>
    <span>%</span>
  </label>;
}
export function Position({control,stat,layer,setLayer}){
  const command=(...args)=>control.current?.(...args);
  return <>
    <div className="line"><h3>{layer==='photo'?'配图位置':'文字位置'}</h3>
      <button className="link" onClick={()=>command('reset')}><RotateCcw size={13}/>复位{names[layer]}</button></div>
    {layer!=='photo'&&<div className="segment layers">{[...keys,'all'].map(k=><button key={k} aria-pressed={layer===k} onClick={()=>setLayer(k)}>{names[k]}</button>)}</div>}
    <div className="alignments">
      {alignments.map(([Icon,label,axis,n])=><button key={label} aria-label={label} title={label} onClick={()=>command('align',axis,n)}><Icon size={17}/></button>)}
    </div>
    <div className="coords" key={layer+stat.device}>
      {['x','y'].map(axis=><Coordinate {...{axis,stat,command}} key={axis}/>)}
    </div>
    {layer==='all'&&<div className="segment layers per-line">
      {['每行靠左','每行居中','每行靠右'].map((label,i)=><button key={label} onClick={()=>command('lines','x',i/2)}>{label}</button>)}
    </div>}
    <p className="hint placement"><Move size={14}/>{stat.device==='phone'?'手机':'电脑'}布局 · 拖动定位，方向键微调</p>
  </>
}
