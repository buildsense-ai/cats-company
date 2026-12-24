import {stream} from './snowPaths.js'
import {createRng} from './widgets/planet/data/prng.js'

export function riverwalk(kit,art){
 const {fixed,group,box,soft,rod,ball,halo,land,V}=kit
 const snow=0xe8f2ff,iron=0x21414b,brass=0xd99a44,warm=0xffc569
 const random=createRng(884)
 // Follow the river in short segments. The parapet stays on the steep bank, clear of the footpath.
 for(const [a,b] of [[-9.6,-2.27],[.27,8.06]]){
   const count=12
   const step=(b-a)/count
   const top=x=>land(x,stream(x)-2.14)+.01
   for(let j=0;j<count;j++){
     const x=a+(j+.5)*step,z=stream(x)-1.61,h=top(x)
     const wall=group(fixed,x,h,z)
     wall.rotation.y=-Math.atan(.288*Math.cos(.9*x))
     for(let i=0;i<4;i++){
       const tint=[0x795451,0x634855,0x796265,0x704644][Math.floor(random()*4)]
       box(wall,tint,0,-.166-i*.206,0,step*1.06,.198,.663)
     }
     box(wall,0x937469,0,-.006,0,step*1.06,.115,.74)
     soft(wall,snow,0,.058,.03,step*1.13,.096+random()*.04,.762)
     if(j%2===0){
       box(wall,0x594352,0,-.31,.33,.134,.682,.151)
       for(let l=0;l<3;l++)ball(wall,0xa5d4e3,l*.064-.064,-.05,.428,.025,.09+random()*.12,.03)
     }
   }
   for(let i=0;i<4;i++){
     const x=a+step*(i*3+.33),z=stream(x)-1.56
     const p=group(fixed,x,top(x),z)
     box(p,iron,0,.301,0,.087,.586,.086)
     box(p,brass,0,.507,0,.125,.05,.124)
     ball(p,brass,0,.608,0,.078,.081,.078)
     if(i<3){
       const end=x+step*3
       art.garland(fixed,V(x,top(x)+.51,z),V(end,top(end)+.51,stream(end)-1.56),.242,8)
     }
   }
 }
 // Light pools, ribbed glass, finials and sprigs mark the transition onto the bridge.
 for(const s of [-1,1]){
   const x=-1+s*1.24
   for(const z of [-1.58,3.58]){
     const p=group(fixed,x,.04,z)
     for(let i=0;i<6;i++){
       const a=i*Math.PI/3
       rod(p,iron,V(.16*Math.cos(a),.94,.16*Math.sin(a)),V(.044*Math.cos(a),1.33,.044*Math.sin(a)),.016)
     }
     ball(p,brass,0,1.49,0,.042,.086,.042)
     box(p,brass,0,.744,0,.206,.067,.209)
     for(let j=0;j<10;j++){
       const a=j*.64
       ball(p,j%2?0x24614d:0x173d3d,.129*Math.cos(a),.69,.132*Math.sin(a),.054,.147,.046).rotation.z=Math.cos(a)*.78
     }
     for(const d of [-1,1])ball(p,0xcd2f21,d*.054,.692,.173,.049,.05,.05)
     halo(x,1.14,z+.16,2.14,0xffac63,.39)
   }
 }
 // Shopfront tucked under a projecting timber arch on the way up the hill.
 const arch=group(fixed,2,land(2,-11),-9.62)
 for(const s of [-1,1]){
   box(arch,iron,s*1.17,.94,0,.12,2.15,.127)
   rod(arch,iron,V(1.17*s,1.41,0),V(.66*s,2.01,0),.059)
   box(arch,brass,1.17*s,.31,0,.171,.108,.176)
 }
 for(let j=-7;j<=7;j++){
   const c=group(arch,j*.189,1.967,.154)
   box(c,j%2?0xad3732:0xf1c781,0,0,0,.19,.135,.81).rotation.x=.21
   ball(c,j%2?0xad3732:0xf1c781,0,-.119,.369,.098,.128,.053)
 }
 soft(arch,snow,0,.094+1.967,.16,2.88,.094,.849).rotation.x=.21
 for(let i=0;i<5;i++){
   const x=i*.424-.868
   soft(arch,0x985138,x,.42,0,.409,.83,.622)
   for(let j=0;j<5;j++)ball(arch,j%2?0xd64525:0xe78b38,x+random()*.27-.13,.871+random()*.086,random()*.31-.155,.091,.085,.081)
 }
 halo(2,land(2,-11)+1.48,-9,2,0xffb658,.41)
}
