import React, { memo, useEffect, useRef } from 'react';
import { WinterVillage } from './village';
import { Kitten, Pine } from './keepsakes';
import { startSnow } from './snowfall';

// Quadratic curves keep the pendants attached as the window changes size.
const arcs = [
  [-22, 44, 326, -9, 150, 13, [4, 9]],
  [326, -9, 788, -9, 132, 16, [4, 12]],
  [788, -9, 1144, 47, 154, 13, [3, 8]],
];
const glass = ['#ffd18a', '#ffe4a6', '#ff967b', '#ffcf77', '#ffeebe', '#95dac7', '#ffe29c'];

function Pendant({index, star}) {
  const length = star ? 19 + index % 4 * 4 : 4 + index % 4;
  const size = .76 + (index * 13 % 5) * .07;
  const color = star ? '#ffd17a' : glass[index % glass.length];
  return <g className="cc-pendant-socket">
    <g className={star ? "cc-pendant is-star" : "cc-pendant"}>
      <path d={'M0 0v' + length} stroke="var(--wire)" strokeWidth=".9" />
      <g transform={'translate(0 '+length+') scale('+size+')'}>
        <path d="M-2-2h4v4h-4Z" fill="#a37a4a"/>
        <g className={index % 11 === 1 ? "cc-winter-light is-twinkling" : "cc-winter-light"} style={{color, animationDelay: -index * 1.73 + 's'}}>
          <circle cy="6" r={star ? 24 : 15} fill="url(#cc-glint)" />
          {star ? <>
            <path d="M0 0L2.7 5.3L8.6 6.3L4.2 10.6L5.3 16.5L0 13.6L-5.3 16.5L-4.2 10.6L-8.6 6.3L-2.7 5.3Z"
              fill="#ffcf72" stroke="#fff3bc" strokeWidth="1.4" strokeLinejoin="round" />
            <path d="M0 0L0 9L-8 6L-3 5ZM0 9L8 6L4 11L5 16Z" fill="#fff4c5"/>
          </> : <>
            <path d="M-2 1C-2 3-4.3 4-4.3 7.6a4.3 4.3 0 0 0 8.6 0C4.3 4 2 3 2 1Z"
              fill="currentColor" stroke="#ffefbd" strokeWidth=".66"/>
            <ellipse cx="-.9" cy="7" rx="1.42" ry="2.18" fill="#fffbe2" opacity=".92"/>
          </>}
        </g>
      </g>
    </g>
  </g>;
}
const Garland = memo(function Garland() {
  return <svg aria-hidden="true" className="cc-winter-lights" viewBox="0 0 1120 126" preserveAspectRatio="none">
    <defs>
      <radialGradient id="cc-glint">
        <stop stopColor="#ffec9f" stopOpacity=".95"/>
        <stop offset=".27" stopColor="#ffcd69" stopOpacity=".32"/>
        <stop offset="1" stopColor="#ffae45" stopOpacity="0"/>
      </radialGradient>
    </defs>
    {arcs.map(([start, y, end, h, sag, count, stars], row) => (
      <g key={row}>
        <path d={`M${start} ${y}Q${(start+end)/2} ${sag} ${end} ${h}`} stroke="var(--wire)" strokeWidth="1.1" fill="none"/>
        {Array.from({length:count}, (_,i) => {
          const t = (i + .52 + .09 * Math.sin(12 * row + i * 4)) / count;
          const px = start + (end-start) * t;
          const py = y*(1-t)**2 + 2*sag*t*(1-t) + h*t*t;
          return <g key={i} transform={`translate(${px} ${py}) rotate(${Math.sin(i*8+row)*7})`}>
            <Pendant index={row*17 + i} star={stars.includes(i)} />
          </g>;
        })}
      </g>
    ))}
  </svg>;
});

function Snowfall({running}) {
  const canvas = useRef(null);
  const snow = useRef(null);
  useEffect(() => {
    snow.current = startSnow(canvas.current);
    return () => snow.current?.dispose();
  }, []);
  useEffect(() => {
    snow.current?.setRunning(running);
  }, [running]);
  return <canvas ref={canvas} aria-hidden="true"/>;
}

const Keepsakes = memo(function Keepsakes({lit, setLit}) {
  return <div className="cc-winter-scene">
    <Pine lit={lit} onChange={() => setLit(value => !value)}/>
    <Kitten />
  </div>;
});

export default function HomeScene({lit, setLit, snow, running}) {
  return <>
    <WinterVillage />
    <Garland />
    {snow && <Snowfall running={running}/>}
    <Keepsakes lit={lit} setLit={setLit}/>
  </>;
}
