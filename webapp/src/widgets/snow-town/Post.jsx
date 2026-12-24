import {places} from './places.js'
import {Atlas} from './TownBook.jsx'
import {chimes} from './chimes.js'
import React,{useEffect,useRef,useState} from 'react'
import {runPost} from './post.js'
import {Mail,Map,Volume2,VolumeX,X,DoorOpen,Stars,Sun,Moon,Sunset,Clock3} from 'lucide-react'
import './post.css'
import './annual.css'




import {Desk,Letter,Reply} from './Desk.jsx'
import {storageKey,restore,remember} from './keepsakes.js'
import {labels,stops} from './year'
import YearStop from './YearStop'
import './hunt.css'
import './year.css'
import {Telescope, Waves, Wind, TrainFront, Check, ChevronRight} from 'lucide-react'
const symbols={tower:Telescope,beacon:Waves,mill:Wind,station:TrainFront}
export default function Post({fixture,reduced,leave,invitation}){
 const canvas=useRef(),engine=useRef(),dialog=useRef(),inside=useRef(null)
 const data=fixture.data,scope=storageKey(fixture.key,data.year)
 const [save,update]=useState(()=>restore(scope)),[warning,warn]=useState(false)
 const seen=save.found,full=seen.length===stops.length
 const hasLetter=!!data.report?.pages?.length
 const officeLabel=hasLetter?'回邮局取信':'回邮局看足迹'
 const [back,setBack]=useState(false)
 const [destination,notify]=useState(null),[sound,onSound]=useState(false)
 const music=useRef(),action=useRef(null),show=useRef()
 const [manual,setManual]=useState(false)
 const [room,setRoom]=useState(null)
 const [view,go]=useState(save.started?null:'note')

 function persist(patch){
  const next={...save,started:true,...patch};update(next);warn(!remember(scope,next))
 }
 function toggle(){
   if(music.current){music.current.stop();music.current=null}
   else music.current=chimes()
   onSound(!!music.current)
 }
 const [light,setLight]=useState('auto')
 const lightNames={auto:'自动',day:'白昼',dusk:'黄昏',night:'深夜'}
 const LightIcon={auto:Clock3,day:Sun,dusk:Sunset,night:Moon}[light]
 function switchLight(){
   const next={auto:'day',day:'dusk',dusk:'night',night:'auto'}[light]
   setLight(next);engine.current.light(next)
 }
 const [failed,setFailed]=useState(false)
 function replay(k){go(k==='tower'?'sky':k)}
 show.current=key=>{
   setBack(false)
   const k=key==='mail'?'office':key==='sky'?'tower':key
   if(k==='office')return go(full?'desk':'journal')
   if(stops.includes(k)&&!seen.includes(k)){
     persist({found:[...seen,k]})
     if(seen.length+1===stops.length)music.current?.finish()
     else music.current?.ping()
   }
   replay(k)
 }
 useEffect(()=>{
   try{
     engine.current=runPost(canvas.current,k=>show.current(k),reduced,key=>{inside.current=key;setRoom(key)},notify,setManual)
     return ()=>{music.current?.stop();engine.current.dispose()}
   }catch(e){console.error(e);setFailed(true)}
 },[reduced])
 useEffect(()=>{

   if(room==='office')show.current('office')
 },[room])
 useEffect(()=>{engine.current?.progress(seen.length)},[seen,reduced])
 useEffect(()=>{
  if(!view)return
  engine.current?.pause()
  if(!dialog.current.open)dialog.current.showModal()
  dialog.current.scrollTop=0
 },[view,reduced])

 const visit=key=>engine.current.visit(key)
 const close=()=>dialog.current.close()
 const travel=key=>{
  if(key===room)return key==='tower'?close():show.current('mail')
  action.current=key;close()
 }
 function resume(){
   if(!save.started)persist({})
   go(null);engine.current?.resume();canvas.current.focus()
   const next=action.current;action.current=null
   if(next&&inside.current)engine.current.exit()
   if(next==='rail')engine.current.ride(true)
   else if(next)visit(next)
 }
 const finish=()=>back?go('desk'):close()
 const home=<button onClick={()=>travel('office')}>{room==='office'?(hasLetter?'查看书桌':'回看四站'):officeLabel}</button>
 const journal=<button onClick={()=>show.current('journal')}>足迹　{seen.length}/4</button>

 const recap=view==='desk'&&!hasLetter
 return <div className="snow-post">
   <canvas ref={canvas} tabIndex={-1} aria-label="方向键走动，按 E 互动，室内按 Esc 出门"/>
   <header><span>{room==='rail'?'环岛列车':room==='office'?'炉火邮局':room==='tower'?'山顶天文台':'雪松镇 · 旅人'}</span>
     <nav>
       <button aria-label="八音盒" aria-pressed={sound} title="八音盒" onClick={toggle}>{sound?<Volume2 size={16}/>:<VolumeX size={16}/>}</button>
       {(!room||room==='rail')&&<button onClick={switchLight} title="切换光影，自动模式两分钟一昼夜"><LightIcon size={16}/>{lightNames[light]}</button>}
       {room?<button onClick={()=>engine.current.exit()}><DoorOpen size={16}/>{room==='rail'?'返回雪地':'出门'}</button>:<button className="mapLink" onClick={()=>show.current?.('map')}><Map size={16}/>地图</button>}
       <button aria-label="退出小镇" onClick={leave}><X size={16}/></button>
     </nav>
   </header>
   {destination&&!room&&<output>前往{places[destination]?.name||'信箱'}　·　按方向键取消</output>}
   {failed?<p>场景加载失败，请检查 WebGL 支持。<button onClick={leave}>返回年报</button></p>:<footer>
     <small>{room==='rail'?'拖动环视　·　环岛一周约 36 秒':room==='tower'?'点击望远镜观星　·　Esc 出门':room?'点击地面走动　·　Esc 出门':'拖动环顾　·　方向键走动　·　M 地图'}</small>
     <span>
       {room==='rail'&&(manual?<button onClick={()=>engine.current.autoRail()}>恢复自动运镜</button>:<span className="rail-tip">拖动环视</span>)}
       {room!=='rail'&&journal}
       {!room&&<button className="enter-office" onClick={()=>visit('office')}><DoorOpen size={16}/>{full?officeLabel:'进邮局'}</button>}
       {room==='office'&&<button onClick={()=>visit('mail')}><Mail size={16}/>{full?(hasLetter?'查看书桌':'回看四站'):'查看路线'}</button>}
       {room==='tower'&&<button onClick={()=>visit('sky')}><Telescope size={16}/>望远镜</button>}
     </span>
   </footer>}
   <dialog ref={dialog} data-page={recap?'recap':view} aria-label={recap?'四站回顾':places[view]?.name||({sky:'年度星座',note:'圣诞来信',map:'小镇地图',journal:'年度足迹',desk:'邮局书桌',letter:'小巴的信'})[view]||'雪松镇'} className={view==='map'?'atlas-dialog':''} onClose={resume}>
     <button className="closeBook" aria-label="关闭" onClick={close}><X size={16}/></button>
     {(view==='note'||view==='journal'||recap)&&<>
       <small className="route-kicker">{data.year}　 /　年度足迹　 {seen.length} / 4</small>
       <h2>{recap?'四站都走过了':full?officeLabel:'雪松镇的四站'}</h2>
       {recap?<p>{data.notice} {invitation&&<button className="letter-invite" onClick={invitation}>返回写信封面</button>}</p>
         :!full&&<p>{hasLetter?'走完四站，回邮局拆信。':'走完四站，回邮局翻看年度足迹。'}</p>}
       <section className="itinerary">{stops.map(k=>{
          const Icon=symbols[k],done=seen.includes(k)
          return <button key={k} data-stop={k} onClick={()=>{if(recap){setBack(true);replay(k)}else travel(k)}}><i><Icon size={21} strokeWidth={1.6}/></i><b>{places[k].name}</b><span>{labels[k]}</span>{done?<Check aria-label="已到访" size={17}/>:<ChevronRight size={16}/>}</button>
       })}</section>
       <section className="pair">{recap?<button onClick={leave}>退出小镇</button>:<button onClick={()=>go('map')}>地图</button>}
         {full&&!recap?home:<button onClick={close}>{recap?'继续逛逛':'自由走走'}</button>}</section>
     </>}
     {view==='map'&&<Atlas hasLetter={hasLetter} seen={seen} player={engine.current.position()} travel={travel}/>}
     {['sky','beacon','mill','station'].includes(view)&&<>
      <YearStop name={view==='sky'?'tower':view} data={data}/>
      <section className="pair">
       {view==='station'&&<button onClick={()=>travel('rail')}>乘环岛列车</button>}
       {back?<button onClick={finish}>{hasLetter?'回到书桌':'回看四站'}</button>:full?home:<button onClick={()=>go('journal')}>下一站　{seen.length}/4</button>}
      </section>
     </>}
     {view==='desk'&&full&&hasLetter&&<Desk data={data} opened={save.opened} go={go} read={()=>{persist({opened:true});go('letter')}} replay={k=>{setBack(true);replay(k)}}/>}
     {view==='letter'&&full&&<Letter data={data} go={go}/>}
     {view==='reply'&&full&&<Reply scope={scope} go={go}/>}
     {warning&&<p role="status">浏览器无法保存进度，刷新会丢失本次足迹。</p>}
   </dialog>
 </div>
}
