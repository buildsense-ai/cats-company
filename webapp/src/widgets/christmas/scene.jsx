import React, { memo, startTransition, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Snowflake, Play, X } from 'lucide-react';
import { WinterVillage } from './village';
import { Kitten, Pine } from './keepsakes';
import { startSnow } from './snowfall';
import './winter.css';

const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)') ?? { matches: true };
const motionAllowed = () => !reduced.matches && !document.hidden;
function watchMotion(notify) {
  reduced.addEventListener?.('change', notify);
  document.addEventListener('visibilitychange', notify);
  return () => {
    reduced.removeEventListener?.('change', notify);
    document.removeEventListener('visibilitychange', notify);
  };
}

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
    <g className={star ? "cc-pendant is-star" : "cc-pendant"} style={{animationDelay: -(index % 7) * .23 + 's'}}>
      <path d={'M0 0v' + length} stroke="var(--wire)" strokeWidth=".9" />
      <g transform={'translate(0 '+length+') scale('+size+')'}>
        <path d="M-2-2h4v4h-4Z" fill="#a37a4a"/>
        <g className={index % 4 === 1 ? "cc-winter-light is-twinkling" : "cc-winter-light"} style={{color, animationDelay: -index * 1.73 + 's'}}>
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

function ChristmasScene({home, lit, setLit, paused, pause, onChristmasChange}) {
  const canvas = useRef(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    // Give the composer a paint before mounting the detailed SVGs and sizing the canvas.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => startTransition(() => setReady(true)));
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  const allowed = useSyncExternalStore(watchMotion, motionAllowed);
  const moving = ready && allowed && !paused;
  useEffect(() => {
    if (moving) return startSnow(canvas.current, home);
  }, [moving, home]);
  return <div className={home ? 'cc-winter is-home' : 'cc-winter is-chat'} data-lit={lit} data-paused={!moving}>
    {home && ready && <>
      <WinterVillage />
      <Garland />
    </>}
    {moving && <canvas ref={canvas} aria-hidden="true"/>}
    {home && <>
      {ready && <div className="cc-winter-scene">
        <Pine lit={lit} onChange={() => setLit(value => !value)}/>
        <Kitten />
      </div>}
      <div className="cc-winter-controls" role="group" aria-label="圣诞模式">
        {!reduced.matches && <button type="button" className="cc-winter-toggle" onClick={() => pause(value => !value)}
          title={paused ? '继续飘雪' : '暂停飘雪'} aria-label={paused ? '继续飘雪' : '暂停飘雪'}>
          {paused ? <Play size={16}/> : <Snowflake size={17}/>}
        </button>}
        <button type="button" title="关闭圣诞模式" aria-label="关闭圣诞模式" onClick={() => onChristmasChange(false)}>
          <X size={17}/>
        </button>
      </div>
    </>}
  </div>;
}

export default memo(ChristmasScene);
