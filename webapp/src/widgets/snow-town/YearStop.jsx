import React,{useState} from 'react'
import {labels,activity,stopTags} from './year'
import {places} from './places'
import {Boxes,MessagesSquare,TrainFront} from 'lucide-react'

function Night({star}){
 return <svg className="night-scene" viewBox="0 0 360 128" role="img" aria-label={star?.[0]||'海岬灯塔'}>
 <defs><linearGradient id="cape" x2="0" y2="1"><stop stopColor="#122941"/><stop offset="1" stopColor="#42657b"/></linearGradient>
 <linearGradient id="beam"><stop stopColor="#fff4b6" stopOpacity=".04"/><stop offset="1" stopColor="#ffeaa3" stopOpacity=".78"/></linearGradient></defs>
 <rect width="360" height="128" fill="url(#cape)"/>
 {Array.from({length:70},(_,i)=><circle key={i} cx={(i*131)%358} cy={((i+2)*i*17)%111} r={i%6===0?1:.55} fill="#fff" opacity={.3+i%5*.12}/>)}
 {star?<g transform="translate(65 9) scale(1.15)">
 <path d={'M '+star[3]} stroke="#f2d9a0" strokeWidth=".7" fill="none"/>
 {[...new Set(star[3].match(/\d+,\d+/g))].map((s,i)=>{const [x,y]=s.split(',');return <circle key={i} cx={x} cy={y} r={i%3?2:3} fill="#fff4ce"/>})}
 </g>:<>
 <path d="M0 94Q80 88 210 94T360 90V128H0" fill="#15354b"/>
 <path d="M0 113L76 97 135 119 224 106 259 83 315 76 360 89V128H0" fill="#10273b"/>
 <path d="M279 38L0 5V90Z" fill="url(#beam)"/>
 <path d="M270 88L276 38H286L292 88" fill="#ffeac1"/><path d="M274 53H288L289 64H273Z" fill="#ba5937"/>
 <path d="M271 31L281 23 291 31V41H271Z" fill="#903e32"/><path d="M274 32H288V39H274Z" fill="#fff2aa"/>
 <path d="M52 17a11 11 0 1 0 14 14A14 14 0 0 1 52 17" fill="#fff5c8"/>
 </>}
 </svg>
}
export default function YearStop({name,data}){
 const stats=activity(data)
 const {months,star,latest}=stats
 const tags=stopTags(name,stats,data.published)
 const top=Math.max(...months)
 const [month,pick]=useState(months.indexOf(top))
 const y=n=>94-80*n/(top||1)
 const count=data.tasks.length
 return <section className={'year-stop '+name}>
 <small>{places[name].name}　/　{data.year}</small>
 <h2>{labels[name]}</h2>
 {name==='tower'&&star&&<><Night star={star}/><strong>{star[0]}</strong><p>{star[2]}</p></>}
 {name==='beacon'&&latest&&<><Night/><strong>{latest.time}</strong><p>{latest.date}　{latest.name}</p><small>当地完成时间 · 凌晨 4 点换日</small></>}
 {name==='mill'&&<><div className="year-numbers"><div><Boxes/><strong>{data.published??'—'}</strong>已发布 Artifact</div><div><MessagesSquare/><strong>{count}</strong>任务对话</div></div><small>{data.published==null?'发布记录暂无数据':'当前智能体 · 当年创建且已发布的在架作品'}</small></>}
 {name==='station'&&<><span className="month-total" aria-live="polite"><TrainFront size={22}/> {month+1} 月　{months[month]} 次</span>
 <svg className="year-line" viewBox="0 0 300 110" aria-label="每月完成任务折线图" role="img">
 <defs><linearGradient id="railArea" x2="0" y2="1"><stop stopColor="#397e72" stopOpacity=".32"/><stop offset="1" stopColor="#397e72" stopOpacity="0"/></linearGradient></defs>
 {[14,54,94].map(h=><path key={h} d={'M12 '+h+'H288'} stroke="#a2724959" strokeDasharray="2 3"/>)}
 <polygon fill="url(#railArea)" points={'12.5,100 '+months.map((n,i)=>[12.5+i*25,y(n)].join(',')).join(' ')+' 287.5,100'}/>
 <polyline points={months.map((n,i)=>[12.5+i*25,y(n)].join(',')).join(' ')} fill="none" stroke="#30685e" strokeWidth="2" strokeLinejoin="round"/>
 {months.map((n,i)=><circle key={i} cx={12.5+i*25} cy={y(n)} r={i===month?5:3} fill={i===month?'#be623b':'#30685e'}/>)}
 </svg><div className="year-months">{months.map((n,i)=><button key={i} aria-pressed={month===i} aria-label={i+1+' 月 '+n+' 次'} onPointerEnter={()=>pick(i)} onFocus={()=>pick(i)} onClick={()=>pick(i)}>{i+1}</button>)}</div></>}
 {!count&&name!=='mill'&&<p>暂无完成记录</p>}
 {tags.length>0&&<ul className="year-tags" aria-label="年度标签">{tags.map(label=><li key={label}>{label}</li>)}</ul>}
 </section>
}
