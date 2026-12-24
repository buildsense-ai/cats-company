import * as T from 'three'
import {createRng} from './widgets/planet/data/prng.js'
const {PI,sin,cos}=Math
const wood=0x673a33,cedar=0x9f5840,ink=0x302436,teal=0x1c5656,snow=0xe2edff,brass=0xdda358,warm=0xffcf78

export function winterArt(k){
 const {group,soft,box,ball,rod,V,shape,cylinder,land,fixed,halo}=k
 const rand=createRng(1298)
 function garland(parent,start,end,sag,n){
   let last=start
   for(let i=1;i<=n;i++){
     const u=i/n
     const pt=start.clone().lerp(end,u)
     pt.y-=sag*4*u*(1-u)
     rod(parent,ink,last,pt,.018)
     ball(parent,i%3?warm:0xff9953,pt.x,pt.y-.061,pt.z,.046,.072,.046,true)
     last=pt
   }
 }

 const foliage=[0x174848,0x235453,0x123c42,0x286358]
 // A tier consists of overlapping sprays. Each lateral tip curls down at the edge.
 function spray(ice){
   const vs=[],uv=[],indices=[]
   const rows=ice?[[0,.23],[.24,.82],[.39,.93],[.46,.72],[.58,.83],[.66,.51],[.77,.56],[.86,.26],[.97,.016]]:
     [[0,.14],[.32,.76],[.46,1.12],[.43,.62],[.66,.94],[.59,.49],[.84,.78],[.72,.315],[.99,.48],[.89,.16],[1.13,.01]]
   const n=8
   for(let i=0;i<rows.length;i++){
     const [a,w]=rows[i],t=i/(rows.length-1)
     for(let j=0;j<n;j++){
       const f=j*2*PI/n
       const z=w*cos(f), edge=Math.abs(z)
       const x=a+edge*(ice?.14:.18)
       const y=.21*Math.sin(t*PI)-edge**2*.31+sin(f)*(.07+w*(ice?.29:.18))+.08*Math.cos(7*t+z)
       vs.push(x,y,z);uv.push(t,j/n)
       if(i){
         const a=(i-1)*n+j,b=(i-1)*n+(j+1)%n
         indices.push(a,a+n,b,b,a+n,b+n)
       }
     }
   }
   const geo=new T.BufferGeometry()
   geo.setAttribute('position',new T.Float32BufferAttribute(vs,3))
   geo.setAttribute('uv',new T.Float32BufferAttribute(uv,2))
   geo.setIndex(indices);geo.computeVertexNormals()
   return geo
 }
 const needles=spray(false),drift=spray(true)
 function pine(p,h){
   const levels=h>3.6?8:7
   const spread=.232+rand()*.088
   p.rotation.y=rand()*PI
   const peak=rand()*.037-.018
   for(let j=0;j<levels;j++){
     const u=j/levels,branches=8-Math.floor(j*.62),angle=rand()*PI
     const tone=foliage[Math.floor(rand()*4)]
     for(let i=0;i<branches;i++){
       const a=2*PI*i/branches+angle+rand()*.2
       const len=spread*(1-.79*u)*(.81+rand()*.29)
       const b=group(p,peak*u,.275+u*.723+rand()*.043,0)
       b.rotation.y=a
       const v=group(b)
       v.rotation.z=-.31-.55*u-rand()*.22
       const w=len*.47
       const thickness=.014+len*.26
       shape(v,needles,tone,0,0,0,len,thickness,w)
       shape(v,drift,[0x98b4d1,0xc4dbed,0xecf6ff][Math.floor(u*3)],0,thickness*.33,0,len*.97,thickness*1.25,w*.94)
     }
   }
   for(let i=0;i<5;i++){
     const g=group(p,peak,.986,0)
     g.rotation.y=i*PI*.4
     g.rotation.z=-1.06
     shape(g,drift,snow,0,0,0,.105,.046,.037)
   }
 }
 function facade(p){
   for(const s of [-1,1]){
     for(let i=0;i<5;i++){
       const x=s*(.95+i*.45)
       box(p,cedar,x,5.1-Math.abs(x)*.72,2.63,.12,.24,.51)
     }
     rod(p,wood,V(0,5.36,2.57),V(s*3.38,2.83,2.57),.132)
     rod(p,wood,V(s*2.87,2.27,2.26),V(s*2,3.44,2.31),.094)
     soft(p,wood,s*.84,1.38,2.48,.15,2.78,.19)
     const side=group(p,s*2.965,0,0);side.rotation.y=s*PI/2
     for(let j=-1;j<=1;j++){
       box(side,cedar,j*1.36,1.66,0,1.1,1.65,.14)
       box(side,warm,j*1.36,1.68,.081,.91,1.36,.06,true)
       box(side,wood,j*1.36,1.68,.14,.075,1.44,.08)
       box(side,wood,j*1.36,1.72,.14,.93,.074,.08)
       soft(side,snow,j*1.36,.88,.18,1.23,.16,.37)
     }
     for(let i=0;i<3;i++)box(p,cedar,s*2.16,.21+i*.17,2.25,1.72,.126,.18)
     const hanging=group(p,s*1.02,2.66,2.82)
     rod(hanging,ink,V(0,.33,-.65),V(0,.33,.08),.04)
     rod(hanging,ink,V(0,.36,0),V(0,.08,0),.022)
     soft(hanging,warm,0,0,0,.224,.35,.222,true)
     for(const y of [-.19,.19])box(hanging,ink,0,y,0,.31,.06,.31)
     for(const dx of [-.115,.115])box(hanging,brass,dx,0,.12,.028,.35,.04)
     halo(4+s*1.02,2.69,-1.59,1.42,0xff9d30,.87)
     garland(p,V(0,4.91,2.84),V(3.35*s,2.86,2.84),.49,12)
   }
   for(let j=-2;j<=2;j++){
     const t=j*.19
     box(p,brass,t,3.16,2.29,.025,.19,.04)
   }
   for(let i=0;i<31;i++){
     const a=i*PI*2/31
     ball(p,i%2?0x104530:0x2f6539,.389*cos(a),1.81+.389*sin(a),2.627,.097,.101,.083)
   }
   soft(p,wood,0,2.84,2.65,2.25,.19,1.12)
   soft(p,snow,0,2.968,2.68,2.24,.17,1.16)
   for(let i=-2;i<=2;i++)box(p,0x982d32,i*.27,.75,2.519,.248,1.14,.03)
   box(p,brass,0,1.09,2.551,.51,.117,.04)
   for(let j=0;j<5;j++)soft(p,0x914b3b,2.15,5.04+j*.184,-.4,.84,.163,.91)
   for(let j=-14;j<=14;j++)box(p,teal,j*.202,3.01,-2.07,.212,4.46-Math.abs(j)*.30,.19)
   box(p,wood,0,2.78,-2.2,5.81,.21,.21)
 }
 function dome(p){
   for(let i=0;i<12;i++){
     const u=i*PI/6
     let last=V(2.57*cos(u),2.26,2.57*sin(u))
     for(let j=1;j<=7;j++){
       const a=j*PI/14
       const v=V(2.57*cos(u)*cos(a),2.26+2.39*sin(a),2.57*sin(u)*cos(a))
       rod(p,brass,last,v,.037);last=v
     }
     const railing=group(p,2.8*cos(u),1.63,2.8*sin(u))
     box(railing,ink,0,0,0,.059,.61,.059)
     rod(p,ink,V(2.8*cos(u),1.91,2.8*sin(u)),V(2.8*cos(u+PI/6),1.91,2.8*sin(u+PI/6)),.04)
   }
   garland(p,V(-2.5,1.58,1.13),V(0,1.6,2.91),.35,11)
   garland(p,V(0,1.6,2.91),V(2.5,1.58,1.13),.35,11)
   for(let i=0;i<30;i++){
     const a=i*PI/15
     ball(p,snow,2.52*sin(a),2.42+.05*sin(i*5),2.52*cos(a),.36,.154,.35)
   }
   shape(p,cylinder,wood,0,1.31,0,2.89,.18,2.89)
   shape(p,cylinder,snow,0,1.43,0,2.88,.084,2.88)
   rod(p,ink,V(0,4.57,0),V(0,5.45,0),.041)
   ball(p,brass,0,5.45,0,.135,.135,.135)
   for(let i=0;i<4;i++)soft(p,cedar,0,-.07-i*.14,2.6+i*.23,1.85,.17,.31)
 }
 function bridge(){
   for(const x of [-2.24,.24]){
     for(let j=0;j<3;j++){
       const z=-1.58+j*1.72,y=a=>.84+.49*(1-((a-1)/2.6)**2)
       garland(fixed,V(x,y(z),z),V(x,y(z+1.72),z+1.72),.32,6)
     }
     for(let i=0;i<7;i++){
       const z=-1.58+.86*i
       const top=.57-.49*((z-1)/2.6)**2
       box(fixed,wood,x,(top-.86)/2,z,.17,top+.86,.17)
       if(i%2===0)soft(fixed,brass,x,top+.24,z,.185,.064,.185)
     }
   }
 }
 return {facade,dome,pine,bridge,garland}
}
