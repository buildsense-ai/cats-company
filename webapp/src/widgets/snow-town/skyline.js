import * as T from 'three'
const {sin,cos,PI}=Math
const copper=0x278783,ink=0x193849,oak=0x753828,gilt=0xffbd61,linen=0xffdeb2,ice=0xe7f1ff,fire=0xffb253
export function skyline(k,house,observatory){
 const {group,shape,box,soft,ball,rod,V,halo}=k
 // Flared eight-sided lantern roof over the sorting wing.
 const turret=group(house,-2.18,0,-.5)
 const ring=(c,y,r,h,top=r,lit=false)=>shape(turret,new T.CylinderGeometry(top,r,h,8,1,PI/8),c,0,y,0,1,1,1,lit)
 ring(0xb25639,3.63,1.08,2.78)
 for(const [y,c,r,h] of [[4.85,oak,1.19,.16],[4.98,gilt,1.22,.071],[5.07,ice,1.23,.114],[5.17,ink,1.07,.17],[6.08,oak,1.12,.21],[6.18,gilt,1.24,.063]])ring(c,y,r,h)
 ring(fire,5.61,.967,.79,.967,true)
 for(let i=0;i<8;i++){
   const f=group(turret);f.rotation.y=i*PI/4
   box(f,ink,.381,5.59,.88,.124,.91,.176)
   box(f,copper,0,5.59,.91,.046,.87,.075)
   box(f,ink,0,5.81,.923,.79,.045,.069)
   box(f,oak,.39,4.45,.99,.138,.77,.126)
   rod(f,oak,V(.39,4.53,.97),V(.39,4.83,1.13),.06)
 }
 const profile=[[6.2,1.36],[6.43,1],[6.82,.66],[7.36,.34],[7.85,.12]]
 for(let i=1;i<profile.length;i++){
   const [a,r]=profile[i-1],[b,s]=profile[i]
   ring(i===1?0x236366:copper,(a+b)/2,r,b-a,s)
   ring(i===1?ice:0x40978c,a+.06,r+.023,.13,r-(r-s)*.13/(b-a))
   for(let j=0;j<8;j++){
     const t=(j+.5)*PI/4
     rod(turret,0x17454c,V(r*sin(t),a,r*cos(t)),V(s*sin(t),b,s*cos(t)),.026)
   }
 }
 ring(gilt,7.93,.035,.65)
 ball(turret,gilt,0,7.87,0,.125,.13,.125)
 for(let i=0;i<6;i++)box(turret,i<4?0xcd2832:0x9a2835,-.071-i*.14,8.09+.056*sin(i),.038*cos(i),.15,.35-i*.039,.037)
 halo(1.82,5.68,-4,2.04,0xff9631,.57)
 // A stepped porch, with distinct coloured courses and a projecting cornice.
 for(const s of [-1,1]){
   for(const y of [.22,.49,2.37])box(house,0xe8ab70,2.86*s,y,2.27,.304,.087,.297)
   for(let j=0;j<7;j++){
     const x=s*(.95+j*.294)
     const h=4.79-.72*Math.abs(x)
     if(h>3.21)box(house,0xc87842,x,(3.21+h)/2,2.19,.059,h-3.21,.087)
   }
   rod(house,0x995434,V(.83*s,2.12,2.6),V(.83*s,2.78,3.07),.077)
   box(house,gilt,.84*s,1.31,2.585,.024,2.2,.031)
 }
 for(let i=0;i<15;i++)box(house,i%2?0x116968:0x2b8680,(i-7)*.16,2.862,3.226,.158,.177,.12)
 box(house,gilt,0,2.761,3.225,2.46,.035,.12)
 // Raised base and freestanding buttresses give the dome a readable lower storey.
 for(let i=0;i<12;i++){
   const f=group(observatory);f.rotation.y=i*PI/6
   box(f,0x365769,.65,.36,2.396,.255,2.31,.336)
   for(const y of [.1,1.21])box(f,gilt,.65,y,2.411,.28,.094,.372)
   if(i%2===1){
     soft(f,ink,0,.53,2.501,.647,1.18,.093)
     soft(f,fire,0,.53,2.557,.433,.95,.045,true)
     box(f,gilt,0,.53,2.59,.036,1.05,.04)
     box(f,gilt,0,.6,2.59,.53,.039,.04)
   }
 }
 const a=V(0,3,1),b=V(3.31,5.2,2.11)
 const at=t=>a.clone().lerp(b,t)
 rod(observatory,ink,a,b,.403)
 for(const [u,v,r,c] of [[.42,.7,.452,0x388282],[.65,.68,.482,gilt],[.82,.985,.49,0x263344],[.8,.84,.516,gilt],[.964,1.02,.546,gilt],[1.02,1.027,.446,0x13223d],[1.027,1.031,.36,0x36748e]])rod(observatory,c,at(u),at(v),r)
}
