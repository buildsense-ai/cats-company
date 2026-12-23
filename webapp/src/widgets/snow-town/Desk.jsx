import React,{useState,useEffect,useRef} from 'react'
import desk from './desk.png'
import {activity,labels} from './year'
import {positions,stops,remember} from './keepsakes.js'
export function Desk({data,opened,read,replay,go}){
 const star=activity(data).star
 const [breaking,split]=useState(false),timer=useRef()
 useEffect(()=>()=>clearTimeout(timer.current),[])
 function open(){
  if(breaking)return
  if(opened||matchMedia('(prefers-reduced-motion: reduce)').matches)return read()
  split(true);timer.current=setTimeout(read,470)
 }
 if(!data.report?.pages?.length)return <><h2>四站已解锁</h2><p>信还没到。返回年报查看写信进度。</p></>
 return <>
 {star&&<p>年度标签　<b className="year-tag">{star[1]}</b></p>}
 <section className="writingDesk">
 <img src={desk} alt="邮局书桌上，一封信。红帽子留着两个耳洞，桌角还有几枚爪印。"/>
 {stops.map(k=>{
  const name=labels[k],[x,y,w,h]=positions[k]
  return <button key={k} className="hotspot" style={{left:x+'%',top:y+'%',width:w+'%',height:h+'%'}} onClick={()=>replay(k)} aria-label={name}><span>{name}</span></button>
 })}
 <button className={'hotspot wax '+(breaking?'crack':'')} onClick={open} aria-label="打开信封"><i/><span>{opened?'重读':'拆信'}</span></button>
 </section>
 <section className="pair"><small>雪松镇邮局</small><button onClick={open}>{opened?'再读一遍':'拆开信封'}</button></section>
 </>
}
export function Letter({data,go}){
 const [page,set]=useState(0)
 const pages=data.report.pages,last=page===pages.length-1
 return <article className="stationery" key={page}>
 <small>雪松镇　·　{data.year} 年圣诞夜　　{page+1} / {pages.length}{data.synthetic?'　示例':''}</small>
 {pages[page].map((p,i)=><p key={i}>{p}</p>)}

 <section className="pair"><button onClick={()=>go('desk')}>回到书桌</button>
 {page>0&&<button onClick={()=>{set(page-1);document.querySelector('.snow-post dialog').scrollTop=0}}>上一页</button>}
 {last?<button onClick={()=>go('reply')}>写回信</button>:<button onClick={()=>{set(page+1);document.querySelector('.snow-post dialog').scrollTop=0}}>下一页 →</button>}</section>
 </article>
}
export function Reply({scope,go}){
 const key=scope+':reply'
 const [saved,save]=useState(()=>{try{return JSON.parse(localStorage.getItem(key))}catch{return null}})
 const [text,set]=useState(''),[error,warn]=useState(false)
 const year=saved?.year||new Date().getFullYear()+1
 return <>
 <small>雪松镇　·　留到明年</small><h2>{saved?'给明年的自己':'给小巴写封回信'}</h2>
 {saved?Date.now()>=+new Date(year,0,1)?<p style={{whiteSpace:'pre-wrap'}}>{saved.text}</p>:<p>回信已封好。{year} 年元旦起，可以回到这张书桌读信。</p>:<textarea value={text} maxLength={3000} onChange={e=>set(e.target.value)} aria-label="回信" placeholder="小巴，今天我想起了……"/>}
 <p>回信只保存在这个浏览器，清除网站数据会丢失。{!saved&&'封好后到 '+year+' 年元旦才能重读。'}</p>
 {error&&<p role="alert">浏览器未能保存，先把文字复制出来吧。</p>}
 <section className="pair"><button onClick={()=>go('desk')}>回到书桌</button>{!saved&&<button disabled={!text.trim()} onClick={()=>remember(key,{year,text})?save({year,text}):warn(true)}>封好回信</button>}</section>
 </>
}
