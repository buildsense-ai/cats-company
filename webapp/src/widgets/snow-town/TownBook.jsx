import React from 'react'
import {places,roads} from './places.js'
import {MapPin} from 'lucide-react'
const project=([x,z])=>[50+x*2.45,54+z*2.12]
export function Atlas({player,seen,travel,hasLetter}){
 const [px,py]=project(player)
 return <>
  <small>晴间　/　雪松镇旅行手记</small>
  <h2>雪松镇地图</h2>
  <section className="paperMap">
    <svg viewBox="0 0 100 88" preserveAspectRatio="none" aria-hidden="true">
     <ellipse cx="50" cy="39" rx="45" ry="44" fill="#98bec1" stroke="#e9efe1" strokeWidth="1.3"/>
     <ellipse cx="50" cy="39" rx="42" ry="41" fill="#f8edce" stroke="#658983" strokeWidth=".6"/>
     <path d="M8 57 Q32 53 47 56 T88 56" stroke="#81b3c4" strokeWidth="5" fill="none"/>
     {roads.map((r,i)=><polyline key={i} points={r.map(p=>project(p).join(',')).join(' ')} stroke="#a66b4d" strokeDasharray="1.1 1" strokeWidth=".5" fill="none"/>)}
     {[[23,30],[31,32],[45,37],[64,22],[69,42],[81,46],[54,68],[42,66],[60,14],[38,19],[18,48],[36,45]].map(([x,y])=><path key={x} transform={'translate('+x+' '+y+')'} d="M0 -3 L-1.8 0 L-1 0 L-2.5 2 L2.5 2 L1 0 L1.8 0 Z" fill="#739388"/>)}
     <path d="M47 52v8m2-8v8" stroke="#975336" strokeWidth="1.1"/>
     <circle cx={px} cy={py} r="2" fill="#c23d26" stroke="white" strokeWidth=".6"/>
    </svg>
    {Object.entries(places).map(([k,p])=>{
      const [x,y]={tower:[34,16],mill:[30,47],office:[61,49],station:[67,70],beacon:[76,27]}[k]
      return <button key={k} data-place={k} style={{left:x+'%',top:y+'%'}} onClick={()=>travel(k)}>
        <b>{seen.includes(k)?'✓ ':''}{p.name}</b><em>{k==='office'&&!hasLetter?'四站回顾':p.hint}</em>
      </button>
    })}
  </section>
  <section className="legend"><MapPin size={15}/> 红点是你的位置。点地名出发　·　{seen.length} / 4</section>
 </>
}
