import * as T from 'three'
import {cottages} from './places.js'
const {PI,cos,sin}=Math
const brass=0xffb955,wood=0x7b412c,red=0xa53133,night=0x1a3447,green=0x115553,snow=0xe1effa,lit=0xffce83

export function buildDistricts(k,art){
 const {group,soft,box,ball,shape,rod,V,cylinder,fixed,land,halo,scene,bake,lantern}=k
 const at=(x,z)=>group(fixed,x,land(x,z),z)
 function drum(p,color,y,r,h,top=r,glow=false){
   return shape(p,new T.CylinderGeometry(top,r,h,32),color,0,y,0,1,1,1,glow)
 }
 function sign(p,x,y,z,w=1){
   const f=group(p,x,y,z)
   soft(f,wood,0,0,0,w+.19,1.36,.18)
   soft(f,green,0,0,.095,w,1.23,.11)
   soft(f,snow,0,.72,.05,w+.31,.13,.39)
   ball(f,brass,.27,0,.18,.069,.069,.069)
   for(let j=-2;j<=2;j++)box(f,0x266463,.177*j,0,.16,.016,1.16,.015)
   return f
 }
 function pane(p,x,y,z,w,h){
   soft(p,wood,x,y,z,w+.19,h+.18,.14)
   soft(p,lit,x,y,z+.086,w,h,.11,true)
   box(p,wood,x,y,z+.15,.052,h,.044)
   box(p,wood,x,y+.14,z+.15,w,.053,.046)
   soft(p,snow,x,y-h/2-.05,z+.16,w+.28,.114,.26)
 }
 function roof(p,width,height,depth){
   for(const s of [-1,1]){
     const g=group(p,s*width*.25,height,0);g.rotation.z=-s*.52
     soft(g,wood,0,0,0,width*.596,.19,depth)
     soft(g,snow,0,.155,0,width*.598,.23,depth+.04)
     for(let i=-2;i<=2;i++)box(g,wood,width*.104*i,-.136,depth*.43,.111,.206,depth*.15)
   }
 }
 cottages.forEach(([x,z],i)=>{
   const p=at(x,z)
   p.rotation.y=i===3?-1.25:i===4?1.1:0
   const h=[2.05,3.18,2.34,1.84,2.69,2.18][i]
   box(p,[green,red,0xe4af67,0xad5341,0x295862,0x487392][i],0,h*.5-.55,0,2.55,h+1.1,2.14)
   for(let j=-6;j<=6;j++)box(p,wood,.196*j,h,0,.213,1.47-Math.abs(j)*.204,2.05)
   roof(p,3.21,h+.24,2.92)
   if(i===1||i===4){
     pane(p,0,h-.38,1.102,1.03,.71)
     box(p,wood,0,h-.99,1.305,2.74,.106,.69)
     box(p,green,0,h-.6,1.594,2.74,.084,.091)
     for(let j=-5;j<=5;j++)box(p,wood,j*.254,h-.806,1.594,.059,.398,.075)
   }else{
     const dormer=group(p,-.38,h+.51,.62)
     box(dormer,wood,0,0,0,1.13,.764,1.18)
     roof(dormer,1.44,.442,1.55)
     pane(dormer,0,.006,.611,.671,.49)
   }
   sign(p,-.52,.61,1.12,.72)
   pane(p,.59,1.14,1.09,.73,.74)
   for(const s of [-1,1]){
     const side=group(p,s*1.28,0,0);side.rotation.y=s*PI/2
     pane(side,0,1.05,0,.78,.87)
     box(p,wood,s*1.19,h*.5,1.11,.124,h+.09,.14)
   }
   box(p,wood,.71,h+.55,-.41,.43,1.6,.41)
   soft(p,snow,.71,h+1.36,-.41,.53,.15,.57)
   art.garland(p,V(-1.34,h+.09,1.36),V(1.34,h+.09,1.36),.27,9)
 })
 // Wind-driven bookbindery, with four linen sails and a working table.
 const mill=at(-9,-6)
 drum(mill,0xe0bfa0,1.86,1.98,4.91,1.42)
 for(const [y,r] of [[.21,2],[2.14,1.78],[4.21,1.68]])drum(mill,wood,y,r,.17)
 drum(mill,red,5.04,2.06,1.63,.31)
 for(let i=0;i<7;i++){
   const r=2.09-i*.254, count=40-i*4
   for(let j=0;j<count;j++){
     const a=(j+i*.5)*PI*2/count
     const tile=group(mill,r*sin(a),4.34+i*.234,r*cos(a))
     tile.rotation.y=a
     const tint=[0xce5030,0x9a3725,0xc14421,0xbd4729][(j*j+3*i+j)%4]
     const width=2*PI*r/count*1.04
     const o=box(tile,tint,0,.098,-.057,width,.411,.078)
     o.rotation.x=-.75
     if(i===6||sin(a*3+i*.31)+.6*cos(a*6-i*.43)>.48){
       const cover=soft(tile,snow,0,.16,-.02,width*1.04,.424,.097)
       cover.rotation.x=-.75
     }
   }
 }
 for(let j=0;j<24;j++){
   const a=j*PI/12
   const g=group(mill);g.rotation.y=a
   box(g,wood,0,4.14,1.764,.117,.178,.53)
   ball(g,lit,0,4.03,1.901,.041,.06,.041,true)
 }
 for(let j=0;j<12;j++){
   const a=j*PI/11
   const b=box(mill,0xa95c3e,.625*cos(a),1.46+.625*sin(a),1.96,.16,.169,.21)
   b.rotation.z=a
 }
 ball(mill,green,0,1.43,1.96,.55,.56,.103)
 for(let i=0;i<7;i++)rod(mill,brass,V(0,1.5,2.07),V(.46*cos(i*PI/6),1.5+.46*sin(i*PI/6),2.07),.017)
 ball(mill,brass,0,6.03,0,.155,.23,.155)
 sign(mill,0,.89,1.975)
 for(let i=0;i<8;i++){
   const g=group(mill);g.rotation.y=i*PI*.25
   if(i!==0)pane(g,0,1.25,1.81,.47,.82)
   if(i%2===0)pane(g,0,3.03,1.61,.51,.72)
 }
  // Raised timber gallery with radial braces, hand rail and tapered posts.
 drum(mill,wood,2.05,2.31,.163)
 drum(mill,snow,2.148,2.321,.071)
 for(let i=0;i<24;i++){
   const f=group(mill);f.rotation.y=i*PI/12
   box(f,i%3?green:wood,0,2.426,2.264,.071,.581,.074)
   rod(f,wood,V(0,2.716,2.264),V(.586,2.716,2.187),.056)
   rod(f,snow,V(0,2.772,2.264),V(.586,2.772,2.187),.037)
   if(i%2){
     rod(f,wood,V(0,1.475,1.797),V(0,1.987,2.251),.079)
     box(f,brass,0,2.58,2.264,.098,.077,.101)
   }
 }
 const blades=group(scene,-9,land(-9,-6)+4.1,-3.39)
 rod(mill,wood,V(0,4.1,1.36),V(0,4.1,2.68),.19)
 for(let i=0;i<4;i++){
   const arm=group(blades);arm.rotation.z=i*PI/2
   box(arm,wood,0,1.51,0,.11,3.08,.11)
   box(arm,0xffe4a8,.294,1.86,0,.51,2.19,.048)
   box(arm,wood,.55,1.86,0,.038,2.22,.058)
   rod(arm,0xa55b27,V(.05,.81,.051),V(.55,2.89,.051),.013)
   for(let j=0;j<7;j++)box(arm,wood,.267,.79+j*.36,.053,.66,.046,.056)
   box(arm,red,.287,2.81,.032,.51,.2,.031)
 }
 ball(blades,brass,0,0,.19,.287,.287,.178)
 bake(blades)
 for(let i=0;i<3;i++){
   const g=group(mill,-1.39,.21+i*.17,1.87)
   g.rotation.y=i*.36
   soft(g,[red,night,green][i],0,0,0,.68,.16,.57)
   box(g,snow,0,0,.07,.61,.091,.49)
 }
 for(let i=0;i<18;i++){
   const theta=-1.25+i*.151, h=1.96+.21*cos(theta*5)
   ball(mill,i%2?green:0x2e7049,1.85*sin(theta),h,1.85*cos(theta),.22,.16,.22)
   ball(mill,i%4?red:brass,2.01*sin(theta),h,2.01*cos(theta),.064,.069,.068)
 }
 halo(-9,2.19,-3.94,2.75,0xff9944,.55)
 // Coast station, ticket booth and double-sided clock.
 const station=at(7,7)
 box(station,wood,0,-.21,0,5.32,.63,2.77)
 box(station,0x236264,0,1.02,-.32,4.65,2.1,1.96)
 for(let j=-10;j<=10;j++)box(station,0x763f30,j*.22,2.11,-.28,.23,2.13-Math.abs(j)*.215,1.9)
 roof(station,5.65,2.49,3.71)
 for(const i of [-1,1]){
   pane(station,i*1.38,1.21,.68,1.05,1.13)
   box(station,wood,i*2.22,1.05,1.17,.155,2.16,.17)
   rod(station,wood,V(i*2.22,1.39,1.17),V(i*1.54,2.16,1.17),.079)
 }
 sign(station,0,.87,.71)
 soft(station,green,0,2.05,1.46,5.34,.17,1.46)
 soft(station,snow,0,2.17,1.46,5.41,.13,1.51)
 art.garland(station,V(-2.5,2,2.18),V(2.5,2,2.18),.4,19)
 // Trackside clock pavilion above the transverse roof.
 const spire=group(station,0,0,-.21)
 box(spire,0x17605e,0,3.83,0,1.73,2.47,1.63)
 for(let j=0;j<4;j++){
   const face=group(spire);face.rotation.y=j*PI/2
   box(face,wood,-.77,4.19,.854,.123,1.66,.133)
   box(face,wood,.77,4.19,.854,.123,1.66,.133)
   box(face,brass,0,4.925,.873,1.83,.071,.083)
   if(j) pane(face,0,4.393,.852,.81,.784)
 }
 for(const y of [3.72,5.02]){
   box(spire,wood,0,y,0,2.033,.148,1.984)
   box(spire,snow,0,y+.091,0,2.088,.079,2.041)
 }
 shape(spire,new T.CylinderGeometry(.33,1.58,.942,4,1,PI/4),0x8d3230,0,5.56,0,1,1,1)
 shape(spire,new T.CylinderGeometry(.25,1.19,.744,4,1,PI/4),snow,0,5.713,0,1,1,1)
 ball(spire,brass,0,6.18,0,.134,.185,.134)
 const clock=group(spire,0,4.387,.889)
 for(let j=-7;j<=7;j++){
   const x=j*.34
   soft(station,j%2?0xce4432:0xefd49e,x,1.955,2.167,.342,.228,.093)
 }
 for(const s of [-1,1]){
   box(station,0x90392d,s*1.38,1.91,.821,1.44,.115,.35)
   box(station,brass,s*2.22,1.63,1.17,.191,.08,.201)
   box(station,brass,s*2.22,.361,1.17,.191,.08,.201)
 }
 for(const [c,r,z] of [[wood,.55,0],[brass,.49,.072],[lit,.424,.151]])ball(clock,c,0,0,z,r,r,.093,c===lit)
 for(let j=0;j<12;j++)box(clock,night,.36*cos(j*PI/6),.36*sin(j*PI/6),.26,.04,.06,.021)
 rod(clock,night,V(0,0,.27),V(.29,.08,.27),.026)
 rod(clock,night,V(0,0,.27),V(-.05,.214,.27),.029)
 for(const side of [-1,1]){
   const edge=group(station,side*2.32,0,-.26);edge.rotation.y=side*PI/2
   pane(edge,0,1.12,0,1.06,1.04)
   const boxset=group(station,side*1.78,.32,1.34)
   soft(boxset,wood,0,0,0,.7,.47,.57)
   for(const x of [-.23,.23])box(boxset,brass,x,0,0,.035,.49,.58)
 }
 // Lantern room with a rotating optic.
 const tower=at(10,-14)
 for(let j=0;j<6;j++)drum(tower,j%2?snow:red,.17+j*.92,1.55-j*.112,.934,1.44-j*.112)
 drum(tower,night,5.41,1.43,.24)
 drum(tower,lit,6.11,.94,1.23,.94,true)
 for(let j=0;j<12;j++){
   const g=group(tower)
   g.rotation.y=j*PI/6
   box(g,night,0,6,.949,.074,1.43,.087)
   box(g,night,0,5.88,1.35,.054,.75,.058)
   rod(g,night,V(0,6.24,1.35),V(.675,6.24,1.169),.038)
 }
 drum(tower,red,7.12,1.27,.91,.12)
 drum(tower,snow,7.23,1.23,.844,.124)
 for(let j=0;j<3;j++)pane(tower,0,1.99+j*1.1,1.255-j*.14,.38,.59)
 sign(tower,0,.67,1.51,.82)
 const beam=new T.Mesh(new T.ConeGeometry(1.36,10,24,1,true),new T.ShaderMaterial({
   transparent:true,depthWrite:false,side:T.DoubleSide,blending:T.AdditiveBlending,
   vertexShader:'varying float v; void main(){v=uv.y;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
   fragmentShader:'varying float v; void main(){gl_FragColor=vec4(1.,.76,.37,.105*v*v);}'
 }))
 const sweep=group(scene,10,land(10,-14)+6.09,-14)
 beam.rotation.x=-PI/2;beam.position.z=5;sweep.add(beam)
 const optic=halo(10,land(10,-14)+6.05,-14,4.4,0xffcf79,.9)
 // Conifers carry the same snow as the forest.
 const tree=at(-8,6)
 const fir=group(tree);fir.scale.setScalar(5.66);art.pine(fir,6)
 box(tree,wood,0,.46,0,.51,1.16,.53)
 for(let i=0;i<83;i++){
   const a=i*.35,y=.79+i*.052,r=1.86-y*.275
   ball(tree,i%4?lit:red,cos(a)*r,y,sin(a)*r,.084,.084,.084,true)
 }
 const finial=group(tree,0,6,0)
 for(let i=0;i<5;i++)box(finial,lit,0,0,0,.1,.99,.113,true).rotation.z=i*PI/5
 halo(-8,land(-8,6)+6,6,2.2)
 for(let i=0;i<9;i++){
   const x=cos(i*.69),z=sin(i*.69)
   soft(tree,[red,green,brass][i%3],x,.29,z,.56,.624,.54)
   box(tree,lit,x,.29,z,.08,.66,.58)
   box(tree,lit,x,.29,z,.59,.66,.08)
 }
 for(let i=0;i<3;i++){
   const x=-11.89-i*.4
   lantern(x,land(x,-9.3-i),-9.3-i)
 }
 const board=at(-11,-10)
 for(let i=0;i<12;i++){
   const a=i*.27,x=-11.66+.33*sin(a*2.3),z=-9.1-.24*i
   const paw=group(fixed,x+(i%2?.13:-.13),land(x,z)+.03,z)
   ball(paw,0x6b819e,0,0,0,.061,.016,.092)
 }
 art.garland(board,V(-1.1,2.25,-.1),V(1.1,2.25,-.1),.42,11)
 box(board,wood,0,.84,0,.21,2,.21)
 soft(board,wood,0,1.58,0,1.84,.81,.19)
 soft(board,snow,0,2.04,0,1.92,.17,.27)
 for(let i=0;i<4;i++){
   const x=i*.36-.54
   box(board,brass,x,1.57,.124,.044,.39,.031)
   box(board,brass,x,1.57,.124,.044,.297,.031).rotation.z=1.57
 }
 for(const [x,z] of [[-8,-3.4],[8.7,9],[9,-11.5],[-10,-9.6],[-6,7],[3,8],[-5,7.9],[6,-9],[-1,-8],[-5,-12]])lantern(x,land(x,z),z)
 return t=>{
   blades.rotation.z=-t*.47+.57
   sweep.rotation.y=t*.86
   optic.position.x=10+1.03*sin(t*.86)
   optic.position.z=-14+1.03*cos(t*.86)
 }
}
