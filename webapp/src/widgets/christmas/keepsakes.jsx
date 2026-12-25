import React, { useState } from 'react';
import pine from './pine.webp';

function Gift({x,y,scale,paper,ribbon}) {
  return <g transform={`translate(${x} ${y}) scale(${scale})`}>
    <path d="M-18-28h36V0h-36Z" fill={paper}/>
    <path d="M8-28h10V0H8Z" fill="#421732" opacity=".24"/>
    <path d="M-18-22h36v3h-36Z" fill="#442328" opacity=".19"/>
    <path d="M-19-29h38v7h-38Z" fill={paper}/>
    <path d="M-19-28H19" stroke="#ffe2c2" strokeWidth="1.4" opacity=".66"/>
    <path d="M-6-29h6V0h-6Z" fill={ribbon}/>
    {[-14,4,13].map(a => <path key={a} d={`M${a} -15v3m-1.5 -1.5h3m-4 6v3m-1.5-1.5h3`} stroke="#fff6cc" opacity=".6"/>)}
    <path d="M-3-29Q-20-30-14-36Q-9-39-3-29Q3-42 9-36Q13-31-3-29ZM-3-29l-9 7m9-7 8 9"
      stroke={ribbon} strokeWidth="2.7" strokeLinejoin="round" fill="none"/>
  </g>;
}

const lights = [[82,60],[91,62],[103,60],[109,56],[70,90],[80,91],[99,88],[110,85],[120,79],
  [60,114],[73,121],[90,125],[109,125],[122,124],[131,121],[46,151],[66,157],[75,157],
  [97,155],[119,150],[133,144],[144,139],[33,178],[45,182],[61,186],[79,189],[98,190],[116,188],[137,185],[155,181]];
const ornaments = [[92,50],[103,72],[77,80],[115,99],[92,108],[61,126],[78,141],[124,135],[137,154],[98,172],[51,166],[126,173]];
export function Pine({lit, onChange}) {
  return <button className="cc-winter-pine" type="button" aria-label="圣诞灯带" aria-pressed={lit}
    title={lit ? '关灯' : '点亮圣诞树'} onClick={onChange}>
    <svg aria-hidden="true" viewBox="0 0 208 243">
      <defs>
        <radialGradient id="cc-bauble" cx=".34" cy=".23" r=".86"><stop stopColor="#ffab78"/><stop offset=".48" stopColor="#ea4e38"/><stop offset="1" stopColor="#8f213b"/></radialGradient>
        <radialGradient id="cc-bell" cx=".25" cy=".2" r=".86"><stop stopColor="#fff8bb"/><stop offset=".5" stopColor="#ffcb52"/><stop offset="1" stopColor="#d47422"/></radialGradient>
        <radialGradient id="cc-starlight"><stop stopColor="#fffaad"/><stop offset=".28" stopColor="#ffca5d" stopOpacity=".63"/><stop offset="1" stopColor="#ff9d3d" stopOpacity="0"/></radialGradient>
        <radialGradient id="cc-pine-shadow"><stop stopColor="#1b3666" stopOpacity=".7"/><stop offset="1" stopColor="#365579" stopOpacity="0"/></radialGradient>
      </defs>
      <ellipse cx="95" cy="220" rx="110" ry="14" fill="url(#cc-pine-shadow)"/>
      <ellipse className="cc-tree-glow" cx="93" cy="216" rx="118" ry="21" opacity=".62" fill="url(#cc-starlight)"/>
      <g className="cc-pine-branches">
        <image href={pine} x="0" y="0" width="208" height="243"/>
        <path d="M79 58Q93 68 110 56 M70 90Q97 96 121 78 M60 114Q87 134 131 121 M46 151Q95 168 144 139 M33 178Q87 202 155 181"
          fill="none" stroke="#ecb560" opacity=".74" strokeWidth=".88"/>
        {ornaments.map(([x,y],i) =>
          <g key={i} transform={`translate(${x} ${y}) scale(${.73 + .13*(i%3)})`}>
            <path d="M0-7v5" stroke="#ecbe6c" strokeWidth="2.6"/>
            <circle r="5.7" cy="1.5" fill="#0a3736" opacity=".54" />
            <circle r="5" fill={i%3!==1 ? 'url(#cc-bauble)' : 'url(#cc-bell)'} />
            <ellipse cx="-1.4" cy="-2" rx="1.5" ry=".95" fill="#fffdea" opacity=".92"/>
          </g>)}
        <g className="cc-tree-glow">
          {lights.map(([x,y],i) => <g key={i} style={{animationDelay: -i*.93+'s'}}>
            <circle cx={x} cy={y} r={8 + 2*(i%3)} fill="url(#cc-starlight)"/>
            <circle cx={x} cy={y} r={1.25 + .33*(i%3)} fill="#ffffd8"/>
          </g>)}
          <circle cx="94" cy="28" r="33" fill="url(#cc-starlight)" />
        </g>
        <g className="cc-tree-star">
          <path d="M94 12L99 22L110 23L102 31L104 42L94 37L84 42L86 31L78 23L89 22Z" fill="url(#cc-bell)" stroke="#fff1a5" strokeWidth="1.4" strokeLinejoin="round"/>
          <path d="M94 12V28L78 23L89 22ZM94 28L110 23L102 31L104 42ZM94 28L84 42L94 37Z" fill="#fffbe2"/>
        </g>
      </g>
      <Gift x={135} y={218} scale={.94} paper="#c43b39" ribbon="#ffd48a"/>
      <Gift x={159} y={223} scale={.68} paper="#edb455" ribbon="#bc3931"/>
      <Gift x={56} y={221} scale={.68} paper="#b4383e" ribbon="#fff2cc"/>
      <path fill="var(--snowbank)" opacity=".48" d="M24 222q13-2 25-2t15 1q17-5 31-3t27 2q9-1 21 2t35-1q-21 4-55 3t-41-1t-58-1Z"/>
    </svg>
  </button>;
}

export function Kitten() {
  const [pats, setPats] = useState(0);
  return <button className="cc-winter-kitten" type="button" aria-label="摸摸小猫" title="摸摸小猫"
    onClick={() => setPats(n => n + 1)}>
    <svg viewBox="0 0 139 146" aria-hidden="true">
      <defs>
        <radialGradient id="cc-ginger" cx=".72" cy=".29" r=".83">
          <stop stopColor="#ffeaba"/><stop offset=".42" stopColor="#ffc57d"/><stop offset=".78" stopColor="#e79149"/><stop offset="1" stopColor="#b6593e"/>
        </radialGradient>
        <linearGradient id="cc-cream" x2=".08" y2="1">
          <stop stopColor="#fffef4"/><stop offset=".68" stopColor="#fff3dd"/><stop offset="1" stopColor="#e8bf99"/>
        </linearGradient>
        <linearGradient id="cc-scarf" x2=".21" y2="1">
          <stop stopColor="#f66f52"/><stop offset=".55" stopColor="#da4036"/><stop offset="1" stopColor="#9f1f38"/>
        </linearGradient>
        <radialGradient id="cc-reflection"><stop stopColor="#ffdf8c" stopOpacity=".44"/><stop offset="1" stopColor="#ffdf8c" stopOpacity="0"/></radialGradient>
      </defs>
      <ellipse cx="68" cy="132" rx="65" ry="10" fill="url(#cc-pine-shadow)"/>
      <ellipse cx="106" cy="128" rx="66" ry="16" fill="url(#cc-reflection)" className="cc-tree-glow"/>
      <g className="cc-kitty-tail" strokeWidth="16" strokeLinecap="round" fill="none">
        <path d="M65 121C35 134 29 123 22 108Q18 99 9 102" stroke="url(#cc-ginger)"/>
        <path d="M22 110L23 112M31 122L33 123" stroke="#c06839"/>
        <path d="M18 103Q14 100 9 102" stroke="url(#cc-cream)"/>
      </g>
      <g className="cc-kitty-body">
        <path d="M52 85Q42 94 41 110Q33 119 40 128Q50 134 67 131H97Q117 124 93 82Z" fill="url(#cc-ginger)"/>
        <path d="M43 102q7 3 15 1-7 8-16 5m-2 5q8 5 15 3-5 6-16 4" fill="#bb5936"/>
        <path d="M64 90Q56 109 65 128H92Q105 112 85 91Z" fill="url(#cc-cream)"/>
        {[62,92].map(x => <g key={x} transform={`translate(${x} 128)`}>
          <ellipse rx="10.5" ry="6.8" fill="url(#cc-cream)"/>
          <path d="M-2 5V2M3 5V2" stroke="#d5a681" strokeWidth=".9" strokeLinecap="round"/>
        </g>)}
        <path d="M85 89L94 87Q97 100 113 105L106 119Q86 113 85 89Z" fill="url(#cc-scarf)"/>
        <path d="M98 106l-3 6m8-3-3 6m8-3-3 6" stroke="#ffe4b7" strokeWidth="2.4"/>
      </g>
      <g className="cc-kitty-look"><g className="cc-kitty-head">
        <path d="M38 55Q33 29 41 30Q51 32 59 40Q75 36 88 40Q109 18 110 32L108 53Q114 60 113 68L117 66L113 75H116Q111 91 80 95Q45 96 33 79L36 80L30 70L34 71Q32 66 38 55Z"
          fill="url(#cc-ginger)" stroke="#ffd69e" strokeWidth=".9"/>
        <path d="M42 51Q38 31 44 36L55 44ZM93 42Q105 28 105 36L102 48Z" fill="#df8067"/>
        <path d="M62 40q1 13 6 14l1-15M74 39q0 14 4 13l3-13M39 58l13 5-16 1M35 68l15 3-12 4M111 57l-10 5h12" fill="#c5693d"/>
        <path d="M48 82Q46 71 66 69Q75 67 79 56Q85 49 89 61Q93 67 104 67Q115 68 111 78Q101 92 78 93Q55 92 48 82Z" fill="url(#cc-cream)"/>
        <g fill="#422833" className="cc-kitty-eyes">
          {[63,96].map(x=><g key={x}>
            <ellipse cx={x} cy="64" rx="4.7" ry="5.9"/>
            <ellipse cx={x} cy="66.8" rx="3" ry="1.8" fill="#93603f"/>
            <circle cx={x+1.2} cy="62.2" r="1.8" fill="white"/>
            <circle cx={x-1.4} cy="66.2" r=".82" fill="#fff1b5"/>
          </g>)}
        </g>
        <path d="M77 71q3-2 6 0l-3 3Z" fill="#a65847"/>
        <path d="M80 74q-2 5-6 2m6-2q2 5 6 2" stroke="#763b32" strokeWidth="1.4" fill="none" strokeLinecap="round"/>
        <path d="M53 73q-9-4-21-3m20 6q-11-1-17 2m69-6q10-5 16-5m-16 8q9-1 16 1" stroke="#7e4934" strokeWidth=".9" fill="none"/>
        <g fill="#ef8870" opacity=".62"><ellipse cx="56" cy="72" rx="5" ry="2.2"/><ellipse cx="102" cy="71" rx="5" ry="2.2"/></g>
        <ellipse className="cc-tree-glow" cx="105" cy="49" rx="21" ry="33" fill="url(#cc-reflection)"/>
        <path d="M48 84Q80 95 101 83Q109 84 102 95Q78 107 47 95Q41 88 48 84Z" fill="url(#cc-scarf)"/>
        <path d="M56 88l-2 8m9-6-1 8m10-6-1 7m11-8 1 8m9-10 2 7" stroke="#ab242a" strokeWidth="2" opacity=".56"/>
        <circle cx="80" cy="101" r="6" fill="url(#cc-bell)" stroke="#ca8635"/><path d="M75 101h10m-5 1v4" stroke="#a55928" strokeWidth="1.1"/><circle cx="80" cy="103" r="1.5" fill="#93612a"/>
      </g></g>
      {pats>0 && <path key={pats} className="cc-kitty-heart" d="M86 24C59 10 80 2 86 13C94 1 110 11 86 24Z" fill="#ed534a"/>}
    </svg>
  </button>;
}
