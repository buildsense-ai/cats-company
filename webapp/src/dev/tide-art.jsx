import React, { useEffect, useId, useState, useRef } from 'react';

export function Artwork({ id, amount = 36, time = 0, line = "" }) {
  const uid = useId().replaceAll(':', '');
  if (id === 'garden') return <svg viewBox="0 0 720 420" aria-hidden="true">
    <rect width="720" height="420" fill="#d0d7b6"/>
    <g transform="translate(360 210)" fill="#fff5ca" fillOpacity=".36" stroke="#fdfde3" strokeOpacity=".7">
      {Array.from({ length: amount }, (_, i) =>
        <ellipse key={i} cy={-76 + i * 0.6} rx={44 - i * 0.4} ry={100 - i} transform={'rotate(' + (i * 137.5) + ')'} />)}
      <circle r="27" fill="#be643c" fillOpacity=".91"/>
    </g>
  </svg>;
  if (id === 'orbit') return <svg viewBox="0 0 720 420" aria-hidden="true">
    <rect width="720" height="420" fill="#203a4e"/>
    {Array.from({length: 97}, (_, i) => <circle key={i} cx={i * 51.8 % 720} cy={i * i * 7.3 % 420} r={i % 4 / 3 + .4} fill="#e7e3d2"/>)}
    <g transform="translate(360 210)">
      <circle r="43" fill="#f6d898"/>
      {[78, 122, 164].map((r, i) => <g key={r} transform={'rotate(' + (i * 123 - 50 + time / [120, 10, 1][i] * 6) + ')'}>
        <circle r={r} stroke="#f4e5c9" strokeOpacity=".4" fill="none" />
        <circle cy={-r} r={11 + i * 3} fill={['#a9ded4','#d77854','#fff8e8'][i]} />
      </g>)}
    </g>
  </svg>;
  const sun = 540 - amount * 2;
  return <svg viewBox="0 0 720 420" aria-hidden="true">
    <defs>
      <linearGradient id={uid} x2="0" y2="1">
        <stop stopColor={id === 'mine' ? '#8f9ab3' : '#7ca7ab'}/>
        <stop offset=".56" stopColor="#ffe5b9"/><stop offset="1" stopColor="#eb9462"/>
      </linearGradient>
      <filter id={uid + 'grain'}><feTurbulence type="fractalNoise" baseFrequency=".73" numOctaves="3" /></filter>
    </defs>
    <rect width="720" height="420" fill={'url(#' + uid + ')'}/>
    <circle cx={sun} cy={94 + amount} r="72" fill="#fff3c9"/>
    {Array.from({length: 32}, (_, i) => <path key={i}
      d={'M0 ' + (228 + i * 7) + ' q 80 ' + (Math.sin(i + amount / 20) * 18) + ' 175 0 t 180 0 t 185 0 t 185 0 V430 H0Z'}
      fill={['#416f76', '#628f97', '#d7bc97', '#245669'][i % 4]} opacity={.4 + i / 70}/>)}
    {Array.from({length: 64}, (_, i) => <rect key={i} x={sun - 26 + Math.sin(i * 14) * (i + 6)}
      y={233 + i * 2.8} width={10 + i * 17 % 55} height="1.5" fill="#ffecba" opacity=".75"/>)}
    <path d="M192 269 h68 l-12 9 h-46 Z M225 263 v-72 l-27 72Z" fill="#273e45"/>
    <path d="M229 206 v57 h24Z" fill="#faf0cc"/>
    <rect width="720" height="420" filter={'url(#' + uid + 'grain)'} opacity=".14"/>
    {line.trim() && <text x="60" y="143" fontSize="22" fontFamily="serif" fontWeight="500" fill="#253940">{line.trim()}</text>}
  </svg>;
}

export function RunningWork({ work, onUse }) {
  const print = useRef(null);
  const [result, tell] = useState('');
  const [busy, exporting] = useState(false);
  async function download() {
    exporting(true);
    tell('');
    let src;
    try {
      const svg = print.current.querySelector('svg').cloneNode(true);
      svg.setAttribute('width','1440');
      svg.setAttribute('height','840');
      src = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)],{type:'image/svg+xml'}));
      const image = new Image();
      image.src = src;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = 1440;
      canvas.height = 840;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image,0,0);
      const link = document.createElement('a');
      link.download = (work.title || '信笺')+'.png';
      link.href = canvas.toDataURL('image/png');
      link.click();
      tell('已生成信笺 · 1440 × 840');
      try { onUse?.(); } catch { tell('已生成信笺，本机未能保存调用记录。'); }
    } catch { tell('图片生成失败，请重试。'); }
    finally { if (src) URL.revokeObjectURL(src); exporting(false); }
  }
  const [amount, setAmount] = useState(36);
  const [line, setLine] = useState('');
  const [time, setTime] = useState(new Date());
  const clock = work.id === 'orbit';
  const petals = work.id === 'garden';
  useEffect(() => {
    if (!clock) return;
    const timer = setInterval(() => setTime(new Date()), 1000);
    return () => clearInterval(timer);
  }, [clock]);
  return <section className="tl-running">
    <div className="tl-print" ref={print}>
      <Artwork id={work.id} line={line} amount={amount} time={time.getHours()*3600 + time.getMinutes()*60 + time.getSeconds()}/>
    </div>
    {clock ? <time>{time.toLocaleTimeString()}</time> : <>
      <label>{petals ? '花瓣数量' : '日落位置'}<input type="range" min="6" max={petals ? 66 : 100} value={amount} onChange={e => {setAmount(Number(e.target.value));tell('');}}/></label>
      {!petals && <input placeholder="写一句话，放进这片海…" aria-label="信笺文字" maxLength={24} value={line} onChange={e => {setLine(e.target.value);tell('');}}/>}
      {work.id==='mine' && <div className="tl-actions" style={{marginTop:16}}>
        <button className="primary" disabled={busy} onClick={download}>{busy?'正在生成…':'下载信笺 PNG'}</button>
        <small role="status">{result}</small></div>}
    </>}
  </section>;
}
