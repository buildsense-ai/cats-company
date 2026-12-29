import React,{useState,useRef} from 'react';
import {ArrowRight,Asterisk,ImagePlus} from 'lucide-react';
import {useCanvas} from './layers';
import {useCollection} from './collection';
import {Mark} from './exhibition-view';

export const fonts=[['宋体','"Noto Serif SC","Songti SC",STSong,SimSun,serif'],['黑体','"Microsoft Yahei","PingFang SC",sans-serif'],['楷体','KaiTi,STKaiti,"Kaiti SC",serif'],['圆体','"YouYuan","Yuanti SC","Hiragino Maru Gothic ProN",sans-serif']];
export const papers=['#f8e3ac','#f0cebd','#cfdfc7','#ccdeec','#e5d6ec','#f7f1df'];
export const inks=['#31271f','#983424','#203c34','#243355','#6a466a','#fffaf0'];
export const surface={kind:'paper',end:'#f0b09b',angle:125,photo:'shop',upload:'',veil:45,zoom:100,x:50,y:50,round:24,height:100};
export const background=s=>({...surface,...s.bg});

export function toShow(issue){
  return {photo:'hen',upload:'',size:100,ink:inks[0],paper:papers[0],font:0,fit:'card',
    zoom:100,x:50,y:50,notes:{},button:'走进展览',tagline:'互动游戏',...issue.design,
    title:issue.title,intro:issue.subtitle,order:issue.order};
}
export function useBackgroundDrop(loadFile) {
  const [over,setOver]=useState(false);
  const handlers={
    onDragOver:e=>{
      if(!e.dataTransfer.types.includes('Files'))return;
      e.preventDefault();
      e.dataTransfer.dropEffect='copy';
      setOver(true);
    },
    onDragLeave:e=>{if(!e.currentTarget.contains(e.relatedTarget))setOver(false)},
    onDrop:e=>{
      setOver(false);
      if(!e.dataTransfer.types.includes('Files'))return;
      e.preventDefault();
      loadFile(e.dataTransfer.files[0],true);
    }
  };
  return {over,handlers};
}
export function Poster({show:s,preview,tab,toTab,edit,enter,focus,layer,setLayer,control,report,crop,phone,loadFile,scope}){
  const {picture}=useCollection();
  const drop=useBackgroundDrop(loadFile);
  const {root,bind,lines}=useCanvas({s,edit,preview,tab,layer,setLayer,toTab,control,report,focus,crop,phone,scope});
  const source=s.upload||picture(s.photo)?.src;
  const drag=useRef(null);
  const b=background(s);
  const light=(parseInt(s.ink.slice(1,3),16)*.299+parseInt(s.ink.slice(3,5),16)*.587+parseInt(s.ink.slice(5),16)*.114)>158;
  const fs=Math.min(9.4,42/Math.max(3,Math.min(7,Array.from(s.title).length))) * s.size/100;
  const shift=(e)=>{
    if(!drag.current||preview) return;
    let {x,y,X,Y,w,h,token}=drag.current;
    const limit=n=>Math.round(Math.max(0,Math.min(n,100)));
    edit({x:limit(x-(e.clientX-X)*100/w),y:limit(y-(e.clientY-Y)*100/h)},token);
  };
  const pan=useRef(null);
  const panProps=b.kind==='image'&&!preview?{
    onPointerDown:e=>{
      if(e.target!==e.currentTarget||e.button!==0)return;
      const img=e.currentTarget.querySelector('.backdrop img');
      if(!img.naturalWidth)return;
      const {width,height}=e.currentTarget.getBoundingClientRect();
      const scale=Math.max(width/img.naturalWidth,height/img.naturalHeight)*b.zoom/100;
      pan.current={x:b.x,y:b.y,X:e.clientX,Y:e.clientY,dx:img.naturalWidth*scale-width,dy:img.naturalHeight*scale-height,id:e.pointerId,token:'drag:'+performance.now()};
      e.currentTarget.setPointerCapture(e.pointerId);toTab(3,false);
    },
    onPointerMove:e=>{
      const p=pan.current;
      if(!p||p.id!==e.pointerId)return;
      const adjust=(v,delta,range)=>range<1?v:Math.max(0,Math.min(100,Math.round(v-delta*100/range)));
      const x=adjust(p.x,e.clientX-p.X,p.dx),y=adjust(p.y,e.clientY-p.Y,p.dy);
      if(x!==b.x||y!==b.y)edit({bg:{...b,x,y}},p.token);
    },
    onLostPointerCapture:()=>pan.current=null
  }:{};
  const bg=b.kind==='gradient'?'linear-gradient('+b.angle+'deg,'+s.paper+','+b.end+')':b.kind==='paper'?undefined:s.paper;
  const individual=k=>({color:s.colors?.[k],'--scale':(s.scales?.[k]||100)/100});
  const moving=preview||!(crop&&tab===0);
  const photoBind=bind('photo');
  const style={'--paper':s.paper,'--ink':s.ink,'--title':fonts[s.font][1],'--ts':fs+'cqw','--zoom':s.zoom/100,'--xx':s.x+'%','--yy':s.y+'%','--dx':(50-s.x)*.48+'%','--dy':(50-s.y)*.48+'%',
    '--radius':b.round/10+'cqw','--height':b.height/100,'--spin':(s.angle??7)+'deg','--width':(s.photoScale??100)/100,background:bg};
  return <div className="hero-wrap"><section ref={root} {...panProps} {...(preview?{}:drop.handlers)} aria-label="展览背景卡" className={'poster card '+(light?' light':'')+(b.kind==='paper'?' textured':'')+(s.fit==='hidden'?' no-art':'')+(s.decorate===false?' plain':'')+(b.kind==='image'&&!preview?' can-pan':'')} style={style}
    onClick={e=>{if(!preview&&e.target===e.currentTarget)toTab(3)}}>
    {b.kind==='image'&&<div className="backdrop">
      <img draggable="false" src={b.upload||picture(b.photo)?.src} alt="" style={{objectPosition:b.x+'% '+b.y+'%',transformOrigin:b.x+'% '+b.y+'%',transform:'scale('+b.zoom/100+')'}}/>
      <div className={'veil'+(b.shade?' shade':'')} style={{opacity:b.veil/100,'--veil':b.tint||(light?'#181720':s.paper)}}/>
    </div>}
    <div className="info">
      <button className={'topic'+(s.prefix===''&&!s.tagline?' placeholder':'')} style={individual('tagline')} disabled={preview} {...bind('tagline')}><Asterisk/>{(s.prefix??'晴间特展')&&<span>{s.prefix??'晴间特展'}</span>}{s.tagline&&<>{(s.prefix??'晴间特展')&&<i/>}{s.tagline}</>}{!s.prefix&&s.prefix!==undefined&&!s.tagline&&!preview&&'填写短签'}</button>
      <h1><button style={individual('title')} disabled={preview} {...bind('title')}>{s.title||'未命名展览'}{s.decorate!==false&&!/[。！!？?]$/.test(s.title)&&<i/>}</button></h1>
      <button className={'intro'+(!s.intro?' placeholder':'')} style={individual('intro')} disabled={preview} {...bind('intro')}>{s.intro||'点击写下展览导语'}</button>
      <button className="visit" style={{...individual('button'),background:s.colors?.button,color:s.colors?.buttonText}} onClick={preview?enter:undefined} {...bind('button')}>{s.button||'走进展览'} <ArrowRight/></button>
    </div>
    {s.fit!=='hidden'&&<div role={preview?undefined:'button'} tabIndex={preview?-1:0} aria-label="编辑封面配图" className={'illustration'+(moving?' movable':' cropping')+(s.frame===false?' frameless':'')}
       {...(moving?photoBind:{'data-layer':'photo'})}>
      <div className="art" {...(moving?{}:{
        onPointerDown:e=>{if(preview||e.button!==0)return;const r=e.currentTarget.getBoundingClientRect();e.currentTarget.setPointerCapture(e.pointerId);drag.current={x:s.x,y:s.y,X:e.clientX,Y:e.clientY,w:r.width,h:r.height,token:'drag:'+performance.now()}},
        onPointerMove:shift,onLostPointerCapture:()=>drag.current=null})}>
        <img draggable="false" src={source} alt="展览封面" className={s.upload||!picture(s.photo)?.cut?'':'cut'}/>
      </div>
      {s.frame!==false&&s.decorate!==false&&<div className="tape"/>}
    </div>}
    <Mark layout={s.exhibit?.layout}/>
    {lines}
    {!preview&&drop.over&&<div className="drop-background"><span><ImagePlus size={19}/>松开图片，设为展览背景</span></div>}
  </section></div>;
}
