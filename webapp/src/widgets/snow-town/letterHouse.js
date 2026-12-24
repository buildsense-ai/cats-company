import * as T from 'three'
import {createRng} from './widgets/planet/data/prng.js'

export function letterHouse(p,{shape,rod,V,box,soft,ball,halo}) {
 const rng=createRng(922), gold=0xe4a654, trim=0x9c5632, ink=0x432838
 const maps=[]
 function panel(x,y,z,w,h,draw){
   const c=document.createElement('canvas')
   c.width=512;c.height=Math.round(512*h/w)
   const g=c.getContext('2d')
   draw(g,c.width,c.height)
   const map=new T.CanvasTexture(c)
   map.colorSpace=T.SRGBColorSpace;map.anisotropy=4;maps.push(map)
   const o=shape(p,new T.PlaneGeometry(),0xffffff,x,y,z,w,h,1,true)
   o.material=new T.MeshBasicMaterial({map,alphaTest:.45})
 }
 function windowPaint(c,w,h){
   c.beginPath();c.arc(w/2,w/2,w/2,Math.PI,2*Math.PI);c.lineTo(w,h);c.lineTo(0,h);c.closePath();c.clip()
   const grad=c.createRadialGradient(255,490,40,255,490,550)
   for(const [stop,col] of [[0,'#fffac4'],[.4,'#ffce71'],[.8,'#d36635'],[1,'#853333']])grad.addColorStop(stop,col)
   c.fillStyle=grad;c.fillRect(0,0,w,h)
   for(let r=0;r<4;r++){
     const y=375+r*155
     c.fillStyle='#81332b60';c.fillRect(0,y,w,14)
     for(let j=0;j<14;j++){
       const x=10+j*36
       if(rng()<.24||Math.abs(x-220)<82)continue
       c.fillStyle=['#85332b60','#bb552989','#58333881'][Math.floor(rng()*3)]
       c.fillRect(x,y,29,-35-rng()*91)
     }
   }
   for(const s of [-1,1]){
     c.save();c.translate(s>0?512:0,0);c.scale(-s,1)
     for(let j=0;j<6;j++){
       c.beginPath();c.moveTo(0,0);c.lineTo(316-29*j,0);c.quadraticCurveTo(225-28*j,310,92-12*j,524);c.lineTo(145-19*j,h);c.lineTo(0,h)
       c.fillStyle=j%2?'#76203977':'#c1382477';c.fill()
     }
     c.fillStyle='#e79041';c.fillRect(0,511,95,18)
     c.restore()
   }
   c.strokeStyle='#84402c';c.lineWidth=7;c.beginPath();c.moveTo(256,0);c.lineTo(256,323);c.stroke()
   c.shadowColor='#ffed8e';c.shadowBlur=50;c.fillStyle='#fffce1';c.beginPath();c.arc(256,367,49,0,7);c.fill()
   c.shadowBlur=0;c.fillStyle='#a34725';c.beginPath();c.moveTo(223,303);c.lineTo(289,303);c.lineTo(354,365);c.lineTo(158,365);c.fill()
   for(let i=0;i<22;i++){
     c.fillStyle='#fff4a8';c.beginPath();c.arc(24+rng()*465,130+rng()*618,2+rng()*4,0,7);c.fill()
   }
   for(let i=0;i<6000;i++){c.fillStyle='#ffe49325';c.fillRect(rng()*w,rng()*h,3,3)}
 }
 for(const s of [-1,1]){
   const x=1.89*s
   panel(x,1.85,2.407,1.2,2.2,windowPaint)
   halo(4+x,1.83,-1.92,2.81,0xff8f2b,.33)
   for(const r of [.622,.697]){
     for(let j=0;j<20;j++){
       const at=t=>V(x+r*Math.cos(t),2.35+r*Math.sin(t),2.415)
       rod(p,r<.65?gold:trim,at(j*Math.PI/20),at((j+1)*Math.PI/20),r<.65?.021:.043)
     }
   }
   for(let j=1;j<6;j++)rod(p,gold,V(x,2.35,2.44),V(x+.59*Math.cos(j*Math.PI/6),2.35+.59*Math.sin(j*Math.PI/6),2.44),.015)
   for(const dx of [-.61,.61])box(p,gold,x+dx,1.57,2.42,.037,1.59,.04)
   for(let i=0;i<3;i++)box(p,trim,x+(i-1)*.57,.59,2.5,.077,.26,.21)
   box(p,ink,x,.6,2.45,1.55,.12,.37)
   for(let i=0;i<6;i++){
     const a=x+(i-2.5)*.24
     ball(p,0xdceaff,a,.815,2.54,.21,.046+.053*rng(),.172)
   }
   for(let j=0;j<5;j++){
     const a=x+(j-2)*.23
     soft(p,[0x89372b,0x6f4435,0x9f5032][j%3],a,.96,2.55,.215,.255,.18)
     for(let i=0;i<4;i++){
       const b=a+rng()*.18-.09
       ball(p,i%2?0x1e5044:0x397650,b,1.13+rng()*.13,2.57,.062,.144,.061).rotation.z=rng()*2-1
       ball(p,i%2?0xf83928:0xc91022,b,1.17+rng()*.14,2.664,.048,.049,.044)
     }
   }
   const end=V(s*3.54,2.83,2.94)
   rod(p,trim,V(0,5.52,2.94),end,.101)
   rod(p,gold,V(0,5.47,3.04),V(s*3.54,2.78,3.04),.018)
   for(let i=0;i<15;i++){
     const u=i/15
     const b=box(p,gold,s*(.12+3.51*u),5.43-2.69*u,3.047,.061,.061,.031)
     b.rotation.z=.785
   }
   for(const y of [.24,2.53]){
     box(p,trim,s*.84,y,2.52,.236,.19,.25)
     box(p,gold,s*.84,y+.083,2.53,.245,.035,.261)
   }
   for(let i=0;i<4;i++)soft(p,i%2?0x7e5853:0x936859,s*(1.16+i*.486),.15,2.31,.472,.303,.25)
 }
 for(let i=0;i<3;i++){
   soft(p,0x704231,0,.17-.067*i,2.65+i*.223,2+i*.18,.132,.31)
   box(p,0xbd8058,0,.21-.067*i,2.79+i*.223,2+i*.18,.028,.038)
 }
 soft(p,ink,0,3.67,2.36,2.13,.754,.256)
 panel(0,3.67,2.5,2.09,.717,(c,w,h)=>{
   c.fillStyle='#183438';c.fillRect(0,0,w,h)
   c.strokeStyle='#efa754';c.lineWidth=4;c.beginPath();c.roundRect(7,7,w-14,h-14,24);c.stroke()
   c.fillStyle='#ffdc85';c.font='bold 64px Georgia, serif';c.textAlign='center';c.fillText('SNOW POST',256,135)
   c.fillRect(216,25,80,49);c.strokeStyle='#803121';c.beginPath();c.moveTo(216,28);c.lineTo(256,55);c.lineTo(296,28);c.stroke()
   c.fillStyle='#db4826';c.beginPath();c.arc(256,54,9,0,7);c.fill()
   for(let j=0;j<3;j++)for(const s of [-1,1])c.fillStyle='#ffb64f',c.fillRect(256+s*54,30+14*j,s*(84-20*j),5)
 })
 for(let i=0;i<24;i++){
   const a=i*Math.PI/12,x=.42*Math.cos(a),y=1.81+.42*Math.sin(a)
   ball(p,i%2?0x206a42:0x174335,x,y,2.704,.052,.129,.055).rotation.z=a+.55
   if(i%3===0)ball(p,gold,x,y,2.765,.04,.04,.04)
 }
 for(const s of [-1,1]){
   ball(p,0xc71d22,s*.108,2.24,2.79,.124,.081,.048).rotation.z=s*.34
   box(p,0xbc1828,s*.075,2.14,2.78,.065,.231,.031).rotation.z=s*.45
 }
 return ()=>maps.forEach(m=>m.dispose())
}
