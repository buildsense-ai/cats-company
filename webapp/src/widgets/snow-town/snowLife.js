import * as T from 'three'

const {sin,cos,PI}=Math
const V=(...args)=>new T.Vector3(...args)
const gold=0xe7a850, black=0x202634, white=0xffefd7

// A continuous coastal viaduct. Arc-length sampling keeps carriage spacing constant.
export function createRailway({scene,group,bake,box,soft,ball,rod,halo}){
 const path=new T.CatmullRomCurve3(Array.from({length:48},(_,i)=>{
   const a=i*PI/24
   return V(19.1*sin(a),.73,-7+23.4*cos(a))
 }),true)
 path.arcLengthDivisions=800
 const length=path.getLength()
 const sample=d=>path.getPointAt(T.MathUtils.euclideanModulo(d,length)/length)
 const angle=d=>{
   const tangent=sample(d+.1).sub(sample(d-.1))
   return Math.atan2(tangent.x,tangent.z)
 }
 const base=group(scene)
 const count=216
 for(let i=0;i<count;i++){
   const d=i*length/count
   const tie=group(base,...sample(d).toArray())
   tie.rotation.y=angle(d)
   box(tie,0x764934,0,-.19,0,1.85,.15,.4)
   for(const sign of [-1,1]){
     box(tie,0x4b4753,sign*.57,-.06,0,.104,.13,length/count+.035)
     box(tie,0x493638,sign*.64,-.35,0,.25,.22,length/count+.06)
     if(i%4===0){
       box(tie,0x4a3640,sign*.64,-.91,0,.29,1.31,.3)
       rod(tie,0x775343,V(sign*.64,-1,0),V(sign*.64,-.39,1),.073)
     }
   }
 }
 bake(base)
 const cars=[]
 const wheelSets=[]
 for(let i=0;i<4;i++){
   const car=group(scene),body=group(car)
   cars.push(car)
   const color=[0xb92f32,0x13514e,0x9d3339,0x1f505c][i]
   soft(body,black,0,.59,0,1.72,.28,3.45)
   box(body,gold,0,.73,0,1.75,.072,3.36)
   box(body,black,0,.46,-1.8,.27,.18,.46)
   if(i===0){
     rod(body,0x285057,V(0,1.21,-.55),V(0,1.21,1.47),.578)
     for(const z of [-.17,.64,1.32])rod(body,gold,V(0,1.21,z),V(0,1.21,z+.084),.603)
     rod(body,black,V(0,1.21,1.45),V(0,1.21,1.61),.54)
     ball(body,0xffdd7d,0,1.24,1.64,.232,.232,.108,true)
     rod(body,black,V(0,1.69,.98),V(0,2.36,.98),.188)
     rod(body,gold,V(0,2.26,.98),V(0,2.39,.98),.275)
     ball(body,gold,0,1.81,.09,.22,.29,.22)
     soft(body,color,0,1.45,-1.02,1.65,1.63,1.36)
     soft(body,black,0,2.29,-1.02,1.96,.23,1.64)
     soft(body,white,0,2.43,-1.02,1.86,.11,1.52)
     for(const s of [-1,1]){
       soft(body,0xffce77,s*.823,1.79,-1.04,.044,.63,.83,true)
       soft(body,0xffce77,s*.41,1.88,-.326,.46,.5,.02,true)
     }
   }else{
     soft(body,color,0,1.42,0,1.65,1.48,3.23)
     for(const s of [-1,1]){
       for(let k=-1;k<=1;k++){
         soft(body,gold,s*.831,1.52,k*.93,.058,.85,.79)
         soft(body,0xffc973,s*.862,1.52,k*.93,.04,.72,.67,true)
         box(body,0x76442a,s*.896,1.69,k*.93,.042,.046,.71)
       }
       box(body,gold,s*.834,.95,0,.04,.055,3.2)
     }
     soft(body,black,0,2.2,0,1.9,.29,3.49)
     soft(body,white,0,2.36,0,1.85,.18,3.39)
   }
   for(const side of [-1,1]){
     box(body,gold,side*.84,.86,0,.038,.035,3.24)
     if(i)for(let j=-1;j<=1;j++)box(body,0x664029,side*.894,1.54,j*.93,.03,.75,.04)
     if(i===0)rod(body,gold,V(side*.68,1.38,-.29),V(side*.68,1.38,1.53),.036)
     for(let j=0;j<10;j++)ball(body,gold,side*.86,.79,j*.307-1.4,.023,.023,.024)
   }
   if(i){
     for(const side of [-1,1])for(let j=-1;j<=1;j++){
       for(const edge of [-1,1])soft(body,color,side*.896,1.54,j*.93+edge*.296,.035,.69,.1)
       ball(body,0x383145,side*.89,1.29,j*.93,.038,.11,.094)
       ball(body,0x383145,side*.89,1.18,j*.93,.031,.074,.142)
     }
   }
   bake(body)
   for(const z of [-1.05,1.05]){
     const axle=group(car,0,.354,z)
     for(const s of [-1,1]){
       rod(axle,black,V(s*.55,0,0),V(s*.82,0,0),.353)
       rod(axle,color,V(s*.82,0,0),V(s*.85,0,0),.289)
       for(let k=0;k<3;k++){
         const bar=box(axle,gold,s*.861,0,0,.025,.042,.508)
         bar.rotation.x=k*PI/3
       }
       ball(axle,gold,s*.896,0,0,.049,.09,.09)
     }
     bake(axle);wheelSets.push(axle)
   }
 }
 const puffs=Array.from({length:13},()=>halo(0,0,0,1,0xd4e3f3,.35))
 const headlight=halo(0,0,0,2.1,0xffb446,.91)
 let distance=0
 function tick(time){
   distance=time*3.7+4
   cars.forEach((car,i)=>{
     const d=distance-i*3.73
     car.position.copy(sample(d));car.rotation.y=angle(d)
   })
   wheelSets.forEach(w=>w.rotation.x=distance/.354)
   headlight.position.copy(sample(distance+1.89));headlight.position.y+=1.24
   puffs.forEach((s,i)=>{
     const k=(i/puffs.length+time*.43)%1
     s.position.copy(sample(distance+.98-k*8.7))
     s.position.y+=2.38+k*3.5
     s.position.x+=sin(k*8)*.31
     s.scale.setScalar(1+3.1*k)
     s.material.opacity=(1-k)*.64
   })
 }
 function follow(camera,offset,pitch){
   const portrait=camera.aspect<1
   const at=distance-(portrait?3.6:4.8)
   const center=sample(at)
   const heading=angle(at)-PI/2+offset
   // Lift the inland arc above roofs while retaining the low sea view.
   const inland=T.MathUtils.smoothstep(-cos(offset),0,.9)
   const elevation=Math.max(pitch,inland*(portrait?.72:.55))
   const radius=portrait?20.25:Math.max(12.4,18/camera.aspect)
   const span=radius*cos(elevation)
   camera.position.set(center.x+span*sin(heading),2.25+radius*sin(elevation),center.z+span*cos(heading))
   camera.lookAt(center.x,2.25,center.z)
 }
 return {tick,follow}
}
