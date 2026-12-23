import React, { useEffect, useRef } from 'react';

const tau = Math.PI*2;
function random(seed) {
  return () => ((seed = Math.imul(1664525,seed)+1013904223 >>> 0)/4294967296);
}

function brush(c) {
  const circle = (x,y,r,color) => {
    c.beginPath(); c.arc(x,y,r,0,tau); c.fillStyle=color; c.fill();
  };
  const glow = (x,y,r,color) => {
    const g=c.createRadialGradient(x,y,0,x,y,r);
    g.addColorStop(0,color); g.addColorStop(1,color.slice(0,7)+'00');
    c.fillStyle=g; c.fillRect(x-r,y-r,r*2,r*2);
  };
  const line = (x,y,a,b,color,width=1) => {
    c.beginPath(); c.moveTo(x,y); c.lineTo(a,b); c.strokeStyle=color; c.lineWidth=width; c.stroke();
  };
  const poly = (color,...points) => {
    c.fillStyle=color;c.beginPath();
    for(let i=0;i<points.length;i+=2)c.lineTo(points[i],points[i+1]);
    c.closePath();c.fill();
  };
  const gradient = (a,b,...colors) => {
    const g=c.createLinearGradient(0,a,0,b);
    colors.forEach((color,i)=>g.addColorStop(i/(colors.length-1),color));
    return g;
  };
  return {circle,glow,line,poly,gradient};
}

// Draw the distant village once. All scene positions are in a 760-unit-high world.
function village(c,w,seed) {
  const rand=random(seed);
  const {circle,glow,line,poly,gradient}=brush(c);
  c.fillStyle=gradient(0,540,'#08162e','#113758','#44758c','#f5bb96');
  c.fillRect(0,0,w,760);
  for(let i=0;i<280;i++){
    const x=rand()*w,y=rand()*410;
    circle(x,y,rand()*1.3,'#e5fbff91');
    if(i%25===0){glow(x,y,13,'#b5faff70');line(x,y-4,x,y+4,'#fff9dc');line(x-3,y,x+3,y,'#fff9dc');}
  }
  const mx=w*.8;
  glow(mx,176,107,'#ffddb44d');
  c.save();c.beginPath();c.arc(mx,176,27,0,tau);c.clip();
  c.beginPath();c.arc(mx,176,27,0,tau);c.arc(mx+10,166,25,0,tau);
  c.fillStyle='#fff4cb';c.fill('evenodd');c.restore();
  function pine(x,y,h,color,snow){
    line(x,y,x,y-h*.82,color,h*.024);
    for(let i=0;i<8;i++){
      const a=y-h+i*h*.092,r=h*(.05+i*.021);
      poly(color,x,a,x-r,a+h*.29,x,a+h*.25,x+r,a+h*.29);
      poly(snow,x,a,x-r*.85,a+h*.24,x-r*.31,a+h*.17,x,a+h*.21,x+r*.68,a+h*.20);
    }
  }
  for(let i=0;i<3;i++){
    const points=[];
    for(let x=-40;x<w+60;x+=20)points.push(x,376+i*56+Math.sin(x*.011+i*4)*38+rand()*15);
    poly(['#617797','#395b78','#23435e'][i],...points,w,760,0,760);
  }
  for(let i=0;i<w/6;i++)pine(rand()*w,510+rand()*35,45+rand()*92,'#244760','#779bb0');
  function drift(y,color,phase){
    const pts=[];
    for(let x=-10;x<w+15;x+=10)pts.push(x,y+Math.cos(x/w*6+phase)*19);
    poly(color,...pts,w,770,0,770);
  }
  drift(496,'#c0dae3',2);
  function house(x,y,s){
    c.save();c.translate(x,y);c.scale(s,s);
    c.fillStyle='#663d38';c.fillRect(-42,-74,84,75);c.fillRect(-33,-104,12,38);
    poly('#954e3c',-42,-72,0,-109,42,-72);
    poly('#422f36',-59,-62,0,-118,59,-62,48,-60,0,-102,-48,-60);
    c.lineCap='round';line(-56,-70,0,-121,'#edf6f6',12);line(0,-121,56,-70,'#d3e4ee',12);
    for(const [u,v] of [[-25,-38],[25,-38],[0,-80]]){
      glow(u,v,42,'#ff9346cc');c.fillStyle='#ffe7a2';c.fillRect(u-8,v-11,16,22);
      line(u,v-11,u,v+11,'#945237',1.7);line(u-8,v,u+8,v,'#945237',1.7);
    }
    c.fillStyle='#2d3039';c.fillRect(-8,-43,16,43);circle(4,-19,1.6,'#ffbe66');
    c.restore();
  }
  for(const side of [-1,1]){
    const distance=Math.min(w*.4,310);
    house(w/2+side*distance,513,Math.min(.93,w/970));
    house(w/2+side*distance*.77,493,Math.min(.55,w/1800));
    for(let i=0;i<5;i++){
      const h=118+rand()*178;
      pine(w/2+side*(distance+62+rand()*w*.24),552+rand()*55,h,'#103451','#9cbdcc');
    }
  }
  drift(535,gradient(515,735,'#d4e7ec','#638fb1','#15334c'),.1);
  drift(598,gradient(577,741,'#c9e4ed','#4d7293','#142d47'),3.1);
  for(let i=0;i<500;i++) circle(rand()*w,539+rand()*166,rand()*1.5,'#ffffff77');
  for(const [x,y,r] of [[0,563,167],[-87,589,73],[77,586,68]]) {
    c.save();c.translate(w/2+x,y);c.scale(1,.155);
    glow(0,0,r,'#203958bd');c.restore();
  }
  glow(w/2,559,155,'#ffdd9188');
}

// Depth-sorted sprays of needles, with snow on upward-facing branches.
function fir(c,angle) {
  const rand=random(258), {poly,line}=brush(c);
  c.fillStyle='#453334';c.fillRect(-12,491,24,78);
  const sprays=[];
  for(let j=0;j<26;j++){
    const y=200+j*12,r=14+j*5.55;
    for(let i=0;i<24;i++){
      const a=i*tau/24+angle+j*2.42;
      const size=r*(.78+rand()*.26);
      sprays.push({x:Math.sin(a)*size,y,z:Math.cos(a),size,ice:rand()>.58});
    }
  }
  c.lineCap='round';
  for(const {x,y,z,size,ice} of sprays){
    const b=y+size*.27+z*size*.115+12;
    const tint=z<0?'#0b3036':x<0?'#19544e':'#104043';
    poly(tint,0,y-9,x,b,0,b+4);
    for(let k=0;k<9;k++){
      const f=.32+k*.08,px=x*f,py=y+(b-y)*f;
      const len=(6+size*.09)*(1.25-f*.48);
      const dx=(x<0?-1:1)*len*(.45+rand());
      const dy=len*(rand()-.44);
      line(px,py,px+dx,py+dy,z<0?'#123936':rand()>.5?'#287064':'#1c5b53',3.4);
      line(px,py+3,px+dx,py+dy+6,'#072e3499',2);
      if(ice && k>4)line(px,py-2,px+dx,py+dy-3,'#b6dedcbd',3);
    }
  }
}

function present(c,x,y,s,paint,ribbon) {
  c.save();c.translate(x,y);c.scale(s,s);
  const {poly,line}=brush(c);
  poly(paint,-26,0,-26,-39,24,-39,24,0);
  poly('#0000002e',9,0,9,-39,24,-39,24,0);
  c.fillStyle=paint;c.fillRect(-29,-45,56,10);
  line(-5,-45,-5,0,ribbon,7);
  line(-29,-34,27,-34,'#21142455',2);
  for(const d of [-1,1]){
    c.beginPath();c.ellipse(-5+d*8,-50,10,5,d*-.45,0,tau);c.strokeStyle=ribbon;c.lineWidth=3;c.stroke();
  }
  c.restore();
}

export default function SnowTree({year,count,lit,onPick,stops,free,panel}) {
  const canvas=useRef(null);
  const marker=useRef(null), hint=useRef(null);
  const state=useRef({lit,onPick,stops,free,panel});
  useEffect(()=>{state.current={lit,onPick,stops,free,panel};},[lit,onPick,stops,free,panel]);
  useEffect(()=>{
    const el=canvas.current;
    if (!window.ResizeObserver || !window.CanvasRenderingContext2D) return;
    const ctx=el.getContext('2d');
    if(!ctx)return;
    const back=document.createElement('canvas'),tree=document.createElement('canvas');
    const {circle,glow,line,poly}=brush(ctx);
    const media=matchMedia('(prefers-reduced-motion: reduce)');
    let w,scale,frame,angle=0,previous,drag,last=0,burst=0,lastLit=0;
    const points=[];
    let hover=null;
    const rand=random(year+count);
    const snow=Array.from({length:128},()=>[rand(),rand(),rand()*2+.65,rand()*tau]);
    function resize(){
      scale=Math.min(2,devicePixelRatio)*el.clientHeight/760;
      if(!scale)return;
      w=760*el.clientWidth/el.clientHeight;
      back.width=el.width=Math.round(w*scale);
      back.height=el.height=Math.round(760*scale);
      const sky=back.getContext('2d');sky.scale(scale,scale);village(sky,w,year);
      tree.width=Math.ceil(400*scale);tree.height=el.height;previous=null;
      draw(performance.now());
    }
    function draw(time){
      if(!scale)return;
      const t=media.matches?0:time/1000;
      const lights=state.current.lit;
      if(lights!==lastLit){burst=t;lastLit=lights;}
      ctx.setTransform(scale,0,0,scale,0,0);
      ctx.drawImage(back,0,0,w,760);
      ctx.save();ctx.translate(w/2,0);
      if(previous!==angle){
        const tc=tree.getContext('2d');
        tc.setTransform(scale,0,0,scale,tree.width/2,0);
        tc.clearRect(-200,0,401,760);fir(tc,angle);previous=angle;
      }
      ctx.drawImage(tree,-200,0,400,760);
      points.length=0;
      for(let ring=0;ring<5;ring++){
        const r=37+ring*25;
        let prev;
        for(let i=0;i<=42;i++){
          const a=i/42*Math.PI-Math.PI/2;
          const x=r*Math.sin(a),y=254+ring*58+16*Math.cos(a)+8*Math.sin(a*3+ring+angle);
          if(prev)line(...prev,x,y,'#e9b66fbb',1.4);
          prev=[x,y];
          if(i%3)continue;
          const on=lights.includes(state.current.stops[ring][0]);
          glow(x,y,on?14:8,on?'#ffb44bc9':'#ffb6528a');
          circle(x,y,(on?3:1.9)+.45*Math.cos(t*2+i),'#fff5c6');
        }
        for(let i=0;i<10;i++){
          const a=angle+i*tau/10+ring*.93;
          if(Math.cos(a)<0)continue;
          const x=(r-6)*Math.sin(a), y=239+ring*59+Math.cos(a)*12;
          const radius=5+3*Math.cos(a);
          const color=['#e4433d','#ffc451','#e9faf7'][(ring+i)%3];
          const g=ctx.createRadialGradient(x-3,y-4,0,x,y,radius);
          g.addColorStop(0,'#fffadf');g.addColorStop(.43,color);g.addColorStop(1,'#572325');
          circle(x,y,radius,g);
          points.push([x,y,ring]);
        }
      }
      const star=[];
      for(let i=0;i<10;i++){
        const a=i*tau/10-Math.PI/2,r=i%2?12:26;
        star.push(r*Math.cos(a),183+r*Math.sin(a));
      }
      glow(0,183,68+6*Math.cos(t*2),'#ffcf61db');poly('#fff1ac',...star);
      glow(0,183,16,'#ffffff');
      present(ctx,-98,579,1.22,'#b83e38','#ffd179');
      present(ctx,-55,596,.91,'#f7cc85','#b43831');
      present(ctx,93,590,1.14,'#13706c','#ffcf75');
      present(ctx,48,578,.76,'#c44338','#ffe6a7');
      points.push([-98,552,3],[93,564,4],[0,183,5]);
      const step=state.current.free ? 5 : lights.length;
      const target=step>=3 ? points[points.length-6+step] :
        points.filter(p=>p[2]===step).sort((a,b)=>Math.abs(a[0])-Math.abs(b[0]))[0];
      if(marker.current && target){
        marker.current.style.left=(50+100*target[0]/w)+'%';
        marker.current.style.top=target[1]/7.6+'%';
      }
      if(!media.matches && lights.length && t-burst<1.6){
        const p=(t-burst)/1.6;
        for(let i=0;i<65;i++){
          const a=i*2.4,r=Math.sin(p*1.5)*(110+i*1.9);
          glow(r*Math.sin(a),335+r*Math.cos(a)+p*p*73,6*(1-p)+1,'#ffeb9f');
        }
      }
      ctx.restore();
      for(const [u,v,r,k] of snow){
        circle(u*w+Math.sin(t*.6+k)*17,(v*760+t*16*r)%760,r,'#ffffffad');
      }
    }
    function loop(ms){
      if(!document.hidden && !media.matches && ms-last>=32){draw(ms);last=ms;}
      frame=requestAnimationFrame(loop);
    }
    function clear(){
      hover=null;
      hint.current?.setAttribute('hidden','');
      el.style.cursor='';
    }
    function locate(e){
      const box=el.getBoundingClientRect(),x=(e.clientX-box.left)*760/box.height-w/2,y=(e.clientY-box.top)*760/box.height;
      if(y>512 && y<603 && Math.abs(x)<136 && Math.abs(x)>21)return points.at(x<0?-3:-2);
      let best=null,d=Infinity;
      for(const p of points){
        const gap=Math.hypot(p[0]-x,p[1]-y);
        if(gap<d && gap<(p[2]===5?35:Math.max(23,17*760/box.height))){best=p;d=gap;}
      }
      return best;
    }
    function down(e){
      if(!e.isPrimary || e.button!==0)return;
      clear();drag={x:e.clientX,y:e.clientY,angle};el.setPointerCapture(e.pointerId);
    }
    function move(e){
      if(!e.isPrimary)return;
      if(!drag){
        const hit=locate(e);
        if(!hit){clear();return;}
        if(hit[0]===hover?.[0] && hit[1]===hover?.[1])return;
        hover=hit;
        const {free,lit,stops}=state.current;
        const locked=!free && hit[2]>lit.length;
        el.style.cursor=locked?'help':'pointer';
        const tip=hint.current;
        tip.textContent=locked?'先点亮「'+stops[lit.length][1]+'」':(lit.includes(stops[hit[2]][0])?'重温':'打开')+' · '+stops[hit[2]][1];
        tip.style.left='clamp(72px,'+(50+100*hit[0]/w)+'%,calc(100% - 72px))';
        tip.style.top=hit[1]/7.6+'%';
        tip.hidden=false;
        return;
      }
      if(Math.hypot(e.clientX-drag.x,e.clientY-drag.y)>=7)drag.moved=true;
      if(!drag.moved)return;
      angle=drag.angle+(e.clientX-drag.x)*.012;
      if(media.matches)draw(performance.now());
    }
    function up(e){
      if(!drag || !e.isPrimary)return;
      const clicked=!drag.moved && Math.hypot(e.clientX-drag.x,e.clientY-drag.y)<7;
      drag=null;
      if(!clicked)return;
      const hit=locate(e);
      if(!hit)return;
      const {free,lit,stops,onPick}=state.current;
      if(free || hit[2]<=lit.length)onPick(stops[hit[2]][0]);
      else if(!media.matches)marker.current?.animate([{scale:1},{scale:1.65},{scale:1}],{duration:450});
    }
    el.onpointerleave=clear;
    const observer=new ResizeObserver(resize);observer.observe(el);
    el.onpointerdown=down;el.onpointermove=move;el.onpointerup=up;el.onpointercancel=()=>{drag=null;};
    state.currentDraw=()=>draw(performance.now());
    frame=requestAnimationFrame(loop);
    return ()=>{observer.disconnect();cancelAnimationFrame(frame);el.onpointerdown=el.onpointermove=el.onpointerup=el.onpointercancel=el.onpointerleave=null;};
  },[year,count]);
  useEffect(()=>{state.currentDraw?.();},[lit,free]);
  return <>
    <canvas ref={canvas} className="qy-snow" aria-hidden="true"/>
    <span aria-hidden="true" className="qy-beacon" ref={marker} hidden={panel || free}/>
    <span aria-hidden="true" className="qy-hint" ref={hint} hidden/>
  </>;
}
