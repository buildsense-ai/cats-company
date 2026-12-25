import React,{useEffect,useRef,useState} from 'react';
import {Check,ChevronRight,ImagePlus,Move,Plus,RotateCcw,Search,Upload,X,Image} from 'lucide-react';
import {Position} from './layers';
import {useCollection,number} from './collection';
import {surface,background,fonts,inks,papers,useBackgroundDrop} from './poster';
export function Modal({title,close,children,wide=false}) {
  const node=useRef(null);
  useEffect(()=>{const d=node.current;d.showModal();return()=>d.close()},[]);
  return <dialog ref={node} className={wide?'wide':''} aria-label={title} onCancel={e=>{e.preventDefault();close()}} onClick={e=>{if(e.target===node.current)close()}}>
    <div className="modal"><div className="line"><h2>{title}</h2><button className="icon" aria-label="关闭" onClick={close}><X/></button></div>{children}</div>
  </dialog>;
}
function Hue({name,values,value,onChange}) {
  return <div className="swatches" role="group" aria-label={name}>
    {values.map((v,i)=><button key={v} title={name+' '+number(i+1)} aria-label={name+' '+number(i+1)} aria-pressed={v===value} onClick={()=>onChange(v)} style={{background:v}}/>)}
    <label title="自定义颜色" className="wheel" style={values.includes(value)?{}:{background:value}}><Plus size={17}/><input aria-label={'自定义'+name} type="color" value={value} onChange={e=>onChange(e.target.value)}/></label>
  </div>;
}
function Slide({label,min,max,value,change,unit="%"}){
  return <label className="slider"><span>{label}</span><input type="range" min={min} max={max} value={value} onChange={e=>change(Number(e.target.value))} style={{'--q':((value-min)/(max-min))*100+'%'}}/><output>{value}{unit}</output></label>
}
export function Library({mode,show,select,close,upload}) {
  const {pictures,lookup,items}=useCollection();
  const [q,search]=useState('');
  const bg=mode==='background',cover=mode==='cover'||bg,replace=typeof mode==='number';
  const filter=it=>it.label.toLowerCase().includes(q.trim().toLowerCase());
  return <Modal title={bg?'选择背景图':cover?'选择封面配图':replace?'替换《'+lookup[mode].title+'》':'添加作品'} close={close} wide>
    <div className="search"><Search size={18}/><input placeholder={cover?'搜索配图':'搜索已上架的作品'} value={q} onChange={e=>search(e.target.value)}/>{cover&&<button onClick={upload}><Upload size={16}/>本地上传</button>}</div>
    <div className="lib-list">
      {(cover?pictures:items).filter(filter).map(p=>{
        const picked=bg?background(show).photo===p.id&&!background(show).upload:cover?show.photo===p.id&&!show.upload:show.order.includes(p.id);
        return <button key={p.id} className={picked?'chosen':''} disabled={!cover&&picked} onClick={()=>select(p.id)}>
          <span className={'thumb id'+p.id}>{p.src?<img src={p.src} alt=""/>:p.label.slice(0,1)}</span>
          <span>{p.label}</span>{picked&&<em><Check size={15}/></em>}
        </button>
      })}
    </div>
    {!(cover?pictures:items).some(filter)&&<p>没有匹配的{cover?'配图':'作品'}，换个词试试。</p>}
  </Modal>
}
export function TextFields({s,edit,layer,setLayer,control,stat}){
  const names={tagline:'主题短签',title:'展览标题',intro:'展览导语',button:'按钮文字'};
  const field=name=>({id:'field-'+name,value:s[name],onChange:e=>edit({[name]:e.target.value},name)});
  const colors=s.colors||{};
  const changeColor=(name,value)=>edit({colors:{...colors,[name]:value}},'ink'+name);
  return <>
    <Position {...{control,stat,layer,setLayer}}/>
    <hr/>
    {layer==='all'?<><div className="line"><h3>整组文字颜色</h3><span className="hex">{s.ink}</span></div>
      <Hue name="字色" values={inks} value={s.ink} onChange={ink=>edit({ink,colors:{}},'ink')}/>
      <p className="hint">统一用色会替换各处单独设置的颜色。</p></>:
    <>
      <label className="field">{names[layer]}{layer==='intro'?<textarea maxLength={90} rows={3} {...field(layer)}/>:<input maxLength={layer==='title'?32:10} {...field(layer)}/>}</label>
      {layer==='tagline'&&<label className="field">短签前缀<input maxLength={12} value={s.prefix??'晴间特展'} onChange={e=>edit({prefix:e.target.value},'prefix')}/></label>}
      {layer==='title'&&<>
        <h3>标题字体</h3>
        <div className="fonts">{fonts.map(([label,font],i)=><button key={label} style={{fontFamily:font}} aria-pressed={s.font===i} onClick={()=>edit({font:i})}>{label}</button>)}</div>
        <Slide label="字号" min={55} max={150} value={s.size} change={size=>edit({size},'size')}/>
      </>}
      {layer!=='title'&&<Slide label="大小" min={65} max={160} value={s.scales?.[layer]||100} change={scale=>edit({scales:{...s.scales,[layer]:scale}},'scale'+layer)}/>}
      <div className="line colorHead"><h3>{layer==='button'?'按钮底色':'文字颜色'}</h3>
        <button className="link" onClick={()=>changeColor(layer,undefined)}>跟随整组</button></div>
      <Hue name="字色" values={inks} value={colors[layer]||s.ink} onChange={ink=>changeColor(layer,ink)}/>
      {layer==='button'&&<><h3>按钮字色</h3><Hue name="按钮字色" values={inks} value={colors.buttonText||s.paper} onChange={ink=>changeColor('buttonText',ink)}/></>}
    </>}
  </>;
}
function Toggle({label,checked,onChange}){
  return <button className="toggle" role="switch" aria-checked={checked} onClick={()=>onChange(!checked)}>{label}<i/></button>
}
export function BackgroundFields({s,edit,open,upload,loadFile}){
  const {picture}=useCollection();
  const b=background(s);
  const {over,handlers}=useBackgroundDrop(loadFile);
  const patch=(p,id)=>edit({bg:{...b,...p}},id);
  const fill=(key,label,value,change)=><><div className="line colorHead"><h3>{label}</h3><span className="hex">{value}</span></div>
      <Hue name={key} values={papers} value={value} onChange={change}/></>;
  const slide=(key,label,min,max,unit)=><Slide {...{label,min,max,unit}} value={b[key]} change={v=>patch({[key]:v},'bg'+key)}/>;
  return <>
    <div className="line"><h3>展览背景卡</h3><button className="link" onClick={()=>edit({bg:surface,paper:papers[0]})}><RotateCcw size={13}/>恢复默认</button></div>
    <button className={'bgfile '+(over?'over':'')} aria-label="上传背景图" onClick={upload} {...handlers}>
      {b.kind==='image'?<img alt="" draggable={false} src={b.upload||picture(b.photo)?.src}/>:<ImagePlus size={23} strokeWidth={1.7}/>}
      <span><strong>{over?'松开图片，设为背景':'上传背景图'}</strong><small>可直接拖入 · JPG、PNG、WebP · 12 MB 以内</small></span>
    </button>
    <div className="line fill-head"><h3>背景样式</h3><button className="link" onClick={()=>open('background')}>从图库选择 <ChevronRight size={14}/></button></div>
    <div className="fills">{[['paper','纸纹'],['solid','纯色'],['gradient','渐变'],['image','图片']].map(([kind,name])=>
      <button key={kind} aria-pressed={b.kind===kind} onClick={()=>patch({kind})}>
        <span className={'sample '+kind} style={{'--color':s.paper,'--end':b.end,'--angle':b.angle+'deg'}}>{kind==='image'&&<img alt="" src={b.upload||picture(b.photo)?.src}/>}</span>
        {name}</button>)}</div>
    {b.kind!=='image'?<>
      {fill('底色',b.kind==='gradient'?'起始色':'卡片底色',s.paper,paper=>edit({paper},'paper'))}
      {b.kind==='gradient'&&<>{fill('渐变色','结束色',b.end,end=>patch({end},'end'))}{slide('angle','方向',0,360,'°')}</>}
    </>:<>
      <div className="line colorHead"><h3>蒙层</h3><div className="segment">{[['均匀',false],['渐隐',true]].map(([label,shade])=>
        <button key={label} aria-pressed={!!b.shade===shade} onClick={()=>patch({shade})}>{label}</button>)}</div>
        <label className="tint" style={{background:b.tint||(parseInt(s.ink.slice(1,3),16)>158?'#181720':s.paper)}}><input aria-label="蒙层颜色" type="color" value={b.tint||s.paper} onChange={e=>patch({tint:e.target.value},'tint')}/></label>
      </div>
      {slide('veil','浓度',0,100)}
      <details><summary>背景取景</summary>
        {slide('zoom','缩放',100,240)}{slide('x','左右',0,100)}{slide('y','上下',0,100)}
        <p className="hint">拖动背景取景，放大后可调整更多位置。</p>
      </details>
    </>}
    <hr/>
    <h3>卡片外形</h3>
    {slide('height','高度',85,175)}
    {slide('round','圆角',0,90,'')}
    <hr/>
    <Toggle label="显示前景配图" checked={s.fit!=='hidden'} onChange={v=>edit({fit:v?'card':'hidden'})}/>
    <Toggle label="装饰图形" checked={s.decorate!==false} onChange={decorate=>edit({decorate})}/>
    <p className="hint placement"><Move size={14}/>拖动文字或配图，点击空白处编辑背景。</p>
  </>;
}
export function PhotoFields({s,edit,open,upload,loadFile,pick,stat,control,crop,setCrop}){
  const [over,setOver]=useState(false);
  const {picture,pictures}=useCollection();
  const sources=[...new Set([s.upload?'file':s.photo,...s.order,...pictures.map(p=>p.id)])]
    .filter(id=>id==='file'||picture(id).id===id).slice(0,3);
  const shown=s.fit!=='hidden';
  return <>
    <div className="line"><h3>封面配图</h3><button className="link" onClick={()=>open('cover')}>全部配图 <ChevronRight size={15}/></button></div>
    <div className="options">{sources.map(id=><button key={id} aria-label={id==='file'?'已上传':picture(id).label} aria-pressed={shown&&(s.upload?id==='file':id===s.photo)} onClick={()=>id==='file'?upload():pick(id)}>
      <img alt="" src={id==='file'?s.upload:picture(id).src}/>{shown&&(s.upload?id==='file':id===s.photo)&&<em><Check size={12} strokeWidth={3}/></em>}
    </button>)}</div>
    <button className={'upload '+(over?'over':'')} onClick={upload} onDragOver={e=>{e.preventDefault();setOver(true)}} onDragLeave={()=>setOver(false)} onDrop={e=>{e.preventDefault();setOver(false);loadFile(e.dataTransfer.files[0])}}>
      <ImagePlus size={19}/>上传图片或拖到这里
    </button>
    <div className="line"><h3>呈现方式</h3><div className="segment">
      <button aria-pressed={shown} onClick={()=>edit({fit:'card'})}>贴画</button>
      <button aria-pressed={!shown} onClick={()=>edit({fit:'hidden'})}>隐藏</button>
    </div></div>
    <button className="link wallpaper" title="用这张图替换背景，并收起前景配图" onClick={()=>edit({fit:'hidden',bg:{...background(s),upload:s.upload,photo:s.photo,x:s.x,y:s.y,zoom:s.zoom,kind:'image',shade:true,veil:85}})}><Image size={15}/>用配图铺满背景</button>
    {shown?<><div className="frameSwitch"><Toggle label="相纸边框" checked={s.frame!==false} onChange={frame=>edit({frame})}/></div>
    <div className="segment layers photo-mode"><button aria-pressed={!crop} onClick={()=>setCrop(false)}>移动配图</button>
      <button aria-pressed={crop} onClick={()=>setCrop(true)}>调整取景</button></div>
    {crop?<><div className="line"><h3>图片取景</h3><button className="link" onClick={()=>edit({zoom:100,x:50,y:50})}><RotateCcw size={13}/>重置</button></div>
      <Slide label="缩放" min={100} max={230} value={s.zoom} change={zoom=>edit({zoom},'zoom')}/>
      <Slide label="左右" min={0} max={100} value={s.x} change={x=>edit({x},'x')}/>
      <Slide label="上下" min={0} max={100} value={s.y} change={y=>edit({y},'y')}/>
      <p className="hint"><Move size={15}/>拖动图片取景，放大后可调整更多位置。</p></>:
      <><Position layer="photo" {...{control,stat}}/>
      <Slide label="大小" min={40} max={165} value={s.photoScale||100} change={photoScale=>edit({photoScale},'photoScale')}/>
      <Slide label="旋转" min={-35} max={35} value={s.angle??7} unit="°" change={angle=>edit({angle},'spin')}/></>}
    </>:<p className="hint">{s.bg?.kind==='image'?'底图可在「背景」中调整。':''}选「贴画」可重新显示配图。</p>}
  </>;
}
