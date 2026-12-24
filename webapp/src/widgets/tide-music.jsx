import React, { useEffect, useRef, useState } from 'react';
import { Volume2, VolumeX } from 'lucide-react';

// A quiet original waltz. Schedule against the audio clock to avoid animation jitter.
function musicBox(context) {
  const out=context.createGain();
  out.gain.value=.17;
  out.connect(context.destination);
  const bars=[
    [50,57,66,73,76,78,81,78,76],[47,54,62,74,78,81,83,0,78],
    [43,50,59,79,0,78,76,74,71],[45,52,61,73,76,81,0,76,0],
    [50,57,66,78,81,85,86,0,81],[47,54,62,83,81,78,74,0,71],
    [43,50,59,74,78,79,76,0,73],[45,52,61,76,0,73,69,0,0],
    [42,49,57,69,73,76,78,0,73],[47,54,62,74,78,81,83,0,81],
    [40,47,55,79,0,76,74,71,0],[45,52,61,73,74,76,81,0,0],
    [43,50,59,83,81,79,78,74,0],[45,52,61,76,78,81,85,81,76],
    [50,57,66,78,76,74,69,0,66],[50,57,62,74,0,0,0,0,0],
  ];
  function note(key,time,level,decay) {
    if (!key) return;
    const freq=440*2**((key-69)/12);
    for (const [ratio,volume] of [[1,1],[2.005,.13],[3.01,.035]]) {
      const osc=context.createOscillator(), gain=context.createGain();
      osc.frequency.value=freq*ratio;
      gain.gain.setValueAtTime(0,time);
      gain.gain.linearRampToValueAtTime(level*volume,time+.022);
      gain.gain.exponentialRampToValueAtTime(.0001,time+decay/ratio);
      osc.connect(gain).connect(out);
      osc.start(time);osc.stop(time+decay/ratio+.04);
    }
  }
  let beat=0,next=context.currentTime+.06;
  function schedule() {
    next=Math.max(next,context.currentTime);
    while(next<context.currentTime+.55){
      const bar=bars[Math.floor(beat/6)%bars.length],i=beat%6;
      if(i%2===0)note(bar[i/2],next,.29,2.4);
      note(bar[3+i],next,i%2?.31:.42,1.85);
      next+=.32; beat++;
    }
  }
  schedule();
  const timer=setInterval(schedule,180);
  return ()=>{
    clearInterval(timer);
    out.gain.setTargetAtTime(0,context.currentTime,.022);
    setTimeout(()=>context.close().catch(()=>{}),130);
  };
}

export default function WinterMusic() {
  const stop=useRef(null);
  const [playing,set]=useState(false);
  const [error,fail]=useState(false);
  useEffect(()=>{
    function quiet(){
      stop.current?.();stop.current=null;
      set(false);
    }
    function hidden(){ if(document.hidden)quiet(); }
    document.addEventListener('visibilitychange',hidden);
    return ()=>{document.removeEventListener('visibilitychange',hidden);stop.current?.();stop.current=null;};
  },[]);
  async function toggle(){
    if(stop.current){stop.current();stop.current=null;set(false);return;}
    let ctx;
    try {
      ctx=new AudioContext();
      const end=()=>ctx.close().catch(()=>{});
      stop.current=end;
      await ctx.resume();
      if(stop.current!==end)return;
      stop.current=musicBox(ctx);set(true);
    } catch {ctx?.close().catch(()=>{});stop.current=null;fail(true);}
  }
  const label=error?'音乐不可用':playing?'关闭音乐':'开启音乐';
  return <button className="qy-music" type="button" title={label} aria-label={label} aria-pressed={playing} onClick={toggle} disabled={error}>
    {playing?<Volume2 size={17}/>:<VolumeX size={17}/>} {error?'不可用':'音乐'}
  </button>;
}
