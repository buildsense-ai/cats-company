import React, { useId, useLayoutEffect, useRef } from 'react';
import './tide-print.css';

export function PaperTabs({items,current,choose,label}) {
  const strip = useRef(null);
  useLayoutEffect(()=>{
    const nav = strip.current;
    const active = nav.querySelector('[aria-pressed=true]');
    if (!active) return;
    const align = ()=>{
      nav.style.setProperty('--start', active.offsetLeft + 'px');
      nav.style.setProperty('--length', active.offsetWidth + 'px');
      if(active.offsetLeft < nav.scrollLeft || active.offsetLeft + active.offsetWidth > nav.scrollLeft + nav.clientWidth)
        nav.scrollLeft=active.offsetLeft-(nav.clientWidth-active.offsetWidth)/2;
    };
    align();
    if (typeof ResizeObserver==='undefined') return;
    const observer = new ResizeObserver(align);
    observer.observe(nav);
    observer.observe(active);
    return ()=>observer.disconnect();
  },[current]);
  return <nav className="tide-switch tp-tabs" ref={strip} aria-label={label}>
    {items.map(v=><button key={v} type="button" aria-pressed={current===v} onClick={()=>choose(v)}>{v}</button>)}
  </nav>;
}

// Deterministic marks keep the printed texture still when the surrounding UI updates.
const rand = i => Math.abs(Math.sin(i*217.783)*13456.7)%1;
export function SunsetPrint() {
  const id = useId().replace(/[^a-zA-Z0-9]/g,'');
  const paint = name=>'url(#'+id+name+')';
  return <svg viewBox="0 0 760 480" preserveAspectRatio="xMidYMid slice" className="tp-print" aria-hidden="true">
    <defs>
      <linearGradient id={id+'sky'} x2="0" y2="1">
        <stop stopColor="#687d96"/><stop offset=".45" stopColor="#dbaca1"/>
        <stop offset=".78" stopColor="#ffd399"/><stop offset="1" stopColor="#ffe3af"/>
      </linearGradient>
      <linearGradient id={id+'sea'} x2=".15" y2="1">
        <stop stopColor="#aa9891"/><stop offset=".33" stopColor="#67858b"/><stop offset="1" stopColor="#183d53"/>
      </linearGradient>
      <radialGradient id={id+'glow'}><stop stopColor="#fffcae" stopOpacity=".88"/><stop offset="1" stopColor="#ffbe6b" stopOpacity="0"/></radialGradient>
      <filter id={id+'grain'}><feTurbulence type="fractalNoise" baseFrequency=".63" numOctaves="3" stitchTiles="stitch"/></filter>
    </defs>
    <path fill={paint('sky')} d="M0 0H760V273H0z"/>
    <circle cx="514" cy="204" r="208" fill={paint('glow')}/>
    <circle cx="514" cy="204" r="47" fill="#fff8ce"/>
    <g className="tp-clouds" fill="#ffe0bf">
      {Array.from({length:34},(_,i)=><path key={i} opacity={.12+rand(i+5)*.37}
        transform={'translate('+(rand(i+50)*980-170)+' '+(25+rand(i+2)*165)+') scale('+(.2+rand(i+9))+' '+(.1+rand(i)*.7)+')'}
        d="M0 0 Q22 -2 43 -2 Q65 -9 88 -5 Q98 -8 117 -3 L195 0 Q110 2 0 0"/>)}
    </g>
    <path fill={paint('sea')} d="M0 268H760V480H0z"/>
    <g fill="none" strokeLinecap="round">
      {Array.from({length:180},(_,i)=>{
        const y = 269+rand(i+12)*216;
        const w = (1+(y-269)*.034)*rand(i+120);
        return <path key={i} stroke={i%3===0?'#12354e':'#ffd5ac'} strokeWidth={.8+w*.7}
          opacity={.08+rand(i+8)*.4} d={'M'+(rand(i+40)*860-90)+' '+y+' q'+w*10+' '+(-w)+' '+w*20+' 0'}/>;
      })}
      {[0,1,2].map(group=><g key={group} className="tp-spark" style={{'--beat':group*(-1.3)+'s'}}>
        {Array.from({length:42},(_,n)=>{
          const i=group*42+n, y=rand(i+13)**2*197;
          return <path key={i} stroke={n%2?'#fff3b3':'#ffc080'} strokeWidth={1+y*.008}
            opacity={1-y*.004} d={'M'+(514+(rand(i+70)-.5)*(96+y*.85))+' '+(269+y)+' h'+(rand(i)*42-21)}/>;
        })}
      </g>)}
    </g>
    <g className="tp-boat">
      <path fill="#233a4a" d="M188 315q32 4 90 -3l-14 10h-64Z M231 210h2v106h-2z"/>
      <path d="M227 221q-8 32-37 87l37-3Z" fill="#e7b888"/>
      <path d="M236 227q10 51 36 77l-36 5Z" fill="#fff1c9"/>
      <path d="M232 213l-16 5 16 2" fill="#a14b36"/>
    </g>
    <g fill="#1c384a" opacity=".55">
      {Array.from({length:16},(_,i)=><rect key={i} x={206+rand(i+7)*24} y={325+i*3.3} width={rand(i+1)*47} height="1.8"/>)}
    </g>
    <g fill="none" stroke="#4a515e" strokeWidth="2" className="tp-birds">
      <path d="M275 124q10 -2 16 7q4 -11 16 -12M306 99q7 0 11 5q3 -8 10 -9M248 110q6 0 10 4q2 -6 9 -7"/>
    </g>
    <path d="M0 0H760V480H0z" filter={paint('grain')} opacity=".18" style={{mixBlendMode:'soft-light'}}/>
  </svg>;
}

export function MailArt({children}) {
  return <div className="tp-mail">
    <div className="tp-fold"/>
    <div className="tp-note">{children}</div>
    <div className="tp-pocket"/>
    <div className="tp-flap"/>
    <div className="tp-wax" aria-hidden="true">晴</div>
  </div>;
}
